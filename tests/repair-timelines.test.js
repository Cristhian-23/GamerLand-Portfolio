import test from 'node:test';
import assert from 'node:assert/strict';
import {getRepairTimelines} from '../src/lib/repairTimelines.js';

const now='2026-11-04T15:00:00Z';
const item=(id,estimatedDays)=>({id,code:'GL-2026-00001-P0'+id,device:'Consola',brand:'Sony',model:'PS'+id,serviceName:'Reparación',estimatedDays});
const order=(items,overrides={})=>({id:1,number:'GL-2026-00001',bookingStatus:'APROBADA',status:'RECIBIDO',deliveryRequested:true,
  createdAt:'2026-09-01T12:00:00Z',appointmentStart:'2026-10-01T14:00:00Z',appointment:{arrivedAt:'2026-11-01T14:00:00Z'},
  customer:{firstName:'Cliente',lastName:'Prueba'},items,history:[],...overrides});

test('Cada consola compara su propio plazo con días calendario desde la recogida real y ordena las más demoradas',()=>{
  const original=order([item(1,7),item(2,1),item(3,3),item(4,2)]),before=structuredClone(original);
  const rows=getRepairTimelines([original],{now});
  assert.deepEqual(rows.map(row=>row.itemId),[2,4,3,1]);
  assert.deepEqual(rows.map(row=>row.category),['OVERDUE','OVERDUE','DUE_TODAY','ON_TRACK']);
  assert.ok(rows.every(row=>row.elapsedDays===3));
  assert.equal(rows[0].overdueDays,2);assert.equal(rows[0].dueDate,'2026-11-02');
  assert.equal(rows[2].remainingDays,0);assert.equal(rows[3].remainingDays,4);
  assert.equal(rows[3].dueDate,'2026-11-08');assert.deepEqual(original,before);
});

test('Mismo día vence el día de recepción en Bogotá y cruza de día a medianoche local',()=>{
  const sameDay=order([item(1,0)],{appointment:{arrivedAt:'2026-11-04T04:30:00Z'}});
  const before=getRepairTimelines([sameDay],{now:'2026-11-04T04:59:59Z'})[0];
  assert.equal(before.elapsedDays,0);assert.equal(before.dueDate,'2026-11-03');assert.equal(before.category,'DUE_TODAY');
  const after=getRepairTimelines([sameDay],{now:'2026-11-04T05:00:00Z'})[0];
  assert.equal(after.elapsedDays,1);assert.equal(after.overdueDays,1);assert.equal(after.category,'OVERDUE');
});

test('Un equipo incorporado después empieza en su incorporación y no hereda los días anteriores',()=>{
  const added=item(2,3),original=order([item(1,3),added],{history:[
    {at:'2026-11-03T16:00:00Z',note:`Se añadieron equipos a esta orden: ${added.code}: Consola (Reparación). Motivo: Otro equipo. Se conserva el mismo bloque de agenda; cada equipo agregado tendrá revisión inicial con notas y fotos antes de trabajarlo.`},
    {at:'2026-11-04T12:00:00Z',note:`Una nota menciona ${added.code}: no es un ingreso.`},
  ]});
  const rows=getRepairTimelines([original],{now}),a=rows.find(row=>row.itemId===1),b=rows.find(row=>row.itemId===2);
  assert.equal(a.elapsedDays,3);assert.equal(a.startSource,'RECEIPT');
  assert.equal(b.elapsedDays,1);assert.equal(b.remainingDays,2);assert.equal(b.startSource,'ITEM_ADDED');
  const beforeReceipt=order([added],{appointment:{arrivedAt:'2026-11-04T12:00:00Z'},history:original.history});
  assert.equal(getRepairTimelines([beforeReceipt],{now})[0].elapsedDays,0);
});

test('Una cita sin recibir no inicia contador ni vence por tener agenda o creación antiguas',()=>{
  const row=getRepairTimelines([order([item(1,2)],{appointment:{arrivedAt:null}})],{now})[0];
  assert.equal(row.category,'AWAITING_RECEIPT');assert.equal(row.elapsedDays,null);assert.equal(row.dueDate,null);assert.equal(row.remainingDays,null);
});

test('Los registros antiguos sin fecha real o sin plazo no inventan fechas ni confunden cero con pendiente',()=>{
  const unknown=order([item(1,2)],{status:'EN PROCESO',appointment:{arrivedAt:null}});
  const row=getRepairTimelines([unknown],{now})[0];assert.equal(row.category,'MISSING_RECEIPT');assert.equal(row.elapsedDays,null);assert.equal(row.dueDate,null);
  const future=order([item(1,2)],{appointment:{arrivedAt:'2026-12-01T12:00:00Z'}});
  assert.equal(getRepairTimelines([future],{now})[0].category,'MISSING_RECEIPT');
  for(const value of [null,undefined,'',-1,1.5,'texto',91]){
    const missing=getRepairTimelines([order([item(1,value)])],{now})[0];
    assert.equal(missing.category,'MISSING_ESTIMATE');assert.equal(missing.elapsedDays,3);assert.equal(missing.remainingDays,null);
  }
});

test('Pendientes, rechazadas, canceladas, finalizadas y garantías no reutilizan el plazo de la reparación original',()=>{
  const original=order([item(1,3)]);
  const rows=getRepairTimelines([
    ...['PENDIENTE','PROPUESTA','RECHAZADA','CANCELADA'].map(bookingStatus=>({...original,bookingStatus})),
    ...['FINALIZADO','ENTREGADO'].map(status=>({...original,status,warranties:[{workflowStatus:'EN PROCESO',receivedAt:now}]})),
  ],{now});
  assert.equal(rows.length,0);assert.deepEqual(getRepairTimelines(),[]);
});

test('Las garantías cuentan desde su nueva recepción sin heredar el plazo original ni contar días antes de recibirlas',()=>{
  const original=order([item(1,7)],{status:'ENTREGADO'});
  const received={id:11,reference:'GAR-11',orderId:1,orderNumber:original.number,itemId:1,itemCode:original.items[0].code,itemName:'Consola PS5',
    workflowStatus:'EN PROCESO',receivedAt:'2026-11-03T14:00:00Z',customerName:'Cliente Prueba'};
  const rows=getRepairTimelines([original],{now,warranties:[received,{...received,id:12,workflowStatus:'SOLICITADA',receivedAt:null},
    {...received,id:13,workflowStatus:'FINALIZADO'},{...received,id:14,workflowStatus:'ENTREGADO'}]});
  assert.equal(rows.length,2);
  const current=rows.find(row=>row.warranty.id===11),pending=rows.find(row=>row.warranty.id===12);
  assert.equal(current.kind,'warranty');assert.equal(current.elapsedDays,1);assert.equal(current.estimatedDays,null);
  assert.equal(current.category,'MISSING_ESTIMATE');assert.equal(current.dueDate,null);assert.equal(current.remainingDays,null);
  assert.equal(pending.category,'AWAITING_RECEIPT');assert.equal(pending.elapsedDays,null);
});
