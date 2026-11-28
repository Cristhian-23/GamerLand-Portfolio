import test from 'node:test';
import assert from 'node:assert/strict';
import {hasWorkItemChanges} from '../src/lib/workOrderDraft.js';

const savedItem=()=>({id:1,code:'QA-P01',device:'Consola',laborCost:50000,warrantyDays:30,
  complexity:'BASICA',estimatedDays:2,timelineNotes:'Sujeto a diagnóstico',notes:'Pruebas del equipo',
  partLines:[{id:10,inventoryId:3,name:'Repuesto',quantity:1,unitCost:5000,unitPrice:8000}],
  intake:{notes:'Recepción original',sharedAt:'2026-11-18T15:00:00Z',photos:[{id:1,url:'/foto-original'}]},
});

test('Corregir, eliminar o agregar fotos no crea cambios pendientes aunque la actualización tenga la misma hora',()=>{
  const draft=[savedItem()],saved=structuredClone(draft);
  saved[0].intake.photos[0].url='/foto-corregida?v=2';
  assert.equal(hasWorkItemChanges(draft,saved),false);
  saved[0].intake.photos=[];
  assert.equal(hasWorkItemChanges(draft,saved),false,'Permite reabrir la revisión tras quitar la última foto');
  saved[0].intake.photos=[{id:2,url:'/foto-nueva'}];
  assert.equal(hasWorkItemChanges(draft,saved),false);
  assert.equal(draft[0].intake.photos[0].url,'/foto-original');
});

test('Conserva la protección de cambios reales de trabajo, plazos, notas y repuestos al refrescar evidencias',()=>{
  const saved=[savedItem()];
  for(const [key,value] of Object.entries({laborCost:60000,warrantyDays:60,complexity:'ALTA',estimatedDays:4,timelineNotes:'Otro plazo',notes:'Nueva observación'})){
    const draft=structuredClone(saved);draft[0][key]=value;
    saved[0].intake.photos=[];
    assert.equal(hasWorkItemChanges(draft,saved),true,key);
  }
  for(const [key,value] of Object.entries({quantity:2,unitCost:6000,unitPrice:9000})){
    const draft=structuredClone(saved);draft[0].partLines[0][key]=value;
    assert.equal(hasWorkItemChanges(draft,saved),true,key);
  }
  const draft=structuredClone(saved);draft[0].partLines=[];
  assert.equal(hasWorkItemChanges(draft,saved),true);
  assert.equal(hasWorkItemChanges([],saved),true);
});
