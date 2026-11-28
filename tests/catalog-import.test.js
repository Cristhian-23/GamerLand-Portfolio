import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const jpeg = readFileSync(new URL('./fixtures/demo-photo.jpg', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGZkAAAAASUVORK5CYII=', 'base64');
const password = 'Catalogo-import-pruebas-2026!';
const photo = (name = 'producto.jpg') => ({ name, mimeType: 'image/jpeg', data: jpeg.toString('base64') });
const product = (sku = 'GL-IMPORT-001', extra = {}) => ({ sku, name: 'Cable de muestra', category: 'Importación de prueba', description: 'Descripción de prueba', photos: [photo()], ...extra });
const bundle = (products = [product()], extra = {}) => ({ format: 'gamerland.catalog.v1', categories: [{ name: 'Importación de prueba', description: 'Categoría creada por importación', leadDays: 0, warrantyDays: 0, madeToOrder: false }], products, ...extra });
const send = (agent, value) => agent.post('/api/admin/inventory/import').attach('catalog', Buffer.from(JSON.stringify(value)), { filename: 'catalogo.json', contentType: 'application/json' });

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-catalog-import-'));
  const runtime = createApp({ dataDir, adminPassword: password });
  t.after(() => {
    runtime.close();
    assert.equal(dirname(resolve(dataDir)), resolve(tmpdir()));
    assert.ok(dataDir.split(/[\\/]/).at(-1).startsWith('gamerland-catalog-import-'));
    rmSync(dataDir, { recursive: true, force: true });
  });
  const admin = request.agent(runtime.app); const client = request(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password })).status, 200);
  return { ...runtime, admin, client, uploadsDir: join(dataDir, 'uploads') };
}

test('Importación exige sesión de la tienda y rechaza otro origen antes de cargar el archivo', async t => {
  const f = await fixture(t);
  assert.equal((await send(f.client, bundle())).status, 401);
  assert.equal((await send(f.admin, bundle()).set('Origin', 'https://sitio-ajeno.example')).status, 403);
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM inventory').get().count, 0);
  assert.deepEqual(readdirSync(f.uploadsDir), []);
});

test('Importación crea borradores y fotos privadas, fuerza importes y stock cero y conserva categorías existentes', async t => {
  const f = await fixture(t);
  const existingCategory = await f.admin.post('/api/admin/categories').send({ name: 'Importación de prueba', description: 'Conservar', leadDays: 7, warrantyDays: 90, madeToOrder: true, active: false });
  assert.equal(existingCategory.status, 201);
  const catalog = bundle([product('GL-IMPORT-001', { cost: 12000, markup: 80, price: 26000, stock: 100, minStock: 2, visible: true }),
    product('GL-IMPORT-002', { name: 'Otro accesorio', category: 'Categoría nueva', photos: [photo('otro.jpg')] })]);
  catalog.categories.push({ name: 'Categoría nueva' });
  const imported = await send(f.admin, catalog);
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(imported.body.imported, 2); assert.equal(imported.body.skipped, 0); assert.equal(imported.body.photosImported, 2); assert.equal(imported.body.categoriesCreated, 1);
  const inventory = (await f.admin.get('/api/admin/inventory')).body.inventory;
  for (const item of inventory) {
    assert.equal(item.visible, false);
    for (const field of ['cost', 'markup', 'price', 'stock', 'minStock']) assert.equal(item[field], 0);
    assert.equal(item.photos.length, 1);
    assert.equal((await f.client.get(item.photos[0].url.replace('/admin/', '/public/'))).status, 404);
    const image = await f.admin.get(item.photos[0].url);
    assert.equal(image.status, 200); assert.equal(image.headers['content-type'], 'image/jpeg'); assert.deepEqual(image.body, jpeg);
  }
  const old = f.db.prepare('SELECT * FROM categories WHERE name=?').get('Importación de prueba');
  assert.equal(old.description, 'Conservar'); assert.equal(old.lead_days, 7); assert.equal(old.warranty_days, 90); assert.equal(old.made_to_order, 1); assert.equal(old.active, 0);
  const created = f.db.prepare('SELECT * FROM categories WHERE name=?').get('Categoría nueva');
  assert.equal(created.lead_days, 0); assert.equal(created.warranty_days, 0); assert.equal(created.made_to_order, 0); assert.equal(created.active, 1);
  assert.deepEqual((await f.client.get('/api/public/catalog')).body.products, []);
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM inventory_purchases').get().count, 0);
  for (const filename of readdirSync(f.uploadsDir)) assert.match(filename, /^[0-9a-f-]{36}\.jpg$/);
});

test('Reimportar omite SKU existentes y conserva precios, stock, visibilidad, descripción y fotos editados por la tienda', async t => {
  const f = await fixture(t), catalog = bundle();
  assert.equal((await send(f.admin, catalog)).status, 201);
  const before = (await f.admin.get('/api/admin/inventory')).body.inventory[0];
  assert.equal((await f.admin.patch(`/api/admin/inventory/${before.id}`).send({ cost: 18000, markup: 25, price: 30000, stock: 5, minStock: 2, description: 'Editado por la tienda', visible: true })).status, 200);
  const files = readdirSync(f.uploadsDir);
  const repeated = await send(f.admin, catalog);
  assert.equal(repeated.status, 201, JSON.stringify(repeated.body));
  assert.equal(repeated.body.imported, 0); assert.equal(repeated.body.skipped, 1); assert.equal(repeated.body.photosImported, 0); assert.equal(repeated.body.categoriesCreated, 0);
  const item = (await f.admin.get('/api/admin/inventory')).body.inventory[0];
  assert.equal(item.cost, 18000); assert.equal(item.markup, 25); assert.equal(item.price, 30000); assert.equal(item.stock, 5); assert.equal(item.minStock, 2); assert.equal(item.description, 'Editado por la tienda'); assert.equal(item.visible, true);
  assert.deepEqual(item.photos, before.photos); assert.deepEqual(readdirSync(f.uploadsDir), files);
});

