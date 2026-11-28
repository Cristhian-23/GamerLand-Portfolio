import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const password = 'Inventario-simple-pruebas-2026!';
const customer = { firstName: 'Sara', lastName: 'Historial', document: '4422233355', phone: '3142228899', address: 'Dirección ficticia' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGZkAAAAASUVORK5CYII=', 'base64');
const ok = (response, status = 200) => { assert.equal(response.status, status, JSON.stringify(response.body)); return response.body; };
const businessTables = ['categories', 'inventory_purchases', 'sales', 'sale_items', 'shop_orders', 'shop_order_items', 'shop_payments', 'shop_history', 'owner_notifications', 'catalog_photos'];
const inventoryDetails = rows => rows.map(({ stock_managed, manual_available, ...details }) => details);
const snapshot = db => Object.fromEntries(businessTables.map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]));

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-simple-availability-'));
  const options = { dataDir, adminPassword: password, now: () => new Date('2026-10-14T12:00:00Z') };
  let runtime = createApp(options);
  const f = { dataDir, db: runtime.db, app: runtime.app, admin: request.agent(runtime.app), client: request(runtime.app) };
  const authenticate = async () => ok(await f.admin.post('/api/auth/login').send({ password }));
  await authenticate();
  f.restart = async () => {
    runtime.close(); runtime = createApp(options);
    Object.assign(f, { db: runtime.db, app: runtime.app, admin: request.agent(runtime.app), client: request(runtime.app) });
    await authenticate();
  };
  t.after(() => { runtime.close(); assert.equal(dirname(resolve(dataDir)), resolve(tmpdir())); assert.ok(dataDir.split(/[\\/]/).at(-1).startsWith('gamerland-simple-availability-')); rmSync(dataDir, { recursive: true, force: true }); });
  const category = ok(await f.admin.post('/api/admin/categories').send({ name: 'Categoría conservada', description: 'Conservar condiciones', leadDays: 4, warrantyDays: 75 }), 201).category;
  let sequence = 0;
  f.product = async (extra = {}) => ok(await f.admin.post('/api/admin/inventory').send({ sku: `SIMPLE-${++sequence}`, name: 'Artículo conservado', categoryId: category.id, category: category.name, cost: 16000.25, markup: 50, price: 25000, visible: true, ...extra }), 201).item;
  return f;
}

test('Nuevos productos sólo necesitan disponibilidad; marcar No y editar costo o precio conserva datos anteriores', async t => {
  const f = await fixture(t), item = await f.product();
  assert.equal(item.stockManaged, false); assert.equal(item.hasAvailability, true); assert.equal(item.stock, 0);
  const edited = ok(await f.admin.patch(`/api/admin/inventory/${item.id}`).send({ hasAvailability: false, cost: 17000.5, price: 27000 })).item;
  assert.equal(edited.stockManaged, false); assert.equal(edited.hasAvailability, false); assert.equal(edited.stock, 0); assert.equal(edited.cost, 17000.5); assert.equal(edited.price, 27000);
  assert.equal(ok(await f.admin.get('/api/admin/dashboard')).stats.unavailableProducts, 1);
  await f.restart();
  const saved = ok(await f.admin.get('/api/admin/inventory')).inventory.find(row => row.id === item.id);
  assert.equal(saved.hasAvailability, false); assert.equal(saved.stockManaged, false); assert.equal(saved.cost, 17000.5); assert.equal(saved.price, 27000);
  assert.equal(ok(await f.client.get('/api/public/catalog')).products.find(row => row.id === item.id).hasAvailability, false);
  assert.equal(ok(await f.admin.get('/api/admin/dashboard')).stats.unavailableProducts, 1);
});

