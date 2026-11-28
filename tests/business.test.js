import { publishIntakes } from './helpers/intake.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const password = 'Prueba-local-segura-2026!';
const instant = new Date('2026-10-12T12:00:00.000Z');
async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-test-'));
  const runtime = createApp({ dataDir, adminPassword: password, publicUrl: 'http://localhost:5173', now: () => new Date(instant) });
  t.after(() => { runtime.close(); assert.equal(dirname(resolve(dataDir)), resolve(tmpdir())); assert.ok(dataDir.split(/[\\/]/).at(-1).startsWith('gamerland-test-')); rmSync(dataDir, { recursive: true, force: true }); });
  const admin = request.agent(runtime.app), publicClient = request(runtime.app);
  const login = await admin.post('/api/auth/login').send({ password });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const config = await publicClient.get('/api/public/config');
  assert.equal(config.status, 200);
  const service = config.body.services[0];
  assert.ok(service, 'Hay un catálogo inicial editable');
  return { ...runtime, admin, publicClient, service, config: config.body, dataDir };
}
async function availability(f, date = '2026-10-13', serviceIds = [f.service.id]) {
  const result = await f.publicClient.get('/api/public/availability').query({ date, serviceIds: serviceIds.join(',') });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.ok(result.body.slots.length, 'El horario inicial ofrece al menos un bloque futuro');
  return result.body;
}
async function booking(f, overrides = {}) {
  const slots = await availability(f);
  const response = await f.publicClient.post('/api/public/bookings').send({
    customer: { firstName: 'Ana', lastName: 'López', document: '1234567890', phone: '3001234567', address: 'Villa Ejemplo, zona urbana' },
    items: [{ serviceId: f.service.id, device: 'Consola', brand: 'Sony', model: 'PS5', serial: 'SER-PRIVADO', issue: 'Se apaga al jugar' }],
    appointmentStart: slots.slots[0].start, deliveryRequested: false, deliveryAddress: '', deliveryNotes: '', consent: true, ...overrides
  });
  assert.ok([200, 201].includes(response.status), JSON.stringify(response.body));
  assert.ok(response.body.order.number);
  assert.ok(response.body.trackingToken || response.body.order.trackingToken);
  const responseOrder = response.body.order;
  const result = await f.admin.get('/api/admin/orders').query({ search: responseOrder.number });
  assert.equal(result.status, 200);
  return result.body.orders.find(order => order.number === responseOrder.number);
}

test('El panel y las fotos requieren autorización; el seguimiento omite datos privados y precio inicial', async t => {
  const f = await fixture(t);
  for (const path of ['/api/admin/orders', '/api/admin/customers', '/api/admin/settings', '/api/admin/export', '/api/admin/evidence/1']) {
    assert.equal((await f.publicClient.get(path)).status, 401, path);
  }
  const order = await booking(f);
  assert.equal((await f.publicClient.post('/api/public/track').send({ number: order.number, identity: 'no-coincide' })).status, 404);
  const response = await f.publicClient.post('/api/public/track').send({ number: order.number, identity: '1234567890' });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const serialized = JSON.stringify(response.body);
  for (const privateValue of ['SER-PRIVADO', '1234567890', '3001234567', 'Villa Ejemplo, zona urbana']) assert.ok(!serialized.includes(privateValue), `No filtra ${privateValue}`);
  assert.equal(response.body.order.total, undefined, 'No cotiza antes de finalizar');
  assert.equal(response.body.order.internalNotes, undefined);
  const lookup = await f.publicClient.post('/api/public/customer-lookup').send({ document: '123456789' });
  assert.equal(lookup.status, 200);
  assert.equal(lookup.body.customer, null);
  const matched = await f.publicClient.post('/api/public/customer-lookup').send({ document: '1.234.567.890' });
  assert.equal(matched.body.customer.firstName, 'Ana');
  assert.equal(matched.body.customer.phone, '573001234567');
  assert.equal((await f.admin.patch('/api/admin/settings').set('Origin', 'https://ajeno.example').send({ businessName: 'Cambiar' })).status, 403, 'Bloquea mutación de origen ajeno');
});

