import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { publishIntakes } from './helpers/intake.js';

const ok = (response, status = 200) => { assert.equal(response.status, status, JSON.stringify(response.body)); return response.body.order; };
async function fixture(t, { priceConfirmed = false, laborCost = 80000 } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-order-items-'));
  const runtime = createApp({ dataDir, adminPassword: 'Pruebas-equipos-local-2026!', now: () => new Date('2026-10-12T12:00:00Z') });
  t.after(() => { runtime.close(); assert.equal(dirname(resolve(dataDir)), resolve(tmpdir())); assert.ok(dataDir.split(/[\\/]/).at(-1).startsWith('gamerland-order-items-')); rmSync(dataDir, { recursive: true, force: true }); });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password: 'Pruebas-equipos-local-2026!' })).status, 200);
  const service = (await client.get('/api/public/config')).body.services[0];
  const order = ok(await admin.post('/api/admin/orders').send({ customer: { firstName: 'Cliente', lastName: 'Prueba', document: '777001111', phone: '3007771111' },
    items: [{ serviceId: service.id, device: 'Consola original', issue: 'Mantenimiento', laborCost }], appointmentStart: '2026-10-13T14:00:00Z', priceConfirmed }), 201);
  const url = `/api/admin/orders/${order.id}`;
  const extra = (values = {}) => ({ serviceId: service.id, device: 'Control adicional', issue: 'Revisión de botones', ...values });
  return { ...runtime, admin, client, service, order, url, extra, get: async () => ok(await admin.get(url)), track: async () => ok(await client.post('/api/public/track').send({ token: order.trackingToken })) };
}

test('Añadir equipos conserva número, cliente, seguimiento y bloque; genera códigos consecutivos e historial público', async t => {
  const f = await fixture(t), before = f.order;
  const added = ok(await f.admin.post(`${f.url}/items`).send({ items: [f.extra({ laborCost: 654321 })], reason: 'El cliente entregó también su control', priceConfirmed: false }), 201);
  for (const key of ['id', 'number', 'trackingToken', 'appointmentStart', 'appointmentEnd', 'durationMinutes', 'status']) assert.equal(added[key], before[key], key);
  assert.equal(added.customer.id, before.customer.id);
  assert.equal(added.items.length, 2); assert.deepEqual(added.items[0], before.items[0]);
  assert.equal(added.items[1].code, `${before.number}-P02`); assert.equal(added.items[1].intake.status, 'PENDIENTE');
  assert.equal(added.baseDurationMinutes, before.baseDurationMinutes + f.service.durationMinutes);
  const tracked = await f.track(); assert.equal(tracked.items.length, 2); assert.equal(tracked.total, undefined); assert.equal(tracked.items[1].laborCost, undefined);
  assert.ok(tracked.history.some(entry => /El cliente entregó también su control/.test(entry.note)));
  assert.ok(!JSON.stringify(tracked).includes('654321'), 'El precio interno del equipo nuevo no se publica si está pendiente');
  const again = ok(await f.admin.post(`${f.url}/items`).send({ items: [f.extra()], reason: 'Otro control de la misma visita' }), 201);
  assert.equal(again.items[2].code, `${before.number}-P03`); assert.equal(new Set(again.items.map(item => item.code)).size, 3);
});

test('Añadir equipos valida autenticación, motivo, servicios y límite sin dejar cambios parciales', async t => {
  const f = await fixture(t), payload = { items: [f.extra()], reason: 'Equipo adicional' };
  assert.equal((await f.client.post(`${f.url}/items`).send(payload)).status, 401);
  assert.equal((await f.admin.post(`${f.url}/items`).set('Origin', 'https://otro.example').send(payload)).status, 403);
  assert.equal((await f.admin.post(`${f.url}/items`).send({ items: payload.items, reason: '' })).status, 400);
  assert.equal((await f.admin.post(`${f.url}/items`).send({ items: [f.extra(), f.extra({ serviceId: 999999 })], reason: 'Servicio inválido' })).status, 400);
  assert.equal((await f.admin.post(`${f.url}/items`).send({ items: Array.from({ length: 20 }, () => f.extra()), reason: 'Supera límite' })).status, 400);
  assert.equal((await f.admin.post(`${f.url}/items`).send({ items: Array.from({ length: 10 }, () => f.extra({ laborCost: 10_000_000_000 })), reason: 'Importe excede el máximo' })).status, 400);
  assert.deepEqual(await f.get(), f.order, 'Se conserva toda la orden y su historial');
});

