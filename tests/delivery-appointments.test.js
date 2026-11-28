import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, relative, isAbsolute, basename} from 'node:path';
import request from 'supertest';
import {createApp} from '../server/app.js';

const password='Recogida-confirmada-pruebas-2026!';
const start='2026-10-13T14:00:00.000Z', nextStart='2026-10-13T18:00:00.000Z';
const expected=order=>({expectedAppointmentStart:order.appointmentStart,expectedAppointmentEnd:order.appointmentEnd});
async function fixture(t){
  const dataDir=mkdtempSync(join(tmpdir(),'gamerland-delivery-appointments-'));
  let clock='2026-10-12T12:00:00.000Z',runtime=createApp({dataDir,adminPassword:password,now:()=>new Date(clock)});
  let admin=request.agent(runtime.app),client=request(runtime.app);
  t.after(()=>{
    runtime.close();
    const target=resolve(dataDir),child=relative(resolve(tmpdir()),target);
    assert.ok(child&&!child.startsWith('..')&&!isAbsolute(child)&&basename(target).startsWith('gamerland-delivery-appointments-'));
    rmSync(target,{recursive:true,force:true});
  });
  assert.equal((await admin.post('/api/auth/login').send({password})).status,200);
  const service=(await client.get('/api/public/config')).body.services.find(value=>value.active);
  let sequence=0;
  return {
    get db(){return runtime.db;},get admin(){return admin;},get client(){return client;},
    setTime:value=>{clock=value;},
    get:async order=>(await admin.get(`/api/admin/orders/${order.id}`)).body.order,
    async book({delivery=true,manual=false}={}){
      const response=await (manual?admin:client).post(manual?'/api/admin/orders':'/api/public/bookings').send({
        customer:{firstName:'Cliente',lastName:'Prueba',document:`9987700${++sequence}`,phone:'3151111111',address:'Dirección privada ficticia'},
        items:[{serviceId:service.id,device:'Consola de prueba',issue:'Mantenimiento'}],appointmentStart:start,consent:true,
        deliveryRequested:delivery,deliveryAddress:delivery?'Dirección privada de prueba':'',deliveryNeighborhood:delivery?'Centro':'',...(manual?{bookingStatus:'APROBADA'}:{}),
      });
      assert.equal(response.status,201,JSON.stringify(response.body));
      return (await admin.get('/api/admin/orders').query({search:response.body.order.number})).body.orders.find(order=>order.number===response.body.order.number);
    },
    async decide(order,action,extra={}){
      const response=await admin.post(`/api/admin/orders/${order.id}/booking`).send({action,...extra});
      assert.equal(response.status,200,JSON.stringify(response.body));return response.body.order;
    },
    async restart(){runtime.close();runtime=createApp({dataDir,adminPassword:password,now:()=>new Date(clock)});admin=request.agent(runtime.app);client=request(runtime.app);assert.equal((await admin.post('/api/auth/login').send({password})).status,200);},
  };
}

test('Aprobar domicilio confirma la recogida por la tienda sin registrar llegada ni confirmación del cliente',async t=>{
  const f=await fixture(t),pending=await f.book();
  assert.equal(pending.appointment.confirmedAt,null);assert.equal(pending.appointment.confirmedByStore,false);assert.equal(pending.appointment.canConfirm,false);
  const approved=await f.decide(pending,'approve');
  assert.equal(approved.appointment.confirmedAt,'2026-10-12T12:00:00.000Z');
  assert.equal(approved.appointment.confirmedByStore,true);assert.equal(approved.appointment.canConfirm,false);
  assert.equal(approved.appointment.arrivedAt,null);assert.equal(approved.appointment.canArrive,true);assert.equal(approved.appointment.reminderEligible,true);
  f.setTime('2026-10-12T12:10:00.000Z');
  const repeated=await f.decide(approved,'approve');
  assert.equal(repeated.appointment.confirmedAt,approved.appointment.confirmedAt,'Reintentar la aprobación conserva la fecha de confirmación');
  const before=f.db.prepare('SELECT * FROM orders WHERE id=?').get(approved.id),history=f.db.prepare('SELECT * FROM history WHERE order_id=? ORDER BY id').all(approved.id);
  const legacyClient=await f.client.post(`/api/public/orders/${approved.trackingToken}/appointment`).send({action:'confirm',...expected(approved)});
  assert.equal(legacyClient.status,200,JSON.stringify(legacyClient.body));
  assert.deepEqual(f.db.prepare('SELECT * FROM orders WHERE id=?').get(approved.id),before);
  assert.deepEqual(f.db.prepare('SELECT * FROM history WHERE order_id=? ORDER BY id').all(approved.id),history);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM owner_notifications WHERE entity_id=? AND type='appointment_confirmed'").get(approved.id).n,0);
  f.setTime('2026-10-13T14:11:00.000Z');
  assert.equal((await f.get(approved)).appointment.noShowEligible,false);
  assert.equal((await f.admin.post(`/api/admin/orders/${approved.id}/appointment`).send({action:'no-show',...expected(approved)})).status,409);
});

