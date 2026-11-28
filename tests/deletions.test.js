import { publishIntakes } from './helpers/intake.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const password = 'Eliminar-sin-borrar-historia-2026!';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGZkAAAAASUVORK5CYII=', 'base64');
async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-deletions-'));
  let runtime = createApp({ dataDir, adminPassword: password, now: () => new Date('2026-10-12T12:00:00Z') });
  t.after(() => {
    runtime.close();
    const target = resolve(dataDir), child = relative(resolve(tmpdir()), target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-deletions-'));
    rmSync(target, { recursive: true, force: true });
  });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password })).status, 200);
  const category = (await admin.post('/api/admin/categories').send({ name: 'Registros de prueba', leadDays: 2, warrantyDays: 30 })).body.category;
  const serviceResponse = await admin.post('/api/admin/services').send({ name: 'Reparación de prueba', categoryId: category.id, durationMinutes: 60, laborCost: 35000 });
  assert.equal(serviceResponse.status, 201, JSON.stringify(serviceResponse.body));
  const service = serviceResponse.body.service;
  let next = 0;
  const product = async (extra = {}) => {
    next++;
    const r = await admin.post('/api/admin/inventory').send({ stockManaged: true, sku: `DELETE-${next}`, name: 'Cable de prueba', categoryId: category.id, stock: 0, cost: 4000, markup: 100, price: 8000, visible: true, ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.item;
  };
  const customer = { firstName: 'Sara', lastName: 'Registros', document: '44000123', phone: '3004400123' };
  const book = async () => {
    const r = await admin.post('/api/admin/orders').send({ customer, items: [{ serviceId: service.id, device: 'Consola', issue: 'No enciende' }], appointmentStart: '2026-10-13T14:00:00Z', priceConfirmed: true });
    assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.order;
  };
  return { ...runtime, dataDir, admin, client, service, category, customer, product, book,
    restart: () => { runtime.close(); runtime = createApp({ dataDir, adminPassword: password, now: () => new Date('2026-10-12T12:00:00Z') }); return runtime; },
  };
}

test('Elimina registros sin uso y sus fotos únicamente tras pasar autenticación y referencias', async t => {
  const f = await fixture(t), item = await f.product();
  const customerResponse = await f.admin.post('/api/admin/customers').send(f.customer);
  assert.equal(customerResponse.status, 201);
  const customerId = customerResponse.body.customer.id;
  const photos = [];
  for (const [resource, record] of [['services', f.service], ['inventory', item]]) {
    const upload = await f.admin.post(`/api/admin/${resource}/${record.id}/photos`).attach('photos', png, 'foto.png');
    assert.equal(upload.status, 201, JSON.stringify(upload.body));
    photos.push((upload.body.service || upload.body.item).photos[0]);
  }
  assert.equal(readdirSync(join(f.dataDir, 'uploads')).length, 2);
  const usedCategory = await f.admin.delete(`/api/admin/categories/${f.category.id}`);
  assert.equal(usedCategory.status, 409);
  assert.match(usedCategory.body.error, /Reasigna|inactiva/);
  const resources = [['services', f.service.id], ['inventory', item.id], ['customers', customerId]];
  for (const [resource, recordId] of resources) {
    assert.equal((await f.client.delete(`/api/admin/${resource}/${recordId}`)).status, 401);
    assert.equal((await f.admin.delete(`/api/admin/${resource}/${recordId}`).set('Origin', 'https://otro.example')).status, 403);
    const deleted = await f.admin.delete(`/api/admin/${resource}/${recordId}`);
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.deepEqual(deleted.body, { deleted: true });
    assert.equal((await f.admin.delete(`/api/admin/${resource}/${recordId}`)).status, 404);
  }
  assert.equal((await f.admin.delete(`/api/admin/categories/${f.category.id}`)).status, 200);
  for (const photo of photos) assert.equal((await f.admin.get(photo.url)).status, 404);
  assert.deepEqual(readdirSync(join(f.dataDir, 'uploads')), []);
  for (const resource of ['categories', 'services', 'inventory', 'customers']) {
    assert.equal((await f.admin.delete(`/api/admin/${resource}/abc`)).status, 400);
    assert.equal((await f.admin.delete(`/api/admin/${resource}/999999`)).status, 404);
  }
});

test('Una orden entregada conserva cliente, servicio, repuestos, pagos, fotos y sus instantáneas', async t => {
  const f = await fixture(t), item = await f.product({ stock: 1 }), order = await f.book();
  const photo = await f.admin.post(`/api/admin/services/${f.service.id}/photos`).attach('photos', png, 'servicio.png');
  assert.equal(photo.status, 201);
  const quote = await f.admin.patch(`/api/admin/orders/${order.id}`).send({ items: [{ id: order.items[0].id, partLines: [{ inventoryId: item.id, quantity: 1 }] }], priceChangeReason: 'Se añade el repuesto necesario para completar la reparación' });
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  assert.equal((await f.admin.post(`/api/admin/orders/${order.id}/payments`).send({ amount: quote.body.order.total, method: 'Efectivo' })).status, 200);
  await publishIntakes(f.admin, order.id);
  for (const status of ['EN PROCESO', 'FINALIZADO', 'ENTREGADO']) assert.equal((await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status })).status, 200);
  const before = (await f.admin.get(`/api/admin/orders/${order.id}`)).body.order;
  const financeBefore = (await f.admin.get('/api/admin/dashboard')).body.stats;
  const filesBefore = readdirSync(join(f.dataDir, 'uploads')).sort();
  assert.equal(f.db.prepare('SELECT stock FROM inventory WHERE id=?').get(item.id).stock, 0);
  for (const [resource, recordId] of [['services', f.service.id], ['inventory', item.id], ['customers', before.customer.id], ['categories', f.category.id]]) {
    const r = await f.admin.delete(`/api/admin/${resource}/${recordId}`);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /historial|contabilidad/);
  }
  assert.deepEqual((await f.admin.get(`/api/admin/orders/${order.id}`)).body.order, before);
  assert.deepEqual((await f.admin.get('/api/admin/dashboard')).body.stats, financeBefore);
  assert.equal((await f.admin.get(photo.body.service.photos[0].url)).status, 200);
  assert.deepEqual(readdirSync(join(f.dataDir, 'uploads')).sort(), filesBefore, 'Conserva tanto fotos del catálogo como de revisión inicial');
  assert.equal((await f.admin.patch(`/api/admin/services/${f.service.id}`).send({ active: false })).status, 200, 'Inactivar sigue disponible aunque el servicio tenga historial');
  assert.equal((await f.admin.patch(`/api/admin/inventory/${item.id}`).send({ visible: false })).status, 200);
});

