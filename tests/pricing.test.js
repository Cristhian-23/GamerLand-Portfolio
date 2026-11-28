import { publishIntakes } from './helpers/intake.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-pricing-'));
  const runtime = createApp({ dataDir, adminPassword: 'Pruebas-precios-local-2026!', now: () => new Date('2026-10-12T12:00:00Z') });
  t.after(() => { runtime.close(); assert.equal(dirname(resolve(dataDir)), resolve(tmpdir())); assert.ok(dataDir.split(/[\\/]/).at(-1).startsWith('gamerland-pricing-')); rmSync(dataDir, { recursive: true, force: true }); });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password: 'Pruebas-precios-local-2026!' })).status, 200);
  const config = (await client.get('/api/public/config')).body;
  const service = config.services[0];
  const availability = await client.get('/api/public/availability').query({ date: '2026-10-13', serviceIds: service.id });
  const result = await client.post('/api/public/bookings').send({
    customer: { firstName: 'Cliente', lastName: 'Prueba', document: '555555555', phone: '3005555555', address: '' },
    items: [{ serviceId: service.id, device: 'Consola', issue: 'Mantenimiento' }],
    appointmentStart: availability.body.slots[0].start, consent: true
  });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const order = (await admin.get('/api/admin/orders').query({ search: result.body.order.number })).body.orders[0];
  return { ...runtime, admin, client, order, config };
}

test('Se paga sólo después de aprobar y el precio desconocido admite únicamente revisión', async t => {
  const f = await fixture(t), url = `/api/admin/orders/${f.order.id}`;
  const premature = await f.admin.post(`${url}/payments`).send({ amount: 20000, method: 'Efectivo' });
  assert.ok(premature.status >= 400, JSON.stringify(premature.body));
  assert.equal((await f.admin.post(`${url}/booking`).send({ action: 'approve' })).status, 200);
  assert.equal((await f.admin.patch(url).send({ items: [{ id: f.order.items[0].id, laborCost: 150000 }] })).status, 200);
  const excessive = await f.admin.post(`${url}/payments`).send({ amount: 30000, method: 'Efectivo' });
  assert.ok(excessive.status >= 400);
  assert.equal((await f.admin.post(`${url}/payments`).send({ amount: 20000, method: 'Efectivo' })).status, 200);
  assert.ok((await f.admin.post(`${url}/payments`).send({ amount: 1000, method: 'Efectivo' })).status >= 400);
  const tracking = await f.client.post('/api/public/track').send({ token: f.order.trackingToken });
  assert.equal(tracking.body.order.priceConfirmed, false);
  assert.equal(tracking.body.order.total, undefined, 'La tarifa interna no constituye precio confirmado');
});

test('Al aprobar se puede confirmar un precio y plazo por equipo; acepta abono o pago total con tope', async t => {
  const f = await fixture(t), url = `/api/admin/orders/${f.order.id}`;
  const approval = await f.admin.post(`${url}/booking`).send({
    action: 'approve', priceConfirmed: true,
    items: [{ id: f.order.items[0].id, laborCost: 120000, complexity: 'ALTA', estimatedDays: 7, timelineNotes: 'Plazo sujeto a disponibilidad del repuesto' }]
  });
  assert.equal(approval.status, 200, JSON.stringify(approval.body));
  assert.equal(approval.body.order.priceConfirmed, true);
  assert.equal(approval.body.order.total, 120000);
  assert.equal(approval.body.order.items[0].complexity, 'ALTA');
  assert.equal(approval.body.order.items[0].estimatedDays, 7);
  assert.equal(approval.body.order.appointmentEnd, f.order.appointmentEnd, 'El plazo de entrega no altera el bloque de recepción');
  const publicTrack = await f.client.post('/api/public/track').send({ token: f.order.trackingToken });
  assert.equal(publicTrack.body.order.total, 120000);
  assert.equal(publicTrack.body.order.items[0].estimatedDays, 7);
  assert.match(publicTrack.body.order.items[0].timelineNotes, /repuesto/);
  assert.equal((await f.admin.post(`${url}/payments`).send({ amount: 50000, method: 'Daviplata' })).status, 200);
  assert.equal((await f.admin.post(`${url}/payments`).send({ amount: 70000, method: 'Efectivo' })).status, 200);
  assert.ok((await f.admin.post(`${url}/payments`).send({ amount: 1, method: 'Efectivo' })).status >= 400);
  const quoteBelowPaid = await f.admin.patch(url).send({ items: [{ id: f.order.items[0].id, laborCost: 100000 }] });
  assert.ok(quoteBelowPaid.status >= 400, 'No reduce el total por debajo de los abonos');
  const refreshed = (await f.admin.get(url)).body.order;
  assert.equal(refreshed.total, 120000, 'El cambio rechazado revierte la transacción');
});

test('Finalizar confirma la cotización y habilita el saldo del trabajo', async t => {
  const f = await fixture(t), url = `/api/admin/orders/${f.order.id}`;
  await f.admin.post(`${url}/booking`).send({ action: 'approve' });
  await f.admin.patch(url).send({ items: [{ id: f.order.items[0].id, laborCost: 80000, complexity: 'MEDIA', estimatedDays: 3 }] });
  await f.admin.post(`${url}/payments`).send({ amount: 20000, method: 'Efectivo' });
  await publishIntakes(f.admin, f.order.id);
  assert.equal((await f.admin.patch(url).send({ status: 'EN PROCESO' })).status, 200);
  const finalized = await f.admin.patch(url).send({ status: 'FINALIZADO' });
  assert.equal(finalized.status, 200, JSON.stringify(finalized.body));
  assert.equal(finalized.body.order.priceConfirmed, true);
  const tracking = await f.client.post('/api/public/track').send({ token: f.order.trackingToken });
  assert.equal(tracking.body.order.total, 80000);
  assert.equal(tracking.body.order.balance, 60000);
  assert.equal((await f.admin.post(`${url}/payments`).send({ amount: 60000, method: 'Transferencia' })).status, 200);
});
