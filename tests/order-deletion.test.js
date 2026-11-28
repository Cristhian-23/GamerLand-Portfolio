import { publishIntakes } from './helpers/intake.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const password = 'Eliminacion-completa-prueba-2026!';
const customer = { firstName: 'Sara', lastName: 'Archivos', document: '44000226', phone: '3004400226', address: 'Villa Ejemplo urbana' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGZkAAAAASUVORK5CYII=', 'base64');
const tables = ['customers', 'services', 'inventory', 'orders', 'order_items', 'order_parts', 'evidence', 'history', 'payments',
  'warranties', 'shop_orders', 'shop_order_items', 'shop_payments', 'shop_history', 'shop_warranties', 'reviews',
  'owner_notifications', 'inventory_purchases', 'catalog_photos', 'sales', 'sale_items', 'expenses', 'sqlite_sequence'];
const expectStatus = (response, status = 200) => { assert.equal(response.status, status, JSON.stringify(response.body)); return response.body; };
const snapshot = f => Object.fromEntries(tables.map(table => [table, f.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
const uploadSnapshot = f => Object.fromEntries(readdirSync(join(f.dataDir, 'uploads')).sort().map(name => [name, readFileSync(join(f.dataDir, 'uploads', name)).toString('base64')]));
const stock = (f, id) => f.db.prepare('SELECT stock,cost FROM inventory WHERE id=?').get(id);

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-order-deletion-'));
  const runtime = createApp({ dataDir, adminPassword: password, now: () => new Date('2026-10-12T12:00:00Z') });
  t.after(() => {
    runtime.close();
    const target = resolve(dataDir), child = relative(resolve(tmpdir()), target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-order-deletion-'));
    rmSync(target, { recursive: true, force: true });
  });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  expectStatus(await admin.post('/api/auth/login').send({ password }));
  const category = expectStatus(await admin.post('/api/admin/categories').send({ name: 'Eliminación completa', leadDays: 2, warrantyDays: 30 }), 201).category;
  const service = expectStatus(await admin.post('/api/admin/services').send({ name: 'Trabajo para eliminación', categoryId: category.id, durationMinutes: 60, laborCost: 35000, warrantyDays: 30 }), 201).service;
  const f = { ...runtime, dataDir, admin, client, category, service };
  let sequence = 0;
  f.product = async (extra = {}) => expectStatus(await admin.post('/api/admin/inventory').send({ stockManaged: true, sku: `DELETE-ORDER-${++sequence}`, name: 'Repuesto conservado', categoryId: category.id, cost: 10000, markup: 50, price: 18000, stock: 8, visible: true, ...extra }), 201).item;
  f.work = async ({ count = 1, pending = false } = {}) => {
    const items = Array.from({ length: count }, (_, i) => ({ serviceId: service.id, device: `Consola ${i + 1}`, issue: 'Falla de prueba' }));
    const available = expectStatus(await client.get('/api/public/availability').query({ date: '2026-10-13', serviceIds: items.map(i => i.serviceId).join(',') }));
    assert.ok(available.slots.length);
    const created = expectStatus(await (pending ? client.post('/api/public/bookings') : admin.post('/api/admin/orders')).send({ customer, items, appointmentStart: available.slots[0].start, consent: true, priceConfirmed: true }), 201).order;
    return expectStatus(await admin.get('/api/admin/orders').query({ search: created.number })).orders[0];
  };
  f.shop = async (item, extra = {}) => {
    const created = expectStatus(await client.post('/api/public/shop-orders').send({ customer, items: [{ inventoryId: item.id, quantity: 1 }], fulfillment: 'PICKUP', consent: true, paymentChannel: 'KEY', ...extra }), 201).order;
    return expectStatus(await admin.get('/api/admin/shop-orders').query({ search: created.number })).orders[0];
  };
  f.parts = async (order, item, quantity = 1, itemIndex = 0) => expectStatus(await admin.patch(`/api/admin/orders/${order.id}`).send({ items: [{ id: order.items[itemIndex].id, partLines: [{ inventoryId: item.id, quantity }] }], priceChangeReason: 'Se añaden los repuestos necesarios para el trabajo' })).order;
  f.completeWork = async order => {
    let current = expectStatus(await admin.post(`/api/admin/orders/${order.id}/payments`).send({ amount: order.total, method: 'Efectivo' })).order;
    await publishIntakes(admin, order.id);
    for (const status of ['EN PROCESO', 'FINALIZADO', 'ENTREGADO']) current = expectStatus(await admin.patch(`/api/admin/orders/${order.id}`).send({ status })).order;
    return current;
  };
  f.completeShop = async (order, status = 'ENTREGADO') => {
    const approved = expectStatus(await admin.patch(`/api/admin/shop-orders/${order.id}`).send({ status: 'CONFIRMADO' })).order;
    expectStatus(await admin.post(`/api/admin/shop-orders/${order.id}/payments`).send({ amount: approved.total, method: 'Efectivo' }));
    return expectStatus(await admin.patch(`/api/admin/shop-orders/${order.id}`).send({ status })).order;
  };
  f.evidence = async order => expectStatus(await admin.post(`/api/admin/orders/${order.id}/evidence`).field('visible', 'true').attach('photos', png, 'evidencia.png'), 201).order.evidence[0];
  f.claimAndReview = async (order, kind) => {
    const route = kind === 'work' ? 'warranties' : 'shop-warranties';
    const warranty = expectStatus(await admin.post(`/api/admin/${route}`).send({ orderId: order.id, itemId: order.items[0].id, description: 'Falla relacionada', related: true }), 201).warranty;
    expectStatus(await client.post('/api/public/reviews').send({ token: order.trackingToken, kind, rating: 4, comment: 'Comentario privado de prueba.' }));
    return warranty;
  };
  return f;
}

test('Sólo el dueño del mismo origen elimina: IDs y restoreStock son estrictos; default no devuelve stock y repetir es 404', async t => {
  const f = await fixture(t), item = await f.product(), work = await f.work(), shop = await f.shop(item);
  const before = snapshot(f);
  for (const [resource, order] of [['orders', work], ['shop-orders', shop]]) {
    expectStatus(await f.client.delete(`/api/admin/${resource}/${order.id}`).send({ restoreStock: true }), 401);
    expectStatus(await f.admin.delete(`/api/admin/${resource}/${order.id}`).set('Origin', 'https://ajeno.example').send({ restoreStock: true }), 403);
    for (const value of ['true', 1, null]) expectStatus(await f.admin.delete(`/api/admin/${resource}/${order.id}`).send({ restoreStock: value }), 400);
    for (const id of ['abc', '0', '-1', '9007199254740992']) expectStatus(await f.admin.delete(`/api/admin/${resource}/${id}`), 400);
    expectStatus(await f.admin.delete(`/api/admin/${resource}/999999`), 404);
  }
  assert.deepEqual(snapshot(f), before, 'Las solicitudes rechazadas no borran ni cambian inventario o pagos');
  for (const [resource, order] of [['orders', work], ['shop-orders', shop]]) {
    assert.deepEqual(expectStatus(await f.admin.delete(`/api/admin/${resource}/${order.id}`)), { deleted: true, stockRestored: false });
    expectStatus(await f.admin.delete(`/api/admin/${resource}/${order.id}`).send({ restoreStock: true }), 404);
  }
  assert.equal(stock(f, item.id).stock, 8);
});

test('Eliminar un trabajo entregado borra todos sus hijos y archivos sin tocar el pedido del mismo ID ni otra orden', async t => {
  const f = await fixture(t), item = await f.product();
  let work = await f.work(); work = await f.completeWork(await f.parts(work, item));
  const shop = await f.completeShop(await f.shop(item));
  assert.equal(work.id, shop.id, 'Las tablas independientes pueden compartir un ID');
  const workWarranty = await f.claimAndReview(work, 'work'), shopWarranty = await f.claimAndReview(shop, 'shop');
  assert.equal(workWarranty.id, shopWarranty.id);
  const evidence = await f.evidence(work), otherWork = await f.work(), otherEvidence = await f.evidence(otherWork);
  const photo = expectStatus(await f.admin.post(`/api/admin/inventory/${item.id}/photos`).attach('photos', png, 'catalogo.png'), 201).item.photos[0];
  const shopBefore = expectStatus(await f.admin.get(`/api/admin/shop-orders/${shop.id}`)).order;
  const unrelatedNotifications = f.db.prepare("SELECT * FROM owner_notifications WHERE (entity_type='shop' AND entity_id=?) OR (entity_type='shopWarranty' AND entity_id=?) OR (entity_type='review' AND entity_id IN (SELECT id FROM reviews WHERE order_kind='shop' AND order_id=?)) OR (entity_type='work' AND entity_id=?) ORDER BY id").all(shop.id, shopWarranty.id, shop.id, otherWork.id);
  const catalogBefore = f.db.prepare('SELECT * FROM inventory WHERE id=?').get(item.id);
  assert.deepEqual(expectStatus(await f.admin.delete(`/api/admin/orders/${work.id}`)), { deleted: true, stockRestored: false });
  for (const table of ['orders', 'order_items', 'evidence', 'history', 'payments', 'warranties']) assert.equal(f.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${table === 'orders' ? 'id' : 'order_id'}=?`).get(work.id).n, 0, table);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM order_parts').get().n, 0);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM reviews WHERE order_kind='work' AND order_id=?").get(work.id).n, 0);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM owner_notifications WHERE (entity_type='work' AND entity_id=?) OR (entity_type='workWarranty' AND entity_id=?) OR (entity_type='review' AND entity_id IN (SELECT id FROM reviews WHERE order_kind='work' AND order_id=?))").get(work.id, workWarranty.id, work.id).n, 0);
  const remainingNotices = f.db.prepare('SELECT * FROM owner_notifications ORDER BY id').all();
  assert.deepEqual(remainingNotices, unrelatedNotifications);
  assert.deepEqual(expectStatus(await f.admin.get(`/api/admin/shop-orders/${shop.id}`)).order, shopBefore);
  expectStatus(await f.admin.get(`/api/admin/orders/${otherWork.id}`));
  expectStatus(await f.admin.get(otherEvidence.url)); expectStatus(await f.admin.get(photo.url));
  expectStatus(await f.client.get(shopBefore.items[0].photos[0].url));
  expectStatus(await f.admin.get(evidence.url), 404);
  assert.equal(readdirSync(join(f.dataDir, 'uploads')).length, 2);
  assert.deepEqual(f.db.prepare('SELECT * FROM inventory WHERE id=?').get(item.id), catalogBefore);
  assert.ok(f.db.prepare('SELECT id FROM customers WHERE id=?').get(work.customer.id));
  assert.ok(f.db.prepare('SELECT id FROM services WHERE id=?').get(f.service.id));
  assert.ok(f.db.prepare('SELECT id FROM categories WHERE id=?').get(f.category.id));
  assert.deepEqual(f.db.pragma('foreign_key_check'), []);
  const lookup = expectStatus(await f.client.post('/api/public/my-orders').send({ identity: customer.document })).orders;
  assert.deepEqual(new Set(lookup.map(o => o.number)), new Set([shop.number, otherWork.number]));
  const next = await f.work(); assert.ok(next.id > otherWork.id); assert.notEqual(next.number, work.number);
});

test('Eliminar un pedido entregado elimina pagos, garantías, reseña y avisos; invalida seguimiento/PDF y recalcula reportes', async t => {
  const f = await fixture(t), item = await f.product();
  const work = await f.completeWork(await f.parts(await f.work(), item));
  const shop = await f.completeShop(await f.shop(item)); await f.claimAndReview(shop, 'shop');
  const workEvidence = await f.evidence(work);
  expectStatus(await f.admin.post(`/api/admin/inventory/${item.id}/stock`).send({ quantity: 1, unitCost: 22000 }), 201);
  const sale = expectStatus(await f.admin.post('/api/admin/sales').send({ customerId: work.customer.id, items: [{ inventoryId: item.id, quantity: 1, unitPrice: 18000 }], method: 'Efectivo', date: '2026-10-12' }), 201).sale;
  expectStatus(await f.admin.post('/api/admin/expenses').send({ description: 'Gasto independiente', category: 'Taller', amount: 2000, date: '2026-10-12' }), 201);
  const independent = Object.fromEntries(['customers', 'inventory', 'services', 'categories', 'sales', 'sale_items', 'expenses', 'inventory_purchases', 'evidence'].map(table => [table, f.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]));
  const before = expectStatus(await f.admin.get('/api/admin/dashboard'));
  expectStatus(await f.client.get(`/api/public/shop-invoice/${shop.trackingToken}`));
  assert.deepEqual(expectStatus(await f.admin.delete(`/api/admin/shop-orders/${shop.id}`)), { deleted: true, stockRestored: false });
  for (const table of ['shop_orders', 'shop_order_items', 'shop_payments', 'shop_history', 'shop_warranties']) assert.equal(f.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0, table);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM reviews WHERE order_kind='shop'").get().n, 0);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM owner_notifications WHERE entity_type IN ('shop','shopWarranty','review')").get().n, 0);
  for (const [table, rows] of Object.entries(independent)) assert.deepEqual(f.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(), rows, table);
  const after = expectStatus(await f.admin.get('/api/admin/dashboard'));
  assert.equal(after.stats.income, before.stats.income - shop.paid);
  assert.equal(after.stats.partCosts, before.stats.partCosts - shop.cost);
  assert.equal(after.stats.profit, before.stats.profit - shop.paid + shop.cost);
  assert.equal(after.stats.cashBalance, before.stats.cashBalance - shop.paid);
  assert.equal(after.stats.shopDelivered, 0); assert.equal(after.stats.delivered, 1);
  assert.equal(after.shopPayments.length, 0); assert.equal(after.sales[0].id, sale.id);
  assert.equal(after.monthly[0].income, before.monthly[0].income - shop.paid);
  expectStatus(await f.client.post('/api/public/shop-track').send({ token: shop.trackingToken }), 404);
  expectStatus(await f.client.post('/api/public/shop-track').send({ number: shop.number, identity: customer.phone }), 404);
  expectStatus(await f.client.get(`/api/public/shop-invoice/${shop.trackingToken}`), 404);
  expectStatus(await f.admin.get(`/api/admin/shop-orders/${shop.id}/invoice`), 404);
  expectStatus(await f.admin.get(workEvidence.url)); expectStatus(await f.client.get(`/api/public/invoice/${work.trackingToken}`));
  const exported = expectStatus(await f.admin.get('/api/admin/export')).records;
  for (const table of ['shop_orders', 'shop_order_items', 'shop_payments', 'shop_history', 'shop_warranties', 'reviews']) assert.deepEqual(exported[table], []);
  assert.deepEqual(f.db.pragma('foreign_key_check'), []);
  expectStatus(await f.admin.delete(`/api/admin/orders/${work.id}`));
  expectStatus(await f.client.post('/api/public/track').send({ token: work.trackingToken }), 404);
  expectStatus(await f.client.post('/api/public/track').send({ number: work.number, identity: customer.document }), 404);
  expectStatus(await f.client.get(`/api/public/invoice/${work.trackingToken}`), 404);
  expectStatus(await f.admin.get(`/api/admin/orders/${work.id}/invoice`), 404);
  assert.deepEqual(expectStatus(await f.client.post('/api/public/my-orders').send({ identity: customer.document })).orders, []);
  assert.equal(expectStatus(await f.admin.get('/api/admin/dashboard')).stats.income, sale.total);
  const customerLookup = expectStatus(await f.client.post('/api/public/customer-lookup').send({ document: customer.document, phone: customer.phone }));
  assert.equal(customerLookup.customer.firstName, customer.firstName, 'El cliente permanece registrado para nuevas solicitudes');
});

test('Devolver repuestos agrupa varias consolas y conserva los costos decimales históricos y el promedio actual', async t => {
  const f = await fixture(t), item = await f.product({ stock: 7, cost: 100.5 });
  let work = await f.work({ count: 2 }); work = await f.parts(work, item, 1, 0);
  expectStatus(await f.admin.patch(`/api/admin/inventory/${item.id}`).send({ cost: 200.25 }));
  work = await f.parts(work, item, 2, 1); work = await f.completeWork(work);
  assert.equal(work.inventoryCommitted, true);
  assert.deepEqual(work.items.map(i => i.partLines[0].unitCost), [100.5, 200.25]);
  expectStatus(await f.admin.post(`/api/admin/inventory/${item.id}/stock`).send({ quantity: 1, unitCost: 300.5 }), 201);
  const before = stock(f, item.id), purchases = f.db.prepare('SELECT * FROM inventory_purchases').all();
  assert.equal(before.stock, 5);
  const expectedCost = (before.stock * before.cost + 100.5 + 2 * 200.25) / 8;
  assert.deepEqual(expectStatus(await f.admin.delete(`/api/admin/orders/${work.id}`).send({ restoreStock: true })), { deleted: true, stockRestored: true });
  const restored = stock(f, item.id); assert.equal(restored.stock, 8); assert.ok(Math.abs(restored.cost - expectedCost) < 1e-9);
  assert.equal(restored.cost, 200.3125, 'No redondea cada costo a pesos ni devuelve sólo una de las consolas');
  assert.deepEqual(f.db.prepare('SELECT * FROM inventory_purchases').all(), purchases, 'La devolución no registra otra compra');
  expectStatus(await f.admin.delete(`/api/admin/orders/${work.id}`).send({ restoreStock: true }), 404);
  assert.deepEqual(stock(f, item.id), restored, 'No se devuelve dos veces');
});

test('Un pedido enviado devuelve sólo mercancía descontada con su costo real y sin cobrar otra compra', async t => {
  const f = await fixture(t), item = await f.product({ stock: 3, cost: 100.5 });
  const shop = await f.completeShop(await f.shop(item, { items: [{ inventoryId: item.id, quantity: 2 }], fulfillment: 'SHIPPING', shipping: { ...customer, city: 'Bogotá', department: 'Región Ejemplo' }, shippingCostAccepted: true }), 'ENVIADO');
  assert.equal(shop.inventoryCommitted, true); assert.equal(stock(f, item.id).stock, 1);
  expectStatus(await f.admin.post(`/api/admin/inventory/${item.id}/stock`).send({ quantity: 2, unitCost: 300.75 }), 201);
  const purchases = f.db.prepare('SELECT * FROM inventory_purchases').all();
  assert.deepEqual(expectStatus(await f.admin.delete(`/api/admin/shop-orders/${shop.id}`).send({ restoreStock: true })), { deleted: true, stockRestored: true });
  assert.equal(stock(f, item.id).stock, 5); assert.ok(Math.abs(stock(f, item.id).cost - 180.6) < 1e-9);
  assert.deepEqual(f.db.prepare('SELECT * FROM inventory_purchases').all(), purchases);
  expectStatus(await f.admin.delete(`/api/admin/shop-orders/${shop.id}`).send({ restoreStock: true }), 404);
  assert.equal(stock(f, item.id).stock, 5);
});

test('Borrar solicitudes y reservas libera agenda/mercancía sin inventar stock, incluso al pedir devolución', async t => {
  const f = await fixture(t), item = await f.product({ stock: 3 });
  const work = await f.parts(await f.work(), item, 2), shop = await f.shop(item, { items: [{ inventoryId: item.id, quantity: 3 }] });
  expectStatus(await f.admin.patch(`/api/admin/shop-orders/${shop.id}`).send({ status: 'CONFIRMADO' }));
  expectStatus(await f.admin.post(`/api/admin/shop-orders/${shop.id}/payments`).send({ amount: 20000, method: 'Efectivo' }));
  assert.equal(expectStatus(await f.client.get('/api/public/catalog')).products.find(p => p.id === item.id).hasAvailability, false);
  const availabilityBefore = expectStatus(await f.client.get('/api/public/availability').query({ date: '2026-10-13', serviceIds: f.service.id }));
  assert.ok(!availabilityBefore.slots.some(s => s.start === work.appointmentStart));
  assert.deepEqual(expectStatus(await f.admin.delete(`/api/admin/shop-orders/${shop.id}`).send({ restoreStock: true })), { deleted: true, stockRestored: false });
  assert.equal(stock(f, item.id).stock, 3);
  assert.equal(expectStatus(await f.client.get('/api/public/catalog')).products.find(p => p.id === item.id).hasAvailability, true);
  assert.deepEqual(expectStatus(await f.admin.delete(`/api/admin/orders/${work.id}`).send({ restoreStock: true })), { deleted: true, stockRestored: false });
  assert.equal(stock(f, item.id).stock, 3, 'Los repuestos cotizados todavía no se descontaron');
  const availabilityAfter = expectStatus(await f.client.get('/api/public/availability').query({ date: '2026-10-13', serviceIds: f.service.id }));
  assert.ok(availabilityAfter.slots.some(s => s.start === work.appointmentStart));
  const noParts = await f.completeWork(await f.work());
  assert.deepEqual(expectStatus(await f.admin.delete(`/api/admin/orders/${noParts.id}`).send({ restoreStock: true })), { deleted: true, stockRestored: false });
});

test('Límite de stock y aborto SQL conservan toda la orden, avisos, pagos y archivos después de una devolución fallida', async t => {
  const f = await fixture(t), item = await f.product({ stock: 2 });
  const work = await f.completeWork(await f.parts(await f.work(), item)); await f.claimAndReview(work, 'work'); await f.evidence(work);
  const shop = await f.completeShop(await f.shop(item)); await f.claimAndReview(shop, 'shop');
  expectStatus(await f.admin.patch(`/api/admin/inventory/${item.id}`).send({ stock: 1000000 }));
  const saturated = snapshot(f), files = uploadSnapshot(f);
  for (const [resource, order] of [['orders', work], ['shop-orders', shop]]) {
    expectStatus(await f.admin.delete(`/api/admin/${resource}/${order.id}`).send({ restoreStock: true }), 409);
    assert.deepEqual(snapshot(f), saturated); assert.deepEqual(uploadSnapshot(f), files);
  }
  expectStatus(await f.admin.patch(`/api/admin/inventory/${item.id}`).send({ stock: 4 }));
  const before = snapshot(f);
  for (const [resource, table, order] of [['orders', 'orders', work], ['shop-orders', 'shop_orders', shop]]) {
    f.db.exec(`CREATE TRIGGER test_abort_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'Aborto de eliminación de prueba'); END`);
    try { expectStatus(await f.admin.delete(`/api/admin/${resource}/${order.id}`).send({ restoreStock: true }), 409); }
    finally { f.db.exec('DROP TRIGGER test_abort_delete'); }
    assert.deepEqual(snapshot(f), before, 'Restaura inventario y todos los hijos eliminados antes de fallar el padre');
    assert.deepEqual(uploadSnapshot(f), files, 'No retira fotos antes de confirmar la transacción');
  }
  assert.deepEqual(f.db.pragma('foreign_key_check'), []);
});

test('La limpieza de evidencia respeta uploads y no borra rutas legacy externas ni archivos del catálogo', async t => {
  const f = await fixture(t), work = await f.work(), item = await f.product();
  const evidence = await f.evidence(work);
  const photo = expectStatus(await f.admin.post(`/api/admin/inventory/${item.id}/photos`).attach('photos', png, 'catalogo.png'), 201).item.photos[0];
  const outside = join(f.dataDir, 'conservar.txt'); writeFileSync(outside, 'Archivo ajeno a evidencias');
  const legacy = join(f.dataDir, 'uploads', 'legacy.png'); writeFileSync(legacy, png);
  const insert = f.db.prepare('INSERT INTO evidence(order_id,filename,mime_type,created_at) VALUES(?,?,?,?)');
  insert.run(work.id, '../conservar.txt', 'image/png', '2026-10-12T12:00:00Z');
  insert.run(work.id, 'legacy.png', 'image/png', '2026-10-12T12:00:00Z');
  insert.run(work.id, '00000000-0000-0000-0000-000000000000.png', 'image/png', '2026-10-12T12:00:00Z');
  expectStatus(await f.admin.delete(`/api/admin/orders/${work.id}`));
  expectStatus(await f.admin.get(evidence.url), 404); expectStatus(await f.admin.get(photo.url));
  assert.equal(readFileSync(outside, 'utf8'), 'Archivo ajeno a evidencias'); assert.ok(existsSync(legacy));
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM evidence').get().n, 0);
});
