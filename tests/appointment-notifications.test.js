import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const password = 'Agenda-recordatorios-prueba-2026!';
async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-appointment-notices-'));
  let clock = '2026-10-13T13:00:00.000Z', runtime;
  const sent = [], pushOptions = [], now = () => new Date(clock);
  const open = () => { runtime = createApp({ dataDir, adminPassword: password, now,
    notificationSender: async (_device, payload, options) => { sent.push(JSON.parse(payload)); pushOptions.push(options); return {}; } }); return runtime; };
  open();
  t.after(() => {
    runtime.close();
    const target = resolve(dataDir), child = relative(resolve(tmpdir()), target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-appointment-notices-'));
    rmSync(target, { recursive: true, force: true });
  });
  let admin = request.agent(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password })).status, 200);
  const service = (await request(runtime.app).get('/api/public/config')).body.services[0];
  let sequence = 0;
  const f = {
    sent, pushOptions, setTime: value => { clock = value; }, get db() { return runtime.db; }, get app() { return runtime.app; }, get admin() { return admin; },
    flush: () => runtime.app.locals.notifications.flush(),
    notices: type => runtime.db.prepare('SELECT * FROM owner_notifications WHERE type=? ORDER BY id').all(type),
    async book({ start = '2026-10-13T14:00:00.000Z', approve = true, delivery = false } = {}) {
      const response = await request(runtime.app).post('/api/public/bookings').send({
        customer: { firstName: 'Cliente', lastName: 'Prueba', document: String(88000100 + ++sequence), phone: '3008800000', address: 'Dirección ficticia' },
        items: [{ serviceId: service.id, device: 'Consola', issue: 'Prueba' }], appointmentStart: start, consent: true,
        deliveryRequested: delivery, deliveryAddress: delivery ? 'Dirección ficticia de prueba' : '', deliveryNeighborhood: delivery ? 'Centro' : '',
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      const id = runtime.db.prepare('SELECT id FROM orders WHERE number=?').get(response.body.order.number).id;
      const approved = approve ? await admin.post(`/api/admin/orders/${id}/booking`).send({ action: 'approve' }) : await admin.get(`/api/admin/orders/${id}`);
      assert.equal(approved.status, 200, JSON.stringify(approved.body));
      return approved.body.order;
    },
    async subscribe() {
      const curve = crypto.createECDH('prime256v1'); curve.generateKeys();
      const response = await admin.post('/api/admin/notifications/subscriptions').send({ subscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/gamerland-appointment-test', expirationTime: null,
        keys: { p256dh: curve.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') },
      } });
      assert.equal(response.status, 200); await f.flush(); sent.length = 0; pushOptions.length = 0;
    },
    async restart() { runtime.close(); open(); admin = request.agent(runtime.app); await admin.post('/api/auth/login').send({ password }); },
  };
  return f;
}
const expected = order => ({ expectedAppointmentStart: order.appointmentStart, expectedAppointmentEnd: order.appointmentEnd });

test('El recordatorio se genera a los 15 minutos, persiste sin duplicarse y se envía al navegador sin datos del cliente', async t => {
  const f = await fixture(t), order = await f.book(); await f.subscribe();
  f.setTime('2026-10-13T13:44:59.000Z'); await f.flush(); assert.equal(f.notices('appointment_reminder').length, 0);
  f.setTime('2026-10-13T13:45:00.000Z'); await f.flush();
  assert.equal(f.notices('appointment_reminder').length, 1);
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].title, 'Cita próxima: prepara el recordatorio');
  assert.equal(f.pushOptions[0].TTL, 900, 'El proveedor no conserva el recordatorio después de la hora de la cita');
  assert.match(f.sent[0].body, new RegExp(order.number));
  assert.ok(!JSON.stringify(f.sent).includes(order.customer.document)); assert.ok(!JSON.stringify(f.sent).includes(order.customer.phone));
  const list = await f.admin.get('/api/admin/notifications'); assert.equal(list.status, 200);
  await f.flush(); await f.restart(); await f.flush();
  assert.equal(f.notices('appointment_reminder').length, 1); assert.equal(f.sent.length, 1);
});

