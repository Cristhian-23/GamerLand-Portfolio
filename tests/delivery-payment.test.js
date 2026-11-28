import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { publishIntakes } from './helpers/intake.js';

const password = 'Entrega-pago-total-pruebas-2026!';
const customer = { firstName: 'Sara', lastName: 'Pago real', document: '5577733344', phone: '3145556677', address: 'Dirección ficticia' };
const ok = (response, status = 200) => { assert.equal(response.status, status, JSON.stringify(response.body)); return response.body.order; };
const snapshots = db => Object.fromEntries(['orders', 'order_items', 'order_parts', 'payments', 'history', 'inventory', 'warranties', 'owner_notifications', 'evidence']
  .map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]));
async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-delivery-payment-'));
  let clock = new Date('2026-10-14T12:00:00Z');
  const runtime = createApp({ dataDir, adminPassword: password, now: () => clock });
  t.after(() => { runtime.close(); assert.equal(dirname(resolve(dataDir)), resolve(tmpdir())); assert.ok(dataDir.split(/[\\/]/).at(-1).startsWith('gamerland-delivery-payment-')); rmSync(dataDir, { recursive: true, force: true }); });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password })).status, 200);
  const serviceResponse = await admin.post('/api/admin/services').send({ name: 'Reparación de prueba de pago', category: 'Pruebas de entrega', laborCost: 60000, durationMinutes: 60, warrantyDays: 30 });
  assert.equal(serviceResponse.status, 201);
  const service = serviceResponse.body.service;
  const get = async order => ok(await admin.get(`/api/admin/orders/${order.id}`));
  const pay = async (order, amount, extra = {}) => ok(await admin.post(`/api/admin/orders/${order.id}/payments`).send({ amount, method: 'Efectivo', ...extra }));
  const book = async (extra = {}) => ok(await admin.post('/api/admin/orders').send({ customer, items: [{ serviceId: service.id, device: 'Consola de prueba', issue: 'Diagnóstico y reparación' }], appointmentStart: '2026-10-15T14:00:00Z', priceConfirmed: true, paymentChannel: 'CASH', ...extra }), 201);
  const finish = async ({ withoutDeposit = false, ...extra } = {}) => {
    let order = await book(extra);
    await publishIntakes(admin, order.id);
    if (!withoutDeposit) order = await pay(order, order.diagnosticPaymentTotal);
    order = ok(await admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'EN PROCESO', ...(withoutDeposit ? { startWithoutDeposit: true, startWithoutDepositReason: 'Excepción ficticia para probar el cobro completo al entregar' } : {}) }));
    return ok(await admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'FINALIZADO' }));
  };
  return { ...runtime, admin, client, service, get, pay, book, finish, advance: value => { clock = new Date(value); } };
}

test('Sólo el abono inicial o un pago parcial no permite entregar; el pago exacto habilita entrega una sola vez', async t => {
  const f = await fixture(t);
  let order = await f.finish();
  assert.equal(order.total, 60000); assert.equal(order.paid, 20000);
  const url = `/api/admin/orders/${order.id}`, initial = snapshots(f.db);
  const initialAttempt = await f.admin.patch(url).send({ status: 'ENTREGADO' });
  assert.equal(initialAttempt.status, 409); assert.match(initialAttempt.body.error, /Saldo pendiente: \$40[.]000/);
  assert.deepEqual(snapshots(f.db), initial); assert.equal((await f.get(order)).deliveredAt, null);
  order = await f.pay(order, 10000);
  const partial = snapshots(f.db);
  assert.equal((await f.admin.patch(url).send({ status: 'ENTREGADO' })).status, 409);
  assert.deepEqual(snapshots(f.db), partial);
  order = await f.pay(order, 30000);
  assert.equal(order.balance, 0);
  const delivered = ok(await f.admin.patch(url).send({ status: 'ENTREGADO' }));
  assert.equal(delivered.status, 'ENTREGADO'); assert.ok(delivered.deliveredAt); assert.ok(delivered.items[0].warrantyUntil);
  const rows = snapshots(f.db);
  const repeated = ok(await f.admin.patch(url).send({ status: 'ENTREGADO' }));
  assert.equal(repeated.deliveredAt, delivered.deliveredAt); assert.equal(repeated.items[0].warrantyUntil, delivered.items[0].warrantyUntil);
  assert.equal(repeated.history.length, delivered.history.length); assert.deepEqual(snapshots(f.db), rows);
});

