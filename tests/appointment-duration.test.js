import { publishIntakes } from './helpers/intake.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const password = 'Agenda-personalizada-pruebas-2026!';
const day = '2026-10-13';
const start = `${day}T14:00:00.000Z`; // 9:00 en Bogotá.
const minutesBetween = (a, b) => (new Date(b).getTime() - new Date(a).getTime()) / 60000;

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-duration-'));
  let clock = new Date('2026-10-12T12:00:00.000Z');
  const runtime = createApp({ dataDir, adminPassword: password, now: () => clock });
  t.after(() => {
    runtime.close();
    const target = resolve(dataDir), child = relative(resolve(tmpdir()), target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-duration-'));
    rmSync(target, { recursive: true, force: true });
  });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password })).status, 200);
  const saved = await admin.post('/api/admin/services').send({ name: 'Reparación de prueba de agenda', category: 'Pruebas', description: '', durationMinutes: 60, laborCost: 35000, warrantyDays: 30 });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  const service = saved.body.service;
  let next = 0;
  const get = async orderId => {
    const response = await admin.get(`/api/admin/orders/${orderId}`);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.order;
  };
  const book = async ({ appointmentStart = start, count = 1 } = {}) => {
    next++;
    const response = await client.post('/api/public/bookings').send({
      customer: { firstName: 'Cliente', lastName: `Agenda ${next}`, document: `100000000${next}`, phone: `300000${String(next).padStart(4, '0')}`, address: '' },
      items: Array.from({ length: count }, (_, i) => ({ serviceId: service.id, device: `Equipo ${i + 1}`, issue: 'No enciende' })),
      appointmentStart, consent: true,
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    const found = await admin.get('/api/admin/orders').query({ search: response.body.order.number });
    assert.equal(found.status, 200);
    return found.body.orders.find(o => o.number === response.body.order.number);
  };
  const approve = async (order, overrides = {}) => {
    const response = await admin.post(`/api/admin/orders/${order.id}/booking`).send({ action: 'approve', ...overrides });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.order;
  };
  const extend = (order, overrides = {}) => admin.post(`/api/admin/orders/${order.id}/extend`).send({ additionalMinutes: 60, reason: 'El diagnóstico requiere más tiempo', expectedAppointmentEnd: order.appointmentEnd, ...overrides });
  const publicSlots = async () => {
    const response = await client.get('/api/public/availability').query({ date: day, serviceIds: service.id });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.slots;
  };
  return { ...runtime, admin, client, service, book, get, approve, extend, publicSlots, advance: value => { clock = new Date(value); } };
}

test('La aprobación personaliza un bloque con varios equipos sin modificar servicios, costos ni plazos', async t => {
  const f = await fixture(t), original = await f.book({ count: 2 });
  assert.equal(original.durationMinutes, 120);
  assert.equal(original.baseDurationMinutes, 120);
  const order = await f.approve(original, { durationMinutes: 150 });
  assert.equal(order.durationMinutes, 150);
  assert.equal(minutesBetween(order.appointmentStart, order.appointmentEnd), 150);
  assert.equal(order.appointmentEnd, `${day}T16:30:00.000Z`);
  assert.equal(order.baseDurationMinutes, 120);
  assert.deepEqual(order.items, original.items, 'Conserva las duraciones, precios y estimaciones por equipo');
  assert.equal(order.total, original.total);
  const catalog = (await f.client.get('/api/public/config')).body.services.find(s => s.id === f.service.id);
  assert.equal(catalog.durationMinutes, 60, 'El servicio global sigue igual');
  const slots = await f.publicSlots();
  assert.ok(!slots.some(s => s.start >= order.appointmentStart && s.start < order.appointmentEnd), 'La agenda pública reserva todo el bloque personalizado');
  assert.ok(slots.some(s => s.start === order.appointmentEnd), 'Permite comenzar cuando finaliza el bloque');
  const tracking = await f.client.post('/api/public/track').send({ token: order.trackingToken });
  assert.equal(tracking.status, 200);
  assert.equal(tracking.body.order.durationMinutes, 150);
  assert.equal(tracking.body.order.baseDurationMinutes, 120);
  assert.equal(tracking.body.order.total, undefined, 'Personalizar tiempo no confirma un precio');
  assert.match(order.history.at(-1).note, /120 a 150 minutos/);
  const preview = await f.admin.get(`/api/admin/orders/${order.id}/availability`).query({ date: day, durationMinutes: 180 });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.durationMinutes, 180);
  assert.ok(preview.body.slots.some(s => s.start === start));
  assert.ok(preview.body.slots.every(s => minutesBetween(s.start, s.end) === 180));
  assert.equal((await f.get(order.id)).durationMinutes, 150, 'Previsualizar no cambia la orden');
  await f.admin.patch(`/api/admin/services/${f.service.id}`).send({ durationMinutes: 30, active: false });
  const savedDuration = await f.admin.get(`/api/admin/orders/${order.id}/availability`).query({ date: day });
  assert.equal(savedDuration.status, 200);
  assert.equal(savedDuration.body.durationMinutes, 150, 'Usa el bloque guardado incluso si el servicio cambia o se desactiva');
});