test('Solicitudes coincidentes requieren aprobación y la segunda no puede ocupar el mismo bloque', async t => {
  const f = await fixture(t);
  const first = await booking(f);
  const second = await booking(f, { customer: { firstName: 'Luis', lastName: 'Pérez', document: '987654321', phone: '3101111111', address: '' } });
  assert.equal(first.appointmentStart, second.appointmentStart);
  assert.equal(first.bookingStatus, 'PENDIENTE');
  const approve = await f.admin.post(`/api/admin/orders/${first.id}/booking`).send({ action: 'approve' });
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  const collision = await f.admin.post(`/api/admin/orders/${second.id}/booking`).send({ action: 'approve' });
  assert.equal(collision.status, 409);
  const available = await availability(f);
  assert.ok(!available.slots.some(slot => slot.start === first.appointmentStart));
  const other = available.slots[0];
  const proposal = await f.admin.post(`/api/admin/orders/${second.id}/booking`).send({ action: 'propose', appointmentStart: other.start, note: 'Horario alternativo' });
  assert.equal(proposal.status, 200, JSON.stringify(proposal.body));
  assert.equal(proposal.body.order.bookingStatus, 'PROPUESTA');
  const accepted = await f.publicClient.post(`/api/public/proposals/${second.trackingToken}`).send({ accept: true });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(accepted.body.order.bookingStatus, 'APROBADA');
});

test('El calendario respeta suma de equipos, fechas pasadas y días bloqueados', async t => {
  const f = await fixture(t);
  const one = await availability(f), two = await availability(f, '2026-10-13', [f.service.id, f.service.id]);
  assert.equal(two.durationMinutes, one.durationMinutes * 2);
  const past = await f.publicClient.get('/api/public/availability').query({ date: '2026-10-01', serviceIds: f.service.id });
  assert.ok(past.status === 400 || past.body.slots?.length === 0);
  const updated = await f.admin.patch('/api/admin/settings').send({ blockedDates: ['2026-10-13'] });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  const blocked = await f.publicClient.get('/api/public/availability').query({ date: '2026-10-13', serviceIds: f.service.id });
  assert.equal(blocked.status, 200);
  assert.equal(blocked.body.slots.length, 0);
});

test('Abono, partes, entrega, factura y garantía operan sin duplicar caja ni consumo', async t => {
  const f = await fixture(t), order = await booking(f);
  assert.equal((await f.admin.post(`/api/admin/orders/${order.id}/booking`).send({ action: 'approve' })).status, 200);
  await publishIntakes(f.admin, order.id);
  const withoutDeposit = await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'EN PROCESO' });
  assert.ok(withoutDeposit.status >= 400, 'Revisión debe quedar abonada antes de trabajar');
  const paid = await f.admin.post(`/api/admin/orders/${order.id}/payments`).send({ amount: 20000, method: 'EFECTIVO' });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal((await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'EN PROCESO' })).status, 200);
  const partResponse = await f.admin.post('/api/admin/inventory').send({ stockManaged: true, sku: 'REP-001', name: 'Ventilador', category: 'REPUESTO', cost: 10000, markup: 50, stock: 3, minStock: 1 });
  assert.ok([200, 201].includes(partResponse.status), JSON.stringify(partResponse.body));
  const part = partResponse.body.item;
  const priced = await f.admin.patch(`/api/admin/orders/${order.id}`).send({
    internalNotes: 'NOTA-PRIVADA', publicNotes: 'Ventilador reemplazado',
    items: [{ id: order.items[0].id, laborCost: 40000, warrantyDays: 30, notes: 'Reparación realizada', partLines: [{ inventoryId: part.id, name: part.name, quantity: 1, unitCost: 10000, unitPrice: 15000 }] }]
  });
  assert.equal(priced.status, 200, JSON.stringify(priced.body));
  const finalized = await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'FINALIZADO' });
  assert.equal(finalized.status, 200, JSON.stringify(finalized.body));
  assert.equal(finalized.body.order.total, 55000);
  assert.equal(finalized.body.order.balance, 35000);
  const balancePaid = await f.admin.post(`/api/admin/orders/${order.id}/payments`).send({ amount: 35000, method: 'TRANSFERENCIA' });
  assert.equal(balancePaid.status, 200, JSON.stringify(balancePaid.body));
  const delivered = await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'ENTREGADO' });
  assert.equal(delivered.status, 200, JSON.stringify(delivered.body));
  await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'ENTREGADO' });
  const inventory = await f.admin.get('/api/admin/inventory');
  assert.equal(inventory.body.inventory.find(item => item.id === part.id).stock, 2, 'Entregar nuevamente no duplica consumo');
  const dashboard = await f.admin.get('/api/admin/dashboard').query({ from: '2026-10-12', to: '2026-10-13' });
  assert.equal(dashboard.status, 200, JSON.stringify(dashboard.body));
  assert.equal(dashboard.body.stats.income, 55000, 'Abono y saldo suman una vez');
  assert.equal(dashboard.body.stats.partCosts, 10000);
  assert.equal(dashboard.body.stats.profit, 45000);
  const publicTrack = await f.publicClient.post('/api/public/track').send({ token: order.trackingToken });
  assert.equal(publicTrack.body.order.total, 55000);
  assert.ok(!JSON.stringify(publicTrack.body).includes('NOTA-PRIVADA'));
  const invoice = await f.publicClient.get(`/api/public/invoice/${order.trackingToken}`);
  assert.equal(invoice.status, 200);
  assert.match(invoice.headers['content-type'], /application\/pdf/);
  assert.ok(invoice.body.length > 1000);
  const valid = await f.admin.post('/api/admin/warranties').send({ orderId: order.id, itemId: order.items[0].id, description: 'Reaparece la falla del ventilador', related: true });
  assert.ok([200, 201].includes(valid.status), JSON.stringify(valid.body));
  const unrelated = await f.admin.post('/api/admin/warranties').send({ orderId: order.id, itemId: order.items[0].id, description: 'Golpe posterior', related: false });
  assert.ok(unrelated.status >= 400);
});