test('Las ventas manuales impiden borrar un cliente o producto incluso con stock agotado', async t => {
  const f = await fixture(t), item = await f.product({ stock: 1 });
  const customer = (await f.admin.post('/api/admin/customers').send(f.customer)).body.customer;
  const sale = await f.admin.post('/api/admin/sales').send({ customerId: customer.id, items: [{ inventoryId: item.id, quantity: 1, unitPrice: 8000 }], method: 'Efectivo', date: '2026-10-12' });
  assert.equal(sale.status, 201, JSON.stringify(sale.body));
  const before = f.db.prepare('SELECT * FROM sales').all();
  assert.equal(f.db.prepare('SELECT stock FROM inventory WHERE id=?').get(item.id).stock, 0);
  for (const [resource, recordId] of [['customers', customer.id], ['inventory', item.id]]) assert.equal((await f.admin.delete(`/api/admin/${resource}/${recordId}`)).status, 409);
  assert.deepEqual(f.db.prepare('SELECT * FROM sales').all(), before);
  assert.equal(f.db.prepare('SELECT * FROM sale_items WHERE sale_id=?').all(sale.body.sale.id).length, 1);
});

test('El stock positivo y las compras se protegen, pero se puede corregir un producto sin movimientos', async t => {
  const f = await fixture(t), purchased = await f.product();
  const intake = await f.admin.post(`/api/admin/inventory/${purchased.id}/stock`).send({ quantity: 2, unitCost: 4000, note: 'Compra real de prueba' });
  assert.equal(intake.status, 201);
  assert.equal((await f.admin.patch(`/api/admin/inventory/${purchased.id}`).send({ stock: 0 })).status, 200, 'Puede corregir existencias sin eliminar el movimiento de compra');
  const before = f.db.prepare('SELECT * FROM inventory_purchases').all();
  const deletion = await f.admin.delete(`/api/admin/inventory/${purchased.id}`);
  assert.equal(deletion.status, 409);
  assert.match(deletion.body.error, /compras|contabilidad/);
  assert.deepEqual(f.db.prepare('SELECT * FROM inventory_purchases').all(), before);
  const unused = await f.product({ stock: 2 });
  const stockError = await f.admin.delete(`/api/admin/inventory/${unused.id}`);
  assert.equal(stockError.status, 409);
  assert.match(stockError.body.error, /existencias/);
  assert.equal((await f.admin.patch(`/api/admin/inventory/${unused.id}`).send({ stock: 0 })).status, 200);
  assert.equal((await f.admin.delete(`/api/admin/inventory/${unused.id}`)).status, 200);
});