test('La propuesta y su aceptación conservan la duración personalizada guardada', async t => {
  const f = await fixture(t), original = await f.book();
  const proposal = await f.admin.post(`/api/admin/orders/${original.id}/booking`).send({ action: 'propose', appointmentStart: `${day}T15:00:00.000Z`, durationMinutes: 180, note: 'Necesitamos tres horas de agenda' });
  assert.equal(proposal.status, 200, JSON.stringify(proposal.body));
  assert.equal(proposal.body.order.bookingStatus, 'PROPUESTA');
  assert.equal(proposal.body.order.durationMinutes, 180);
  const proposedEnd = proposal.body.order.appointmentEnd;
  await f.admin.patch(`/api/admin/services/${f.service.id}`).send({ durationMinutes: 15, active: false });
  const accept = await f.client.post(`/api/public/proposals/${original.trackingToken}`).send({ accept: true });
  assert.equal(accept.status, 200, JSON.stringify(accept.body));
  assert.equal(accept.body.order.bookingStatus, 'APROBADA');
  assert.equal(accept.body.order.durationMinutes, 180);
  assert.equal(accept.body.order.baseDurationMinutes, 60);
  assert.equal(accept.body.order.appointmentEnd, proposedEnd);
  const confirmed = await f.approve(await f.get(original.id));
  assert.equal(confirmed.appointmentEnd, proposedEnd, 'Una aprobación sin override conserva el bloque actual');
});

test('Un conflicto revierte la ampliación y la cotización, sin modificar otras citas', async t => {
  const f = await fixture(t);
  const first = await f.approve(await f.book());
  const second = await f.approve(await f.book({ appointmentStart: first.appointmentEnd }));
  const slots = await f.publicSlots();
  const extension = await f.extend(first);
  assert.equal(extension.status, 409, JSON.stringify(extension.body));
  assert.deepEqual(await f.get(first.id), first);
  assert.deepEqual(await f.get(second.id), second);
  assert.deepEqual(await f.publicSlots(), slots);
  const quote = await f.admin.post(`/api/admin/orders/${first.id}/booking`).send({ action: 'approve', durationMinutes: 120, priceConfirmed: true, items: [{ id: first.items[0].id, laborCost: 90000 }] });
  assert.equal(quote.status, 409);
  assert.deepEqual(await f.get(first.id), first, 'La cotización también se revierte si el nuevo bloque no cabe');
});

test('La ampliación ocupa agenda, aparece en seguimiento y un reintento con fin antiguo no la duplica', async t => {
  const f = await fixture(t), original = await f.approve(await f.book(), { durationMinutes: 90 });
  const extension = await f.extend(original, { reason: 'La prueba de temperatura requiere una hora adicional' });
  assert.equal(extension.status, 200, JSON.stringify(extension.body));
  const order = extension.body.order;
  assert.equal(order.appointmentStart, original.appointmentStart);
  assert.equal(order.appointmentEnd, `${day}T16:30:00.000Z`);
  assert.equal(order.durationMinutes, 150);
  assert.equal(order.baseDurationMinutes, 60);
  assert.deepEqual(order.items, original.items);
  assert.match(order.history.at(-1).note, /60 minutos/);
  assert.match(order.history.at(-1).note, /Fin anterior:.*Nuevo fin:.*prueba de temperatura/);
  const tracking = await f.client.post('/api/public/track').send({ token: order.trackingToken });
  assert.equal(tracking.status, 200);
  assert.equal(tracking.body.order.appointmentEnd, order.appointmentEnd);
  assert.equal(tracking.body.order.durationMinutes, 150);
  assert.equal(tracking.body.order.history.at(-1).note, order.history.at(-1).note);
  const slots = await f.publicSlots();
  assert.ok(!slots.some(s => s.start >= order.appointmentStart && s.start < order.appointmentEnd));
  assert.equal((await f.extend(original)).status, 409);
  assert.deepEqual(await f.get(order.id), order, 'No agrega minutos ni historial en un reintento desactualizado');
  assert.equal((await f.extend(order, { additionalMinutes: 1440 })).status, 409, 'El total no puede exceder un día');
  assert.deepEqual(await f.get(order.id), order);
});

