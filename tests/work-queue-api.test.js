import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';
import {sortWorkOrders} from '../src/lib/workQueue.js';

const password = 'Cola-taller-pruebas-2026!';
const now = '2026-10-12T12:00:00.000Z';
const defaultAppointment = '2026-10-13T14:00:00.000Z';

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-work-queue-'));
  const runtime = createApp({ dataDir, adminPassword: password, now: () => new Date(now) });
  t.after(() => {
    runtime.close();
    const target = resolve(dataDir), child = relative(resolve(tmpdir()), target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-work-queue-'));
    rmSync(target, { recursive: true, force: true });
  });
  const admin = request.agent(runtime.app), client = request(runtime.app), db = runtime.db;
  assert.equal((await admin.post('/api/auth/login').send({ password })).status, 200);
  const customerId = db.prepare('INSERT INTO customers(first_name,last_name,document,phone,address,created_at) VALUES(?,?,?,?,?,?)')
    .run('Cliente', 'Taller', '1000123456', '573001234567', 'Dirección de prueba', now).lastInsertRowid;
  const service = db.prepare('SELECT * FROM services ORDER BY id LIMIT 1').get();
  const insertOrder = db.prepare(`INSERT INTO orders(number,customer_id,booking_status,status,appointment_start,appointment_end,created_at,updated_at,tracking_token,appointment_arrived_at,delivery_requested)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
  const insertItem = db.prepare(`INSERT INTO order_items(order_id,code,device,issue,service_id,service_name,duration_minutes,labor_cost,intake_notes,intake_shared_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`);
  const insertPhoto = db.prepare(`INSERT INTO evidence(order_id,item_id,purpose,filename,mime_type,caption,visible,created_at) VALUES(?,?,?,?,?,?,?,?)`);
  let next = 0;
  const seed = ({ name, bookingStatus = 'APROBADA', status = 'RECIBIDO', appointmentStart = defaultAppointment, createdAt = now, items = [{}], arrivedAt = now, deliveryRequested = false } = {}) => {
    const sequence = ++next, number = name || `QA-${sequence}`;
    const id = Number(insertOrder.run(number, customerId, bookingStatus, status, appointmentStart,
      new Date(new Date(appointmentStart).getTime() + 3600000).toISOString(), createdAt, createdAt, `qa-tracking-${String(sequence).padStart(32, '0')}`, arrivedAt, +deliveryRequested).lastInsertRowid);
    const itemIds = items.map((item, index) => {
      const itemId = Number(insertItem.run(id, `${number}-E${index + 1}`, 'Equipo de prueba', 'Revisión', service.id, service.name, 60, 50000, item.notes || '', item.shared ? now : null).lastInsertRowid);
      if (item.photo) insertPhoto.run(item.photoOrderId || id, itemId, item.photo === 'WORK' ? 'WORK' : 'INITIAL_REVIEW', `qa-${id}-${itemId}.png`, 'image/png', '', 0, now);
      return itemId;
    });
    return { id, number, itemIds };
  };
  const list = async query => {
    const response = await admin.get('/api/admin/orders').query(query || {});
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.orders;
  };
  return { ...runtime, admin, client, seed, list };
}

test('La cola conserva autenticación, valida filtros y mantiene el orden reciente por defecto', async t => {
  const f = await fixture(t);
  const first = f.seed(), second = f.seed();
  assert.equal((await f.client.get('/api/admin/orders').query({ sort: 'priority' })).status, 401);
  for (const query of [{ sort: 'invalid' }, { sort: '' }, { sort: ['priority', 'recent'] }, { intakeStatus: 'invalid' }, { intakeStatus: '' }, { intakeStatus: ['PENDIENTE', 'COMPLETA'] }, { sort: 'id; DROP TABLE orders' }]) {
    assert.equal((await f.admin.get('/api/admin/orders').query(query)).status, 400, JSON.stringify(query));
  }
  assert.deepEqual((await f.list()).map(o => o.id), [second.id, first.id]);
  assert.deepEqual((await f.list({ sort: 'recent' })).map(o => o.id), [second.id, first.id]);
  assert.deepEqual((await f.list({ search: "%_' OR 1=1--", sort: 'priority' })).map(o => o.id), []);
});

test('La prioridad coloca recepción, revisión y trabajo activo antes de solicitudes, entregas y rechazos', async t => {
  const f = await fixture(t), complete = [{ shared: true, notes: 'Recibido con conector dañado', photo: true }];
  const cancelled = f.seed({ bookingStatus: 'CANCELADA' });
  f.db.prepare("UPDATE orders SET appointment_cancellation_reason='NO_ASISTIO' WHERE id=?").run(cancelled.id);
  const rejected = f.seed({ bookingStatus: 'RECHAZADA' });
  const delivered = f.seed({ status: 'ENTREGADO' });
  const finished = f.seed({ status: 'FINALIZADO' });
  const progress = f.seed({ status: 'EN PROCESO' });
  const receivedComplete = f.seed({ items: complete });
  const receivedLater = f.seed({ appointmentStart: '2026-10-13T16:00:00.000Z' });
  const receivedNewer = f.seed({ createdAt: '2026-10-12T12:01:00.000Z' });
  const receivedOlder = f.seed({ createdAt: '2026-10-12T11:59:00.000Z' });
  const pending = f.seed({ bookingStatus: 'PENDIENTE' });
  const proposed = f.seed({ bookingStatus: 'PROPUESTA', appointmentStart: '2026-10-13T15:00:00.000Z' });
  const ordered = await f.list({ sort: 'priority' });
  assert.deepEqual(ordered.map(o => o.id), [receivedOlder.id, receivedNewer.id, receivedLater.id, receivedComplete.id, progress.id, finished.id, pending.id, proposed.id, delivered.id, rejected.id, cancelled.id]);
  assert.deepEqual((await f.list({ sort: 'priority', status: 'RECIBIDO', bookingStatus: 'APROBADA' })).map(o => o.id),
    [receivedOlder.id, receivedNewer.id, receivedLater.id, receivedComplete.id]);
  assert.equal((await f.list({ sort: 'priority', bookingStatus: 'CANCELADA' }))[0].appointment.cancellationReason, 'NO_ASISTIO');
});

test('La cola distingue recogida real de cita aprobada, conserva revisiones legadas y coincide con el orden del cliente', async t => {
  const f=await fixture(t);
  const waiting=f.seed({name:'Domicilio por recoger',arrivedAt:null,deliveryRequested:true,appointmentStart:'2026-10-13T12:00:00Z'});
  const request=f.seed({name:'Solicitud sin responder',bookingStatus:'PENDIENTE',arrivedAt:null});
  const ready=f.seed({status:'FINALIZADO'}),progress=f.seed({status:'EN PROCESO'});
  const reviewed=f.seed({name:'Revisión completa sin llegada antigua',arrivedAt:null,items:[{shared:true,notes:'Revisión lista',photo:true}]});
  const collected=f.seed({name:'Recogida registrada sin revisión',deliveryRequested:true});
  const partial=f.seed({name:'Varios equipos con revisión parcial',arrivedAt:null,items:[{shared:true,notes:'Revisión lista',photo:true},{}]});
  const draft=f.seed({name:'Revisión en borrador sin llegada antigua',arrivedAt:null,items:[{notes:'Encendido probado'}]});
  const zero=f.seed({name:'Recibido sin equipos',items:[]});
  const ordered=await f.list({sort:'priority'});
  assert.deepEqual(ordered.map(o=>o.id),[collected.id,partial.id,draft.id,zero.id,reviewed.id,progress.id,ready.id,waiting.id,request.id]);
  assert.deepEqual(ordered.map(o=>o.id),sortWorkOrders([...ordered].reverse()).map(o=>o.id));
  for(const legacy of [reviewed,partial,draft])assert.equal(ordered.find(o=>o.id===legacy.id).appointment.arrivedAt,null);
  assert.equal(ordered.find(o=>o.id===waiting.id).appointment.arrivedAt,null);
});

test('El filtro de revisión distingue borradores, equipos parciales y revisión completa con notas y foto', async t => {
  const f = await fixture(t);
  const pending = [f.seed({ name: 'Sin revisión' }), f.seed({ name: 'Sin equipos', items: [] }),
    f.seed({ name: 'Sólo espacios', items: [{ notes: '\t\r\n\u00a0\u2000\u2028\ufeff' }] })];
  const partial = [f.seed({ name: 'Notas en borrador', items: [{ notes: 'Encendido probado' }] }),
    f.seed({ name: 'Foto en borrador', items: [{ photo: true }] }),
    f.seed({ name: 'Lista sin compartir', items: [{ notes: 'Encendido probado', photo: true }] }),
    f.seed({ name: 'Compartida incompleta antigua', items: [{ shared: true }] }),
    f.seed({ name: 'Varios equipos parciales', items: [{ shared: true, notes: 'Encendido probado', photo: true }, {}] }),
    f.seed({ name: 'Foto de avance no es revisión', items: [{ shared: true, notes: 'Encendido probado', photo: 'WORK' }] }),
    f.seed({ name: 'Foto de otra orden no es revisión', items: [{ shared: true, notes: 'Encendido probado', photo: true, photoOrderId: pending[0].id }] })];
  const complete = [f.seed({ name: 'Un equipo revisado', items: [{ shared: true, notes: 'Encendido probado', photo: true }] }),
    f.seed({ name: 'Dos equipos revisados', items: [{ shared: true, notes: 'Encendido probado', photo: true }, { shared: true, notes: 'Carcasa revisada', photo: true }] })];
  for (const [intakeStatus, expected] of [['PENDIENTE', pending], ['EN_CURSO', partial], ['COMPLETA', complete]]) {
    assert.deepEqual((await f.list({ intakeStatus })).map(o => o.id).sort((a, b) => a - b), expected.map(o => o.id));
  }
  assert.deepEqual((await f.list({ intakeStatus: 'COMPLETA', search: 'Dos equipos' })).map(o => o.id), [complete[1].id]);
});

test('Prioridad y filtro conservan trabajo recibido antiguo entre más de 500 solicitudes cerradas y citas aún por recoger', async t => {
  const f = await fixture(t), active = f.seed({ name: 'Trabajo activo antiguo' });
  const reviewed = f.seed({ name: 'Revisión completa antigua', items: [{ shared: true, notes: 'Estado documentado', photo: true }] });
  f.db.transaction(() => { for (let n = 0; n < 501; n++) {
    f.seed({ bookingStatus: n % 2 ? 'CANCELADA' : 'RECHAZADA' });
    f.seed({ arrivedAt:null,deliveryRequested:true });
  } })();
  const recent = await f.list();
  assert.equal(recent.length, 500);
  assert.equal(recent.some(o => o.id === active.id || o.id === reviewed.id), false, 'Se mantiene el límite y comportamiento reciente de la API original');
  const priority = await f.list({ sort: 'priority' });
  assert.equal(priority.length, 500);
  assert.deepEqual(priority.slice(0, 2).map(o => o.id), [active.id, reviewed.id]);
  assert.deepEqual((await f.list({ intakeStatus: 'COMPLETA' })).map(o => o.id), [reviewed.id], 'La revisión no se filtra sobre una lista ya truncada');
});

test('Las citas ausentes o inválidas quedan después de las válidas antes del límite y los offsets conservan el orden cronológico', async t => {
  const f = await fixture(t), missing = f.seed(), invalid = f.seed();
  // appointment_start is NOT NULL in the real schema; an empty value represents a missing legacy date.
  f.db.prepare("UPDATE orders SET appointment_start='' WHERE id=?").run(missing.id);
  f.db.prepare("UPDATE orders SET appointment_start='fecha-invalida' WHERE id=?").run(invalid.id);
  const first = f.seed({ appointmentStart: '2026-10-13T08:00:00-05:00' });
  const second = f.seed({ appointmentStart: '2026-10-13T12:30:00-02:00' });
  const rest = [];
  f.db.transaction(() => { for (let n = 0; n < 498; n++) rest.push(f.seed({ appointmentStart: '2026-10-13T16:00:00.000Z' })); })();
  const ordered = await f.list({ sort: 'priority' });
  assert.equal(ordered.length, 500);
  assert.deepEqual(ordered.slice(0, 2).map(o => o.id), [first.id, second.id]);
  assert.deepEqual(ordered.slice(2).map(o => o.id), rest.map(o => o.id));
  assert.equal(ordered.some(o => o.id === missing.id || o.id === invalid.id), false);
  assert.deepEqual((await f.list()).map(o => o.id), [...rest].reverse().map(o => o.id).concat(second.id, first.id), 'El modo reciente sigue ordenando sólo por id descendente');
});