test('La autorización para iniciar sin abono no autoriza entregar sin pago ni crea pagos ficticios', async t => {
  const f = await fixture(t), order = await f.finish({ withoutDeposit: true, priceConfirmed: false });
  assert.equal(order.startWithoutDeposit, true); assert.equal(order.paid, 0); assert.equal(order.priceConfirmed, true); assert.equal(order.balance, 60000);
  const before = snapshots(f.db);
  assert.equal((await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'ENTREGADO' })).status, 409);
  assert.deepEqual(snapshots(f.db), before); assert.deepEqual(order.payments, []);
  const paid = await f.pay(order, 60000);
  const delivered = ok(await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'ENTREGADO' }));
  assert.equal(delivered.paid, paid.total); assert.equal(delivered.startWithoutDeposit, true);
});

test('El pago completo incluye el recargo del link de pago, el domicilio y la suma de todos los equipos', async t => {
  const f = await fixture(t);
  let order = await f.finish({ paymentChannel: 'LINK', deliveryRequested: true, deliveryAddress: 'Villa Ejemplo urbana', deliveryNeighborhood: 'Centro',
    items: [{ serviceId: f.service.id, device: 'Consola', issue: 'Mantenimiento', laborCost: 30000 }, { serviceId: f.service.id, device: 'Control', issue: 'Reparar botones', laborCost: 20000 }] });
  await publishIntakes(f.admin, order.id);
  assert.equal(order.baseTotal, 60000); assert.equal(order.paymentFee, 3000); assert.equal(order.total, 63000); assert.equal(order.deliveryFee, 10000);
  order = await f.pay(order, order.baseTotal - order.paid);
  assert.equal(order.paid, 60000); assert.equal(order.balance, 3000);
  const before = snapshots(f.db);
  assert.equal((await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'ENTREGADO' })).status, 409);
  assert.deepEqual(snapshots(f.db), before);
  order = await f.pay(order, 3000);
  const delivered = ok(await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'ENTREGADO' }));
  assert.equal(delivered.paid, 63000); assert.equal(delivered.balance, 0); assert.equal(delivered.items.length, 2);
});

test('Una subida de precio o nuevos repuestos en la misma solicitud de entrega se valida con el total actualizado y revierte todo', async t => {
  const f = await fixture(t);
  let order = await f.finish(); order = await f.pay(order, order.balance);
  const created = await f.admin.post('/api/admin/inventory').send({ sku: 'PAGO-REP-1', name: 'Repuesto con control histórico', category: 'Repuestos', cost: 10000, markup: 50, price: 15000, stock: 2, stockManaged: true });
  assert.equal(created.status, 201);
  const part = created.body.item;
  const before = snapshots(f.db);
  const attempted = await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'ENTREGADO', priceChangeReason: 'Trabajo adicional confirmado', publicNotes: 'No debe guardarse', internalNotes: 'No debe guardarse', deliveryNotes: 'No debe guardarse',
    items: [{ id: order.items[0].id, laborCost: 70000, warrantyDays: 90, notes: 'No debe guardarse', partLines: [{ inventoryId: part.id, quantity: 1 }] }] });
  assert.equal(attempted.status, 409); assert.match(attempted.body.error, /25[.]000/);
  assert.deepEqual(snapshots(f.db), before);
  const unchanged = await f.get(order); assert.equal(unchanged.status, 'FINALIZADO'); assert.equal(unchanged.total, 60000); assert.equal(unchanged.deliveredAt, null); assert.equal(unchanged.items[0].warrantyUntil, null);
  assert.equal((await f.client.get(`/api/public/invoice/${order.trackingToken}`)).status, 404);
  const quoted = ok(await f.admin.patch(`/api/admin/orders/${order.id}`).send({ priceChangeReason: 'Trabajo adicional confirmado', items: [{ id: order.items[0].id, laborCost: 70000, partLines: [{ inventoryId: part.id, quantity: 1 }] }] }));
  assert.equal(quoted.total, 85000); await f.pay(order, 25000);
  const delivered = ok(await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'ENTREGADO' }));
  assert.equal(delivered.balance, 0); assert.equal(f.db.prepare('SELECT stock FROM inventory WHERE id=?').get(part.id).stock, 1);
});

test('El saldo a favor por ajuste confirmado permite entregar sin inventar otro pago o devolución', async t => {
  const f = await fixture(t);
  let order = await f.finish(); order = await f.pay(order, order.balance);
  const delivered = ok(await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'ENTREGADO', priceChangeReason: 'Descuento final acordado con el cliente', items: [{ id: order.items[0].id, laborCost: 50000 }] }));
  assert.equal(delivered.total, 50000); assert.equal(delivered.paid, 60000); assert.equal(delivered.balance, 0); assert.equal(delivered.credit, 10000);
  assert.deepEqual(delivered.payments, order.payments);
});

