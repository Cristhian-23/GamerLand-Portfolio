import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { getOrder, appointmentState } from '../server/domain.js';

const password = 'Recordatorios-citas-pruebas-2026!';
const day = '2026-10-13', start = `${day}T14:00:00.000Z`;
const nextStart = `${day}T18:00:00.000Z`;
const expected = order => ({ expectedAppointmentStart: order.appointmentStart, expectedAppointmentEnd: order.appointmentEnd });
async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-appointments-'));
  let clock = new Date('2026-10-12T12:00:00.000Z');
  const runtime = createApp({ dataDir, adminPassword: password, now: () => clock });
  t.after(() => {
    runtime.close();
    const target = resolve(dataDir), child = relative(resolve(tmpdir()), target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-appointments-'));
    rmSync(target, { recursive: true, force: true });
  });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password })).status, 200);
  const saved = await admin.post('/api/admin/services').send({ name: 'Mantenimiento prueba recordatorios', category: 'Pruebas', durationMinutes: 60, laborCost: 60000, warrantyDays: 45 });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  const service = saved.body.service;
  let counter = 0;
  const get = async id => (await admin.get(`/api/admin/orders/${id}`)).body.order;
  const book = async (overrides = {}) => {
    const response = await client.post('/api/public/bookings').send({
      customer: { firstName: 'Cliente', lastName: 'Agenda', document: `9999900${++counter}`, phone: '3151111111', address: '' },
      items: [{ serviceId: service.id, device: 'PS5', issue: 'Mantenimiento preventivo' }], appointmentStart: start, consent: true, ...overrides,
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    const found = await admin.get('/api/admin/orders').query({ search: response.body.order.number });
    return found.body.orders.find(order => order.number === response.body.order.number);
  };
  const approve = async (order, overrides = {}) => {
    const response = await admin.post(`/api/admin/orders/${order.id}/booking`).send({ action: 'approve', ...overrides });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.order;
  };
  const clientAction = (order, action, overrides = {}) => client.post(`/api/public/orders/${order.trackingToken}/appointment`).send({ action, ...expected(order), ...overrides });
  const shopAction = (order, action, overrides = {}) => admin.post(`/api/admin/orders/${order.id}/appointment`).send({ action, ...expected(order), ...overrides });
  const slots = (order, date = day) => client.get(`/api/public/orders/${order.trackingToken}/appointment/availability`).query({ date });
  return { ...runtime, admin, client, service, get, book, approve, clientAction, shopAction, slots,
    advance: value => { clock = new Date(value); } };
}

test('El cliente confirma con token privado y la hora inyectada; los reintentos no duplican el historial', async t => {
  const f = await fixture(t), order = await f.approve(await f.book());
  assert.equal(order.appointment.reminderAt, `${day}T13:45:00.000Z`);
  assert.equal(order.appointment.graceDeadline, `${day}T14:10:00.000Z`);
  assert.equal(order.appointment.canConfirm, true);
  const response = await f.clientAction(order, 'confirm');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.order.appointment.confirmedAt, '2026-10-12T12:00:00.000Z');
  assert.equal(response.body.order.appointment.reminderEligible, true, 'Confirmar asistencia no elimina el recordatorio');
  assert.equal(response.body.order.internalNotes, undefined);
  assert.equal(response.body.order.customer.document, undefined);
  const repeated = await f.clientAction(order, 'confirm');
  assert.equal(repeated.status, 200);
  assert.deepEqual(repeated.body.order.history, response.body.order.history);
  assert.equal(repeated.body.order.appointment.confirmedAt, response.body.order.appointment.confirmedAt);
});

test('Sólo el token secreto de la orden permite modificarla; origen, sesión y horario anterior se validan', async t => {
  const f = await fixture(t), order = await f.approve(await f.book());
  const invalid = 'x'.repeat(43);
  assert.equal((await f.client.get(`/api/public/orders/${invalid}/appointment/availability`).query({ date: day })).status, 404);
  assert.equal((await f.client.post(`/api/public/orders/${invalid}/appointment`).send({ action: 'confirm', ...expected(order) })).status, 404);
  assert.equal((await f.client.post(`/api/public/orders/${order.trackingToken}/appointment`).set('Origin', 'https://evil.example').send({ action: 'confirm', ...expected(order) })).status, 403);
  assert.equal((await f.client.post(`/api/admin/orders/${order.id}/appointment`).send({ action: 'arrive', ...expected(order) })).status, 401);
  assert.equal((await f.clientAction(order, 'confirm', { expectedAppointmentStart: nextStart })).status, 409);
  assert.equal((await f.clientAction(order, 'confirm', { expectedAppointmentEnd: `${day}T16:00:00.000Z` })).status, 409);
  assert.equal((await f.client.post(`/api/public/orders/${order.trackingToken}/appointment`).send({ action: 'confirm' })).status, 400);
  assert.deepEqual(await f.get(order.id), order);
});

