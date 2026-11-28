import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, relative, isAbsolute, basename} from 'node:path';
import request from 'supertest';
import {createApp} from '../server/app.js';

const password = 'Primera-respuesta-citas-2026!';
const start = '2026-10-13T14:00:00.000Z', nextStart = '2026-10-13T18:00:00.000Z';
async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-first-response-'));
  let clock = new Date('2026-10-12T12:00:00.000Z');
  let runtime = createApp({dataDir, adminPassword:password, now:()=>clock});
  let admin = request.agent(runtime.app), client = request(runtime.app);
  t.after(()=>{
    runtime.close();
    const target = resolve(dataDir), child = relative(resolve(tmpdir()), target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-first-response-'));
    rmSync(target, {recursive:true, force:true});
  });
  assert.equal((await admin.post('/api/auth/login').send({password})).status, 200);
  const service = (await client.get('/api/public/config')).body.services.find(value=>value.active);
  let count = 0;
  const book = async ({approved=false}={})=>{
    const response = await (approved ? admin : client).post(approved ? '/api/admin/orders' : '/api/public/bookings').send({
      customer:{firstName:'Cliente', lastName:'Prueba', document:`9998800${++count}`, phone:'3151111111', address:''},
      items:[{serviceId:service.id, device:'Consola de prueba', issue:'Mantenimiento'}], appointmentStart:start, consent:true,
      ...(approved ? {bookingStatus:'APROBADA'} : {}),
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    return (await admin.get('/api/admin/orders').query({search:response.body.order.number})).body.orders.find(order=>order.number===response.body.order.number);
  };
  return {
    get db(){return runtime.db;}, get admin(){return admin;}, get client(){return client;}, book,
    marker:order=>runtime.db.prepare('SELECT first_booking_response_at FROM orders WHERE id=?').get(order.id).first_booking_response_at,
    decide:(order, action, extra={})=>admin.post(`/api/admin/orders/${order.id}/booking`).send({action, ...(action==='propose'?{appointmentStart:nextStart}:{}), ...extra}),
    reschedule:(order, appointmentStart=nextStart)=>client.post(`/api/public/orders/${order.trackingToken}/appointment`).send({action:'reschedule', expectedAppointmentStart:order.appointmentStart, expectedAppointmentEnd:order.appointmentEnd, appointmentStart}),
    advance:value=>{clock=new Date(value);},
    restart:async()=>{
      runtime.close();
      runtime=createApp({dataDir, adminPassword:password, now:()=>clock});
      admin=request.agent(runtime.app);client=request(runtime.app);
      assert.equal((await admin.post('/api/auth/login').send({password})).status, 200);
    },
  };
}

test('Cada primera decisión de la tienda devuelve firstResponse; las siguientes no lo repiten', async t=>{
  for (const action of ['approve','propose','reject']) await t.test(action, async t=>{
    const f=await fixture(t), order=await f.book();
    assert.equal(f.marker(order), null);
    const response=await f.decide(order,action);
    assert.equal(response.status,200,JSON.stringify(response.body));
    assert.equal(response.body.firstResponse,true);
    const original=f.marker(order);
    assert.equal(original,'2026-10-12T12:00:00.000Z');
    f.advance('2026-10-12T12:10:00.000Z');
    const repeated=await f.decide(order,action);
    assert.equal(repeated.status,200,JSON.stringify(repeated.body));
    assert.equal(repeated.body.firstResponse,false);
    assert.equal(f.marker(order),original);
  });
});

test('Reagendar o añadir notas antes de la primera respuesta no pierde el link inicial', async t=>{
  const f=await fixture(t), order=await f.book();
  const moved=await f.reschedule(order);
  assert.equal(moved.status,200,JSON.stringify(moved.body));
  assert.equal((await f.admin.patch(`/api/admin/orders/${order.id}`).send({publicNotes:'Referencia de la solicitud'})).status,200);
  assert.equal(f.marker(order),null);
  const response=await f.decide(order,'approve');
  assert.equal(response.status,200,JSON.stringify(response.body));
  assert.equal(response.body.firstResponse,true);
  assert.ok(response.body.order.history.length>1);
});

test('La primera respuesta persiste al reiniciar y no reaparece al reagendar; no se publica en seguimiento', async t=>{
  const f=await fixture(t), order=await f.book();
  const untouched=await f.book();
  assert.equal((await f.decide(order,'approve')).body.firstResponse,true);
  const original=f.marker(order);
  await f.restart();
  assert.equal(f.marker(order),original);
  assert.equal(f.marker(untouched),null,'Reiniciar no marca como respondida una solicitud nueva pendiente');
  const moved=await f.reschedule(order);
  assert.equal(moved.status,200,JSON.stringify(moved.body));
  assert.equal((await f.decide(order,'approve')).body.firstResponse,false);
  assert.equal(f.marker(order),original);
  const tracked=await f.client.post('/api/public/track').send({token:order.trackingToken});
  assert.equal(tracked.status,200);
  assert.equal('firstResponse' in tracked.body,false);
  assert.equal('first_booking_response_at' in tracked.body.order,false);
  assert.equal('firstBookingResponseAt' in tracked.body.order,false);
});

test('Una decisión fallida no consume la primera respuesta; crear aprobada desde taller sí la registra', async t=>{
  const f=await fixture(t), order=await f.book();
  const invalid=await f.decide(order,'propose',{appointmentStart:'2026-10-11T14:00:00.000Z'});
  assert.ok([400,409].includes(invalid.status),JSON.stringify(invalid.body));
  assert.equal(f.marker(order),null);
  assert.equal((await f.decide(order,'reject')).body.firstResponse,true);
  const created=await f.book({approved:true});
  assert.equal(f.marker(created),'2026-10-12T12:00:00.000Z');
  const moved=await f.reschedule(created);
  assert.equal(moved.status,200,JSON.stringify(moved.body));
  assert.equal((await f.decide(created,'approve')).body.firstResponse,false);
});

test('Migración conserva registros y marca las citas legacy ya respondidas; una pendiente indeterminada recibe el link una vez', async t=>{
  const f=await fixture(t), statuses=['APROBADA','PROPUESTA','RECHAZADA','CANCELADA','PENDIENTE'];
  const orders=[];
  for(const status of statuses) orders.push(await f.book());
  for(const [index,status] of statuses.entries()){
    const order=orders[index];
    f.db.prepare('UPDATE orders SET booking_status=?,internal_notes=?,delivery_notes=? WHERE id=?').run(status,'Nota privada conservada','Referencia conservada',order.id);
  }
  f.db.exec('ALTER TABLE orders DROP COLUMN first_booking_response_at');
  f.db.pragma('user_version=9');
  const before=f.db.prepare('SELECT * FROM orders ORDER BY id').all();
  const history=f.db.prepare('SELECT * FROM history ORDER BY id').all();
  await f.restart();
  for(const [index,order] of orders.entries()){
    assert.equal(f.marker(order),statuses[index]==='PENDIENTE'?null:order.updatedAt);
  }
  const after=f.db.prepare('SELECT * FROM orders ORDER BY id').all().map(({first_booking_response_at,...row})=>row);
  assert.deepEqual(after,before,'Ningún dato anterior de la orden cambia durante la migración');
  assert.deepEqual(f.db.prepare('SELECT * FROM history ORDER BY id').all(),history);
  assert.equal((await f.decide(orders[0],'reject')).body.firstResponse,false);
  assert.equal((await f.decide(orders.at(-1),'reject')).body.firstResponse,true);
  assert.equal((await f.decide(orders.at(-1),'reject')).body.firstResponse,false);
});
