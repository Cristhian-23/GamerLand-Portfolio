import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readdirSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,dirname,join} from 'node:path';
import request from 'supertest';
import {createApp} from '../server/app.js';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0ioAAAAASUVORK5CYII=','base64');
const changed=Buffer.concat([png,Buffer.from('replacement')]);
const password='Fotos-garantia-pruebas-2026!';
const ok=(response,status=200)=>{assert.equal(response.status,status,JSON.stringify(response.body));return response.body;};
async function fixture(t){
  const dataDir=mkdtempSync(join(tmpdir(),'gamerland-warranty-photo-'));let now='2026-11-18T12:00:00.000Z';
  const runtime=createApp({dataDir,adminPassword:password,now:()=>new Date(now)}),db=runtime.db,admin=request.agent(runtime.app),client=request(runtime.app);
  t.after(()=>{runtime.close();assert.equal(dirname(resolve(dataDir)),resolve(tmpdir()));assert.ok(dataDir.split(/[\\/]/).at(-1).startsWith('gamerland-warranty-photo-'));rmSync(dataDir,{recursive:true,force:true});});
  ok(await admin.post('/api/auth/login').send({password}));
  const customer=Number(db.prepare('INSERT INTO customers(first_name,last_name,document,phone,address,created_at) VALUES(?,?,?,?,?,?)').run('Cliente','Prueba','QA771122','573000000000','Dirección ficticia',now).lastInsertRowid);
  const service=db.prepare('SELECT id FROM services LIMIT 1').get();
  const token='qa-warranty-photos-'+String(1).padStart(32,'0');
  const orderId=Number(db.prepare("INSERT INTO orders(number,customer_id,booking_status,status,appointment_start,appointment_end,created_at,updated_at,delivered_at,tracking_token,price_confirmed,inventory_committed) VALUES('QA-PHOTO-1',?,'APROBADA','ENTREGADO',?,?,?,?,?,?,1,1)").run(customer,'2026-11-15T14:00:00Z','2026-11-15T16:00:00Z',now,now,'2026-11-15T17:00:00Z',token).lastInsertRowid);
  const itemId=Number(db.prepare('INSERT INTO order_items(order_id,code,device,model,issue,service_id,service_name,duration_minutes,labor_cost,warranty_days,intake_notes,intake_shared_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(orderId,'QA-PHOTO-1-P01','Consola','PS5','Prueba',service.id,'Reparación',60,50000,30,'Notas originales','2026-11-15T15:00:00Z').lastInsertRowid);
  writeFileSync(join(dataDir,'uploads','original.png'),png);
  db.prepare("INSERT INTO evidence(order_id,item_id,purpose,filename,mime_type,caption,visible,created_at) VALUES(?,?,'INITIAL_REVIEW','original.png','image/png','Original',1,?)").run(orderId,itemId,now);
  db.prepare('INSERT INTO payments(order_id,amount,method,at) VALUES(?,50000,?,?)').run(orderId,'Efectivo',now);
  const original=Object.fromEntries(['orders','order_items','payments','evidence'].map(table=>[table,db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]));
  const warranty=ok(await admin.post('/api/admin/warranties').send({orderId,itemId,description:'Reapareció la falla reparada.',related:true}),201).warranty;
  ok(await admin.post(`/api/admin/warranties/${warranty.id}/receive`).send({}));
  ok(await admin.patch(`/api/admin/warranties/${warranty.id}/intake`).send({notes:'Nueva revisión de garantía.'}));
  return {...runtime,admin,client,dataDir,token,orderId,id:warranty.id,original,
    advance:()=>{now='2026-11-18T13:00:00.000Z';},
    detail:async()=>ok(await admin.get(`/api/admin/warranties/${warranty.id}`)).warranty,
    track:async()=>ok(await client.post('/api/public/track').send({token})).order,
    upload:async(caption='Foto nueva')=>ok(await admin.post(`/api/admin/warranties/${warranty.id}/intake/photos`).field('caption',caption).attach('photos',png,'revision.png'),201).warranty,
    assertOriginal:()=>{for(const [table,rows] of Object.entries(original))assert.deepEqual(db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),rows,table);},
  };
}

test('Reemplazar y eliminar borradores de garantía conserva privacidad, valida imágenes y cambia la versión del archivo',async t=>{
  const f=await fixture(t),uploaded=await f.upload('DESCRIPCIÓN PRIVADA'),photo=uploaded.intake.photos[0];
  const old=f.db.prepare('SELECT * FROM warranty_evidence WHERE id=?').get(photo.id),files=readdirSync(join(f.dataDir,'uploads'));
  assert.equal((await f.client.delete(`/api/admin/warranty-evidence/${photo.id}`)).status,401);
  assert.equal((await f.client.post(`/api/admin/warranty-evidence/${photo.id}/replace`)).status,401);
  assert.equal((await f.admin.delete(`/api/admin/warranty-evidence/${photo.id}`).set('Origin','https://ajeno.example')).status,403);
  assert.equal((await f.admin.post('/api/admin/warranty-evidence/999999/replace').attach('photo',png,'foto.png')).status,404);
  assert.equal((await f.admin.post(`/api/admin/warranty-evidence/${photo.id}/replace`).attach('photo',Buffer.from('<svg/>'),'mal.png')).status,400);
  assert.equal((await f.admin.post(`/api/admin/warranty-evidence/${photo.id}/replace`).send({})).status,400);
  assert.equal((await f.admin.post(`/api/admin/warranty-evidence/${photo.id}/replace`).attach('photo',png,'a.png').attach('photo',png,'b.png')).status,400);
  assert.equal((await f.admin.post(`/api/admin/warranty-evidence/${photo.id}/replace`).attach('photo',Buffer.alloc(8*1024*1024+1),'grande.png')).status,400);
  assert.deepEqual(readdirSync(join(f.dataDir,'uploads')),files);
  f.advance();
  const updated=ok(await f.admin.post(`/api/admin/warranty-evidence/${photo.id}/replace`).field('reason','MOTIVO PRIVADO').field('caption','NUEVA DESCRIPCIÓN PRIVADA').attach('photo',changed,'nueva.png')).warranty;
  const replaced=updated.intake.photos[0],row=f.db.prepare('SELECT * FROM warranty_evidence WHERE id=?').get(photo.id);
  assert.equal(replaced.id,photo.id);assert.notEqual(replaced.url,photo.url);assert.notEqual(replaced.version,photo.version);
  assert.equal(replaced.visible,false);assert.equal(row.purpose,'INITIAL_REVIEW');assert.notEqual(row.filename,old.filename);
  assert.equal(existsSync(join(f.dataDir,'uploads',old.filename)),false);assert.equal(existsSync(join(f.dataDir,'uploads',row.filename)),true);
  assert.notEqual(row.created_at,old.created_at);assert.equal(updated.intake.sharedAt,null);
  assert.equal((await f.client.get(`/api/public/warranty-evidence/${photo.id}`).query({token:f.token})).status,404);
  let tracked=await f.track();assert.deepEqual(tracked.warranties[0].intake.photos,[]);
  assert.doesNotMatch(JSON.stringify(tracked.warranties),/MOTIVO PRIVADO|DESCRIPCIÓN PRIVADA|\.png/);
  const deleted=ok(await f.admin.delete(`/api/admin/warranty-evidence/${photo.id}`).send({reason:'OTRO MOTIVO PRIVADO'})).warranty;
  assert.deepEqual(deleted.intake.photos,[]);assert.equal(deleted.intake.status,'PENDIENTE');
  assert.equal(existsSync(join(f.dataDir,'uploads',row.filename)),false);
  assert.equal((await f.admin.delete(`/api/admin/warranty-evidence/${photo.id}`)).status,404);
  tracked=await f.track();assert.doesNotMatch(JSON.stringify(tracked.warranties),/MOTIVO PRIVADO|DESCRIPCIÓN PRIVADA/);
  assert.match(deleted.history.map(entry=>entry.note).join(' '),/reemplazó/);assert.match(deleted.history.map(entry=>entry.note).join(' '),/eliminó/);
  f.assertOriginal();
});

test('Las fotos publicadas y cerradas de garantía se corrigen conservando publicación, etapas y finanzas; quitar la última bloquea avanzar',async t=>{
  const f=await fixture(t);let current=await f.upload('Recepción publicada');
  current=ok(await f.admin.post(`/api/admin/warranties/${f.id}/intake/share`).send({})).warranty;
  const publishedAt=current.intake.sharedAt,first=current.intake.photos[0];
  assert.equal((await f.client.get(first.url.replace('/admin/warranty-evidence/','/public/warranty-evidence/')+'&token='+f.token)).status,200);
  current=ok(await f.admin.delete(`/api/admin/warranty-evidence/${first.id}`).send({reason:'Imagen equivocada'})).warranty;
  assert.equal(current.intake.sharedAt,publishedAt);assert.equal(current.workflowStatus,'RECIBIDO');assert.equal(current.intake.notes,'Nueva revisión de garantía.');
  assert.equal((await f.admin.patch(`/api/admin/warranties/${f.id}`).send({workflowStatus:'EN PROCESO'})).status,409);
  assert.equal((await f.client.get(`/api/public/warranty-evidence/${first.id}`).query({token:f.token})).status,404);
  current=await f.upload('Recepción corregida');assert.equal(current.intake.photos[0].visible,true);assert.equal(current.intake.sharedAt,publishedAt);
  assert.equal((await f.admin.patch(`/api/admin/warranties/${f.id}/intake`).send({notes:'Reescribir notas publicadas'})).status,409);
  current=ok(await f.admin.patch(`/api/admin/warranties/${f.id}`).send({workflowStatus:'EN PROCESO'})).warranty;
  current=ok(await f.admin.post(`/api/admin/warranties/${f.id}/evidence`).field('caption','Avance visible').field('visible','true').attach('photos',png,'avance.png'),201).warranty;
  const work=current.evidence[0],intake=current.intake.photos[0];
  const preserved={status:current.workflowStatus,received:current.receivedAt,started:current.startedAt,shared:current.intake.sharedAt};
  current=ok(await f.admin.post(`/api/admin/warranty-evidence/${work.id}/replace`).field('reason','Foto correcta del avance').attach('photo',changed,'avance-nuevo.png')).warranty;
  assert.equal(current.evidence[0].caption,'Avance visible');assert.equal(current.evidence[0].visible,true);assert.notEqual(current.evidence[0].url,work.url);
  assert.deepEqual({status:current.workflowStatus,received:current.receivedAt,started:current.startedAt,shared:current.intake.sharedAt},preserved);
  current=ok(await f.admin.delete(`/api/admin/warranty-evidence/${intake.id}`).send({})).warranty;
  assert.equal((await f.admin.patch(`/api/admin/warranties/${f.id}`).send({workflowStatus:'FINALIZADO',resolution:'Pruebas completadas'})).status,409);
  await f.upload('Nueva evidencia de recepción');
  ok(await f.admin.patch(`/api/admin/warranties/${f.id}`).send({workflowStatus:'FINALIZADO',resolution:'Pruebas completadas'}));
  current=ok(await f.admin.patch(`/api/admin/warranties/${f.id}`).send({workflowStatus:'ENTREGADO'})).warranty;
  const terminal={workflowStatus:current.workflowStatus,status:current.status,receivedAt:current.receivedAt,startedAt:current.startedAt,finalizedAt:current.finalizedAt,deliveredAt:current.deliveredAt,resolution:current.resolution};
  const finalPhoto=current.intake.photos[0];
  f.advance();current=ok(await f.admin.post(`/api/admin/warranty-evidence/${finalPhoto.id}/replace`).field('reason','Corregimos la evidencia de recepción').attach('photo',changed,'final-nueva.png')).warranty;
  assert.equal(current.intake.sharedAt,publishedAt);assert.equal(current.intake.photos[0].visible,true);
  current=await f.upload('Foto añadida al ciclo cerrado');assert.equal(current.intake.photos.length,2);assert.ok(current.intake.photos.every(photo=>photo.visible));
  current=ok(await f.admin.delete(`/api/admin/warranty-evidence/${work.id}`).send({reason:'Retiramos el avance equivocado'})).warranty;
  assert.equal(current.evidence.length,0);
  assert.deepEqual(Object.fromEntries(Object.keys(terminal).map(key=>[key,current[key]])),terminal);
  const tracked=await f.track();assert.equal(tracked.warranties[0].intake.photos.length,2);assert.equal(tracked.warranties[0].evidence.length,0);
  assert.match(tracked.warranties[0].history.map(entry=>entry.note).join(' '),/Corregimos la evidencia de recepción/);
  const publicPhoto=tracked.warranties[0].intake.photos[0];assert.equal((await f.client.get(publicPhoto.url)).status,200);
  assert.equal((await f.client.get(publicPhoto.url.replace(f.token,'token-ajeno-'+String(2).padStart(32,'0')))).status,404);
  assert.equal((await f.client.get(`/api/public/warranty-evidence/${work.id}`).query({token:f.token})).status,404);
  f.assertOriginal();
});

test('Un reemplazo de garantía fallido revierte la base y retira el archivo nuevo, conservando el anterior',async t=>{
  const f=await fixture(t),current=await f.upload(),photo=current.intake.photos[0];
  const before=f.db.prepare('SELECT * FROM warranty_evidence WHERE id=?').get(photo.id),files=readdirSync(join(f.dataDir,'uploads'));
  f.db.exec("CREATE TEMP TRIGGER qa_reject_warranty_replacement BEFORE UPDATE ON warranty_evidence BEGIN SELECT RAISE(ABORT,'qa replacement rollback'); END;");
  assert.equal((await f.admin.post(`/api/admin/warranty-evidence/${photo.id}/replace`).attach('photo',changed,'nuevo.png')).status,409);
  assert.deepEqual(f.db.prepare('SELECT * FROM warranty_evidence WHERE id=?').get(photo.id),before);
  assert.deepEqual(readdirSync(join(f.dataDir,'uploads')),files);assert.equal(existsSync(join(f.dataDir,'uploads',before.filename)),true);
  f.db.exec('DROP TRIGGER qa_reject_warranty_replacement;');f.assertOriginal();
});