test('Acción global exige sesión y origen; cambia sólo los indicadores en todos los registros publicados y privados', async t => {
  const f = await fixture(t);
  const managed = await f.product({ stockManaged: true, stock: 4, hasAvailability: false });
  const hidden = await f.product({ visible: false, hasAvailability: false, stock: 0, price: 0 });
  ok(await f.admin.post(`/api/admin/inventory/${managed.id}/stock`).send({ quantity: 1, unitCost: 18000 }), 201);
  ok(await f.admin.post(`/api/admin/inventory/${managed.id}/photos`).attach('photos', png, 'foto.png'), 201);
  const inventory = f.db.prepare('SELECT * FROM inventory ORDER BY id').all();
  const business = snapshot(f.db), files = readdirSync(join(f.dataDir, 'uploads'));
  assert.equal((await f.client.post('/api/admin/inventory/availability-simple').send({})).status, 401);
  assert.equal((await f.admin.post('/api/admin/inventory/availability-simple').set('Origin', 'https://ajeno.example').send({})).status, 403);
  assert.equal((await f.admin.post('/api/admin/inventory/availability-simple').send({ price: 0 })).status, 400);
  assert.deepEqual(f.db.prepare('SELECT * FROM inventory ORDER BY id').all(), inventory);
  assert.deepEqual(ok(await f.admin.post('/api/admin/inventory/availability-simple').send({})), { updated: 2, total: 2 });
  const updated = f.db.prepare('SELECT * FROM inventory ORDER BY id').all();
  for (const row of updated) { assert.equal(row.stock_managed, 0); assert.equal(row.manual_available, 1); }
  assert.deepEqual(inventoryDetails(updated), inventoryDetails(inventory));
  assert.deepEqual(snapshot(f.db), business); assert.deepEqual(readdirSync(join(f.dataDir, 'uploads')), files);
  assert.equal(updated.find(row => row.id === hidden.id).visible, 0);
  assert.equal(ok(await f.admin.get('/api/admin/dashboard')).stats.unavailableProducts, 0);
  assert.deepEqual(ok(await f.admin.post('/api/admin/inventory/availability-simple')), { updated: 0, total: 2 });
  ok(await f.admin.patch(`/api/admin/inventory/${managed.id}`).send({ hasAvailability: false }));
  await f.restart();
  assert.equal(ok(await f.admin.get('/api/admin/inventory')).inventory.find(row => row.id === managed.id).hasAvailability, false);
});

test('Actualización v8 a v9 convierte todo una sola vez y conserva existencias numéricas, compras, ventas, pagos y seguimiento históricos', async t => {
  const f = await fixture(t);
  const managed = await f.product({ stockManaged: true, stock: 4 });
  const hidden = await f.product({ stockManaged: true, stock: 0, visible: false, hasAvailability: false, cost: 21000, price: 0 });
  ok(await f.admin.post(`/api/admin/inventory/${managed.id}/stock`).send({ quantity: 2, unitCost: 19000 }), 201);
  ok(await f.admin.post(`/api/admin/inventory/${managed.id}/photos`).attach('photos', png, 'foto.png'), 201);
  ok(await f.admin.post('/api/admin/sales').send({ items: [{ inventoryId: managed.id, quantity: 1, unitPrice: 25000 }], method: 'Efectivo' }), 201);
  const requested = ok(await f.client.post('/api/public/shop-orders').send({ customer, items: [{ inventoryId: managed.id, quantity: 1 }], fulfillment: 'PICKUP', consent: true }), 201).order;
  const order = ok(await f.admin.get('/api/admin/shop-orders')).orders.find(row => row.trackingToken === requested.trackingToken);
  ok(await f.admin.patch(`/api/admin/shop-orders/${order.id}`).send({ status: 'CONFIRMADO' }));
  ok(await f.admin.post(`/api/admin/shop-orders/${order.id}/payments`).send({ amount: 10000, method: 'Nequi' }));
  f.db.pragma('user_version = 8');
  const before = f.db.prepare('SELECT * FROM inventory ORDER BY id').all(), business = snapshot(f.db);
  await f.restart();
  assert.equal(f.db.pragma('user_version', { simple: true }), 9);
  const converted = f.db.prepare('SELECT * FROM inventory ORDER BY id').all();
  for (const row of converted) { assert.equal(row.stock_managed, 0); assert.equal(row.manual_available, 1); }
  assert.deepEqual(inventoryDetails(converted), inventoryDetails(before));
  assert.deepEqual(snapshot(f.db), business);
  const tracked = ok(await f.client.post('/api/public/shop-track').send({ token: requested.trackingToken })).order;
  assert.equal(tracked.paid, 10000); assert.equal(tracked.total, 25000); assert.equal(tracked.balance, 15000); assert.equal(tracked.status, 'CONFIRMADO');
  ok(await f.admin.patch(`/api/admin/inventory/${hidden.id}`).send({ hasAvailability: false, cost: 22000.5, price: 33000 }));
  const edits = f.db.prepare('SELECT * FROM inventory ORDER BY id').all();
  await f.restart();
  assert.deepEqual(f.db.prepare('SELECT * FROM inventory ORDER BY id').all(), edits);
  assert.equal(f.db.prepare('SELECT manual_available FROM inventory WHERE id=?').get(hidden.id).manual_available, 0);
  assert.deepEqual(snapshot(f.db), business);
});
