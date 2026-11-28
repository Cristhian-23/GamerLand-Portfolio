import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const password = 'Barrio-y-garantia-pruebas-2026!';
const now = '2026-11-02T12:00:00.000Z';
const customer = { firstName: 'Cliente', lastName: 'Prueba', document: '12344321', phone: '3141234321', address: 'Calle de prueba 1' };
const accepted = (response, status = 200) => { assert.equal(response.status, status, JSON.stringify(response.body)); return response.body; };
async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-barrio-garantia-'));
  let runtime = createApp({ dataDir, adminPassword: password, now: () => new Date(now) });
  t.after(() => {
    runtime.close();
    assert.equal(dirname(resolve(dataDir)), resolve(tmpdir()));
    assert.ok(dataDir.split(/[\\/]/).at(-1).startsWith('gamerland-barrio-garantia-'));
    rmSync(dataDir, { recursive: true, force: true });
  });
  const { db } = runtime, client = request(runtime.app), admin = request.agent(runtime.app);
  accepted(await admin.post('/api/auth/login').send({ password }));
  const service = db.prepare('SELECT * FROM services LIMIT 1').get();
  const customerId = Number(db.prepare('INSERT INTO customers(first_name,last_name,document,phone,address,created_at) VALUES(?,?,?,?,?,?)')
    .run(customer.firstName, customer.lastName, customer.document, '573141234321', customer.address, now).lastInsertRowid);
  const category = db.prepare('SELECT id FROM categories WHERE active=1 LIMIT 1').get();
  const productId = Number(db.prepare('INSERT INTO inventory(sku,name,category,category_id,cost,markup,price,stock,visible,stock_managed,manual_available) VALUES(?,?,?,?,?,?,?,?,1,0,1)')
    .run('QA-BARRIO', 'Control de prueba', 'Mercancía', category.id, 20000, 50, 30000, 0).lastInsertRowid);
  let sequence = 0;
  const seedOrder = ({ status = 'ENTREGADO', warrantyDays = 30, deliveredAt = now } = {}) => {
    const n = ++sequence, token = `qa-garantia-token-${String(n).padStart(32, '0')}`;
    const id = Number(db.prepare('INSERT INTO orders(number,customer_id,booking_status,status,appointment_start,appointment_end,created_at,updated_at,delivered_at,tracking_token,price_confirmed) VALUES(?,?,?,?,?,?,?,?,?,?,1)')
      .run(`QA-GARANTIA-${n}`, customerId, 'APROBADA', status, '2026-11-03T14:00:00Z', '2026-11-03T16:00:00Z', now, now, status === 'ENTREGADO' ? deliveredAt : null, token).lastInsertRowid);
    const itemId = Number(db.prepare('INSERT INTO order_items(order_id,code,device,brand,model,issue,service_id,service_name,duration_minutes,labor_cost,warranty_days) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, `QA-GARANTIA-${n}-P01`, 'Consola', 'Sony', 'PS5', 'Conector reparado', service.id, service.name, 120, 40000, warrantyDays).lastInsertRowid);
    db.prepare('INSERT INTO payments(order_id,amount,method,at) VALUES(?,?,?,?)').run(id, 40000, 'Efectivo', now);
    return { id, token, itemId, itemCode: `QA-GARANTIA-${n}-P01` };
  };
  return { ...runtime, dataDir, client, admin, service, productId, seedOrder,
    restart: () => { runtime.close(); runtime = createApp({ dataDir, adminPassword: password, now: () => new Date(now) }); return runtime; } };
}
const claim = order => ({ itemCode: order.itemCode, description: 'Regresó la falla del conector reparado.', related: true });
const shopInput = (f, extra = {}) => ({ customer, items: [{ inventoryId: f.productId, quantity: 1 }], fulfillment: 'PICKUP', consent: true, ...extra });

test('El domicilio de un trabajo exige barrio; se guarda recortado y la recogida no lo necesita', async t => {
  const f = await fixture(t);
  const body = { customer, items: [{ serviceId: f.service.id, device: 'PS5', issue: 'Revisión general' }], appointmentStart: '2026-11-03T14:00:00Z', consent: true,
    deliveryRequested: true, deliveryAddress: customer.address };
  for (const deliveryNeighborhood of ['', '   ', 'x'.repeat(121)]) {
    assert.equal((await f.client.post('/api/public/bookings').send({ ...body, deliveryNeighborhood })).status, 400);
  }
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM orders').get().n, 0);
  const saved = accepted(await f.client.post('/api/public/bookings').send({ ...body, deliveryNeighborhood: '  Centro  ' }), 201);
  assert.equal(saved.order.deliveryNeighborhood, 'Centro');
  const adminOrder = accepted(await f.admin.get('/api/admin/orders').query({ search: saved.order.number })).orders[0];
  assert.equal(adminOrder.deliveryNeighborhood, 'Centro'); assert.equal(adminOrder.deliveryAddress, customer.address);
  const pickup = accepted(await f.client.post('/api/public/bookings').send({ ...body, appointmentStart: '2026-11-04T14:00:00Z', deliveryRequested: false }), 201);
  assert.equal(pickup.order.deliveryNeighborhood, '');
});

test('El pedido local exige barrio y conserva envío externo y recogida sin barrio', async t => {
  const f = await fixture(t);
  for (const deliveryNeighborhood of ['', ' ', 'x'.repeat(121)]) {
    assert.equal((await f.client.post('/api/public/shop-orders').send(shopInput(f, { fulfillment: 'LOCAL_DELIVERY', deliveryNeighborhood }))).status, 400);
  }
  const local = accepted(await f.client.post('/api/public/shop-orders').send(shopInput(f, { fulfillment: 'LOCAL_DELIVERY', deliveryNeighborhood: '  San Rafael  ' })), 201).order;
  assert.equal(local.deliveryNeighborhood, 'San Rafael');
  assert.equal(accepted(await f.admin.get('/api/admin/shop-orders').query({ search: local.number })).orders[0].deliveryNeighborhood, 'San Rafael');
  const pickup = accepted(await f.client.post('/api/public/shop-orders').send(shopInput(f)), 201).order;
  assert.equal(pickup.deliveryNeighborhood, '');
  const shipping = accepted(await f.client.post('/api/public/shop-orders').send(shopInput(f, { fulfillment: 'SHIPPING', shippingCostAccepted: true,
    shipping: { ...customer, city: 'Bogotá', department: 'Bogotá D.C.' } })), 201).order;
  assert.equal(shipping.deliveryNeighborhood, ''); assert.equal(shipping.shipping.city, 'Bogotá');
});

test('La solicitud de garantía del cliente conserva entrega, pagos y equipos, y aparece en avisos e historial', async t => {
  const f = await fixture(t), order = f.seedOrder();
  const before = Object.fromEntries(['orders', 'order_items', 'payments'].map(table => [table, f.db.prepare(`SELECT * FROM ${table}`).all()]));
  const response = accepted(await f.client.post(`/api/public/orders/${order.token}/warranties`).send(claim(order)), 201).order;
  assert.equal(response.status, 'ENTREGADO'); assert.equal(response.balance, 0);
  assert.equal(response.warranties[0].itemCode, order.itemCode); assert.equal(response.warranties[0].requestedBy, 'CLIENTE'); assert.equal(response.warranties[0].status, 'ABIERTA');
  assert.equal(response.customer.document, undefined); assert.equal(response.internalNotes, undefined); assert.equal(response.warranties[0].itemId, undefined);
  for (const table of Object.keys(before)) assert.deepEqual(f.db.prepare(`SELECT * FROM ${table}`).all(), before[table]);
  assert.match(response.history.at(-1).note, /registrada por el cliente/);
  const list = accepted(await f.admin.get('/api/admin/warranties')).warranties;
  assert.equal(list.length, 1); assert.equal(list[0].orderId, order.id); assert.equal(list[0].itemName, 'Consola Sony PS5');
  assert.ok(f.db.prepare("SELECT id FROM owner_notifications WHERE entity_type='workWarranty' AND entity_id=?").get(list[0].id));
});

test('La tienda usa las mismas reglas y no duplica una garantía abierta por el cliente', async t => {
  const f = await fixture(t), order = f.seedOrder();
  const created = accepted(await f.admin.post('/api/admin/warranties').send({ orderId: order.id, itemId: order.itemId, description: 'Falla del conector', related: true }), 201).warranty;
  assert.equal(created.requestedBy, 'TIENDA');
  assert.equal((await f.client.post(`/api/public/orders/${order.token}/warranties`).send(claim(order))).status, 409);
  assert.equal((await f.admin.patch(`/api/admin/warranties/${created.id}`).send({ status: 'RESUELTA', resolution: 'Intento de saltar la revisión.' })).status,409);
  accepted(await f.admin.post(`/api/admin/warranties/${created.id}/receive`).send({}));
  accepted(await f.admin.patch(`/api/admin/warranties/${created.id}/intake`).send({notes:'Se repitió la falla del conector.'}));
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0ioAAAAASUVORK5CYII=','base64');
  accepted(await f.admin.post(`/api/admin/warranties/${created.id}/intake/photos`).attach('photos',png,'nueva-revision.png'),201);
  accepted(await f.admin.post(`/api/admin/warranties/${created.id}/intake/share`).send({}));
  accepted(await f.admin.patch(`/api/admin/warranties/${created.id}`).send({workflowStatus:'EN PROCESO'}));
  accepted(await f.admin.patch(`/api/admin/warranties/${created.id}`).send({workflowStatus:'FINALIZADO',resolution:'Ajuste del conector realizado.'}));
  accepted(await f.admin.patch(`/api/admin/warranties/${created.id}`).send({status:'RESUELTA'}));
  const renewed = accepted(await f.client.post(`/api/public/orders/${order.token}/warranties`).send(claim(order)), 201).order;
  assert.equal(renewed.warranties.length, 2); assert.equal(renewed.warranties[0].status, 'ABIERTA');
  assert.equal((await f.admin.post('/api/admin/warranties').send({ orderId: order.id, itemId: order.itemId, description: 'Duplicada', related: true })).status, 409);
});

test('El token limita la garantía a su equipo y se exige falla relacionada, cobertura vigente y entrega', async t => {
  const f = await fixture(t), first = f.seedOrder(), other = f.seedOrder();
  assert.equal((await f.client.post(`/api/public/orders/${first.token}/warranties`).send(claim(other))).status, 400);
  assert.equal((await f.client.post(`/api/public/orders/${'z'.repeat(43)}/warranties`).send(claim(first))).status, 404);
  assert.equal((await f.client.post('/api/public/orders/corto/warranties').send(claim(first))).status, 400);
  for (const body of [{ ...claim(first), related: false }, { ...claim(first), description: ' ' }, { ...claim(first), description: 'x'.repeat(3001) }]) {
    assert.equal((await f.client.post(`/api/public/orders/${first.token}/warranties`).send(body)).status, 400);
  }
  assert.equal((await f.client.post(`/api/public/orders/${first.token}/warranties`).set('Origin', 'https://ajeno.example').send(claim(first))).status, 403);
  for (const order of [f.seedOrder({ status: 'FINALIZADO' }), f.seedOrder({ deliveredAt: '2026-09-01T12:00:00Z' }), f.seedOrder({ warrantyDays: 0 })]) {
    assert.equal((await f.client.post(`/api/public/orders/${order.token}/warranties`).send(claim(order))).status, 409);
    assert.equal((await f.admin.post('/api/admin/warranties').send({ orderId: order.id, itemId: order.itemId, description: 'Prueba cobertura', related: true })).status, 409);
  }
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM warranties').get().n, 0);
});

test('La garantía pública conserva límite de consultas y las rutas de tienda exigen autenticación', async t => {
  const f = await fixture(t), order = f.seedOrder();
  assert.equal((await f.client.post('/api/admin/warranties').send({ orderId: order.id, itemId: order.itemId, description: 'Sin sesión', related: true })).status, 401);
  for (let n = 0; n < 35; n++) assert.equal((await f.client.post(`/api/public/orders/${'z'.repeat(43)}/warranties`).send(claim(order))).status, 404);
  assert.equal((await f.client.post(`/api/public/orders/${order.token}/warranties`).send(claim(order))).status, 429);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM warranties').get().n, 0);
});

test('La migración agrega barrios vacíos y origen de garantía sin reescribir registros antiguos', async t => {
  const f = await fixture(t), order = f.seedOrder();
  accepted(await f.admin.post('/api/admin/warranties').send({ orderId: order.id, itemId: order.itemId, description: 'Garantía antigua', related: true }), 201);
  accepted(await f.client.post('/api/public/shop-orders').send(shopInput(f)), 201);
  f.db.exec('ALTER TABLE orders DROP COLUMN delivery_neighborhood; ALTER TABLE shop_orders DROP COLUMN delivery_neighborhood; ALTER TABLE warranties DROP COLUMN requested_by');
  const snapshots = Object.fromEntries(['orders', 'shop_orders', 'order_items', 'payments', 'warranties'].map(table => [table, f.db.prepare(`SELECT * FROM ${table}`).all()]));
  const restarted = f.restart();
  for (const table of Object.keys(snapshots)) {
    const rows = restarted.db.prepare(`SELECT * FROM ${table}`).all().map(({ delivery_neighborhood, requested_by, ...row }) => row);
    assert.deepEqual(rows, snapshots[table]);
  }
  assert.equal(restarted.db.prepare('SELECT delivery_neighborhood FROM orders').get().delivery_neighborhood, '');
  assert.equal(restarted.db.prepare('SELECT delivery_neighborhood FROM shop_orders').get().delivery_neighborhood, '');
  assert.equal(restarted.db.prepare('SELECT requested_by FROM warranties').get().requested_by, 'TIENDA');
  assert.equal(accepted(await request(restarted.app).post('/api/public/track').send({ token: order.token })).order.status, 'ENTREGADO');
});
