import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const password = 'Agenda-excepciones-pruebas-2026!';
const day = '2026-10-13';
const utc = (day, hour) => new Date(`${day}T${hour}:00-05:00`).toISOString();
async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-agenda-management-'));
  let clock = new Date('2026-10-12T12:00:00Z');
  let runtime = createApp({ dataDir, adminPassword: password, now: () => clock });
  t.after(() => {
    runtime.close();
    const target = resolve(dataDir), child = relative(resolve(tmpdir()), target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-agenda-management-'));
    rmSync(target, { recursive: true, force: true });
  });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password })).status, 200);
  const serviceResponse = await admin.post('/api/admin/services').send({ name: 'Diagnóstico de agenda', category: 'Pruebas de agenda', durationMinutes: 60, laborCost: 35000 });
  assert.equal(serviceResponse.status, 201, JSON.stringify(serviceResponse.body));
  const service = serviceResponse.body.service;
  let next = 0;
  const book = async (at = utc(day, '09:00'), bookingStatus = 'PENDIENTE') => {
    next++;
    const r = await admin.post('/api/admin/orders').send({
      customer: { firstName: 'Cliente', lastName: `Agenda ${next}`, document: `6600000${next}`, phone: `300660${String(next).padStart(4, '0')}` },
      items: [{ serviceId: service.id, device: 'Consola', issue: 'Diagnóstico' }], appointmentStart: at, bookingStatus,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.order;
  };
  const slots = async (queryDay = day) => {
    const r = await client.get('/api/public/availability').query({ date: queryDay, serviceIds: service.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const block = async (extra = {}) => {
    const r = await admin.post('/api/admin/agenda-blocks').send({ date: day, start: '10:00', end: '11:00', note: 'Motivo privado del dueño', ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.block;
  };
  const get = async id => (await admin.get(`/api/admin/orders/${id}`)).body.order;
  return { ...runtime, admin, client, service, book, slots, block, get,
    advance: value => { clock = new Date(value); },
    restart: () => { runtime.close(); runtime = createApp({ dataDir, adminPassword: password, now: () => clock }); return runtime; },
  };
}

test('El horario por fecha abre un domingo cerrado y el cierre completo conserva prioridad', async t => {
  const f = await fixture(t), sunday = '2026-10-18';
  assert.deepEqual((await f.slots(sunday)).slots, []);
  const override = { date: sunday, enabled: true, start: '10:00', end: '13:00' };
  const save = await f.admin.patch('/api/admin/settings').send({ dateOverrides: [override] });
  assert.equal(save.status, 200, JSON.stringify(save.body));
  assert.deepEqual(save.body.settings.dateOverrides, [override]);
  const publicSettings = (await f.client.get('/api/public/config')).body.settings;
  assert.deepEqual(publicSettings.dateOverrides, [override]);
  const available = (await f.slots(sunday)).slots;
  assert.equal(available[0].start, utc(sunday, '10:00'));
  assert.equal(available.at(-1).end, utc(sunday, '13:00'));
  assert.ok(available.every(s => s.start >= utc(sunday, '10:00') && s.end <= utc(sunday, '13:00')));
  assert.deepEqual((await f.slots('2026-10-25')).slots, [], 'La excepción no cambia otros domingos');
  const order = await f.book(utc(sunday, '10:00'), 'APROBADA');
  assert.equal(order.appointmentEnd, utc(sunday, '11:00'));
  assert.equal((await f.admin.patch('/api/admin/settings').send({ blockedDates: [sunday] })).status, 200);
  assert.deepEqual((await f.slots(sunday)).slots, [], 'La fecha bloqueada cierra incluso con una excepción abierta');
  assert.equal((await f.get(order.id)).appointmentStart, order.appointmentStart, 'La configuración no cancela ni mueve citas previas');
});

test('Los bloqueos excluyen intervalos completos, no filtran notas y permiten intervalos contiguos', async t => {
  const f = await fixture(t), pending = await f.book();
  const b = await f.block({ start: '09:30', end: '10:30' });
  assert.deepEqual(Object.keys(b).sort(), ['date', 'end', 'id', 'note', 'start']);
  const view = await f.slots();
  assert.deepEqual(view.blockedRanges, [{ start: utc(day, '09:30'), end: utc(day, '10:30') }]);
  assert.ok(!view.slots.some(s => s.start < utc(day, '10:30') && s.end > utc(day, '09:30')));
  assert.ok(view.slots.some(s => s.start === utc(day, '10:30')), 'El extremo final libera el siguiente bloque');
  assert.ok(!JSON.stringify(view).includes(b.note));
  assert.ok(!JSON.stringify((await f.client.get('/api/public/config')).body).includes(b.note));
  const ownerView = await f.admin.get(`/api/admin/orders/${pending.id}/availability`).query({ date: day });
  assert.deepEqual(ownerView.body.blockedRanges, view.blockedRanges);
  for (const action of ['approve', 'propose']) {
    const r = await f.admin.post(`/api/admin/orders/${pending.id}/booking`).send({ action, appointmentStart: pending.appointmentStart });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.deepEqual(await f.get(pending.id), pending, 'El conflicto no cambia la solicitud ni su historial');
  }
  const newBooking = await f.client.post('/api/public/bookings').send({ customer: { firstName: 'Ana', lastName: 'Agenda', document: '9900011', phone: '3009900011' }, items: [{ serviceId: f.service.id, device: 'Control', issue: 'No conecta' }], appointmentStart: utc(day, '09:00'), consent: true });
  assert.equal(newBooking.status, 409);
  const moved = await f.admin.patch(`/api/admin/agenda-blocks/${b.id}`).send({ start: '11:00', end: '12:00', note: 'Nueva nota privada' });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal((await f.admin.post(`/api/admin/orders/${pending.id}/booking`).send({ action: 'approve' })).status, 200);
  assert.equal((await f.admin.get('/api/admin/agenda-blocks').query({ date: day })).body.blocks[0].note, 'Nueva nota privada');
  assert.equal((await f.admin.delete(`/api/admin/agenda-blocks/${b.id}`)).status, 200);
  assert.deepEqual((await f.slots()).blockedRanges, []);
  assert.ok((await f.slots()).slots.some(s => s.start === utc(day, '11:00')), 'Eliminar el bloqueo restaura disponibilidad');
});

test('Crear y editar un bloqueo protege citas aprobadas y propuestas con rollback completo', async t => {
  const f = await fixture(t), approved = await f.book(utc(day, '09:00'), 'APROBADA'), proposed = await f.book(utc(day, '11:00'));
  const p = await f.admin.post(`/api/admin/orders/${proposed.id}/booking`).send({ action: 'propose', appointmentStart: proposed.appointmentStart });
  assert.equal(p.status, 200);
  const existing = await f.block({ start: '14:00', end: '15:00' });
  for (const hour of ['09:30', '11:30']) {
    const end = hour === '09:30' ? '10:30' : '12:30';
    const create = await f.admin.post('/api/admin/agenda-blocks').send({ date: day, start: hour, end, note: 'No guardar' });
    assert.equal(create.status, 409, JSON.stringify(create.body));
    const patch = await f.admin.patch(`/api/admin/agenda-blocks/${existing.id}`).send({ start: hour, end, note: 'No guardar' });
    assert.equal(patch.status, 409, JSON.stringify(patch.body));
  }
  assert.deepEqual((await f.admin.get('/api/admin/agenda-blocks')).body.blocks, [existing]);
  assert.deepEqual(await f.get(approved.id), approved);
  assert.deepEqual(await f.get(proposed.id), p.body.order);
  const publicAccept = await f.client.post(`/api/public/proposals/${proposed.trackingToken}`).send({ accept: true });
  assert.equal(publicAccept.status, 200, 'La propuesta conservada sigue siendo válida');
});

test('Editar o quitar una excepción no deja citas confirmadas fuera del horario y mantiene snapshots', async t => {
  const f = await fixture(t), sunday = '2026-10-18';
  const override = { date: sunday, enabled: true, start: '10:00', end: '14:00' };
  assert.equal((await f.admin.patch('/api/admin/settings').send({ dateOverrides: [override] })).status, 200);
  const approved = await f.book(utc(sunday, '10:00'), 'APROBADA'), pending = await f.book(utc(sunday, '12:00'));
  const proposal = await f.admin.post(`/api/admin/orders/${pending.id}/booking`).send({ action: 'propose', appointmentStart: pending.appointmentStart });
  assert.equal(proposal.status, 200, JSON.stringify(proposal.body));
  const proposed = proposal.body.order;
  const settingsBefore = (await f.admin.get('/api/admin/settings')).body.settings;
  for (const dateOverrides of [[], [{ ...override, enabled: false }], [{ ...override, start: '10:30' }], [{ ...override, end: '12:30' }]]) {
    const r = await f.admin.patch('/api/admin/settings').send({ dateOverrides, businessName: 'No guardar' });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.deepEqual((await f.admin.get('/api/admin/settings')).body.settings, settingsBefore);
    assert.deepEqual(await f.get(approved.id), approved);
    assert.deepEqual(await f.get(pending.id), proposed);
  }
  const safe = await f.admin.patch('/api/admin/settings').send({ dateOverrides: [{ ...override, start: '09:00', end: '15:00' }] });
  assert.equal(safe.status, 200, JSON.stringify(safe.body));
  assert.deepEqual((await f.get(approved.id)).items, approved.items);
  assert.equal((await f.get(approved.id)).appointmentStart, approved.appointmentStart);
});

test('Una ampliación iniciada hoy respeta bloqueos y el horario especial sin alterar el bloque ante fallos', async t => {
  const f = await fixture(t), order = await f.book(utc(day, '09:00'), 'APROBADA');
  const b = await f.block({ start: '10:00', end: '11:00' });
  f.advance(utc(day, '09:30'));
  // Assistance actions depend on the clock; capture them after advancing it.
  const current = await f.get(order.id);
  const extend = () => f.admin.post(`/api/admin/orders/${order.id}/extend`).send({ additionalMinutes: 60, reason: 'Diagnóstico adicional', expectedAppointmentEnd: order.appointmentEnd });
  assert.equal((await extend()).status, 409);
  assert.deepEqual(await f.get(order.id), current);
  assert.equal((await f.admin.delete(`/api/admin/agenda-blocks/${b.id}`)).status, 200);
  assert.equal((await f.admin.patch('/api/admin/settings').send({ dateOverrides: [{ date: day, enabled: true, start: '09:00', end: '10:30' }] })).status, 200);
  assert.equal((await extend()).status, 409, 'El nuevo fin tampoco cabe en la excepción de ese día');
  assert.deepEqual(await f.get(order.id), current);
  assert.equal((await f.admin.patch('/api/admin/settings').send({ dateOverrides: [{ date: day, enabled: true, start: '09:00', end: '12:00' }] })).status, 200);
  const success = await extend();
  assert.equal(success.status, 200, JSON.stringify(success.body));
  assert.equal(success.body.order.appointmentEnd, utc(day, '11:00'));
  assert.equal(success.body.order.appointmentStart, order.appointmentStart);
});

test('Validación, autenticación y persistencia de la agenda no publican motivos ni aceptan fechas ambiguas', async t => {
  const f = await fixture(t);
  for (const method of ['get', 'post']) assert.equal((await f.client[method]('/api/admin/agenda-blocks').send({ date: day, start: '10:00', end: '11:00' })).status, 401);
  assert.equal((await f.admin.post('/api/admin/agenda-blocks').set('Origin', 'https://otro.example').send({ date: day, start: '10:00', end: '11:00' })).status, 403);
  for (const input of [{ date: '2026-02-30' }, { start: '9:00' }, { end: '24:00' }, { start: '12:00', end: '11:00' }, { start: '11:00', end: '11:00' }, { note: 'x'.repeat(2001) }]) {
    const r = await f.admin.post('/api/admin/agenda-blocks').send({ date: day, start: '10:00', end: '11:00', ...input });
    assert.equal(r.status, 400, JSON.stringify(r.body));
  }
  for (const dateOverrides of [[{ date: day, enabled: true, start: '15:00', end: '14:00' }], [{ date: day, enabled: false, start: '09:00', end: '18:00' }, { date: day, enabled: true, start: '10:00', end: '18:00' }]]) {
    assert.equal((await f.admin.patch('/api/admin/settings').send({ dateOverrides })).status, 400);
  }
  assert.equal((await f.admin.get('/api/admin/agenda-blocks').query({ date: 'invalid' })).status, 400);
  const past = await f.block({ date: '2026-10-11' }), future = await f.block();
  assert.deepEqual((await f.admin.get('/api/admin/agenda-blocks')).body.blocks, [future]);
  assert.deepEqual((await f.admin.get('/api/admin/agenda-blocks').query({ date: past.date })).body.blocks, [past]);
  const override = { date: day, enabled: true, start: '09:00', end: '17:00' };
  assert.equal((await f.admin.patch('/api/admin/settings').send({ dateOverrides: [override] })).status, 200);
  const expected = await f.slots(), restart = f.restart(), publicClient = request(restart.app);
  const actual = await publicClient.get('/api/public/availability').query({ date: day, serviceIds: f.service.id });
  assert.deepEqual(actual.body, expected);
  assert.deepEqual((await publicClient.get('/api/public/config')).body.settings.dateOverrides, [override]);
  assert.ok(!JSON.stringify(actual.body).includes(future.note));
  assert.ok(restart.db.pragma('user_version', { simple: true }) >= 5);
});