test('A los 10 minutos se avisa sin cancelar; confirmar puntualidad no equivale a registrar llegada', async t => {
  const f = await fixture(t), order = await f.book();
  const confirmed = await request(f.app).post(`/api/public/orders/${order.trackingToken}/appointment`).send({ action: 'confirm', ...expected(order) });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(f.notices('appointment_confirmed').length, 1);
  f.setTime('2026-10-13T14:09:59.000Z'); await f.flush(); assert.equal(f.notices('attendance_due').length, 0);
  f.setTime('2026-10-13T14:10:00.000Z'); await f.flush();
  assert.equal(f.notices('attendance_due').length, 1); await f.flush(); assert.equal(f.notices('attendance_due').length, 1);
  assert.equal(f.db.prepare('SELECT booking_status FROM orders WHERE id=?').get(order.id).booking_status, 'APROBADA');
  assert.match(f.notices('attendance_due')[0].body, /no se cancela automáticamente/);
});

test('Llegada registrada suprime avisos futuros; pedidos a domicilio no tienen aviso de inasistencia en el Punto Demo', async t => {
  const f = await fixture(t), order = await f.book(), delivery = await f.book({ start: '2026-10-13T17:00:00.000Z', delivery: true });
  f.setTime('2026-10-13T14:00:00.000Z');
  const arrival = await f.admin.post(`/api/admin/orders/${order.id}/appointment`).send({ action: 'arrive', ...expected(order) });
  assert.equal(arrival.status, 200, JSON.stringify(arrival.body));
  f.setTime('2026-10-13T14:10:00.000Z'); await f.flush(); assert.equal(f.notices('attendance_due').length, 0);
  f.setTime('2026-10-13T17:10:00.000Z'); await f.flush(); assert.equal(f.notices('attendance_due').length, 0);
  assert.equal(f.db.prepare('SELECT booking_status FROM orders WHERE id=?').get(delivery.id).booking_status, 'APROBADA');
});

test('Reagendar retira el aviso obsoleto y el horario nuevo aprobado recibe su propio recordatorio', async t => {
  const f = await fixture(t), order = await f.book();
  f.setTime('2026-10-13T13:45:00.000Z'); await f.flush(); assert.equal(f.notices('appointment_reminder').length, 1);
  const moved = await request(f.app).post(`/api/public/orders/${order.trackingToken}/appointment`).send({ action: 'reschedule', appointmentStart: '2026-10-13T17:00:00.000Z', ...expected(order) });
  assert.equal(moved.status, 200, JSON.stringify(moved.body)); await f.flush();
  assert.equal(f.notices('appointment_reminder').length, 0);
  const approval = await f.admin.post(`/api/admin/orders/${order.id}/booking`).send({ action: 'approve' });
  assert.equal(approval.status, 200, JSON.stringify(approval.body));
  f.setTime('2026-10-13T16:45:00.000Z'); await f.flush();
  assert.equal(f.notices('appointment_reminder').length, 1);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM appointment_notification_events WHERE order_id=?').get(order.id).n, 1);
  assert.equal(f.notices('appointment_rescheduled').length, 1);
});