test('Pedidos cancelados conservan referencias y categorías históricas después de reasignar el producto', async t => {
  const f = await fixture(t), item = await f.product();
  const booking = await f.client.post('/api/public/shop-orders').send({ customer: f.customer, items: [{ inventoryId: item.id, quantity: 1 }], fulfillment: 'PICKUP', consent: true });
  assert.equal(booking.status, 201, JSON.stringify(booking.body));
  const order = (await f.admin.get('/api/admin/shop-orders')).body.orders[0];
  assert.equal((await f.admin.patch(`/api/admin/shop-orders/${order.id}`).send({ status: 'CANCELADO' })).status, 200);
  const category = (await f.admin.post('/api/admin/categories').send({ name: 'Nueva categoría' })).body.category;
  assert.equal((await f.admin.patch(`/api/admin/inventory/${item.id}`).send({ categoryId: category.id })).status, 200);
  assert.equal((await f.admin.delete(`/api/admin/services/${f.service.id}`)).status, 200, 'El servicio sin órdenes se puede eliminar');
  for (const [resource, recordId] of [['categories', f.category.id], ['inventory', item.id], ['customers', order.customer.id]]) assert.equal((await f.admin.delete(`/api/admin/${resource}/${recordId}`)).status, 409);
  const saved = (await f.admin.get(`/api/admin/shop-orders/${order.id}`)).body.order;
  assert.equal(saved.items[0].categoryId, f.category.id, 'La referencia de categoría del pedido conserva su instantánea');
  assert.equal(saved.status, 'CANCELADO');
});

test('Un catálogo vacío por eliminación permanece vacío al reiniciar y no se vuelve a sembrar', async t => {
  const f = await fixture(t), originalServices = (await f.admin.get('/api/admin/services')).body.services;
  assert.ok(originalServices.length >= 4, 'La instalación nueva conserva los servicios iniciales');
  assert.ok((await f.admin.get('/api/admin/categories')).body.categories.some(c => c.name === 'Consolas'));
  for (const service of originalServices) assert.equal((await f.admin.delete(`/api/admin/services/${service.id}`)).status, 200);
  const categories = (await f.admin.get('/api/admin/categories')).body.categories;
  for (const category of categories) assert.equal((await f.admin.delete(`/api/admin/categories/${category.id}`)).status, 200);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM services').get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM categories').get().n, 0);
  const runtime = f.restart();
  assert.equal(runtime.db.prepare('SELECT count(*) AS n FROM services').get().n, 0);
  assert.equal(runtime.db.prepare('SELECT count(*) AS n FROM categories').get().n, 0);
  const catalog = (await request(runtime.app).get('/api/public/catalog')).body;
  assert.deepEqual(catalog.categories, []);
  assert.deepEqual(catalog.services, []);
});