test('Un formulario de cita antiguo no reduce un bloque ampliado desde otro dispositivo ni cambia la cotización', async t => {
  const f = await fixture(t), original = await f.approve(await f.book());
  const extension = await f.extend(original);
  assert.equal(extension.status, 200, JSON.stringify(extension.body));
  const extended = extension.body.order;
  const slots = await f.publicSlots();
  for (const action of ['approve', 'propose', 'reject']) {
    const stale = await f.admin.post(`/api/admin/orders/${original.id}/booking`).send({
      action, appointmentStart: original.appointmentStart, durationMinutes: original.durationMinutes,
      expectedAppointmentEnd: original.appointmentEnd, priceConfirmed: true, note: 'Datos de un formulario antiguo',
      items: [{ id: original.items[0].id, laborCost: 90000, estimatedDays: 9, timelineNotes: 'No debe guardarse' }],
    });
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.match(stale.body.error, /horario ya cambió/);
    assert.deepEqual(await f.get(original.id), extended, 'Conserva precios, plazos, estado, historial y reserva ampliada');
    assert.deepEqual(await f.publicSlots(), slots, 'No libera el bloque que el otro dispositivo amplió');
  }
  const current = await f.admin.post(`/api/admin/orders/${original.id}/booking`).send({
    action: 'approve', expectedAppointmentEnd: extended.appointmentEnd, durationMinutes: extended.durationMinutes,
  });
  assert.equal(current.status, 200, JSON.stringify(current.body));
  assert.equal(current.body.order.appointmentEnd, extended.appointmentEnd, 'El formulario actualizado sí puede guardarse');
});

test('Una cita iniciada puede ampliarse hoy sin permitir crear ni reprogramar citas pasadas', async t => {
  const f = await fixture(t);
  let order = await f.approve(await f.book());
  assert.equal((await f.admin.post(`/api/admin/orders/${order.id}/payments`).send({ amount: 20000, method: 'Efectivo' })).status, 200);
  await publishIntakes(f.admin, order.id);
  const started = await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'EN PROCESO' });
  assert.equal(started.status, 200);
  order = started.body.order;
  f.advance(`${day}T15:10:00.000Z`); // Ya pasó el fin anterior, pero el nuevo fin sí es futuro.
  const extension = await f.extend(order);
  assert.equal(extension.status, 200, JSON.stringify(extension.body));
  order = extension.body.order;
  assert.equal(order.appointmentStart, start);
  assert.equal(order.appointmentEnd, `${day}T16:00:00.000Z`);
  const pending = await f.client.post('/api/public/bookings').send({ customer: { firstName: 'Otra', lastName: 'Persona', document: '998877665', phone: '3112345678' }, items: [{ serviceId: f.service.id, device: 'Control', issue: 'No carga' }], appointmentStart: start, consent: true });
  assert.equal(pending.status, 400, 'La creación mantiene el requisito de horario futuro');
  assert.equal((await f.admin.post(`/api/admin/orders/${order.id}/booking`).send({ action: 'propose', appointmentStart: start })).status, 409, 'Una cita en proceso no puede reprogramarse');
  f.advance(`${day}T16:20:00.000Z`);
  assert.equal((await f.extend(order, { additionalMinutes: 15 })).status, 409, 'El fin nuevo debe seguir siendo futuro');
  assert.deepEqual(await f.get(order.id), order);
  f.advance('2026-10-14T14:00:00.000Z');
  const previousDay = await f.extend(order);
  assert.equal(previousDay.status, 409);
  assert.match(previousDay.body.error, /mismo día/);
  assert.deepEqual(await f.get(order.id), order);
});

