import test from 'node:test';
import assert from 'node:assert/strict';
import {warrantyMessage} from '../src/lib/warrantyMessages.js';

test('Los avisos de garantía identifican el nuevo ciclo sin repetir links, importes ni datos privados',()=>{
  const warranty={reference:'GAR-12',itemCode:'GL-2026-00001-P01',itemName:'Sony PlayStation 5',resolution:'Conector ajustado.',internalNotes:'PRIVADO',trackingToken:'TOKEN-PRIVADO',intake:{status:'COMPARTIDA',notes:'Prueba de encendido documentada.'}};
  for(const kind of ['received','review','started','finished','delivered','rejected','update','evidence']){
    const message=warrantyMessage(warranty,kind,'Avance público.');
    assert.match(message,/GAR-12/);
    assert.ok(message.length<550);
    assert.doesNotMatch(message,/https?:|20\.000|TOKEN-PRIVADO|PRIVADO/);
  }
});

test('El aviso de revisión no comparte un borrador y las notas extensas no saturan WhatsApp',()=>{
  const warranty={reference:'GAR-1',intake:{status:'PENDIENTE',notes:'BORRADOR PRIVADO'}};
  assert.doesNotMatch(warrantyMessage(warranty,'review'),/BORRADOR PRIVADO/);
  const shared=warrantyMessage({...warranty,intake:{status:'COMPARTIDA',notes:'Observación '.repeat(300)}},'review');
  assert.match(shared,/Observación/);assert.ok(shared.length<450);assert.match(shared,/seguimiento/);
});

test('La garantía finalizada a domicilio pide disponibilidad para devolver el equipo sin adelantar la entrega al inicio',()=>{
  const warranty={reference:'GAR-2',itemName:'Nintendo Switch',resolution:'Pruebas de funcionamiento completadas.'};
  const delivery=warrantyMessage({...warranty,deliveryRequested:true},'finished');
  assert.match(delivery,/¿Qué día y a qué hora podemos llevarte el equipo a domicilio\?/);
  assert.match(delivery,/Resultado: Pruebas de funcionamiento completadas\./);
  assert.doesNotMatch(delivery,/https?:|\$|\d{1,2}:\d{2}|recoger/i);
  const meeting=warrantyMessage({...warranty,deliveryRequested:false},'finished');
  assert.match(meeting,/Coordinemos la entrega de tu equipo\./);
  assert.doesNotMatch(meeting,/domicilio|qué día|qué hora/i);
  const started=warrantyMessage({...warranty,deliveryRequested:true},'started');
  assert.match(started,/Iniciamos el trabajo en garantía/);
  assert.doesNotMatch(started,/domicilio|llevarte|qué día|qué hora/i);
});
