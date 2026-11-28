import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync,existsSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,resolve,join} from 'node:path';
import request from 'supertest';
import {createApp} from '../server/app.js';
const password='Ciclo-garantia-pruebas-2026!',at='2026-11-02T12:00:00.000Z';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0ioAAAAASUVORK5CYII=','base64');
const ok=(response,status=200)=>{assert.equal(response.status,status,JSON.stringify(response.body));return response.body;};
async function fixture(t){
  const dataDir=mkdtempSync(join(tmpdir(),'gamerland-warranty-cycle-'));
  let runtime=createApp({dataDir,adminPassword:password,now:()=>new Date(at)}),admin=request.agent(runtime.app),sequence=0;
  ok(await admin.post('/api/auth/login').send({password}));
  t.after(()=>{runtime.close();assert.equal(dirname(resolve(dataDir)),resolve(tmpdir()));assert.ok(dataDir.split(/[\\/]/).at(-1).startsWith('gamerland-warranty-cycle-'));rmSync(dataDir,{recursive:true,force:true});});
  const service=runtime.db.prepare('SELECT * FROM services LIMIT 1').get();
  const customerId=Number(runtime.db.prepare('INSERT INTO customers(first_name,last_name,document,phone,address,created_at) VALUES(?,?,?,?,?,?)').run('Cliente','Prueba','QA654321','573000000000','Dirección ficticia',at).lastInsertRowid);
  const productId=Number(runtime.db.prepare('INSERT INTO inventory(sku,name,category,cost,markup,price,stock) VALUES(?,?,?,?,?,?,?)').run('QA-WARRANTY','Repuesto antiguo','Repuestos',7000,30,10000,5).lastInsertRowid);
  const seed=()=>{
    const n=++sequence,token='token-qa-ciclo-'+String(n).padStart(32,'0'),number='QA-CYCLE-'+n;
    const orderId=Number(runtime.db.prepare("INSERT INTO orders(number,customer_id,booking_status,status,appointment_start,appointment_end,created_at,updated_at,delivered_at,tracking_token,price_confirmed,inventory_committed) VALUES(?,?,'APROBADA','ENTREGADO',?,?,?,?,?,?,1,1)").run(number,customerId,'2026-11-01T14:00:00Z','2026-11-01T16:00:00Z',at,at,'2026-11-01T17:00:00Z',token).lastInsertRowid);
    const itemId=Number(runtime.db.prepare('INSERT INTO order_items(order_id,code,device,brand,model,issue,service_id,service_name,duration_minutes,labor_cost,warranty_days,intake_notes,intake_shared_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(orderId,number+'-P01','Consola','Sony','PS5','Conector reparado',service.id,service.name,60,40000,30,'REVISIÓN ORIGINAL QUE NO SE REUTILIZA','2026-11-01T15:00:00Z').lastInsertRowid);
    runtime.db.prepare('INSERT INTO order_parts(item_id,inventory_id,name,quantity,unit_cost,unit_price,stock_deducted) VALUES(?,?,?,1,7000,10000,1)').run(itemId,productId,'Repuesto antiguo');
    const file=randomUUID()+'.png';writeFileSync(join(dataDir,'uploads',file),png);
    runtime.db.prepare("INSERT INTO evidence(order_id,item_id,purpose,filename,mime_type,caption,visible,created_at) VALUES(?,?,'INITIAL_REVIEW',?,'image/png','Foto de la primera reparación',1,?)").run(orderId,itemId,file,at);
    runtime.db.prepare('INSERT INTO payments(order_id,amount,method,at) VALUES(?,50000,?,?)').run(orderId,'Efectivo',at);
    runtime.db.prepare('INSERT INTO history(order_id,status,note,at) VALUES(?,?,?,?)').run(orderId,'ENTREGADO','Trabajo original entregado',at);
    return {id:orderId,itemId,itemCode:number+'-P01',token,number};
  };
  return {dataDir,seed,get db(){return runtime.db;},get admin(){return admin;},get client(){return request(runtime.app);},
    claim:async order=>ok(await request(runtime.app).post(`/api/public/orders/${order.token}/warranties`).send({itemCode:order.itemCode,description:'Reapareció la falla reparada.',related:true}),201).order,
    track:async order=>ok(await request(runtime.app).post('/api/public/track').send({token:order.token})).order,
    async restart(){runtime.close();runtime=createApp({dataDir,adminPassword:password,now:()=>new Date(at)});admin=request.agent(runtime.app);ok(await admin.post('/api/auth/login').send({password}));},
  };
}
async function review(f,id){
  ok(await f.admin.post(`/api/admin/warranties/${id}/receive`).send({}));
  ok(await f.admin.patch(`/api/admin/warranties/${id}/intake`).send({notes:'NUEVA REVISIÓN DE GARANTÍA: conector intermitente.'}));
  const uploaded=ok(await f.admin.post(`/api/admin/warranties/${id}/intake/photos`).attach('photos',png,'revision-nueva.png'),201).warranty;
  ok(await f.admin.post(`/api/admin/warranties/${id}/intake/share`).send({}));return uploaded.intake.photos[0];
}

test('La garantía recorre recepción, nueva revisión, proceso y entrega sin alterar finanzas ni evidencia original',async t=>{
  const f=await fixture(t),order=f.seed(),other=f.seed();
  const tables=['orders','order_items','order_parts','payments','inventory','evidence'];
  const original=Object.fromEntries(tables.map(table=>[table,f.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]));
  const until=(await f.track(order)).items[0].warrantyUntil;
  await f.claim(order);let warranty=ok(await f.admin.get('/api/admin/warranties')).warranties[0],id=warranty.id;
  assert.equal(warranty.workflowStatus,'SOLICITADA');assert.equal(warranty.intake.notes,'');assert.equal(warranty.intake.photos.length,0);
  for(const target of ['EN PROCESO','FINALIZADO','ENTREGADO'])assert.equal((await f.admin.patch(`/api/admin/warranties/${id}`).send({workflowStatus:target,resolution:'Saltar pasos'})).status,409);
  ok(await f.admin.post(`/api/admin/warranties/${id}/receive`).send({}));
  assert.equal((await f.admin.patch(`/api/admin/warranties/${id}`).send({workflowStatus:'EN PROCESO'})).status,409,'La revisión de la orden original nunca autoriza el nuevo trabajo');
  assert.equal((await f.admin.post(`/api/admin/warranties/${id}/intake/share`).send({})).status,400);
  ok(await f.admin.patch(`/api/admin/warranties/${id}/intake`).send({notes:'Nueva revisión, distinta de la original.'}));
  assert.equal((await f.admin.post(`/api/admin/warranties/${id}/intake/share`).send({})).status,400);
  const photo=ok(await f.admin.post(`/api/admin/warranties/${id}/intake/photos`).attach('photos',png,'revision.png'),201).warranty.intake.photos[0];
  let tracked=await f.track(order);assert.equal(tracked.warranties[0].intake.notes,'');assert.deepEqual(tracked.warranties[0].intake.photos,[]);
  assert.equal((await f.client.get(`/api/public/warranty-evidence/${photo.id}`).query({token:order.token})).status,404);
  ok(await f.admin.post(`/api/admin/warranties/${id}/intake/share`).send({}));
  const published=await f.track(order);assert.equal(published.warranties[0].intake.photos.length,1);assert.match(published.warranties[0].intake.notes,/Nueva revisión/);
  assert.equal((await f.client.get(published.warranties[0].intake.photos[0].url)).status,200);
  assert.equal((await f.client.get(`/api/public/warranty-evidence/${photo.id}`).query({token:other.token})).status,404);
  assert.equal((await f.admin.patch(`/api/admin/warranties/${id}/intake`).send({notes:'Reescribir evidencia'})).status,409);
  ok(await f.admin.patch(`/api/admin/warranties/${id}`).send({workflowStatus:'EN PROCESO'}));
  ok(await f.admin.post(`/api/admin/warranties/${id}/evidence`).field('visible','false').field('caption','Borrador privado').attach('photos',png,'privado.png'),201);
  assert.equal((await f.track(order)).warranties[0].evidence.length,0);
  ok(await f.admin.post(`/api/admin/warranties/${id}/evidence`).field('visible','true').field('caption','Conector corregido').attach('photos',png,'avance.png'),201);
  ok(await f.admin.post(`/api/admin/warranties/${id}/updates`).send({note:'Probamos el encendido de nuevo.'}));
  assert.equal((await f.admin.patch(`/api/admin/warranties/${id}`).send({workflowStatus:'FINALIZADO'})).status,400);
  ok(await f.admin.patch(`/api/admin/warranties/${id}`).send({workflowStatus:'FINALIZADO',resolution:'Conector reajustado y probado.'}));
  assert.equal((await f.client.post(`/api/public/orders/${order.token}/warranties`).send({itemCode:order.itemCode,description:'Duplicada antes de entregar',related:true})).status,409);
  ok(await f.admin.patch(`/api/admin/warranties/${id}`).send({workflowStatus:'ENTREGADO'}));
  warranty=ok(await f.admin.get(`/api/admin/warranties/${id}`)).warranty;
  assert.equal(warranty.status,'RESUELTA');assert.ok(warranty.receivedAt&&warranty.startedAt&&warranty.finalizedAt&&warranty.deliveredAt);
  const count=warranty.history.length;ok(await f.admin.patch(`/api/admin/warranties/${id}`).send({workflowStatus:'ENTREGADO'}));
  assert.equal(ok(await f.admin.get(`/api/admin/warranties/${id}`)).warranty.history.length,count);
  assert.equal((await f.admin.post(`/api/admin/warranties/${id}/updates`).send({note:'Cambiar registro cerrado'})).status,409);
  tracked=await f.track(order);assert.equal(tracked.status,'ENTREGADO');assert.equal(tracked.balance,0);assert.equal(tracked.items[0].warrantyUntil,until);
  assert.equal(tracked.warranties[0].id,undefined);assert.equal(tracked.warranties[0].itemId,undefined);assert.equal(tracked.warranties[0].customerPhone,undefined);
  assert.equal(tracked.warranties[0].evidence.length,1);assert.match(tracked.warranties[0].history.map(entry=>entry.note).join(' '),/Probamos el encendido/);
  for(const table of tables)assert.deepEqual(f.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),original[table],table);
  assert.equal((await f.client.get(`/api/public/invoice/${order.token}`)).status,200);
  const notices=f.db.prepare("SELECT * FROM owner_notifications WHERE entity_type='workWarranty' AND entity_id=?").all(id);
  assert.ok(notices.length>=7);assert.doesNotMatch(JSON.stringify(notices),/Conector corregido|Cliente Prueba|QA654321|Dirección ficticia/);
  await f.claim(order);const fresh=ok(await f.admin.get('/api/admin/warranties')).warranties[0];assert.equal(fresh.workflowStatus,'SOLICITADA');assert.equal(fresh.intake.notes,'');assert.deepEqual(fresh.intake.photos,[]);
});

test('Las nuevas rutas de garantía protegen sesión, origen, archivos y ciclos ajenos',async t=>{
  const f=await fixture(t),order=f.seed();await f.claim(order);const id=ok(await f.admin.get('/api/admin/warranties')).warranties[0].id;
  for(const resource of [`/api/admin/warranties/${id}`,`/api/admin/warranty-evidence/1`])assert.equal((await f.client.get(resource)).status,401);
  assert.equal((await f.client.post(`/api/admin/warranties/${id}/receive`).send({})).status,401);
  assert.equal((await f.admin.post(`/api/admin/warranties/${id}/receive`).set('Origin','https://ajeno.example').send({})).status,403);
  assert.equal((await f.admin.post(`/api/admin/warranties/${id}/intake/photos`).attach('photos',png,'prematura.png')).status,409);
  ok(await f.admin.post(`/api/admin/warranties/${id}/receive`).send({}));const before=readdirSync(join(f.dataDir,'uploads'));
  assert.equal((await f.admin.post(`/api/admin/warranties/${id}/intake/photos`).attach('photos',Buffer.from('<svg/>'),'invalido.svg')).status,400);
  assert.deepEqual(readdirSync(join(f.dataDir,'uploads')),before);
  const excessive=f.admin.post(`/api/admin/warranties/${id}/intake/photos`);for(let n=0;n<9;n++)excessive.attach('photos',png,`foto-${n}.png`);
  assert.equal((await excessive).status,400);assert.deepEqual(readdirSync(join(f.dataDir,'uploads')),before);
  assert.equal((await f.admin.patch(`/api/admin/warranties/${id}`).send({workflowStatus:'FINALIZADO',expectedWorkflowStatus:'SOLICITADA',resolution:'Dato atrasado'})).status,409);
});

test('Rechazar exige motivo y cierra el ciclo, sin impedir una nueva atención vigente',async t=>{
  const f=await fixture(t),order=f.seed();await f.claim(order);const id=ok(await f.admin.get('/api/admin/warranties')).warranties[0].id;
  assert.equal((await f.admin.patch(`/api/admin/warranties/${id}`).send({workflowStatus:'RECHAZADA'})).status,400);
  const warranty=ok(await f.admin.patch(`/api/admin/warranties/${id}`).send({workflowStatus:'RECHAZADA',note:'La falla reportada no está relacionada con el trabajo realizado.'})).warranty;
  assert.equal(warranty.status,'RECHAZADA');assert.match(warranty.resolution,/no está relacionada/);
  assert.equal((await f.admin.post(`/api/admin/warranties/${id}/receive`).send({})).status,409);
  await f.claim(order);assert.equal(ok(await f.admin.get('/api/admin/warranties')).warranties.length,2);
});

test('Exportar y eliminar una orden incluye cada ciclo de garantía y retira sólo sus archivos',async t=>{
  const f=await fixture(t),order=f.seed();await f.claim(order);const id=ok(await f.admin.get('/api/admin/warranties')).warranties[0].id;await review(f,id);
  const filename=f.db.prepare('SELECT filename FROM warranty_evidence WHERE warranty_id=?').get(id).filename;
  const exported=ok(await f.admin.get('/api/admin/export')).records;assert.equal(exported.warranty_history.length,3);assert.equal(exported.warranty_evidence.length,1);
  ok(await f.admin.delete(`/api/admin/orders/${order.id}`).send({restoreStock:false}));
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM warranty_evidence').get().n,0);assert.equal(f.db.prepare('SELECT count(*) AS n FROM warranty_history').get().n,0);assert.equal(existsSync(join(f.dataDir,'uploads',filename)),false);
  assert.equal((await f.client.get(`/api/public/warranty-evidence/1`).query({token:order.token})).status,404);
});

test('La migración de garantías conserva datos originales y exige revisión nueva en ciclos antiguos abiertos',async t=>{
  const f=await fixture(t),order=f.seed();
  for(const status of ['ABIERTA','EN PROCESO','RESUELTA','RECHAZADA'])f.db.prepare('INSERT INTO warranties(order_id,item_id,description,related,status,resolution,created_at,updated_at) VALUES(?,?,?,1,?,?,?,?)').run(order.id,order.itemId,'Registro anterior',status,'Nota conservada',at,at);
  f.db.exec('DROP TRIGGER IF EXISTS notify_work_warranty_history; DROP TRIGGER IF EXISTS notify_work_warranty_update; DROP TABLE warranty_history; DROP TABLE warranty_evidence; DROP INDEX warranty_workflow_order;');
  for(const column of ['workflow_status','intake_notes','intake_shared_at','received_at','started_at','finalized_at','delivered_at'])f.db.exec(`ALTER TABLE warranties DROP COLUMN ${column}`);
  const original=f.db.prepare('SELECT * FROM warranties ORDER BY id').all(),orderRow=f.db.prepare('SELECT * FROM orders').get();await f.restart();
  const migrated=f.db.prepare('SELECT * FROM warranties ORDER BY id').all();assert.deepEqual(migrated.map(row=>row.workflow_status),['SOLICITADA','RECIBIDO','ENTREGADO','RECHAZADA']);
  for(const [index,row] of migrated.entries()){for(const key of Object.keys(original[index]))assert.equal(row[key],original[index][key]);assert.equal(row.received_at,null);assert.equal(row.delivered_at,null);assert.equal(row.intake_notes,'');}
  assert.deepEqual(f.db.prepare('SELECT * FROM orders').get(),orderRow);
  assert.equal((await f.admin.patch(`/api/admin/warranties/${migrated[1].id}`).send({workflowStatus:'EN PROCESO'})).status,409);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM warranty_history').get().n,4);
});

test('La cola filtra la nueva atención de garantía en lugar del estado y revisión del trabajo entregado',async t=>{
  const f=await fixture(t),a=f.seed(),b=f.seed();await f.claim(a);await f.claim(b);
  const warranty=ok(await f.admin.get('/api/admin/warranties')).warranties.find(entry=>entry.orderId===b.id),id=warranty.id;
  const list=async query=>ok(await f.admin.get('/api/admin/orders').query({sort:'priority',...query})).orders;
  assert.equal((await list({intakeStatus:'COMPLETA'})).length,0,'No usa fotos/notas compartidas de la primera reparación');
  assert.equal((await list({status:'ENTREGADO'})).length,0);
  assert.deepEqual((await list({originalStatus:'ENTREGADO'})).map(order=>order.id),[a.id,b.id]);
  assert.equal((await f.admin.get('/api/admin/orders').query({originalStatus:'INVALIDO'})).status,400);
  assert.equal((await f.admin.get('/api/admin/orders').query({originalStatus:['ENTREGADO','RECIBIDO']})).status,400);
  const summary=ok(await f.client.post('/api/public/my-orders').send({identity:'QA654321'})).orders.find(order=>order.number===a.number);
  assert.equal(summary.status,'ENTREGADO');assert.equal(summary.warrantyActive,true);assert.equal(summary.warrantyWorkflowStatus,'SOLICITADA');
  ok(await f.admin.post(`/api/admin/warranties/${id}/receive`).send({}));
  assert.deepEqual((await list({status:'RECIBIDO'})).map(order=>order.id),[b.id,a.id]);
  ok(await f.admin.patch(`/api/admin/warranties/${id}/intake`).send({notes:'Prueba en revisión nueva'}));
  assert.deepEqual((await list({intakeStatus:'EN_CURSO'})).map(order=>order.id),[b.id]);
  ok(await f.admin.post(`/api/admin/warranties/${id}/intake/photos`).attach('photos',png,'foto.png'),201);
  ok(await f.admin.post(`/api/admin/warranties/${id}/intake/share`).send({}));
  assert.deepEqual((await list({intakeStatus:'COMPLETA'})).map(order=>order.id),[b.id]);
  ok(await f.admin.patch(`/api/admin/warranties/${id}`).send({workflowStatus:'EN PROCESO'}));
  assert.deepEqual((await list({status:'EN PROCESO'})).map(order=>order.id),[b.id]);
  ok(await f.admin.patch(`/api/admin/warranties/${id}`).send({workflowStatus:'FINALIZADO',resolution:'Reparado y probado'}));
  assert.deepEqual((await list({status:'FINALIZADO'})).map(order=>order.id),[b.id]);
  ok(await f.admin.patch(`/api/admin/warranties/${id}`).send({workflowStatus:'ENTREGADO'}));
  assert.deepEqual((await list({status:'ENTREGADO'})).map(order=>order.id),[b.id]);
});

test('Una garantía activa de una orden antigua conserva prioridad antes del límite de 500 entregas recientes',async t=>{
  const f=await fixture(t),order=f.seed();await f.claim(order);
  const original=f.db.prepare('SELECT * FROM orders WHERE id=?').get(order.id);
  const add=f.db.prepare("INSERT INTO orders(number,customer_id,booking_status,status,appointment_start,appointment_end,created_at,updated_at,delivered_at,tracking_token,price_confirmed) VALUES(?,?,'APROBADA','ENTREGADO',?,?,?,?,?,?,1)");
  f.db.transaction(()=>{for(let n=0;n<501;n++)add.run('QA-CLOSED-'+n,original.customer_id,original.appointment_start,original.appointment_end,'2026-11-02T13:00:00Z','2026-11-02T13:00:00Z',original.delivered_at,'bulk-warranty-token-'+String(n).padStart(32,'0'));})();
  const recent=ok(await f.admin.get('/api/admin/orders')).orders;assert.equal(recent.length,500);assert.equal(recent.some(entry=>entry.id===order.id),false);
  const priority=ok(await f.admin.get('/api/admin/orders').query({sort:'priority'})).orders;assert.equal(priority.length,500);assert.equal(priority[0].id,order.id);
  const received=ok(await f.admin.get('/api/admin/orders').query({status:'RECIBIDO',sort:'priority'})).orders;assert.deepEqual(received.map(entry=>entry.id),[order.id]);
});