test('Valida JSON, formato, base64 estricto y contenido JPEG antes de crear registros', async t => {
  const f = await fixture(t);
  const invalidJson = await f.admin.post('/api/admin/inventory/import').attach('catalog', Buffer.from('{archivo roto'), 'catalogo.json');
  assert.equal(invalidJson.status, 400);
  for (const value of [
    bundle(undefined, { format: 'otro.catalogo' }),
    bundle([product('SKU-BASE64', { photos: [{ ...photo(), data: photo().data + '\n' }] })]),
    bundle([product('SKU-PNG', { photos: [{ ...photo(), data: png.toString('base64') }] })]),
    bundle([product('SKU-SVG', { photos: [{ ...photo(), data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64') }] })]),
    bundle([product('SKU-MIME', { photos: [{ ...photo(), mimeType: 'image/png' }] })]),
    bundle([product('SKU-PATH', { photos: [photo('../fuera.jpg')] })]),
  ]) {
    const result = await send(f.admin, value);
    assert.equal(result.status, 400, JSON.stringify(result.body));
  }
  assert.equal((await f.admin.post('/api/admin/inventory/import').send({})).status, 400);
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM inventory').get().count, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM categories WHERE name=?').get('Importación de prueba').count, 0);
  assert.deepEqual(readdirSync(f.uploadsDir), []);
});

test('Límites y SKU repetidos rechazan la importación completa sin crear categorías', async t => {
  const f = await fixture(t);
  const largePhoto = Buffer.alloc(8 * 1024 * 1024 + 1);
  largePhoto.set([0xff, 0xd8, 0xff]);
  const invalid = [
    bundle([product('SKU-REPETIDO'), product('SKU-REPETIDO')]),
    bundle([product('SKU-NOMBRE', { name: 'x'.repeat(161) })]),
    bundle([product('SKU-CATEGORIA', { category: 'No declarada' })]),
    bundle(undefined, { categories: Array.from({ length: 31 }, (_, i) => ({ name: `Categoría ${i}` })) }),
    bundle(Array.from({ length: 201 }, (_, i) => product(`SKU-${i}`))),
  ];
  for (const value of invalid) assert.equal((await send(f.admin, value)).status, 400);
  const size = await send(f.admin, bundle([product('SKU-GRANDE', { photos: [{ ...photo(), data: largePhoto.toString('base64') }] })]));
  assert.equal(size.status, 413, JSON.stringify(size.body));
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM inventory').get().count, 0);
  assert.deepEqual(readdirSync(f.uploadsDir), []);
});

test('Colisión con SKU de otro nombre o categoría bloquea todo el lote y conserva los datos', async t => {
  const f = await fixture(t);
  assert.equal((await send(f.admin, bundle())).status, 201);
  const before = f.db.prepare('SELECT * FROM inventory').all(); const files = readdirSync(f.uploadsDir);
  const mixed = bundle([product('GL-NUEVO-001'), product('GL-IMPORT-001', { name: 'Nombre incompatible' })]);
  mixed.categories.push({ name: 'No debe crearse' });
  const conflict = await send(f.admin, mixed);
  assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
  assert.deepEqual(f.db.prepare('SELECT * FROM inventory').all(), before);
  assert.equal(f.db.prepare('SELECT id FROM categories WHERE name=?').get('No debe crearse'), undefined);
  assert.deepEqual(readdirSync(f.uploadsDir), files);
  const categoryConflict = bundle([product('GL-IMPORT-001', { category: 'Otra categoría' })]);
  categoryConflict.categories.push({ name: 'Otra categoría' });
  assert.equal((await send(f.admin, categoryConflict)).status, 409);
  assert.equal(f.db.prepare('SELECT id FROM categories WHERE name=?').get('Otra categoría'), undefined);
});

test('Error después de escribir fotos revierte registros y limpia sólo archivos de este lote', async t => {
  const f = await fixture(t);
  writeFileSync(join(f.uploadsDir, 'archivo-previo.txt'), 'Conservar');
  f.db.exec("CREATE TRIGGER fallo_importacion BEFORE INSERT ON catalog_photos WHEN NEW.caption='fallar.jpg' BEGIN SELECT RAISE(ABORT,'Fallo de prueba'); END");
  const response = await send(f.admin, bundle([product('GL-OK'), product('GL-FALLO', { photos: [photo('fallar.jpg')] })]));
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM inventory').get().count, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM catalog_photos').get().count, 0);
  assert.equal(f.db.prepare('SELECT id FROM categories WHERE name=?').get('Importación de prueba'), undefined);
  assert.deepEqual(readdirSync(f.uploadsDir), ['archivo-previo.txt']);
  assert.equal(readFileSync(join(f.uploadsDir, 'archivo-previo.txt'), 'utf8'), 'Conservar');
});

test('Fotos repetidas del mismo producto se guardan una sola vez', async t => {
  const f = await fixture(t);
  const response = await send(f.admin, bundle([product('GL-DOS-FOTOS', { photos: [photo('uno.jpg'), photo('dos.jpg')] })]));
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.equal(response.body.imported, 1); assert.equal(response.body.photosImported, 1);
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM catalog_photos').get().count, 1);
  assert.equal(readdirSync(f.uploadsDir).length, 1);
});