test('Cierre, día bloqueado y horario deshabilitado impiden ampliar sin cambiar la orden', async t => {
  const f = await fixture(t);
  const closing = await f.approve(await f.book({ appointmentStart: `${day}T22:00:00.000Z` }));
  assert.equal((await f.extend(closing, { additionalMinutes: 15 })).status, 409);
  assert.deepEqual(await f.get(closing.id), closing);
  const order = await f.approve(await f.book());
  assert.equal((await f.admin.patch('/api/admin/settings').send({ blockedDates: [day] })).status, 200);
  const blocked = await f.extend(order, { additionalMinutes: 15 });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /atención/);
  assert.deepEqual(await f.get(order.id), order);
  const settings = (await f.admin.get('/api/admin/settings')).body.settings;
  const hours = settings.workingHours.map(h => h.day === 2 ? { ...h, enabled: false } : h);
  assert.equal((await f.admin.patch('/api/admin/settings').send({ blockedDates: [], workingHours: hours })).status, 200);
  assert.equal((await f.extend(order, { additionalMinutes: 15 })).status, 409);
  assert.deepEqual(await f.get(order.id), order);
});

test('Valida entradas y autenticación; solicitudes pendientes, propuestas y trabajos cerrados no se amplían', async t => {
  const f = await fixture(t), original = await f.book();
  const url = `/api/admin/orders/${original.id}/extend`;
  const body = { additionalMinutes: 60, reason: 'Más tiempo', expectedAppointmentEnd: original.appointmentEnd };
  assert.equal((await f.client.post(url).send(body)).status, 401);
  assert.equal((await f.admin.post(url).set('Origin', 'https://ajeno.example').send(body)).status, 403);
  assert.equal((await f.admin.post('/api/admin/orders/999999/extend').send(body)).status, 404);
  assert.equal((await f.admin.post(url).send(body)).status, 409, 'Pendiente');
  for (const additionalMinutes of [0, 14, 1441, 60.5, '60', null]) assert.equal((await f.admin.post(url).send({ ...body, additionalMinutes })).status, 400);
  for (const reason of ['', '   ', 'a'.repeat(2001), null]) assert.equal((await f.admin.post(url).send({ ...body, reason })).status, 400);
  assert.equal((await f.admin.post(url).send({ additionalMinutes: 60, reason: 'Sin control de concurrencia' })).status, 400);
  for (const durationMinutes of [0, 14, 1441, 60.5, '60', null]) assert.equal((await f.admin.post(`/api/admin/orders/${original.id}/booking`).send({ action: 'approve', durationMinutes })).status, 400);
  for (const durationMinutes of ['0', '14', '1441', '60.5', 'abc']) assert.equal((await f.admin.get(`/api/admin/orders/${original.id}/availability`).query({ date: day, durationMinutes })).status, 400);
  assert.deepEqual(await f.get(original.id), original, 'Todas las entradas rechazadas conservan la orden');
  assert.equal((await f.admin.post(`/api/admin/orders/${original.id}/booking`).send({ action: 'reject' })).status, 200);
  assert.equal((await f.extend(await f.get(original.id))).status, 409, 'Rechazada');
  const proposal = await f.admin.post(`/api/admin/orders/${original.id}/booking`).send({ action: 'propose', appointmentStart: start });
  assert.equal(proposal.status, 200);
  assert.equal((await f.extend(proposal.body.order)).status, 409, 'Propuesta sin aceptar');
  let order = await f.approve(await f.get(original.id));
  assert.equal((await f.admin.post(`/api/admin/orders/${order.id}/payments`).send({ amount: order.total, method: 'Efectivo' })).status, 409, 'El precio inicial aún no permite pagar más que la revisión');
  await f.admin.post(`/api/admin/orders/${order.id}/payments`).send({ amount: 20000, method: 'Efectivo' });
  await publishIntakes(f.admin, order.id);
  assert.equal((await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'EN PROCESO' })).status, 200);
  const finalized = await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'FINALIZADO' });
  assert.equal(finalized.status, 200);
  order = finalized.body.order;
  assert.equal((await f.extend(order)).status, 409, 'Finalizado');
  assert.equal((await f.admin.post(`/api/admin/orders/${order.id}/payments`).send({ amount: order.balance, method: 'Efectivo' })).status, 200);
  const delivered = await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'ENTREGADO' });
  assert.equal(delivered.status, 200);
  assert.equal((await f.extend(delivered.body.order)).status, 409, 'Entregado');
});
