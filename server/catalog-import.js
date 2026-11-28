import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { z } from 'zod';
import { HttpError, parse, text } from './validation.js';
import { imageFiles } from './uploads.js';

const MiB = 1024 * 1024;
const maxPhotoBytes = 8 * MiB;
const maxDecodedBytes = 48 * MiB;
const maxEncodedPhoto = 4 * Math.ceil(maxPhotoBytes / 3);
const photoSchema = z.object({
  name: text(200, 1).refine(name => !/[\\/\0]/.test(name), 'Usa un nombre de foto sin rutas'),
  mimeType: z.literal('image/jpeg'),
  data: z.string().min(1).max(maxEncodedPhoto),
});
const categorySchema = z.object({
  name: text(80, 1), description: text(1500).default(''),
  leadDays: z.literal(0).default(0), warrantyDays: z.literal(0).default(0), madeToOrder: z.literal(false).default(false),
});
const productSchema = z.object({
  sku: text(60, 1), name: text(160, 1), category: text(80, 1), description: text(3000).default(''),
  photos: z.array(photoSchema).min(1).max(200),
});
const bundleSchema = z.object({
  format: z.literal('gamerland.catalog.v1'),
  categories: z.array(categorySchema).min(1).max(30),
  products: z.array(productSchema).min(1).max(200),
}).superRefine((bundle, context) => {
  const names = new Set();
  bundle.categories.forEach((category, index) => {
    if (names.has(category.name)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['categories', index, 'name'], message: 'Categoría repetida' });
    names.add(category.name);
  });
  const skus = new Set();
  let photoCount = 0;
  bundle.products.forEach((product, index) => {
    if (skus.has(product.sku)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['products', index, 'sku'], message: 'SKU repetido en el archivo' });
    skus.add(product.sku);
    if (!names.has(product.category)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['products', index, 'category'], message: 'Incluye esta categoría en la lista del archivo' });
    photoCount += product.photos.length;
  });
  if (photoCount > 200) context.addIssue({ code: z.ZodIssueCode.custom, path: ['products'], message: 'El archivo admite como máximo 200 fotos en total' });
});

function decodeBundle(buffer) {
  let json;
  try { json = JSON.parse(buffer.toString('utf8')); }
  catch { throw new HttpError(400, 'El archivo de catálogo no contiene JSON válido'); }
  const bundle = parse(bundleSchema, json);
  let totalBytes = 0;
  const products = bundle.products.map(product => {
    const hashes = new Set();
    const photos = [];
    for (const photo of product.photos) {
      if (photo.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(photo.data)) {
        throw new HttpError(400, `La foto ${photo.name} no contiene base64 válido`);
      }
      const bytes = Buffer.from(photo.data, 'base64');
      if (!bytes.length || bytes.toString('base64') !== photo.data) throw new HttpError(400, `La foto ${photo.name} no contiene base64 válido`);
      if (bytes.length > maxPhotoBytes) throw new HttpError(413, `La foto ${photo.name} supera los 8 MB`);
      totalBytes += bytes.length;
      if (totalBytes > maxDecodedBytes) throw new HttpError(413, 'Las fotos del catálogo superan los 48 MB en total');
      const [file] = imageFiles([{ buffer: bytes }]);
      if (file.mime !== photo.mimeType) throw new HttpError(400, `El contenido de ${photo.name} no corresponde a una imagen JPEG`);
      const hash = crypto.createHash('sha256').update(bytes).digest('hex');
      if (!hashes.has(hash)) photos.push({ ...file, caption: photo.name });
      hashes.add(hash);
    }
    return { ...product, photos };
  });
  return { ...bundle, products };
}

export function registerCatalogImport(app, { db, uploadsDir, isoNow }) {
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 64 * MiB, files: 1, fields: 0, parts: 1 } }).single('catalog');
  const receive = (req, res, next) => upload(req, res, error => {
    if (!error) return next();
    if (error instanceof multer.MulterError) return next(new HttpError(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400,
      error.code === 'LIMIT_FILE_SIZE' ? 'El archivo de catálogo debe pesar como máximo 64 MB' : 'Adjunta un único archivo JSON en el campo catalog'));
    next(error);
  });
  app.post('/api/admin/inventory/import', receive, (req, res) => {
    if (!req.file) throw new HttpError(400, 'Adjunta el archivo JSON del catálogo');
    const bundle = decodeBundle(req.file.buffer);
    const written = [];
    let result;
    try {
      result = db.transaction(() => {
        const lookup = db.prepare('SELECT i.id,i.sku,i.name,COALESCE(c.name,i.category) AS category FROM inventory i LEFT JOIN categories c ON c.id=i.category_id WHERE i.sku=?');
        // A collision is checked for the whole bundle before creating categories or files.
        const existing = new Map();
        for (const product of bundle.products) {
          const old = lookup.get(product.sku);
          if (old && (old.name !== product.name || old.category !== product.category)) {
            throw new HttpError(409, `El SKU ${product.sku} ya corresponde a otro nombre o categoría. Revisa el archivo; no se importó ningún producto.`);
          }
          if (old) existing.set(product.sku, old);
        }
        const categories = new Map();
        let categoriesCreated = 0;
        for (const category of bundle.categories) {
          let row = db.prepare('SELECT id,name FROM categories WHERE name=?').get(category.name);
          if (!row) {
            const saved = db.prepare('INSERT INTO categories(name,description,lead_days,warranty_days,made_to_order,active) VALUES(?,?,0,0,0,1)').run(category.name, category.description);
            row = { id: Number(saved.lastInsertRowid), name: category.name };
            categoriesCreated++;
          }
          categories.set(category.name, row);
        }
        let imported = 0; let skipped = 0; let photosImported = 0;
        const items = [];
        const insert = db.prepare('INSERT INTO inventory(sku,name,category,category_id,description,visible,cost,markup,price,stock,min_stock,stock_managed,manual_available) VALUES(?,?,?,?,?,0,0,0,0,0,0,0,1)');
        const insertPhoto = db.prepare("INSERT INTO catalog_photos(owner_type,owner_id,filename,mime_type,caption,created_at) VALUES('product',?,?,?,?,?)");
        const createdAt = isoNow();
        for (const product of bundle.products) {
          const old = existing.get(product.sku);
          if (old) { skipped++; items.push({ id: old.id, sku: old.sku, name: old.name }); continue; }
          const category = categories.get(product.category);
          const saved = insert.run(product.sku, product.name, category.name, category.id, product.description);
          const ownerId = Number(saved.lastInsertRowid);
          for (const photo of product.photos) {
            const target = path.join(uploadsDir, photo.filename);
            // Track only files that this transaction created, including a partial write failure.
            const descriptor = fs.openSync(target, 'wx');
            written.push(target);
            try { fs.writeFileSync(descriptor, photo.buffer); }
            finally { fs.closeSync(descriptor); }
            insertPhoto.run(ownerId, photo.filename, photo.mime, photo.caption, createdAt);
            photosImported++;
          }
          imported++;
          items.push({ id: ownerId, sku: product.sku, name: product.name });
        }
        return { imported, skipped, photosImported, categoriesCreated, items };
      }).immediate();
    } catch (error) {
      for (const file of written) { try { fs.rmSync(file, { force: true }); } catch {} }
      throw error;
    }
    res.status(201).json(result);
  });
}
