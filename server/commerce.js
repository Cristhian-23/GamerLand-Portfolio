import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import { customerFromRow, saveCustomer, inventoryFromRow, serviceFromRow } from './database.js';
import { categoryFromRow } from './commerce-database.js';
import { HttpError, parse, paramId, text, money, cost, id, phone, document, customerSchema, paymentChannel } from './validation.js';
import { token, bogotaDate, getOrder, paymentMethodLabel } from './domain.js';
import { reservedStock, availableForManual } from './stock.js';
import { imageFiles } from './uploads.js';
import { sendShopInvoice } from './invoice.js';

const reservedStatuses = ['CONFIRMADO', 'EN PREPARACION', 'LISTO'];
const shopStatuses = ['SOLICITADO', ...reservedStatuses, 'ENVIADO', 'ENTREGADO', 'CANCELADO'];
const channelSchema = z.object({ paymentChannel });
const categorySchema = z.object({ name: text(80, 1), description: text(1500).default(''), leadDays: z.number().int().min(0).max(90).default(0),
  warrantyDays: z.number().int().min(0).max(3650).default(0), madeToOrder: z.boolean().default(false), active: z.boolean().default(true) });
const shippingSchema = z.object({ firstName: text(80).default(''), lastName: text(80).default(''), phone: z.union([z.literal(''), phone]).default(''),
  document: z.union([z.literal(''), document]).default(''), address: text(250).default(''), city: text(120).default(''), department: text(120).default('') });
const quantity = z.number().int().min(1).max(99);
const shopBookingSchema = z.object({ customer: customerSchema, items: z.array(z.object({ inventoryId: id, quantity })).max(20).default([]),
  requestedItems: z.array(z.object({ name: text(160, 1), description: text(2000).default(''), quantity })).max(20).default([]),
  fulfillment: z.enum(['PICKUP', 'LOCAL_DELIVERY', 'SHIPPING']), shipping: shippingSchema.default({}), customerNotes: text(2000).default(''), consent: z.literal(true),
  shippingCostAccepted: z.boolean().optional(), paymentChannel: paymentChannel.default('KEY'), deliveryNeighborhood: text(120).default(''),
}).superRefine((v, ctx) => {
  if (v.items.length + v.requestedItems.length < 1 || v.items.length + v.requestedItems.length > 20) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['items'], message: 'Solicita entre 1 y 20 artículos en total' });
  if (v.fulfillment === 'SHIPPING') {
    if (!v.shippingCostAccepted) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['shippingCostAccepted'], message: 'Acepta que el costo del envío externo está a tu cargo y no está incluido en este total' });
    for (const field of ['firstName', 'lastName', 'phone', 'document', 'address', 'city', 'department']) if (!v.shipping[field]) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['shipping', field], message: 'Dato obligatorio para el envío' });
  }
  if (v.fulfillment === 'LOCAL_DELIVERY' && !v.shipping.address && !v.customer.address) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['shipping', 'address'], message: 'Indica la dirección de entrega dentro de Villa Ejemplo urbana' });
  if (v.fulfillment === 'LOCAL_DELIVERY' && !v.deliveryNeighborhood) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['deliveryNeighborhood'], message: 'Indica el barrio del domicilio dentro de Villa Ejemplo urbana' });
});
const bounded = n => { if (!Number.isFinite(n) || n < 0 || n > 100_000_000_000) throw new HttpError(400, 'El valor es demasiado grande'); return n; };