test('Reagendar libera el bloque anterior y conserva identidad, duración personalizada, equipos, precios y pagos', async t => {
  const f = await fixture(t), original = await f.approve(await f.book(), { durationMinutes: 120, priceConfirmed: true });
  assert.equal((await f.admin.post(`/api/admin/orders/${original.id}/payments`).send({ amount: 20000, method: 'Bre-B' })).status, 200);
  assert.equal((await f.clientAction(original, 'confirm')).status, 200);
  await f.admin.patch(`/api/admin/services/${f.service.id}`).send({ durationMinutes: 15, active: false });
  const before = await f.get(original.id), preview = await f.slots(before);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.durationMinutes, 120, 'No se recalcula desde el servicio modificado');
  assert.ok(preview.body.slots.some(slot => slot.start === start), 'Excluye únicamente el bloque de la misma orden');
  const response = await f.clientAction(before, 'reschedule', { appointmentStart: nextStart });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const updated = await f.get(before.id);
  assert.equal(updated.bookingStatus, 'PENDIENTE');
  assert.equal(updated.status, 'RECIBIDO');
  assert.equal(updated.number, before.number);
  assert.equal(updated.trackingToken, before.trackingToken);
  assert.equal(updated.customer.id, before.customer.id);
  assert.equal(updated.durationMinutes, before.durationMinutes);
  assert.equal(updated.appointmentEnd, `${day}T20:00:00.000Z`);
  assert.equal(updated.appointment.confirmedAt, null);
  assert.equal(updated.priceConfirmed, true);
  assert.equal(updated.total, before.total);
  assert.deepEqual(updated.payments, before.payments);
  assert.deepEqual(updated.items, before.items);
  assert.match(updated.history.at(-1).note, /Horario anterior:.*Nuevo horario solicitado:.*pendiente de aprobación/s);
  const publicSlots = await f.client.get('/api/public/availability').query({ date: day, serviceIds: 1 });
  assert.ok(publicSlots.body.slots.some(slot => slot.start === start), 'La reserva aprobada anterior ya no ocupa agenda');
  assert.equal((await f.clientAction(before, 'reschedule', { appointmentStart: `${day}T19:00:00.000Z` })).status, 409, 'El formulario antiguo no puede mover la cita nueva');
});

test('Conflictos, bloqueos y horarios inválidos revierten toda la reagenda sin modificar las órdenes', async t => {
  const f = await fixture(t), order = await f.approve(await f.book());
  const other = await f.approve(await f.book({ appointmentStart: nextStart }));
  for (const appointmentStart of [nextStart, `${day}T13:30:00.000Z`, `${day}T14:15:00.000Z`, '2026-10-11T14:00:00.000Z', start]) {
    const response = await f.clientAction(order, 'reschedule', { appointmentStart });
    assert.ok([400, 409].includes(response.status), JSON.stringify(response.body));
    assert.deepEqual(await f.get(order.id), order);
    assert.deepEqual(await f.get(other.id), other);
  }
  assert.equal((await f.admin.post('/api/admin/agenda-blocks').send({ date: day, start: '15:00', end: '16:00', note: 'Bloqueo personal' })).status, 201);
  assert.equal((await f.clientAction(order, 'reschedule', { appointmentStart: `${day}T20:00:00.000Z` })).status, 409);
  assert.deepEqual(await f.get(order.id), order);
});

test('La tienda sólo cancela la cita presencial después de 10 minutos y la cancelación es idempotente', async t => {
  const f = await fixture(t), order = await f.approve(await f.book());
  f.advance(`${day}T14:09:59.999Z`);
  assert.equal((await f.get(order.id)).appointment.noShowEligible, false);
  assert.equal((await f.shopAction(order, 'no-show')).status, 409);
  f.advance(`${day}T14:10:00.000Z`);
  assert.equal((await f.get(order.id)).appointment.noShowEligible, true);
  const response = await f.shopAction(order, 'no-show');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const cancelled = response.body.order;
  assert.equal(cancelled.bookingStatus, 'CANCELADA');
  assert.equal(cancelled.status, 'RECIBIDO');
  assert.equal(cancelled.appointment.cancellationReason, 'NO_ASISTIO');
  assert.equal(cancelled.appointment.cancelledAt, `${day}T14:10:00.000Z`);
  assert.equal(cancelled.appointment.canReopen, true);
  assert.equal(cancelled.appointment.canConfirm, false);
  assert.equal(cancelled.appointment.canReschedule, false);
  assert.deepEqual((await f.shopAction(order, 'no-show')).body.order.history, cancelled.history);
  const publicSlots = await f.client.get('/api/public/availability').query({ date: day, serviceIds: f.service.id });
  assert.ok(publicSlots.body.slots.some(slot => slot.start === `${day}T14:30:00.000Z`), 'La parte futura del bloque cancelado queda libre');
  assert.equal((await f.admin.get('/api/admin/orders').query({ bookingStatus: 'CANCELADA' })).body.orders[0].id, order.id);
});

