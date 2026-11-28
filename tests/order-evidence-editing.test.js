import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync,readdirSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import request from 'supertest';
import {createApp} from '../server/app.js';

const password='Fotos-orden-pruebas-2026!',at='2026-11-18T15:00:00.000Z',old='2026-11-17T14:00:00.000Z';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0ioAAAAASUVORK5CYII=','base64');
const replacement=Buffer.concat([png,Buffer.from('replacement-picture')]);
const ok=(response,status=200)=>{assert.equal(response.status,status,JSON.stringify(response.body));return response.body;};
async function fixture(t){
  const dataDir=mkdtempSync(join(tmpdir(),'gamerland-photo-edit-'));
  const runtime=createApp({dataDir,adminPassword:password,now:()=>new Date(at)}),db=runtime.db;
  t.after(()=>{runtime.close();assert.equal(dirname(resolve(dataDir)),resolve(tmpdir()));assert.ok(dataDir.split(/[\\/]/).at(-1).startsWith('gamerland-photo-edit-'));rmSync(dataDir,{recursive:true,force:true});});
  const admin=request.agent(runtime.app),client=request(runtime.app);ok(await admin.post('/api/auth/login').send({password}));
  const customer=Number(db.prepare('INSERT INTO customers(first_name,last_name,document,phone,address,created_at) VALUES(?,?,?,?,?,?)').run('Cliente','Prueba','QA987654','573000000000','Dirección ficticia',old).lastInsertRowid);
  const service=db.prepare('SELECT id,name FROM services LIMIT 1').get();let sequence=0;
  const seed=(status='ENTREGADO')=>{
    const number='QA-FOTO-'+(++sequence),token=randomBytes(24).toString('hex');
    const id=Number(db.prepare("INSERT INTO orders(number,customer_id,booking_status,status,appointment_start,appointment_end,created_at,updated_at,tracking_token,price_confirmed,appointment_arrived_at,finalized_at,delivered_at,inventory_committed) VALUES(?,?,'APROBADA',?,?,?,?,?,?,1,?,?,?,?)").run(number,customer,status,old,'2026-11-17T16:00:00.000Z',old,old,token,old,['FINALIZADO','ENTREGADO'].includes(status)?old:null,status==='ENTREGADO'?old:null,status==='ENTREGADO'?1:0).lastInsertRowid);
    const itemId=Number(db.prepare('INSERT INTO order_items(order_id,code,device,model,issue,service_id,service_name,duration_minutes,labor_cost,warranty_days,intake_notes,intake_shared_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id,number+'-P01','Consola','PlayStation 5','Prueba de fotos',service.id,service.name,60,50000,30,'Estado inicial del equipo publicado',old).lastInsertRowid);
    db.prepare('INSERT INTO payments(order_id,amount,method,at) VALUES(?,50000,?,?)').run(id,'Efectivo',old);
    return {id,itemId,token,number};
  };
  const photo=(order,purpose='INITIAL_REVIEW',visible=1,caption='Foto original')=>{
    const filename=randomUUID()+'.png';writeFileSync(join(dataDir,'uploads',filename),png);
    const id=Number(db.prepare('INSERT INTO evidence(order_id,item_id,purpose,filename,mime_type,caption,visible,created_at) VALUES(?,?,?,?,?,?,?,?)').run(order.id,purpose==='INITIAL_REVIEW'?order.itemId:null,purpose,filename,'image/png',caption,visible,old).lastInsertRowid);
    return {id,filename};
  };
  const stable=order=>({order:db.prepare('SELECT status,booking_status,appointment_start,appointment_end,appointment_arrived_at,finalized_at,delivered_at,price_confirmed,inventory_committed FROM orders WHERE id=?').get(order.id),items:db.prepare('SELECT * FROM order_items WHERE order_id=?').all(order.id),payments:db.prepare('SELECT * FROM payments WHERE order_id=?').all(order.id)});
  return {...runtime,dataDir,admin,client,seed,photo,stable,track:async order=>ok(await client.post('/api/public/track').send({token:order.token})).order};
}

test('Reemplazar una foto publicada de revisión en orden entregada conserva pertenencia, cuenta y revisión, y actualiza el seguimiento',async t=>{
  const f=await fixture(t),order=f.seed(),photo=f.photo(order),before=f.stable(order),original=(await f.track(order)).items[0].intake.photos[0];
  const result=ok(await f.admin.post(`/api/admin/evidence/${photo.id}/replace`).field('reason','Se había seleccionado la imagen equivocada.').attach('photo',replacement,'foto-corregida.png'));
  const saved=f.db.prepare('SELECT * FROM evidence WHERE id=?').get(photo.id);
  assert.equal(saved.order_id,order.id);assert.equal(saved.item_id,order.itemId);assert.equal(saved.purpose,'INITIAL_REVIEW');assert.equal(saved.visible,1);
  assert.notEqual(saved.filename,photo.filename);assert.ok(!existsSync(join(f.dataDir,'uploads',photo.filename)));assert.ok(existsSync(join(f.dataDir,'uploads',saved.filename)));
  assert.deepEqual(f.stable(order),before);assert.equal(result.order.items[0].intake.photos[0].id,photo.id);
  const tracked=await f.track(order),current=tracked.items[0].intake.photos[0];
  assert.notEqual(current.url,original.url,'La foto nueva cambia su URL de versión para refrescar el navegador');
  assert.deepEqual((await f.client.get(current.url)).body,replacement);
  assert.equal((await f.client.get(current.url.replace(order.token,'a'.repeat(48)))).status,404);
  assert.equal(tracked.items[0].intake.sharedAt,old);assert.equal(tracked.items[0].intake.notes,'Estado inicial del equipo publicado');
  assert.match(tracked.history.at(-1).note,/reemplaz|sustitu/i);
});

test('Se puede eliminar la última foto compartida sin cambiar las finanzas ni declarar otra publicación',async t=>{
  const f=await fixture(t),order=f.seed(),photo=f.photo(order),before=f.stable(order),url=(await f.track(order)).items[0].intake.photos[0].url;
  const response=ok(await f.admin.delete(`/api/admin/evidence/${photo.id}`).send({reason:'La foto no corresponde a este equipo.'}));
  assert.equal(response.deleted,true);assert.deepEqual(f.stable(order),before);
  assert.equal(response.order.items[0].intake.photos.length,0);assert.equal(response.order.items[0].intake.sharedAt,old);
  assert.equal((await f.client.get(url)).status,404);assert.ok(!existsSync(join(f.dataDir,'uploads',photo.filename)));
  assert.equal((await f.track(order)).items[0].intake.photos.length,0);
});

test('Reemplazar evidencias privadas conserva su privacidad y omitir la descripción conserva el texto',async t=>{
  const f=await fixture(t),order=f.seed(),photo=f.photo(order,'WORK',0,'CAPTION-PRIVADA');
  ok(await f.admin.post(`/api/admin/evidence/${photo.id}/replace`).field('reason','MOTIVO-PRIVADO').attach('photo',replacement,'otra.png'));
  const saved=f.db.prepare('SELECT * FROM evidence WHERE id=?').get(photo.id);
  assert.equal(saved.visible,0);assert.equal(saved.caption,'CAPTION-PRIVADA');assert.equal(saved.item_id,null);
  assert.equal((await f.client.get(`/api/public/evidence/${photo.id}`).query({token:order.token})).status,404);
  const tracked=await f.track(order);assert.equal(tracked.evidence.length,0);assert.doesNotMatch(JSON.stringify(tracked),/CAPTION-PRIVADA|MOTIVO-PRIVADO/);
  ok(await f.admin.delete(`/api/admin/evidence/${photo.id}`));
  assert.equal(f.db.prepare('SELECT id FROM evidence WHERE id=?').get(photo.id),undefined);
});

test('Quitar la última foto no permite iniciar o finalizar sin evidencia y se puede añadir una corrección sin reabrir notas',async t=>{
  const f=await fixture(t),order=f.seed('RECIBIDO'),photo=f.photo(order),endpoint=`/api/admin/orders/${order.id}/items/${order.itemId}/intake`;
  ok(await f.admin.delete(`/api/admin/evidence/${photo.id}`));
  assert.equal((await f.admin.patch(`/api/admin/orders/${order.id}`).send({status:'EN PROCESO'})).status,409);
  assert.equal((await f.admin.patch(`/api/admin/orders/${order.id}`).send({status:'FINALIZADO'})).status,409);
  let restored=ok(await f.admin.post(`${endpoint}/photos`).attach('photos',replacement,'recepcion-corregida.png'),201).order;
  assert.equal(restored.items[0].intake.sharedAt,old);assert.equal(restored.items[0].intake.photos[0].visible,true);
  assert.equal((await f.track(order)).items[0].intake.photos.length,1);
  assert.equal((await f.admin.patch(endpoint).send({notes:'No cambiar la recepción original'})).status,409);
  assert.equal((await f.admin.patch(`/api/admin/orders/${order.id}`).send({status:'EN PROCESO'})).status,200);
  const closed=f.seed('ENTREGADO'),closedEndpoint=`/api/admin/orders/${closed.id}/items/${closed.itemId}/intake`,before=f.stable(closed);
  restored=ok(await f.admin.post(`${closedEndpoint}/photos`).attach('photos',replacement,'evidencia-tardia.png'),201).order;
  assert.equal(restored.status,'ENTREGADO');assert.equal(restored.items[0].intake.sharedAt,old);assert.equal(restored.items[0].intake.photos[0].visible,true);
  assert.deepEqual(f.stable(closed),before);
});

test('Un error al guardar el reemplazo revierte el archivo nuevo y conserva la evidencia anterior',async t=>{
  const f=await fixture(t),order=f.seed(),photo=f.photo(order),before=f.db.prepare('SELECT * FROM evidence WHERE id=?').get(photo.id),files=readdirSync(join(f.dataDir,'uploads'));
  f.db.exec(`CREATE TRIGGER qa_photo_replace_abort BEFORE UPDATE ON evidence WHEN OLD.id=${photo.id} BEGIN SELECT RAISE(ABORT,'Fallo ficticio de guardado de foto'); END`);
  const response=await f.admin.post(`/api/admin/evidence/${photo.id}/replace`).attach('photo',replacement,'nueva.png');
  assert.equal(response.status,409);
  assert.deepEqual(f.db.prepare('SELECT * FROM evidence WHERE id=?').get(photo.id),before);
  assert.deepEqual(readdirSync(join(f.dataDir,'uploads')),files);
  assert.deepEqual(f.db.prepare('SELECT * FROM history WHERE order_id=?').all(order.id),[]);
});

test('Las correcciones validan autorización, origen, formato y cantidad antes de tocar la foto original',async t=>{
  const f=await fixture(t),order=f.seed(),photo=f.photo(order),endpoint=`/api/admin/evidence/${photo.id}/replace`,before=f.db.prepare('SELECT * FROM evidence WHERE id=?').get(photo.id),files=readdirSync(join(f.dataDir,'uploads'));
  assert.equal((await f.client.post(endpoint).attach('photo',replacement,'otra.png')).status,401);
  assert.equal((await f.client.delete(`/api/admin/evidence/${photo.id}`)).status,401);
  assert.equal((await f.admin.post(endpoint).set('Origin','https://otro.example').attach('photo',replacement,'otra.png')).status,403);
  assert.equal((await f.admin.post(endpoint).attach('photo',Buffer.from('no es una foto'),'falsa.png')).status,400);
  assert.equal((await f.admin.post(endpoint)).status,400);
  assert.equal((await f.admin.post(endpoint).attach('photo',replacement,'uno.png').attach('photo',replacement,'dos.png')).status,400);
  assert.equal((await f.admin.post(endpoint).field('reason','x'.repeat(1001)).attach('photo',replacement,'otra.png')).status,400);
  assert.equal((await f.admin.post(endpoint).attach('photo',Buffer.alloc(8*1024*1024+1),'demasiado-grande.png')).status,400);
  assert.equal((await f.admin.post('/api/admin/evidence/999999/replace').attach('photo',replacement,'otra.png')).status,404);
  assert.deepEqual(f.db.prepare('SELECT * FROM evidence WHERE id=?').get(photo.id),before);assert.deepEqual(readdirSync(join(f.dataDir,'uploads')),files);
});
