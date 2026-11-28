import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,relative,isAbsolute,basename} from 'node:path';
import request from 'supertest';
import {createApp} from '../server/app.js';

const password='Resumen-plazos-pruebas-2026!',asOf='2026-11-04T14:00:00.000Z';

async function fixture(t) {
  const dataDir=mkdtempSync(join(tmpdir(),'gamerland-dashboard-repairs-'));
  const runtime=createApp({dataDir,adminPassword:password,now:()=>new Date(asOf)}),db=runtime.db;
  t.after(()=>{
    runtime.close();
    const target=resolve(dataDir),child=relative(resolve(tmpdir()),target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-dashboard-repairs-'));
    rmSync(target,{recursive:true,force:true});
  });
  const admin=request.agent(runtime.app),client=request(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({password})).status,200);
  const customer=Number(db.prepare('INSERT INTO customers(first_name,last_name,document,phone,address,created_at) VALUES(?,?,?,?,?,?)').run('Cliente','Prueba','QA876543','573000000000','Dirección ficticia',asOf).lastInsertRowid);
  const service=db.prepare('SELECT id,name FROM services LIMIT 1').get();
  let sequence=0;
  const seed=({bookingStatus='APROBADA',status='RECIBIDO',arrivedAt='2026-10-25T15:00:00.000Z',days=[3],createdAt='2026-10-01T14:00:00.000Z'}={})=>{
    const number='QA-PLAZOS-'+(++sequence);
    const id=Number(db.prepare('INSERT INTO orders(number,customer_id,booking_status,status,appointment_start,appointment_end,created_at,updated_at,tracking_token,appointment_arrived_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(number,customer,bookingStatus,status,'2026-10-25T14:00:00.000Z','2026-10-25T16:00:00.000Z',createdAt,asOf,'qa-plazos-'+String(sequence).padStart(32,'0'),arrivedAt).lastInsertRowid);
    days.forEach((estimatedDays,index)=>db.prepare('INSERT INTO order_items(order_id,code,device,brand,model,issue,service_id,service_name,duration_minutes,labor_cost,estimated_days,timeline_notes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id,number+'-P0'+(index+1),'Consola','Sony','PS'+(index+3),'Prueba de plazos',service.id,service.name,60,40000,estimatedDays,'Plazo comunicado al cliente para el equipo '+(index+1)));
    return {id,number};
  };
  const dashboard=async query=>{
    const response=await admin.get('/api/admin/dashboard').query(query);
    assert.equal(response.status,200,JSON.stringify(response.body));
    return response.body;
  };
  return {...runtime,admin,client,seed,dashboard};
}

test('El resumen conserva todas las reparaciones activas antiguas con sus plazos e historial fuera de órdenes recientes y del rango contable',async t=>{
  const f=await fixture(t);
  const old=f.seed({days:[2,7]}),inProgress=f.seed({status:'EN PROCESO'}),waiting=f.seed({arrivedAt:null});
  const addedAt='2026-10-27T16:00:00.000Z';
  const note=`Se añadieron equipos a esta orden: ${old.number}-P02: Consola (Reparación). Motivo: Segundo equipo recibido.`;
  f.db.prepare('INSERT INTO history(order_id,status,note,at) VALUES(?,?,?,?)').run(old.id,'RECIBIDO',note,addedAt);
  for(const bookingStatus of ['PENDIENTE','PROPUESTA','CANCELADA','RECHAZADA'])f.seed({bookingStatus});
  f.seed({status:'ENTREGADO'});
  for(let n=0;n<12;n++)f.seed({status:'FINALIZADO'});
  const report=await f.dashboard({from:'2025-01-01',to:'2025-01-31'});
  assert.equal((await f.client.get('/api/admin/dashboard')).status,401);
  assert.equal(report.asOf,asOf);
  assert.equal(report.recentOrders.length,8);
  assert.ok(!report.recentOrders.some(order=>order.id===old.id));
  assert.deepEqual(report.repairOrders.map(order=>order.id),[old.id,inProgress.id,waiting.id]);
  const repair=report.repairOrders.find(order=>order.id===old.id);
  assert.equal(repair.appointment.arrivedAt,'2026-10-25T15:00:00.000Z');
  assert.deepEqual(repair.items.map(item=>item.estimatedDays),[2,7]);
  assert.deepEqual(repair.items.map(item=>item.timelineNotes),['Plazo comunicado al cliente para el equipo 1','Plazo comunicado al cliente para el equipo 2']);
  assert.deepEqual(repair.history,[{status:'RECIBIDO',note,at:addedAt}]);
  assert.equal(report.repairOrders.find(order=>order.id===waiting.id).appointment.arrivedAt,null);
  const another=await f.dashboard({from:'2027-03-01',to:'2027-03-31'});
  assert.deepEqual(another.repairOrders,report.repairOrders);
  assert.equal(another.asOf,asOf);
});