test('En proceso admite nuevos equipos y sus fotos; no permite finalizar sin compartir la revisión inicial', async t => {
  const f = await fixture(t);
  await publishIntakes(f.admin, f.order.id);
  ok(await f.admin.post(`${f.url}/payments`).send({ amount: 20000, method: 'Efectivo' }));
  ok(await f.admin.patch(f.url).send({ status: 'EN PROCESO' }));
  const added = ok(await f.admin.post(`${f.url}/items`).send({ items: [f.extra()], reason: 'Se suma un control a la visita' }), 201);
  assert.equal(added.status, 'EN PROCESO');
  const blocked = await f.admin.patch(f.url).send({ status: 'FINALIZADO' });
  assert.equal(blocked.status, 409); assert.match(blocked.body.error, /revisión inicial/);
  assert.equal((await f.get()).finalizedAt, null);
  await publishIntakes(f.admin, f.order.id);
  const tracked = await f.track(); assert.equal(tracked.items[1].intake.status, 'COMPARTIDA'); assert.equal(tracked.items[1].intake.photos.length, 1);
  assert.equal((await f.client.get(tracked.items[1].intake.photos[0].url)).status, 200);
  const finalized = ok(await f.admin.patch(f.url).send({ status: 'FINALIZADO' })); assert.equal(finalized.items.length, 2);
});

test('Equipo sin precio deja total pendiente aun con abonos previos de mantenimiento; preserva pagos y permite continuar', async t => {
  const f = await fixture(t, { priceConfirmed: true });
  const paid = ok(await f.admin.post(`${f.url}/payments`).send({ amount: 60000, method: 'Efectivo' }));
  const added = ok(await f.admin.post(`${f.url}/items`).send({ items: [f.extra({ laborCost: 456789 })], reason: 'El control requiere diagnóstico y aún no tiene precio', priceConfirmed: false }), 201);
  assert.equal(added.priceConfirmed, false); assert.deepEqual(added.payments, paid.payments);
  const tracked = await f.track(); assert.equal(tracked.paid, 60000); assert.equal(tracked.total, undefined);
  assert.ok(!JSON.stringify(tracked).includes('456789')); assert.ok(tracked.history.some(entry => /Precio confirmado anterior/.test(entry.note)));
  assert.equal((await f.admin.post(`${f.url}/payments`).send({ amount: 1, method: 'Efectivo' })).status, 409);
  ok(await f.admin.patch(f.url).send({ publicNotes: 'Se está revisando el control adicional.' }));
  await publishIntakes(f.admin, f.order.id);
  ok(await f.admin.patch(f.url).send({ status: 'EN PROCESO' }));
  const finalized = ok(await f.admin.patch(f.url).send({ status: 'FINALIZADO', items: [{ id: added.items[1].id, laborCost: 20000 }], priceChangeReason: 'Diagnóstico completo; se confirmó reparación básica' }));
  assert.equal(finalized.total, 100000); assert.equal(finalized.balance, 40000); assert.equal(finalized.paid, 60000);
});

test('Los ajustes publicados exigen motivo, muestran antes y después y conservan saldo a favor sin inventar reembolsos', async t => {
  const f = await fixture(t, { priceConfirmed: true });
  const paid = ok(await f.admin.post(`${f.url}/payments`).send({ amount: 70000, method: 'Efectivo' }));
  assert.equal((await f.admin.patch(f.url).send({ items: [{ id: f.order.items[0].id, laborCost: 90000 }] })).status, 400);
  assert.equal((await f.get()).total, 80000);
  const increase = ok(await f.admin.patch(f.url).send({ items: [{ id: f.order.items[0].id, laborCost: 90000 }], priceChangeReason: 'Se requiere limpieza adicional' }));
  assert.equal(increase.total, 90000); assert.ok(increase.history.at(-1).note.includes('Total anterior:')); assert.ok(increase.history.at(-1).note.includes('Se requiere limpieza adicional'));
  const credit = ok(await f.admin.patch(f.url).send({ items: [{ id: f.order.items[0].id, laborCost: 50000 }], priceChangeReason: 'Parte del trabajo no se pudo completar' }));
  assert.equal(credit.balance, 0); assert.equal(credit.credit, 20000); assert.equal(credit.paid, 70000); assert.deepEqual(credit.payments, paid.payments);
  const tracked = await f.track(); assert.equal(tracked.credit, 20000); assert.equal(tracked.balance, 0); assert.ok(tracked.history.at(-1).note.includes('No se registró un reembolso automático'));
  await publishIntakes(f.admin, f.order.id); ok(await f.admin.patch(f.url).send({ status: 'EN PROCESO' }));
  ok(await f.admin.patch(f.url).send({ status: 'FINALIZADO' }));
  const adjusted = ok(await f.admin.patch(f.url).send({ items: [{ id: f.order.items[0].id, laborCost: 60000 }], priceChangeReason: 'Ajuste acordado antes de entregar' }));
  assert.equal(adjusted.credit, 10000);
  const delivered = ok(await f.admin.patch(f.url).send({ status: 'ENTREGADO' })); assert.equal(delivered.credit, 10000); assert.equal(delivered.payments.length, 1);
  const invoice = await f.client.get(`/api/public/invoice/${f.order.trackingToken}`);
  assert.equal(invoice.status, 200); assert.match(invoice.headers['content-type'], /application\/pdf/); assert.ok(invoice.body.length > 1000);
  assert.equal((await f.admin.patch(f.url).send({ items: [{ id: delivered.items[0].id, laborCost: 80000 }], priceChangeReason: 'No debe editar un trabajo entregado' })).status, 409);
});