export function catalogPhotos(db, kind, ownerId, admin = false) {
  return db.prepare('SELECT id,caption,created_at FROM catalog_photos WHERE owner_type=? AND owner_id=? ORDER BY id').all(kind, ownerId)
    .map(p => ({ id: p.id, url: `/api/${admin ? 'admin' : 'public'}/catalog-photos/${p.id}`, caption: p.caption, createdAt: p.created_at }));
}
export function inventoryFor(db, row, admin = true) {
  if (!row) return null;
  const item = inventoryFromRow(row);
  const category = categoryFromRow(db.prepare('SELECT * FROM categories WHERE id=?').get(item.categoryId));
  const reserved = reservedStock(db, item.id);
  return { ...item, category: category?.name || item.category, categoryId: category?.id || null,
    madeToOrder: category?.madeToOrder || false, leadDays: category?.leadDays || 0, warrantyDays: category?.warrantyDays || 0,
    hasAvailability: item.stockManaged ? item.stock - reserved > 0 : item.hasAvailability,
    reservedStock: reserved, availableStock: Math.max(0, item.stock - reserved), photos: catalogPhotos(db, 'product', item.id, admin) };
}
export function serviceFor(db, row, admin = true) {
  if (!row) return null;
  const service = serviceFromRow(row);
  const category = db.prepare('SELECT id,name,active FROM categories WHERE id=?').get(service.categoryId);
  return { ...service, category: category?.name || service.category, categoryId: category?.id ?? null,
    categoryActive: category ? !!category.active : null, photos: catalogPhotos(db, 'service', row.id, admin) };
}
export function getShopOrder(db, orderId) {
  const r = db.prepare('SELECT * FROM shop_orders WHERE id=?').get(orderId);
  if (!r) throw new HttpError(404, 'No se encontró el pedido');
  const items = db.prepare('SELECT * FROM shop_order_items WHERE order_id=? ORDER BY id').all(r.id).map(i => {
    const inv = db.prepare('SELECT stock,stock_managed,manual_available FROM inventory WHERE id=?').get(i.inventory_id);
    const available = r.inventory_committed ? i.quantity : inv.stock_managed === 0 ? availableForManual(db, i.inventory_id) : r.confirmed_at ? Math.max(0, inv.stock - reservedStock(db, i.inventory_id, r)) : availableForManual(db, i.inventory_id);
    return { id: i.id, inventoryId: i.inventory_id, name: i.name, quantity: i.quantity, unitCost: i.unit_cost, unitPrice: i.unit_price,
      categoryId: i.category_id, leadDays: i.lead_days, warrantyDays: i.warranty_days, madeToOrder: !!i.made_to_order, requested: !!i.requested, description: i.description,
      shortage: Math.max(0, i.quantity - available), photos: catalogPhotos(db, 'product', i.inventory_id),
      warrantyUntil: r.delivered_at && i.warranty_days ? new Date(new Date(r.delivered_at).getTime() + i.warranty_days * 86400000).toISOString() : null };
  });
  const payments = db.prepare('SELECT id,amount,method,at FROM shop_payments WHERE order_id=? ORDER BY at,id').all(r.id)
    .map(p => ({ ...p, method: paymentMethodLabel(p.method) }));
  const baseTotal = items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0) + r.delivery_fee;
  const paymentFee = r.payment_channel === 'LINK' ? Math.round(baseTotal * r.payment_surcharge_percent / 100) : 0;
  const paid = payments.reduce((sum, p) => sum + p.amount, 0);
  const quotePending = !r.price_confirmed;
  return { id: r.id, number: r.number, orderType: 'shop', customer: customerFromRow(db.prepare('SELECT * FROM customers WHERE id=?').get(r.customer_id)),
    status: r.status, fulfillment: r.fulfillment, shipping: JSON.parse(r.shipping), deliveryAddress: r.fulfillment === 'LOCAL_DELIVERY' ? JSON.parse(r.shipping).address || '' : '', deliveryNeighborhood: r.delivery_neighborhood || '', customerNotes: r.customer_notes, publicNotes: r.public_notes, internalNotes: r.internal_notes,
    estimatedDays: r.estimated_days, deliveryFee: r.delivery_fee, paymentChannel: r.payment_channel, paymentSurchargePercent: r.payment_surcharge_percent,
    priceVisible: !quotePending, priceConfirmed: !quotePending && r.status !== 'SOLICITADO', quotePending,
    baseTotal: quotePending ? null : baseTotal, paymentFee: quotePending ? null : paymentFee, total: quotePending ? null : baseTotal + paymentFee, paid, balance: quotePending ? null : baseTotal + paymentFee - paid,
    cost: items.reduce((sum, i) => sum + i.unitCost * i.quantity, 0), trackingToken: r.tracking_token, items, payments,
    history: db.prepare('SELECT status,note,at FROM shop_history WHERE order_id=? ORDER BY id').all(r.id),
    warranties: db.prepare('SELECT id,item_id AS itemId,status,description,resolution,created_at AS createdAt FROM shop_warranties WHERE order_id=? ORDER BY id DESC').all(r.id),
    createdAt: r.created_at, updatedAt: r.updated_at, confirmedAt: r.confirmed_at, shippedAt: r.shipped_at, deliveredAt: r.delivered_at,
    inventoryCommitted: !!r.inventory_committed, refundDue: r.status === 'CANCELADO' ? paid : 0,
    invoiceUrl: r.status === 'ENTREGADO' ? `/api/public/shop-invoice/${r.tracking_token}` : null };
}
export function publicShopOrder(order) {
  const { id, internalNotes, cost, customer, shipping, inventoryCommitted, ...safe } = order;
  return { ...safe, customer: { firstName: customer.firstName, lastName: customer.lastName }, shipping: { city: shipping.city || '', department: shipping.department || '' },
    items: order.items.map(({ unitCost, id, shortage, ...i }) => ({ ...i, hasAvailability: shortage === 0, hasShortage: shortage > 0, unitPrice: order.quotePending && i.unitPrice === 0 ? null : i.unitPrice })),
    warranties: order.warranties.map(({ id, itemId, ...w }) => ({ ...w, itemName: order.items.find(i => i.id === itemId)?.name })) };
}
function shopHistory(db, orderId, status, note, at) { db.prepare('INSERT INTO shop_history(order_id,status,note,at) VALUES(?,?,?,?)').run(orderId, status, note, at); }
function changeShopChannel(db, order, channel, now) {
  if (order.paymentChannel === channel) return;
  if (!reservedStatuses.includes(order.status)) throw new HttpError(409, 'Espera a que la tienda confirme el pedido para seleccionar el medio de pago');
  if (order.paid > 0) throw new HttpError(409, 'El medio de pago no se puede cambiar después de registrar abonos');
  db.prepare('UPDATE shop_orders SET payment_channel=?,updated_at=? WHERE id=?').run(channel, now, order.id);
}
export function resolveCategory(db, categoryId, name) {
  if (categoryId) {
    const category = db.prepare('SELECT * FROM categories WHERE id=?').get(categoryId);
    if (!category) throw new HttpError(400, 'Selecciona una categoría existente');
    return category;
  }
  db.prepare('INSERT OR IGNORE INTO categories(name) VALUES(?)').run(name || 'Mercancía');
  return db.prepare('SELECT * FROM categories WHERE name=?').get(name || 'Mercancía');
}
export function resolveServiceCategory(db, categoryId, name, currentCategoryId = null) {
  const category = resolveCategory(db, categoryId, name);
  if (!category.active && category.id !== currentCategoryId) throw new HttpError(409, 'Selecciona una categoría activa para asignarla al servicio');
  return category;
}