test('Registrar llegada protege la cita contra inasistencia y reagenda; repetir conserva el registro original', async t => {
  const f = await fixture(t), order = await f.approve(await f.book());
  f.advance(`${day}T13:58:00.000Z`);
  const response = await f.shopAction(order, 'arrive');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.order.appointment.arrivedAt, `${day}T13:58:00.000Z`);
  f.advance(`${day}T14:11:00.000Z`);
  assert.equal((await f.shopAction(order, 'no-show')).status, 409);
  assert.equal((await f.clientAction(order, 'reschedule', { appointmentStart: nextStart })).status, 409);
  assert.equal((await f.slots(order)).status, 409);
  assert.equal((await f.clientAction(order, 'confirm')).status, 409);
  assert.deepEqual((await f.shopAction(order, 'arrive')).body.order.history, response.body.order.history);
});

test('Revisión inicial, fotos y trabajo iniciado impiden cancelar o reagendar equipos que ya están en el taller', async t => {
  const f = await fixture(t), order = await f.approve(await f.book());
  f.advance(`${day}T14:11:00.000Z`);
  f.db.prepare('UPDATE order_items SET intake_notes=? WHERE id=?').run('Equipo recibido y encendido', order.items[0].id);
  assert.equal((await f.shopAction(order, 'no-show')).status, 409);
  f.db.prepare("UPDATE order_items SET intake_notes='' WHERE id=?").run(order.items[0].id);
  f.db.prepare("INSERT INTO evidence(order_id,item_id,purpose,filename,mime_type,created_at) VALUES(?,?,'INITIAL_REVIEW','test.jpg','image/jpeg',?)").run(order.id, order.items[0].id, `${day}T14:01:00.000Z`);
  assert.equal((await f.shopAction(order, 'no-show')).status, 409);
  f.db.prepare('DELETE FROM evidence WHERE order_id=?').run(order.id);
  for (const status of ['EN PROCESO', 'FINALIZADO', 'ENTREGADO']) {
    f.db.prepare('UPDATE orders SET status=? WHERE id=?').run(status, order.id);
    assert.equal((await f.shopAction(order, 'no-show')).status, 409);
    assert.equal((await f.clientAction(order, 'reschedule', { appointmentStart: nextStart })).status, 409);
    assert.equal((await f.slots(order)).status, 409);
  }
});

test('Reabrir la orden cancelada conserva todo y requiere nueva aprobación; la orden cancelada no se modifica por otras rutas', async t => {
  const f = await fixture(t), original = await f.approve(await f.book(), { priceConfirmed: true });
  await f.admin.post(`/api/admin/orders/${original.id}/payments`).send({ amount: 20000, method: 'Bre-B' });
  f.advance(`${day}T14:11:00.000Z`);
  const cancelled = (await f.shopAction(original, 'no-show')).body.order;
  assert.equal((await f.admin.post(`/api/admin/orders/${original.id}/booking`).send({ action: 'approve', appointmentStart: nextStart })).status, 409);
  assert.equal((await f.admin.patch(`/api/admin/orders/${original.id}`).send({ publicNotes: 'Intento inválido' })).status, 409);
  assert.equal((await f.admin.post(`/api/admin/orders/${original.id}/items`).send({ reason: 'Más equipos', items: [{ serviceId: f.service.id, device: 'Control', issue: 'Botón' }] })).status, 409);
  assert.equal((await f.admin.post(`/api/admin/orders/${original.id}/evidence`).send({})).status, 409);
  assert.equal((await f.client.post(`/api/public/proposals/${original.trackingToken}`).send({ accept: true })).status, 409);
  assert.deepEqual(await f.get(original.id), cancelled);
  const response = await f.clientAction(cancelled, 'reopen', { appointmentStart: nextStart });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.order.paid, 20000, 'Los abonos previos siguen visibles al cliente, aunque la nueva cita esté pendiente');
  const reopened = await f.get(original.id);
  assert.equal(reopened.id, cancelled.id);
  assert.equal(reopened.number, cancelled.number);
  assert.equal(reopened.trackingToken, cancelled.trackingToken);
  assert.equal(reopened.bookingStatus, 'PENDIENTE');
  assert.equal(reopened.appointment.cancellationReason, null);
  assert.equal(reopened.appointment.cancelledAt, null);
  assert.equal(reopened.priceConfirmed, cancelled.priceConfirmed);
  assert.deepEqual(reopened.payments, cancelled.payments);
  assert.deepEqual(reopened.items, cancelled.items);
  assert.ok(reopened.history.some(entry => /canceló la cita por inasistencia/.test(entry.note)), 'Se conserva la cancelación anterior en el historial');
  assert.match(reopened.history.at(-1).note, /reabrió la cita cancelada por inasistencia/);
  assert.equal((await f.shopAction(reopened, 'arrive')).status, 409);
  assert.equal((await f.admin.post(`/api/admin/orders/${original.id}/payments`).send({ amount: 1000, method: 'efectivo' })).status, 409);
  const approved = await f.approve(reopened);
  assert.equal(approved.bookingStatus, 'APROBADA');
  assert.equal(approved.appointment.canConfirm, true);
});