test('El medio de pago elegido por el cliente registra recargo, motivo y total público sin duplicar eventos al reintentar', async t => {
  const f = await fixture(t, { priceConfirmed: true }), endpoint = `/api/public/orders/${f.order.trackingToken}/payment-channel`;
  const linked = ok(await f.client.post(endpoint).send({ paymentChannel: 'LINK' }));
  assert.equal(linked.total, 84000); assert.equal(linked.paymentFee, 4000); assert.equal(linked.balance, 84000);
  assert.match(linked.history.at(-1).note, /El cliente seleccionó link de pago/); assert.match(linked.history.at(-1).note, /Total anterior/); assert.match(linked.history.at(-1).note, /5%/);
  const retry = ok(await f.client.post(endpoint).send({ paymentChannel: 'LINK' })); assert.deepEqual(retry.history, linked.history);
  const cash = ok(await f.client.post(endpoint).send({ paymentChannel: 'CASH' })); assert.equal(cash.total, 80000); assert.match(cash.history.at(-1).note, /El cliente seleccionó efectivo/);
  const key = ok(await f.client.post(endpoint).send({ paymentChannel: 'KEY' })); assert.equal(key.total, 80000); assert.match(key.history.at(-1).note, /Medio de pago actualizado/); assert.match(key.history.at(-1).note, /Bre-B/);
  const paid = ok(await f.admin.post(`${f.url}/payments`).send({ amount: 20000, method: 'Efectivo' }));
  assert.equal((await f.client.post(endpoint).send({ paymentChannel: 'LINK' })).status, 409); assert.deepEqual(await f.get(), paid, 'El intento bloqueado no modifica pagos, medio ni historial');
});

test('Cambiar el medio del precio pendiente conserva privacidad y el recargo admin de una cotización visible exige motivo', async t => {
  const f = await fixture(t, { laborCost: 765432 });
  const pending = ok(await f.client.post(`/api/public/orders/${f.order.trackingToken}/payment-channel`).send({ paymentChannel: 'LINK' }));
  assert.equal(pending.total, undefined); assert.equal(pending.paymentFee, undefined); assert.equal(pending.items[0].laborCost, undefined);
  assert.equal(pending.diagnosticPaymentTotal, 21000); assert.match(pending.history.at(-1).note, /El cliente seleccionó link de pago/); assert.match(pending.history.at(-1).note, /total queda pendiente/);
  assert.ok(!JSON.stringify(pending).includes('765432')); assert.ok(!JSON.stringify(pending).includes('803704'));
  const confirmed = ok(await f.admin.patch(f.url).send({ priceConfirmed: true }));
  assert.equal((await f.admin.patch(f.url).send({ paymentChannel: 'CASH' })).status, 400); assert.deepEqual(await f.get(), confirmed);
  const changed = ok(await f.admin.patch(f.url).send({ paymentChannel: 'CASH', priceChangeReason: 'El cliente decidió pagar en efectivo, sin recargo' }));
  assert.equal(changed.total, 765432); assert.equal(changed.paymentFee, 0); assert.match(changed.history.at(-1).note, /sin recargo/);
  const sameTotal = ok(await f.admin.patch(f.url).send({ paymentChannel: 'KEY' })); assert.match(sameTotal.history.at(-1).note, /La tienda actualizó el medio de pago/);
});

test('Finalizado o entregado no admiten equipos y el rechazo conserva inventario, entrega y garantía', async t => {
  const f = await fixture(t, { priceConfirmed: true });
  await publishIntakes(f.admin, f.order.id); ok(await f.admin.post(`${f.url}/payments`).send({ amount: 20000, method: 'Efectivo' }));
  ok(await f.admin.patch(f.url).send({ status: 'EN PROCESO' }));
  const finalized = ok(await f.admin.patch(f.url).send({ status: 'FINALIZADO' }));
  assert.equal((await f.admin.post(`${f.url}/items`).send({ items: [f.extra()], reason: 'Nueva visita' })).status, 409);
  assert.deepEqual(await f.get(), finalized);
  ok(await f.admin.post(`${f.url}/payments`).send({ amount: finalized.balance, method: 'Efectivo' }));
  const delivered = ok(await f.admin.patch(f.url).send({ status: 'ENTREGADO' }));
  const stockBefore = f.db.prepare('SELECT id,stock FROM inventory ORDER BY id').all();
  assert.equal((await f.admin.post(`${f.url}/items`).send({ items: [f.extra()], reason: 'Nueva visita' })).status, 409);
  assert.deepEqual(await f.get(), delivered); assert.deepEqual(f.db.prepare('SELECT id,stock FROM inventory ORDER BY id').all(), stockBefore);
  assert.ok(delivered.items[0].warrantyUntil); assert.equal((await f.get()).items[0].warrantyUntil, delivered.items[0].warrantyUntil);
});