test('Venta y gastos se contabilizan con costo congelado y no permiten stock negativo', async t => {
  const f = await fixture(t);
  const created = await f.admin.post('/api/admin/inventory').send({ stockManaged: true, sku: 'MER-001', name: 'Cable HDMI', category: 'MERCANCIA', cost: 10000, markup: 40, stock: 2, minStock: 1 });
  assert.ok([200, 201].includes(created.status), JSON.stringify(created.body));
  const item = created.body.item;
  assert.equal(item.price, 14000);
  const excessive = await f.admin.post('/api/admin/sales').send({ items: [{ inventoryId: item.id, quantity: 3, unitPrice: 14000 }], method: 'EFECTIVO', date: '2026-10-12' });
  assert.ok(excessive.status >= 400);
  const sale = await f.admin.post('/api/admin/sales').send({ items: [{ inventoryId: item.id, quantity: 2, unitPrice: 14000 }], method: 'EFECTIVO', date: '2026-10-12' });
  assert.ok([200, 201].includes(sale.status), JSON.stringify(sale.body));
  const expense = await f.admin.post('/api/admin/expenses').send({ description: 'Insumos de limpieza', category: 'INSUMOS', amount: 3000, date: '2026-10-12' });
  assert.ok([200, 201].includes(expense.status), JSON.stringify(expense.body));
  await f.admin.patch(`/api/admin/inventory/${item.id}`).send({ cost: 20000 });
  const dashboard = await f.admin.get('/api/admin/dashboard').query({ from: '2026-10-12', to: '2026-10-12' });
  assert.equal(dashboard.body.stats.income, 28000);
  assert.equal(dashboard.body.stats.partCosts, 20000, 'Historial mantiene costo original');
  assert.equal(dashboard.body.stats.expenses, 3000);
  assert.equal(dashboard.body.stats.profit, 5000);
});

test('Rechaza archivos ejecutables y no publica evidencias privadas', async t => {
  const f = await fixture(t), order = await booking(f);
  const fake = await f.admin.post(`/api/admin/orders/${order.id}/evidence`).attach('photos', Buffer.from('<script>alert(1)</script>'), { filename: 'fake.png', contentType: 'image/png' });
  assert.ok(fake.status >= 400);
  // PNG real 1x1: firma y contenido conocidos; no se confía en la extensión del archivo.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0ioAAAAASUVORK5CYII=', 'base64');
  const upload = await f.admin.post(`/api/admin/orders/${order.id}/evidence`).field('caption', 'Interior del equipo').field('visible', 'false').attach('photos', png, 'evidence.png');
  assert.ok([200, 201].includes(upload.status), JSON.stringify(upload.body));
  const evidence = upload.body.order.evidence[0];
  assert.ok(evidence.id);
  assert.equal((await f.publicClient.get(`/api/public/evidence/${evidence.id}`).query({ token: order.trackingToken })).status, 404);
  assert.equal((await f.admin.get(`/api/admin/evidence/${evidence.id}`)).status, 200);
  const tracking = await f.publicClient.post('/api/public/track').send({ token: order.trackingToken });
  assert.equal(tracking.body.order.evidence.length, 0);
});