test('Volver a una hora anterior tras reagendar genera el recordatorio del nuevo ciclo sin duplicarlo', async t => {
  const f = await fixture(t), order = await f.book();
  f.setTime('2026-10-13T13:45:00.000Z'); await f.flush();
  const firstNotice = f.notices('appointment_reminder')[0];
  await f.admin.patch(`/api/admin/notifications/${firstNotice.id}/read`);
  const moved = await request(f.app).post(`/api/public/orders/${order.trackingToken}/appointment`).send({ action: 'reschedule', appointmentStart: '2026-10-13T17:00:00.000Z', ...expected(order) });
  assert.equal(moved.status, 200, JSON.stringify(moved.body)); await f.flush();
  const back = await request(f.app).post(`/api/public/orders/${order.trackingToken}/appointment`).send({ action: 'reschedule', appointmentStart: order.appointmentStart, ...expected(moved.body.order) });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  const approved = await f.admin.post(`/api/admin/orders/${order.id}/booking`).send({ action: 'approve' });
  assert.equal(approved.status, 200); await f.flush();
  const notices = f.notices('appointment_reminder');
  assert.equal(notices.length, 2, 'Conserva el aviso leído y genera otro para la cita reactivada');
  assert.notEqual(notices[1].id, firstNotice.id);
  await f.flush(); assert.equal(f.notices('appointment_reminder').length, 2);
});

test('Solicitudes pendientes y horas antiguas no generan recordatorios; eliminar la orden retira los marcadores', async t => {
  const f = await fixture(t), pending = await f.book({ approve: false }), approved = await f.book({ start: '2026-10-13T17:00:00.000Z' });
  f.setTime('2026-10-13T13:45:00.000Z'); await f.flush(); assert.equal(f.notices('appointment_reminder').length, 0);
  f.setTime('2026-10-13T16:45:00.000Z'); await f.flush(); assert.equal(f.notices('appointment_reminder').length, 1);
  f.setTime('2026-10-14T14:10:00.000Z'); await f.flush(); assert.equal(f.notices('attendance_due').length, 0);
  const removed = await f.admin.delete(`/api/admin/orders/${approved.id}`).send({ restoreStock: false });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM appointment_notification_events').get().n, 0);
  assert.equal(f.db.prepare('SELECT booking_status FROM orders WHERE id=?').get(pending.id).booking_status, 'PENDIENTE');
});

test('Domicilio confirmado avisa de la recogida 15 minutos antes y registrar recogida suprime sus avisos',async t=>{
  const f=await fixture(t),order=await f.book({delivery:true});
  assert.equal(order.appointment.confirmedByStore,true);assert.ok(order.appointment.confirmedAt);assert.equal(order.appointment.arrivedAt,null);
  await f.subscribe();
  f.setTime('2026-10-13T13:44:59.000Z');await f.flush();assert.equal(f.notices('appointment_reminder').length,0);
  f.setTime('2026-10-13T13:45:00.000Z');await f.flush();
  assert.equal(f.notices('appointment_reminder').length,1);
  const notice=f.notices('appointment_reminder')[0];
  assert.equal(notice.title,'Recogida próxima: domicilio confirmado');assert.match(notice.body,/prepara la recogida/);assert.match(notice.body,/ya está confirmada/);
  assert.doesNotMatch(notice.body,/asistencia|10 minutos/);
  assert.equal(f.sent.length,1);assert.equal(f.pushOptions[0].TTL,900);
  for(const privateValue of [order.customer.document,order.customer.phone,order.deliveryAddress])assert.ok(!JSON.stringify(f.sent).includes(privateValue));
  await f.flush();await f.restart();await f.flush();assert.equal(f.notices('appointment_reminder').length,1);assert.equal(f.sent.length,1);
  f.setTime('2026-10-13T13:46:00.000Z');
  const pickedUp=await f.admin.post(`/api/admin/orders/${order.id}/appointment`).send({action:'arrive',...expected(order)});
  assert.equal(pickedUp.status,200,JSON.stringify(pickedUp.body));assert.equal(pickedUp.body.order.appointment.arrivedAt,'2026-10-13T13:46:00.000Z');
  await f.flush();assert.equal(f.notices('appointment_reminder').length,0);
  f.setTime('2026-10-13T14:10:00.000Z');await f.flush();assert.equal(f.notices('attendance_due').length,0);assert.equal(f.sent.filter(event=>event.title==='Recogida próxima: domicilio confirmado').length,1);
});