test('Crear domicilio aprobado desde el taller confirma la cita, mientras presencial conserva la confirmación del cliente',async t=>{
  for(const delivery of [true,false])await t.test(delivery?'Domicilio':'Presencial',async t=>{
    const f=await fixture(t),order=await f.book({delivery,manual:true});
    assert.equal(order.appointment.confirmedByStore,delivery);
    assert.equal(order.appointment.confirmedAt,delivery?'2026-10-12T12:00:00.000Z':null);
    assert.equal(order.appointment.canConfirm,!delivery);
    assert.equal(order.appointment.arrivedAt,null);
    if(!delivery){
      const confirmed=await f.client.post(`/api/public/orders/${order.trackingToken}/appointment`).send({action:'confirm',...expected(order)});
      assert.equal(confirmed.status,200);assert.equal(confirmed.body.order.appointment.confirmedByStore,false);
      assert.equal(confirmed.body.order.appointment.confirmedAt,'2026-10-12T12:00:00.000Z');
      assert.equal(f.db.prepare("SELECT count(*) AS n FROM owner_notifications WHERE entity_id=? AND type='appointment_confirmed'").get(order.id).n,1);
    }
  });
});

test('Reagendar o proponer limpia la confirmación; aprobar o aceptar el nuevo domicilio confirma únicamente la nueva cita',async t=>{
  const f=await fixture(t),approved=await f.decide(await f.book(),'approve');
  const moved=await f.client.post(`/api/public/orders/${approved.trackingToken}/appointment`).send({action:'reschedule',...expected(approved),appointmentStart:nextStart});
  assert.equal(moved.status,200,JSON.stringify(moved.body));
  assert.equal(moved.body.order.appointment.confirmedAt,null);assert.equal(moved.body.order.appointment.confirmedByStore,false);
  f.setTime('2026-10-12T12:10:00.000Z');
  const reapproved=await f.decide(approved,'approve');
  assert.equal(reapproved.appointment.confirmedAt,'2026-10-12T12:10:00.000Z');assert.equal(reapproved.appointment.confirmedByStore,true);
  const proposed=await f.decide(reapproved,'propose',{appointmentStart:start});
  assert.equal(proposed.appointment.confirmedAt,null);assert.equal(proposed.appointment.confirmedByStore,false);
  f.setTime('2026-10-12T12:20:00.000Z');
  const accepted=await f.client.post(`/api/public/proposals/${approved.trackingToken}`).send({accept:true});
  assert.equal(accepted.status,200,JSON.stringify(accepted.body));
  assert.equal(accepted.body.order.bookingStatus,'APROBADA');assert.equal(accepted.body.order.appointment.confirmedByStore,true);
  assert.equal(accepted.body.order.appointment.confirmedAt,'2026-10-12T12:20:00.000Z');assert.equal(accepted.body.order.appointment.canConfirm,false);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM owner_notifications WHERE entity_id=? AND type='appointment_confirmed'").get(approved.id).n,0);
});

test('Domicilios legacy aprobados quedan confirmados por estado sin inventar fechas, llegada o acciones del cliente',async t=>{
  const f=await fixture(t),approved=await f.decide(await f.book(),'approve');
  f.db.prepare('UPDATE orders SET appointment_confirmed_at=NULL WHERE id=?').run(approved.id);
  const before=f.db.prepare('SELECT * FROM orders WHERE id=?').get(approved.id),history=f.db.prepare('SELECT * FROM history WHERE order_id=? ORDER BY id').all(approved.id);
  await f.restart();
  const legacy=await f.get(approved);
  assert.equal(legacy.appointment.confirmedByStore,true);assert.equal(legacy.appointment.confirmedAt,null);assert.equal(legacy.appointment.canConfirm,false);assert.equal(legacy.appointment.arrivedAt,null);
  const repeated=await f.client.post(`/api/public/orders/${approved.trackingToken}/appointment`).send({action:'confirm',...expected(approved)});
  assert.equal(repeated.status,200);
  assert.deepEqual(f.db.prepare('SELECT * FROM orders WHERE id=?').get(approved.id),before);
  assert.deepEqual(f.db.prepare('SELECT * FROM history WHERE order_id=? ORDER BY id').all(approved.id),history);
});