export function registerCommerce(app, { db, settings, isoNow, uploadsDir, identityLimiter, originGuard }) {
  app.get('/api/public/catalog', (_req, res) => {
    const categories = db.prepare('SELECT * FROM categories WHERE active=1 ORDER BY name,id').all().map(categoryFromRow);
    const products = db.prepare('SELECT i.* FROM inventory i JOIN categories c ON c.id=i.category_id WHERE i.visible=1 AND c.active=1 ORDER BY i.name,i.id').all()
      .map(i => { const { cost, markup, minStock, stock, reservedStock, availableStock, stockManaged, ...safe } = inventoryFor(db, i, false);
        return { ...safe, pricePending: i.price === 0, price: i.price === 0 ? null : i.price }; });
    const services = db.prepare('SELECT * FROM services WHERE active=1 ORDER BY category,id').all().map(s => { const { laborCost, ...safe } = serviceFor(db, s, false); return safe; });
    res.json({ categories, products, services });
  });
  app.post('/api/public/catalog/availability', identityLimiter, originGuard, (req, res) => {
    const input = parse(z.object({ items: z.array(z.object({ inventoryId: id, quantity })).min(1).max(20) }), req.body);
    const seen = new Set();
    const items = input.items.map(item => {
      if (seen.has(item.inventoryId)) throw new HttpError(400, 'Indica cada producto una sola vez');
      seen.add(item.inventoryId);
      if (!db.prepare('SELECT i.id FROM inventory i JOIN categories c ON c.id=i.category_id WHERE i.id=? AND i.visible=1 AND c.active=1').get(item.inventoryId)) throw new HttpError(400, 'Un producto ya no está disponible en el catálogo');
      return { inventoryId: item.inventoryId, requiresSourcing: item.quantity > availableForManual(db, item.inventoryId) };
    });
    res.json({ items });
  });
  app.post('/api/admin/inventory/availability-simple', (req, res) => {
    parse(z.object({}).strict(), req.body ?? {});
    const result = db.transaction(() => {
      const total = db.prepare('SELECT COUNT(*) AS n FROM inventory').get().n;
      const changed = db.prepare('UPDATE inventory SET stock_managed=0,manual_available=1 WHERE stock_managed<>0 OR manual_available<>1').run();
      return { updated: changed.changes, total };
    }).immediate();
    res.json(result);
  });
  app.post('/api/admin/inventory/publish', (req, res) => {
    const input = parse(z.object({ skus: z.array(text(60, 1)).min(1).max(200) }).refine(v => new Set(v.skus).size === v.skus.length, 'Indica cada SKU una sola vez'), req.body);
    const result = db.transaction(() => {
      const products = input.skus.map(sku => {
        const row = db.prepare('SELECT i.*,c.active AS category_active FROM inventory i JOIN categories c ON c.id=i.category_id WHERE i.sku=?').get(sku);
        if (!row) throw new HttpError(404, `No se encontró el producto ${sku}`);
        if (!row.category_active) throw new HttpError(409, `La categoría de ${sku} está inactiva. No se publicó ningún producto.`);
        if (!db.prepare("SELECT id FROM catalog_photos WHERE owner_type='product' AND owner_id=?").get(row.id)) throw new HttpError(409, `${sku} no tiene fotos. No se publicó ningún producto.`);
        return row;
      });
      let published = 0; let skipped = 0;
      for (const item of products) {
        if (item.visible) skipped++;
        else {
          const historical = db.prepare(`SELECT EXISTS(SELECT 1 FROM inventory_purchases WHERE inventory_id=?)
            OR EXISTS(SELECT 1 FROM sale_items WHERE inventory_id=?) OR EXISTS(SELECT 1 FROM order_parts WHERE inventory_id=?)
            OR EXISTS(SELECT 1 FROM shop_order_items WHERE inventory_id=?) AS linked`).get(item.id, item.id, item.id, item.id).linked;
          // Imported, untouched zero-stock drafts can use availability without counting units.
          // Publishing must not switch a legacy stock ledger or reset an availability edit.
          if (item.stock === 0 && !historical) db.prepare('UPDATE inventory SET visible=1,stock_managed=0 WHERE id=?').run(item.id);
          else db.prepare('UPDATE inventory SET visible=1 WHERE id=?').run(item.id);
          published++;
        }
      }
      return { published, skipped };
    }).immediate();
    res.json(result);
  });
  app.get('/api/admin/categories', (_req, res) => res.json({ categories: db.prepare('SELECT * FROM categories ORDER BY name,id').all().map(categoryFromRow) }));
  app.post('/api/admin/categories', (req, res) => {
    const c = parse(categorySchema, req.body);
    const added = db.prepare('INSERT INTO categories(name,description,lead_days,warranty_days,made_to_order,active) VALUES(?,?,?,?,?,?)').run(c.name, c.description, c.leadDays, c.warrantyDays, +c.madeToOrder, +c.active);
    res.status(201).json({ category: categoryFromRow(db.prepare('SELECT * FROM categories WHERE id=?').get(added.lastInsertRowid)) });
  });
  app.patch('/api/admin/categories/:id', (req, res) => {
    const categoryId = paramId(req.params.id); const old = categoryFromRow(db.prepare('SELECT * FROM categories WHERE id=?').get(categoryId));
    if (!old) throw new HttpError(404, 'No se encontró la categoría');
    const c = parse(categorySchema, { ...old, ...req.body });
    db.transaction(() => {
      db.prepare('UPDATE categories SET name=?,description=?,lead_days=?,warranty_days=?,made_to_order=?,active=? WHERE id=?').run(c.name, c.description, c.leadDays, c.warrantyDays, +c.madeToOrder, +c.active, categoryId);
      db.prepare('UPDATE inventory SET category=? WHERE category_id=?').run(c.name, categoryId);
      db.prepare('UPDATE services SET category=? WHERE category_id=?').run(c.name, categoryId);
    })();
    res.json({ category: categoryFromRow(db.prepare('SELECT * FROM categories WHERE id=?').get(categoryId)) });
  });
  app.post('/api/admin/inventory/:id/stock', (req, res) => {
    const inventoryId = paramId(req.params.id);
    const input = parse(z.object({ quantity: z.number().int().min(1).max(1000000), unitCost: cost, salePrice: money.optional(), note: text(1000).default('') }), req.body);
    const purchase = db.transaction(() => {
      const old = db.prepare('SELECT * FROM inventory WHERE id=?').get(inventoryId);
      if (!old) throw new HttpError(404, 'No se encontró el producto');
      if (old.stock_managed === 0) throw new HttpError(409, 'Este producto usa disponibilidad manual. Activa el control por unidades antes de registrar una compra con stock.');
      const stock = old.stock + input.quantity;
      if (stock > 1000000) throw new HttpError(400, 'Las existencias superarían el máximo permitido');
      const amount = bounded(input.quantity * input.unitCost);
      const average = bounded((old.stock * old.cost + amount) / stock);
      db.prepare('UPDATE inventory SET stock=?,cost=?,price=? WHERE id=?').run(stock, average, input.salePrice ?? old.price, inventoryId);
      const added = db.prepare('INSERT INTO inventory_purchases(inventory_id,quantity,unit_cost,amount,note,at) VALUES(?,?,?,?,?,?)').run(inventoryId, input.quantity, input.unitCost, amount, input.note, isoNow());
      return { id: Number(added.lastInsertRowid), inventoryId, quantity: input.quantity, unitCost: input.unitCost, amount, note: input.note, at: isoNow() };
    }).immediate();
    res.status(201).json({ item: inventoryFor(db, db.prepare('SELECT * FROM inventory WHERE id=?').get(inventoryId)), purchase });
  });
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 8, fields: 1, fieldSize: 3000, parts: 9 } });
  for (const [resource, kind, table] of [['inventory', 'product', 'inventory'], ['services', 'service', 'services']]) {
    app.post(`/api/admin/${resource}/:id/photos`, (req, _res, next) => {
      if (!db.prepare(`SELECT id FROM ${table} WHERE id=?`).get(paramId(req.params.id))) throw new HttpError(404, 'No se encontró el registro');
      next();
    }, upload.array('photos', 8), (req, res) => {
      const ownerId = paramId(req.params.id); const caption = parse(text(2000), req.body.caption || ''); const files = imageFiles(req.files); const saved = [];
      try {
        db.transaction(() => {
          for (const file of files) {
            const target = path.join(uploadsDir, file.filename); fs.writeFileSync(target, file.buffer, { flag: 'wx' }); saved.push(target);
            db.prepare('INSERT INTO catalog_photos(owner_type,owner_id,filename,mime_type,caption,created_at) VALUES(?,?,?,?,?,?)').run(kind, ownerId, file.filename, file.mime, caption, isoNow());
          }
        }).immediate();
      } catch (error) { for (const file of saved) fs.rmSync(file, { force: true }); throw error; }
      const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(ownerId);
      res.status(201).json(kind === 'product' ? { item: inventoryFor(db, row) } : { service: serviceFor(db, row) });
    });
  }
  app.delete('/api/admin/catalog-photos/:id', (req, res) => {
    const photoId = paramId(req.params.id); const row = db.prepare('SELECT * FROM catalog_photos WHERE id=?').get(photoId);
    if (!row) throw new HttpError(404, 'No se encontró la foto');
    db.prepare('DELETE FROM catalog_photos WHERE id=?').run(photoId);
    fs.rmSync(path.join(uploadsDir, path.basename(row.filename)), { force: true });
    res.json({ deleted: true });
  });
  for (const scope of ['public', 'admin']) app.get(`/api/${scope}/catalog-photos/:id`, (req, res) => {
    const row = db.prepare('SELECT * FROM catalog_photos WHERE id=?').get(paramId(req.params.id));
    if (!row) throw new HttpError(404, 'No se encontró la foto');
    if (scope === 'public') {
      const visible = row.owner_type === 'service' ? db.prepare('SELECT id FROM services WHERE id=? AND active=1').get(row.owner_id)
        : db.prepare('SELECT i.id FROM inventory i JOIN categories c ON c.id=i.category_id WHERE i.id=? AND i.visible=1 AND c.active=1').get(row.owner_id);
      if (!visible) throw new HttpError(404, 'No se encontró la foto');
    }
    const target = path.join(uploadsDir, path.basename(row.filename));
    if (!fs.existsSync(target)) throw new HttpError(404, 'El archivo no está disponible');
    res.type(row.mime_type).set('Content-Disposition', `inline; filename="catalogo-${row.id}${path.extname(row.filename)}"`).sendFile(target);
  });

  app.post('/api/public/shop-orders', identityLimiter, originGuard, (req, res) => {
    const input = parse(shopBookingSchema, req.body);
    const order = db.transaction(() => {
      const customer = saveCustomer(db, input.customer, isoNow());
      const seen = new Set();
      const items = input.items.map(i => {
        if (seen.has(i.inventoryId)) throw new HttpError(400, 'Agrupa la cantidad de cada producto en una sola línea'); seen.add(i.inventoryId);
        const inv = db.prepare('SELECT i.* FROM inventory i JOIN categories c ON c.id=i.category_id WHERE i.id=? AND i.visible=1 AND c.active=1').get(i.inventoryId);
        if (!inv) throw new HttpError(400, 'Un producto ya no está disponible en el catálogo');
        return { ...inventoryFor(db, inv, false), quantity: i.quantity };
      });
      const s = settings(); const deliveryFee = input.fulfillment === 'LOCAL_DELIVERY' ? s.deliveryFee : 0;
      const baseTotal = bounded(items.reduce((sum, i) => sum + i.price * i.quantity, 0) + deliveryFee);
      bounded(baseTotal + (input.paymentChannel === 'LINK' ? Math.round(baseTotal * s.paymentSurchargePercent / 100) : 0));
      const next = Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='shop_orders'").get()?.seq || 0) + 1;
      const number = `GM-${bogotaDate(isoNow()).slice(0, 4)}-${String(next).padStart(5, '0')}`; const trackingToken = token();
      const shipping = Object.fromEntries(['firstName', 'lastName', 'phone', 'document', 'address', 'city', 'department'].map(key => [key, input.shipping[key] || input.customer[key] || '']));
      const unknownLead = items.some(i => i.leadDays === 0);
      const estimate = unknownLead || input.requestedItems.length ? 0 : Math.max(input.fulfillment === 'SHIPPING' ? 1 : 0, ...items.map(i => i.leadDays));
      const priceConfirmed = input.requestedItems.length === 0 && items.every(i => i.price > 0);
      const added = db.prepare(`INSERT INTO shop_orders(number,customer_id,fulfillment,shipping,delivery_neighborhood,customer_notes,estimated_days,delivery_fee,payment_channel,payment_surcharge_percent,tracking_token,created_at,updated_at,price_confirmed)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(number, customer.id, input.fulfillment, JSON.stringify(shipping), input.fulfillment === 'LOCAL_DELIVERY' ? input.deliveryNeighborhood : '', input.customerNotes, estimate, deliveryFee, input.paymentChannel, s.paymentSurchargePercent, trackingToken, isoNow(), isoNow(), +priceConfirmed);
      const orderId = Number(added.lastInsertRowid);
      for (const i of items) db.prepare('INSERT INTO shop_order_items(order_id,inventory_id,name,quantity,unit_price,unit_cost,category_id,lead_days,warranty_days,made_to_order) VALUES(?,?,?,?,?,?,?,?,?,?)').run(orderId, i.id, i.name, i.quantity, i.price, i.cost, i.categoryId, i.leadDays, i.warrantyDays, +i.madeToOrder);
      if (input.requestedItems.length) {
        db.prepare("INSERT OR IGNORE INTO categories(name,description,lead_days,warranty_days,made_to_order,active) VALUES('Solicitudes por encargo','Artículos solicitados fuera del catálogo; disponibilidad y precio por confirmar.',0,0,1,1)").run();
        const category = db.prepare("SELECT id FROM categories WHERE name='Solicitudes por encargo'").get();
        for (const [index, item] of input.requestedItems.entries()) {
          // A private inventory entry supports real purchase/stock accounting if the store sources it.
          // No availability or price is invented, and the customer cannot publish this entry.
          const sku = `GL-SOL-${orderId}-${index + 1}-${token().slice(0, 8)}`;
          const saved = db.prepare('INSERT INTO inventory(sku,name,category,category_id,description,visible,cost,markup,price,stock,min_stock,stock_managed,manual_available) VALUES(?,?,?,?,?,0,0,0,0,0,0,0,0)')
            .run(sku, item.name, 'Solicitudes por encargo', category.id, item.description);
          db.prepare('INSERT INTO shop_order_items(order_id,inventory_id,name,quantity,unit_price,unit_cost,category_id,lead_days,warranty_days,made_to_order,requested,description) VALUES(?,?,?,?,0,0,?,0,0,1,1,?)')
            .run(orderId, Number(saved.lastInsertRowid), item.name, item.quantity, category.id, item.description);
        }
      }
      const note = input.requestedItems.length ? 'Solicitud por encargo recibida: incluye artículos fuera del catálogo. La tienda debe confirmar disponibilidad, precio y plazo antes del pago. El envío externo se paga por separado.'
        : priceConfirmed ? 'Pedido recibido. La tienda debe confirmar la disponibilidad antes del pago. El envío externo se paga por separado.'
          : 'Pedido recibido con precio por confirmar. La tienda debe cotizar y confirmar la disponibilidad antes del pago. El envío externo se paga por separado.';
      shopHistory(db, orderId, 'SOLICITADO', note, isoNow());
      return getShopOrder(db, orderId);
    }).immediate();
    res.status(201).json({ order: publicShopOrder(order), trackingToken: order.trackingToken });
  });
  app.post('/api/public/shop-track', identityLimiter, (req, res) => {
    const input = parse(z.object({ token: text(64, 30).optional(), number: text(50, 3).optional(), identity: text(30, 3).optional() }).refine(v => v.token || (v.number && v.identity), 'Indica pedido y documento o teléfono'), req.body);
    let row;
    if (input.token) row = db.prepare('SELECT id FROM shop_orders WHERE tracking_token=?').get(input.token);
    else {
      const digits = input.identity.replace(/[^\d]/g, ''); const normalized = digits.length === 10 ? `57${digits}` : digits;
      row = db.prepare('SELECT o.id FROM shop_orders o JOIN customers c ON c.id=o.customer_id WHERE o.number=? AND (c.document=? OR c.phone=?)').get(input.number.toUpperCase(), input.identity.replace(/[.-]/g, '').toUpperCase(), normalized);
    }
    if (!row) throw new HttpError(404, 'No encontramos un pedido con esos datos');
    res.json({ order: publicShopOrder(getShopOrder(db, row.id)) });
  });
  app.post('/api/public/shop-orders/:token/payment-channel', identityLimiter, (req, res) => {
    const value = parse(text(64, 30), req.params.token); const input = parse(channelSchema, req.body);
    const order = db.transaction(() => {
      const row = db.prepare('SELECT id FROM shop_orders WHERE tracking_token=?').get(value);
      if (!row) throw new HttpError(404, 'No se encontró el pedido');
      const existing = getShopOrder(db, row.id); changeShopChannel(db, existing, input.paymentChannel, isoNow()); return getShopOrder(db, row.id);
    }).immediate();
    res.json({ order: publicShopOrder(order) });
  });
  app.get('/api/admin/shop-orders', (req, res) => {
    const search = req.query.search ? parse(text(200), req.query.search) : '';
    const status = req.query.status ? parse(z.enum(shopStatuses), req.query.status) : '';
    const clauses = []; const values = [];
    if (search) {
      const term = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
      clauses.push("(o.number LIKE ? ESCAPE '\\' OR c.document LIKE ? ESCAPE '\\' OR (c.first_name || ' ' || c.last_name) LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\')");
      values.push(term, term, term, term);
    }
    if (status) { clauses.push('o.status=?'); values.push(status); }
    const rows = db.prepare(`SELECT o.id FROM shop_orders o JOIN customers c ON c.id=o.customer_id
      ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY o.id DESC LIMIT 1000`).all(...values);
    res.json({ orders: rows.map(r => getShopOrder(db, r.id)) });
  });
  app.get('/api/admin/shop-orders/:id', (req, res) => res.json({ order: getShopOrder(db, paramId(req.params.id)) }));
  app.patch('/api/admin/shop-orders/:id', (req, res) => {
    const orderId = paramId(req.params.id);
    const input = parse(z.object({ status: z.enum(shopStatuses).optional(), publicNotes: text(5000).optional(), internalNotes: text(10000).optional(),
      estimatedDays: z.number().int().min(0).max(90).optional(), paymentChannel: paymentChannel.optional(),
      priceConfirmed: z.boolean().optional(), priceChangeReason: text(2000).optional(),
      items: z.array(z.object({ id, leadDays: z.number().int().min(0).max(90).optional(),
        unitPrice: money.optional(),
        warrantyDays: z.number().int().min(0).max(3650).optional() })).min(1).max(20).optional() }), req.body);
    const order = db.transaction(() => {
      let current = getShopOrder(db, orderId); const originalStatus = current.status; const next = input.status || current.status;
      const originallyPending = current.quotePending;
      let pricesChanged = false;
      const graph = { SOLICITADO: ['CONFIRMADO', 'CANCELADO'], CONFIRMADO: ['EN PREPARACION', 'LISTO', 'ENVIADO', 'ENTREGADO', 'CANCELADO'],
        'EN PREPARACION': ['LISTO', 'ENVIADO', 'ENTREGADO', 'CANCELADO'], LISTO: ['ENVIADO', 'ENTREGADO', 'CANCELADO'], ENVIADO: ['ENTREGADO'], ENTREGADO: [], CANCELADO: [] };
      if (next !== current.status && !graph[current.status].includes(next)) throw new HttpError(409, 'Ese cambio de estado no corresponde al avance del pedido');
      if (input.items) {
        const seen = new Set();
        for (const patch of input.items) {
          if (seen.has(patch.id)) throw new HttpError(400, 'Indica cada producto del pedido una sola vez');
          seen.add(patch.id);
          const item = current.items.find(i => i.id === patch.id);
          if (!item) throw new HttpError(400, 'Un producto no pertenece a este pedido');
          const leadDays = patch.leadDays ?? item.leadDays;
          const warrantyDays = patch.warrantyDays ?? item.warrantyDays;
          const unitPrice = patch.unitPrice ?? item.unitPrice;
          if (unitPrice === 0 && unitPrice !== item.unitPrice && !current.quotePending && input.priceConfirmed !== false) throw new HttpError(409, 'Marca el precio como pendiente si aún no conoces el valor del artículo');
          if ((current.inventoryCommitted || ['ENTREGADO', 'CANCELADO'].includes(current.status)) &&
            (leadDays !== item.leadDays || warrantyDays !== item.warrantyDays || unitPrice !== item.unitPrice)) {
            throw new HttpError(409, 'El precio, plazo y garantía quedan fijados cuando el pedido sale de la tienda');
          }
          pricesChanged ||= unitPrice !== item.unitPrice;
          db.prepare('UPDATE shop_order_items SET lead_days=?,warranty_days=?,unit_price=? WHERE id=? AND order_id=?').run(leadDays, warrantyDays, unitPrice, item.id, orderId);
        }
      }
      if (input.priceConfirmed !== undefined) {
        if (current.inventoryCommitted || ['ENTREGADO', 'CANCELADO'].includes(current.status)) throw new HttpError(409, 'La cotización del pedido ya está cerrada');
        if (!input.priceConfirmed && current.paid > 0) throw new HttpError(409, 'No puedes dejar pendiente un precio que ya tiene pagos registrados');
        if (input.priceConfirmed && db.prepare('SELECT id FROM shop_order_items WHERE order_id=? AND unit_price=0').get(orderId)) throw new HttpError(409, 'Cotiza todos los artículos antes de confirmar el total');
        db.prepare('UPDATE shop_orders SET price_confirmed=? WHERE id=?').run(+input.priceConfirmed, orderId);
      }
      if (next === 'CONFIRMADO' && current.status === 'SOLICITADO') db.prepare('UPDATE shop_orders SET confirmed_at=?,status=? WHERE id=?').run(isoNow(), next, orderId);
      current = getShopOrder(db, orderId);
      if (input.paymentChannel) { changeShopChannel(db, current, input.paymentChannel, isoNow()); current = getShopOrder(db, orderId); }
      const quotedBase = bounded(current.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0) + current.deliveryFee);
      const quotedTotal = bounded(quotedBase + (current.paymentChannel === 'LINK' ? Math.round(quotedBase * current.paymentSurchargePercent / 100) : 0));
      if (quotedTotal < current.paid) throw new HttpError(409, 'La cotización no puede quedar por debajo de los pagos registrados');
      if (['LISTO', 'ENVIADO', 'ENTREGADO'].includes(next) && current.quotePending) throw new HttpError(409, 'Confirma primero el precio de todos los artículos del pedido');
      if (['ENVIADO', 'ENTREGADO'].includes(next) && next !== originalStatus && current.paid < current.total) throw new HttpError(409, 'Registra el pago completo antes de enviar o entregar mercancía');
      if (next === 'LISTO' && originalStatus !== 'LISTO' && current.items.some(item => item.shortage > 0)) throw new HttpError(409, 'Repon las existencias pendientes antes de marcar el pedido listo');
      if (['ENVIADO', 'ENTREGADO'].includes(next) && !current.inventoryCommitted) {
        if (current.paid < current.total) throw new HttpError(409, 'Registra el pago completo antes de enviar o entregar mercancía');
        if (next === 'ENVIADO' && current.fulfillment === 'PICKUP') throw new HttpError(409, 'Un pedido de recogida se marca entregado al recogerlo');
        const priority = db.prepare('SELECT id,confirmed_at FROM shop_orders WHERE id=?').get(orderId);
        for (const item of current.items) {
          const inv = db.prepare('SELECT * FROM inventory WHERE id=?').get(item.inventoryId);
          if (inv.stock_managed === 0) {
            if (!inv.manual_available) throw new HttpError(409, `Confirma la disponibilidad de ${item.name} antes de enviar o entregar`);
          } else {
            const other = reservedStock(db, item.inventoryId, priority);
            const changed = db.prepare('UPDATE inventory SET stock=stock-? WHERE id=? AND stock>=?').run(item.quantity, item.inventoryId, item.quantity + other);
            if (!changed.changes) throw new HttpError(409, `Faltan existencias de ${item.name} o están reservadas para un pedido anterior`);
          }
          db.prepare('UPDATE shop_order_items SET unit_cost=?,stock_deducted=? WHERE id=?').run(inv.cost, inv.stock_managed === 0 ? 0 : 1, item.id);
        }
        db.prepare('UPDATE shop_orders SET inventory_committed=1,shipped_at=? WHERE id=?').run(isoNow(), orderId);
      }
      if (next === 'ENTREGADO' && current.status !== 'ENTREGADO') db.prepare('UPDATE shop_orders SET delivered_at=? WHERE id=?').run(isoNow(), orderId);
      db.prepare('UPDATE shop_orders SET status=?,public_notes=?,internal_notes=?,estimated_days=?,updated_at=? WHERE id=?').run(next, input.publicNotes ?? current.publicNotes, input.internalNotes ?? current.internalNotes, input.estimatedDays ?? current.estimatedDays, isoNow(), orderId);
      if (pricesChanged || originallyPending !== current.quotePending) {
        const pricingNote = current.quotePending ? 'La tienda actualizó la cotización. El valor total sigue por confirmar; no realices pagos todavía.'
          : `La tienda ${originallyPending ? 'confirmó' : 'actualizó'} la cotización del pedido: total $${quotedTotal.toLocaleString('es-CO')}. ${current.paymentChannel === 'LINK' ? 'Incluye el recargo del link de pago. ' : ''}${input.priceChangeReason || ''}`.trim();
        shopHistory(db, orderId, next, pricingNote, isoNow());
      }
      if (next !== originalStatus || (input.publicNotes !== undefined && input.publicNotes !== current.publicNotes)) shopHistory(db, orderId, next, input.publicNotes || `El pedido cambió a ${next.toLowerCase()}.`, isoNow());
      return getShopOrder(db, orderId);
    }).immediate();
    res.json({ order });
  });
  app.post('/api/admin/shop-orders/:id/payments', (req, res) => {
    const orderId = paramId(req.params.id); const input = parse(z.object({ amount: money.refine(v => v > 0, 'El abono debe ser positivo'), method: text(40, 1) }), req.body);
    const order = db.transaction(() => {
      const current = getShopOrder(db, orderId);
      if (![...reservedStatuses, 'ENVIADO', 'ENTREGADO'].includes(current.status)) throw new HttpError(409, 'La tienda debe confirmar el pedido antes de registrar pagos');
      if (current.quotePending) throw new HttpError(409, 'Confirma primero la cotización; este pedido aún no admite pagos');
      if (input.amount > current.balance) throw new HttpError(409, 'El pago supera el saldo del pedido');
      db.prepare('INSERT INTO shop_payments(order_id,amount,method,at) VALUES(?,?,?,?)').run(orderId, input.amount, input.method, isoNow());
      db.prepare('UPDATE shop_orders SET updated_at=? WHERE id=?').run(isoNow(), orderId); return getShopOrder(db, orderId);
    }).immediate();
    res.json({ order });
  });
  for (const scope of ['public', 'admin']) {
    const route = scope === 'public' ? '/api/public/shop-invoice/:token' : '/api/admin/shop-orders/:id/invoice';
    app.get(route, (req, res) => {
      const row = scope === 'public' ? db.prepare("SELECT id FROM shop_orders WHERE tracking_token=? AND status='ENTREGADO'").get(parse(text(64, 30), req.params.token)) : { id: paramId(req.params.id) };
      if (!row) throw new HttpError(404, 'El comprobante se genera al entregar la mercancía');
      const order = getShopOrder(db, row.id); if (order.status !== 'ENTREGADO' || order.quotePending) throw new HttpError(409, 'El comprobante se genera al entregar la mercancía con su precio confirmado');
      sendShopInvoice(res, order, settings());
    });
  }

  const publicReviewFromRow = r => ({ id: r.id, kind: r.order_kind, rating: r.rating, comment: r.comment,
    author: 'Cliente verificado', createdAt: r.created_at, updatedAt: r.updated_at });
  const reviewFromRow = (r, admin = false) => {
    const safe = { ...publicReviewFromRow(r), publicationConsent: !!r.publication_consent };
    if (!admin) return safe;
    const order = r.order_kind === 'work' ? getOrder(db, r.order_id) : getShopOrder(db, r.order_id);
    return { ...safe, orderId: order.id, orderNumber: order.number, customerName: `${order.customer.firstName} ${order.customer.lastName}` };
  };
  const reviewAccessSchema = z.object({ token: text(64, 30), kind: z.enum(['work', 'shop']) });
  const deliveredReviewOrder = input => {
    const table = input.kind === 'work' ? 'orders' : 'shop_orders';
    const row = db.prepare(`SELECT id FROM ${table} WHERE tracking_token=? AND status='ENTREGADO'`).get(input.token);
    if (!row) throw new HttpError(409, 'Sólo puedes reseñar un trabajo o pedido entregado mediante su enlace privado');
    return row;
  };
  const publicReviewFilter = `r.publication_consent=1 AND (
    (r.order_kind='work' AND EXISTS(SELECT 1 FROM orders o WHERE o.id=r.order_id AND o.status='ENTREGADO')) OR
    (r.order_kind='shop' AND EXISTS(SELECT 1 FROM shop_orders o WHERE o.id=r.order_id AND o.status='ENTREGADO'))
  )`;
  const queryInteger = (maximum, fallback) => z.string().regex(/^[1-9]\d*$/, 'Usa un número entero positivo')
    .transform(Number).pipe(z.number().int().min(1).max(maximum)).default(String(fallback));
  app.get('/api/admin/reviews', (_req, res) => res.json({ reviews: db.prepare('SELECT * FROM reviews ORDER BY updated_at DESC,id DESC').all().map(r => reviewFromRow(r, true)) }));
  app.get('/api/public/reviews', (req, res) => {
    const { page: requestedPage, pageSize } = parse(z.object({ page: queryInteger(1_000_000, 1), pageSize: queryInteger(24, 6) }), req.query);
    const totals = db.prepare(`SELECT COUNT(*) AS count, AVG(r.rating) AS average FROM reviews r WHERE ${publicReviewFilter}`).get();
    const totalPages = Math.ceil(totals.count / pageSize), page = Math.min(requestedPage, Math.max(1, totalPages));
    const reviews = db.prepare(`SELECT r.id,r.order_kind,r.rating,r.comment,r.created_at,r.updated_at FROM reviews r WHERE ${publicReviewFilter}
      ORDER BY r.updated_at DESC,r.id DESC LIMIT ? OFFSET ?`).all(pageSize, (page - 1) * pageSize).map(publicReviewFromRow);
    res.json({ reviews, summary: { count: totals.count, average: totals.average === null ? null : Math.round(totals.average * 10) / 10 },
      page, pageSize, totalPages });
  });
  app.get('/api/public/reviews/:token', identityLimiter, (req, res) => {
    const input = parse(reviewAccessSchema, { token: req.params.token, kind: req.query.kind });
    const row = deliveredReviewOrder(input);
    const review = db.prepare('SELECT * FROM reviews WHERE order_kind=? AND order_id=?').get(input.kind, row.id);
    res.json({ review: review ? reviewFromRow(review) : null });
  });
  app.post('/api/public/reviews', identityLimiter, (req, res) => {
    const input = parse(reviewAccessSchema.extend({ rating: z.number().int().min(1).max(5), comment: text(1500).default(''), publicationConsent: z.boolean().default(false) }), req.body);
    const row = deliveredReviewOrder(input), timestamp = isoNow();
    db.prepare(`INSERT INTO reviews(order_kind,order_id,rating,comment,publication_consent,created_at,updated_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(order_kind,order_id) DO UPDATE SET rating=excluded.rating,comment=excluded.comment,publication_consent=excluded.publication_consent,updated_at=excluded.updated_at`)
      .run(input.kind, row.id, input.rating, input.comment, +input.publicationConsent, timestamp, timestamp);
    res.json({ review: reviewFromRow(db.prepare('SELECT * FROM reviews WHERE order_kind=? AND order_id=?').get(input.kind, row.id)) });
  });

  const warrantyFromRow = w => {
    const order = getShopOrder(db, w.order_id), item = order.items.find(i => i.id === w.item_id);
    return { id: w.id,orderId: w.order_id,itemId: w.item_id,description: w.description,related: true,status: w.status,resolution: w.resolution,createdAt: w.created_at,updatedAt: w.updated_at,
      orderNumber: order.number,customerName: `${order.customer.firstName} ${order.customer.lastName}`,
      itemName: item?.name || null,warrantyUntil: item?.warrantyUntil || null };
  };
  app.get('/api/admin/shop-warranties', (_req, res) => res.json({ warranties: db.prepare('SELECT * FROM shop_warranties ORDER BY id DESC').all().map(warrantyFromRow) }));
  app.post('/api/admin/shop-warranties', (req, res) => {
    const input = parse(z.object({ orderId: id,itemId: id,description: text(3000, 1),related: z.literal(true) }), req.body);
    const order = getShopOrder(db, input.orderId); const item = order.items.find(i => i.id === input.itemId);
    if (!item) throw new HttpError(400, 'El producto no pertenece a este pedido');
    if (order.status !== 'ENTREGADO' || !item.warrantyUntil || new Date(item.warrantyUntil) < new Date(isoNow())) throw new HttpError(409, 'El producto no tiene una garantía vigente confirmada');
    if (db.prepare("SELECT id FROM shop_warranties WHERE item_id=? AND status IN ('ABIERTA','EN PROCESO')").get(item.id)) throw new HttpError(409, 'Este producto ya tiene una garantía abierta');
    const added = db.prepare('INSERT INTO shop_warranties(order_id,item_id,description,related,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(order.id,item.id,input.description,1,isoNow(),isoNow());
    res.status(201).json({ warranty: warrantyFromRow(db.prepare('SELECT * FROM shop_warranties WHERE id=?').get(added.lastInsertRowid)) });
  });
  app.patch('/api/admin/shop-warranties/:id', (req, res) => {
    const warrantyId = paramId(req.params.id); const old = db.prepare('SELECT * FROM shop_warranties WHERE id=?').get(warrantyId);
    if (!old) throw new HttpError(404, 'No se encontró la garantía');
    const input = parse(z.object({ status: z.enum(['ABIERTA','EN PROCESO','RESUELTA','RECHAZADA']),resolution: text(3000).optional() }),req.body);
    db.prepare('UPDATE shop_warranties SET status=?,resolution=?,updated_at=? WHERE id=?').run(input.status,input.resolution ?? old.resolution,isoNow(),warrantyId);
    res.json({ warranty: warrantyFromRow(db.prepare('SELECT * FROM shop_warranties WHERE id=?').get(warrantyId)) });
  });
}