test('Las solicitudes pendientes pueden cambiar de horario; rechazadas y propuestas vencidas no se reabren como inasistencia', async t => {
  const f = await fixture(t), order = await f.book();
  assert.equal(order.appointment.canReschedule, true);
  assert.equal((await f.clientAction(order, 'confirm')).status, 409);
  assert.equal((await f.clientAction(order, 'reopen', { appointmentStart: nextStart })).status, 409);
  const moved = await f.clientAction(order, 'reschedule', { appointmentStart: nextStart });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  await f.admin.post(`/api/admin/orders/${order.id}/booking`).send({ action: 'reject' });
  assert.equal((await f.clientAction(await f.get(order.id), 'reopen', { appointmentStart: start })).status, 409);
  const proposal = await f.admin.post(`/api/admin/orders/${order.id}/booking`).send({ action: 'propose', appointmentStart: nextStart });
  assert.equal(proposal.status, 200);
  f.advance(`${day}T18:11:00.000Z`);
  assert.equal((await f.client.post(`/api/public/proposals/${order.trackingToken}`).send({ accept: true })).status, 409);
  assert.equal((await f.clientAction(await f.get(order.id), 'reschedule', { appointmentStart: `${day}T20:00:00.000Z` })).status, 409);
});

test('El límite de espera corresponde al encuentro presencial; el domicilio no se cancela por esta política', async t => {
  const f = await fixture(t), order = await f.approve(await f.book({ deliveryRequested: true, deliveryAddress: 'Villa Ejemplo urbana', deliveryNeighborhood: 'Centro' }));
  f.advance(`${day}T14:11:00.000Z`);
  const state = appointmentState(getOrder(f.db, order.id), `${day}T14:11:00.000Z`);
  assert.equal(state.noShowEligible, false);
  assert.equal((await f.shopAction(order, 'no-show')).status, 409);
});

test('Registrar la recogida a domicilio conserva la recepción e informa el historial sin indicar llegada del cliente', async t => {
  const f = await fixture(t), order = await f.approve(await f.book({ deliveryRequested: true, deliveryAddress: 'Calle ficticia # 1-2, Villa Ejemplo', deliveryNeighborhood: 'Centro' }));
  const health = await f.client.get('/api/health');
  assert.equal(health.status, 200);
  const policy = Object.fromEntries(health.headers['content-security-policy'].split(';').map(directive => directive.trim().split(/\s+/)).map(([name, ...sources]) => [name, sources]));
  assert.deepEqual(policy['frame-src'], ["'self'", 'https://www.google.com'], 'El mapa puede cargarse únicamente desde Google o el propio sitio');
  assert.deepEqual(policy['frame-ancestors'], ["'none'"], 'La aplicación continúa protegida contra ser incrustada en otro sitio');
  f.advance(`${day}T13:58:00.000Z`);
  const response = await f.shopAction(order, 'arrive');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.order.appointment.arrivedAt, `${day}T13:58:00.000Z`);
  assert.match(response.body.order.history.at(-1).note, /recogida de los equipos en el domicilio/);
  assert.doesNotMatch(response.body.order.history.at(-1).note, /llegada del cliente/);
  const repeated = await f.shopAction(order, 'arrive');
  assert.deepEqual(repeated.body.order.history, response.body.order.history);
  f.advance(`${day}T14:11:00.000Z`);
  assert.equal((await f.shopAction(order, 'no-show')).status, 409);
  assert.equal((await f.clientAction(order, 'reschedule', {appointmentStart: nextStart})).status, 409);
});
