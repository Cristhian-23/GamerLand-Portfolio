import test from 'node:test';
import assert from 'node:assert/strict';
import {getActiveWarrantyReminders} from '../src/lib/warrantyReminders.js';

test('El recordatorio incluye garantías activas de trabajos antiguos sin depender de las órdenes recientes',()=>{
  const warranties=[{id:1,orderId:999,workflowStatus:'SOLICITADA',createdAt:'2026-11-01T12:00:00Z'},
    {id:2,workflowStatus:'ENTREGADO',status:'RESUELTA'},{id:3,workflowStatus:'RECHAZADA'},
    {id:4,status:'ABIERTA',createdAt:'2026-11-02T12:00:00Z'}];
  const products=[{id:1,status:'ABIERTA'},{id:2,status:'EN PROCESO'},{id:3,status:'RESUELTA'},{id:4,status:'RECHAZADA'}];
  const before=structuredClone([warranties,products]);
  const rows=getActiveWarrantyReminders(warranties,products);
  assert.equal(rows.length,4);
  assert.equal(rows.find(row=>row.key==='work-1').warranty.orderId,999);
  assert.equal(rows.find(row=>row.key==='work-4').type,'workWarranty');
  assert.equal(rows.find(row=>row.key==='shop-1').type,'shopWarranty');
  assert.deepEqual([warranties,products],before);
});

test('Los recordatorios priorizan revisión nueva pendiente, revisión compartida, proceso, entrega y solicitudes',()=>{
  const work=(id,workflowStatus,intake)=>({id,workflowStatus,intake,createdAt:'2026-11-02T12:00:00Z'});
  const rows=getActiveWarrantyReminders([work(5,'SOLICITADA'),work(4,'FINALIZADO'),work(3,'EN PROCESO'),
    work(2,'RECIBIDO',{status:'COMPARTIDA',notes:'Revisión nueva',photos:[{id:1}]}),work(1,'RECIBIDO',{status:'PENDIENTE',notes:'',photos:[]})]);
  assert.deepEqual(rows.map(row=>row.warranty.id),[1,2,3,4,5]);
  assert.equal(rows[0].stageLabel,'Revisión pendiente');
  assert.equal(rows[1].stageLabel,'Lista para trabajar');
  assert.equal(rows[3].tone,'success');
});

test('Dos equipos con garantía en una misma orden se recuerdan por separado y los empates usan la fecha del ciclo',()=>{
  const rows=getActiveWarrantyReminders([{id:8,orderId:1,workflowStatus:'EN PROCESO',createdAt:'2026-11-02T12:00:00Z'},
    {id:9,orderId:1,workflowStatus:'EN PROCESO',createdAt:'2026-11-01T12:00:00Z'},
    {id:10,workflowStatus:'EN PROCESO',createdAt:null}]);
  assert.deepEqual(rows.map(row=>row.warranty.id),[9,8,10]);
  assert.equal(getActiveWarrantyReminders().length,0);
});
