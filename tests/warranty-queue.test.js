import test from 'node:test';
import assert from 'node:assert/strict';
import {getActiveWarranties,getIntakeProgress,getWorkStage,getEffectiveWorkStatus,getWorkCycleDate,filterWorkOrders,sortWorkOrders} from '../src/lib/workQueue.js';

const shared={status:'COMPARTIDA',notes:'Revisión del trabajo original.',photos:[{id:1}]};
const cycle=(overrides={})=>({reference:'GAR-1',workflowStatus:'RECIBIDO',status:'ABIERTA',createdAt:'2026-11-02T12:00:00Z',receivedAt:'2026-11-02T14:00:00Z',intake:{status:'PENDIENTE',notes:'',photos:[]},...overrides});
const original=(overrides={})=>({id:1,status:'ENTREGADO',bookingStatus:'APROBADA',appointmentStart:'2025-01-01T14:00:00Z',createdAt:'2025-01-01T12:00:00Z',items:[{intake:shared}],paid:50000,total:50000,warranties:[cycle()],...overrides});

test('La cola exige revisión nueva de garantía aunque la revisión del trabajo original esté completa',()=>{
  const order=original(),before=structuredClone(order);
  assert.equal(getWorkStage(order).key,'RECEIVED_PENDING');
  assert.equal(getEffectiveWorkStatus(order),'RECIBIDO');
  assert.deepEqual(getIntakeProgress(order),{status:'PENDIENTE',complete:0,pending:1,inProgress:0,total:1});
  assert.equal(filterWorkOrders([order],{status:'ENTREGADO'}).length,0);
  assert.equal(filterWorkOrders([order],{status:'RECIBIDO',intakeStatus:'PENDIENTE'}).length,1);
  assert.deepEqual(order,before,'La clasificación no reabre físicamente ni reescribe el registro contable original');
});

test('Varias garantías de la orden se agregan sin usar ciclos cerrados ni evidencias anteriores',()=>{
  const order=original({warranties:[cycle({intake:shared}),cycle({reference:'GAR-2',workflowStatus:'SOLICITADA'}),cycle({workflowStatus:'ENTREGADO',status:'RESUELTA',intake:shared})]});
  assert.equal(getActiveWarranties(order).length,2);
  assert.equal(getWorkStage(order).key,'RECEIVED_REVIEWED');
  assert.deepEqual(getIntakeProgress(order),{status:'EN_CURSO',complete:1,pending:1,inProgress:0,total:2});
  assert.equal(getWorkStage({...order,warranties:[...order.warranties,cycle({reference:'GAR-4'})]}).key,'RECEIVED_PENDING');
});

test('La atención en garantía sigue cada etapa operativa y vuelve al histórico al entregar o rechazar',()=>{
  for(const [workflowStatus,key,effective] of [['SOLICITADA','AWAITING_RECEIPT','RECIBIDO'],['RECIBIDO','RECEIVED_PENDING','RECIBIDO'],['EN PROCESO','IN_PROGRESS','EN PROCESO'],['FINALIZADO','READY','FINALIZADO'],['ENTREGADO','DELIVERED','ENTREGADO'],['RECHAZADA','DELIVERED','ENTREGADO']]){
    const order=original({warranties:[cycle({workflowStatus})]});
    assert.equal(getWorkStage(order).key,key);
    assert.equal(getEffectiveWorkStatus(order),effective);
    if(['ENTREGADO','RECHAZADA'].includes(workflowStatus))assert.equal(getIntakeProgress(order).status,'COMPLETA');
  }
});

test('La prioridad de garantía usa la fecha del nuevo ciclo, no la cita de un trabajo antiguo',()=>{
  const warranty=original();
  const work={id:2,bookingStatus:'APROBADA',status:'RECIBIDO',appointmentStart:'2026-11-02T13:00:00Z',createdAt:'2026-11-02T12:00:00Z',appointment:{arrivedAt:'2026-11-02T13:00:00Z'},items:[{}]};
  assert.equal(getWorkCycleDate(warranty),'2026-11-02T14:00:00.000Z');
  assert.deepEqual(sortWorkOrders([warranty,work]).map(x=>x.id),[2,1]);
  assert.equal(getWorkCycleDate(original({warranties:[cycle({receivedAt:null})]})),'2026-11-02T12:00:00.000Z');
});