test('Una orden entregada antigua admite registrar el efectivo omitido sin reabrirla ni cambiar entrega, garantía o importes', async t => {
  const f = await fixture(t);
  const order = await f.finish({ withoutDeposit: true, paymentChannel: 'KEY', items: [{ serviceId: f.service.id, device: 'Consola', issue: 'Reparación', laborCost: 100000 }] });
  // Reproduce only in this isolated test a delivered record produced by the old permissive route.
  f.db.prepare("UPDATE orders SET status='ENTREGADO',inventory_committed=1,price_confirmed=0,delivered_at=? WHERE id=?").run('2026-10-14T12:10:00Z', order.id);
  const before = await f.get(order);
  const historical = snapshots(f.db);
  assert.equal(before.balance, 100000); assert.equal(before.paymentChannel, 'KEY');
  f.advance('2026-10-14T13:00:00Z');
  const corrected = await f.pay(order, 100000, { method: 'Efectivo', at: '2026-10-14T12:10:00Z' });
  assert.equal(corrected.status, 'ENTREGADO'); assert.equal(corrected.balance, 0); assert.equal(corrected.total, 100000); assert.equal(corrected.paymentChannel, 'KEY');
  assert.equal(corrected.priceConfirmed, before.priceConfirmed, 'Registrar el efectivo no modifica la confirmación histórica del precio');
  assert.equal(corrected.deliveredAt, before.deliveredAt); assert.equal(corrected.finalizedAt, before.finalizedAt); assert.equal(corrected.pickupDeadline, before.pickupDeadline); assert.equal(corrected.items[0].warrantyUntil, before.items[0].warrantyUntil);
  assert.equal(corrected.payments.length, 1); assert.equal(corrected.payments[0].amount, 100000); assert.equal(corrected.payments[0].method, 'Efectivo');
  const after = snapshots(f.db);
  for (const table of ['order_items', 'order_parts', 'inventory', 'warranties', 'history', 'evidence']) assert.deepEqual(after[table], historical[table]);
  assert.equal((await f.admin.post(`/api/admin/orders/${order.id}/payments`).send({ amount: 100000, method: 'Efectivo' })).status, 409);
  assert.equal((await f.admin.get('/api/admin/dashboard')).body.stats.income, 100000);
  assert.equal((await f.client.get(`/api/public/invoice/${order.trackingToken}`)).status, 200);
});

test('Un pedido enviado antiguo con inventario ya consumido no puede marcarse entregado si falta registrar el pago', async t => {
  const f = await fixture(t);
  const product = await f.admin.post('/api/admin/inventory').send({ sku: 'PEDIDO-LEGACY-PAGO', name: 'Control enviado', category: 'Mercancía', cost: 25000, markup: 50, price: 40000, stock: 1, stockManaged: true, visible: true });
  assert.equal(product.status, 201);
  const requested = await f.client.post('/api/public/shop-orders').send({ customer, items: [{ inventoryId: product.body.item.id, quantity: 1 }], fulfillment: 'SHIPPING', shipping: { ...customer, city: 'Bogotá', department: 'Región Ejemplo' }, shippingCostAccepted: true, consent: true, paymentChannel: 'LINK' });
  assert.equal(requested.status, 201);
  let order = (await f.admin.get('/api/admin/shop-orders')).body.orders.find(row => row.trackingToken === requested.body.trackingToken);
  const url = `/api/admin/shop-orders/${order.id}`;
  assert.equal((await f.admin.patch(url).send({ status: 'CONFIRMADO' })).status, 200);
  assert.equal((await f.admin.post(`${url}/payments`).send({ amount: 42000, method: 'Link de pago' })).status, 200);
  assert.equal((await f.admin.patch(url).send({ status: 'ENVIADO' })).status, 200);
  // Isolated reconstruction of a shipment saved by a legacy route without its real payment.
  f.db.prepare('DELETE FROM shop_payments WHERE order_id=?').run(order.id);
  order = (await f.admin.get(url)).body.order;
  assert.equal(order.inventoryCommitted, true); assert.equal(order.balance, 42000); assert.equal(order.status, 'ENVIADO');
  const before = Object.fromEntries(['shop_orders', 'shop_order_items', 'shop_history', 'shop_payments', 'shop_warranties', 'inventory', 'owner_notifications'].map(table => [table, f.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]));
  const denied = await f.admin.patch(url).send({ status: 'ENTREGADO', publicNotes: 'No debe guardarse' });
  assert.equal(denied.status, 409); assert.match(denied.body.error, /pago completo/);
  for (const [table, rows] of Object.entries(before)) assert.deepEqual(f.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(), rows);
  assert.equal((await f.admin.post(`${url}/payments`).send({ amount: 42000, method: 'Efectivo' })).status, 200);
  const done = await f.admin.patch(url).send({ status: 'ENTREGADO' });
  assert.equal(done.status, 200, JSON.stringify(done.body)); assert.equal(done.body.order.balance, 0); assert.equal(done.body.order.shippedAt, order.shippedAt);
  assert.equal(f.db.prepare('SELECT stock FROM inventory WHERE id=?').get(product.body.item.id).stock, 0, 'No descuenta inventario dos veces');
});
