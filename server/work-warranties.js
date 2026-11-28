import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import {z} from 'zod';
import {HttpError,id,paramId,parse,text} from './validation.js';
import {addHistory,getOrder,publicOrder} from './domain.js';
import {warrantyFromRow,warrantyStages} from './warranty-domain.js';
import {imageFiles} from './uploads.js';
import {removeEvidenceFiles} from './order-deletion.js';

const detailsSchema=z.object({description:text(3000,1),related:z.literal(true)});
const terminal=stage=>['ENTREGADO','RECHAZADA'].includes(stage);
const legacyStatus=stage=>({SOLICITADA:'ABIERTA',RECIBIDO:'ABIERTA','EN PROCESO':'EN PROCESO',FINALIZADO:'EN PROCESO',ENTREGADO:'RESUELTA',RECHAZADA:'RECHAZADA'})[stage];

export function registerWorkWarranties(app,{db,isoNow,identityLimiter,originGuard,uploadsDir}){
  const rowFor=value=>{const row=db.prepare('SELECT * FROM warranties WHERE id=?').get(paramId(value));if(!row)throw new HttpError(404,'No se encontró la garantía');return row;};
  const detail=value=>warrantyFromRow(db,rowFor(value));
  const reply=(res,value,status=200)=>res.status(status).json({warranty:detail(value)});
  const mutable=row=>{if(terminal(row.workflow_status))throw new HttpError(409,'Este ciclo de garantía ya está cerrado y se conserva como registro');};
  const audit=(row,stage,note,event='UPDATE',at=isoNow())=>{
    db.prepare('INSERT INTO warranty_history(warranty_id,stage,note,event,at) VALUES(?,?,?,?,?)').run(row.id,stage,note,event,at);
    if(['STAGE','INTAKE_SHARED','CREATED'].includes(event))addHistory(db,row.order_id,'ENTREGADO',`Seguimiento de garantía GAR-${row.id}: ${note}`,at);
  };
  const reviewed=row=>row.intake_shared_at && row.intake_notes.trim() && db.prepare("SELECT id FROM warranty_evidence WHERE warranty_id=? AND purpose='INITIAL_REVIEW' LIMIT 1").get(row.id);
  const editableIntake=row=>{mutable(row);if(row.workflow_status!=='RECIBIDO')throw new HttpError(409,'Registra primero la recepción de este equipo en garantía');if(row.intake_shared_at)throw new HttpError(409,'La nueva revisión ya está compartida y se conserva; agrega avances del trabajo');};
  const createWarranty=({orderId,itemId,itemCode,description,requestedBy})=>db.transaction(()=>{
    const at=isoNow(),order=getOrder(db,orderId,at),item=order.items.find(entry=>itemCode?entry.code===itemCode:entry.id===itemId);
    if(!item)throw new HttpError(400,'El equipo no pertenece a esta orden');
    if(order.status!=='ENTREGADO')throw new HttpError(409,'La garantía empieza cuando se entrega el trabajo');
    const until=new Date(item.warrantyUntil || '').getTime();
    if(!Number.isFinite(until) || until<new Date(at).getTime())throw new HttpError(409,'La garantía de este equipo ya venció o no tiene cobertura');
    if(db.prepare("SELECT id FROM warranties WHERE item_id=? AND workflow_status NOT IN ('ENTREGADO','RECHAZADA')").get(item.id))throw new HttpError(409,'Este equipo ya tiene una garantía abierta');
    const result=db.prepare("INSERT INTO warranties(order_id,item_id,description,related,requested_by,workflow_status,created_at,updated_at) VALUES(?,?,?,1,?,'SOLICITADA',?,?)").run(order.id,item.id,description,requestedBy,at,at);
    const row=rowFor(Number(result.lastInsertRowid));
    audit(row,'SOLICITADA',`Garantía registrada por ${requestedBy==='CLIENTE'?'el cliente':'la tienda'} para ${item.code}. Se abrió un nuevo ciclo de atención; coordina la recepción con la tienda. Los pagos, la garantía y el trabajo original se conservan. No se cobra otro abono de revisión.`,'CREATED',at);
    return row.id;
  }).immediate();
  const transition=(value,input)=>db.transaction(()=>{
    const old=rowFor(value),at=isoNow();
    if(input.expectedWorkflowStatus && input.expectedWorkflowStatus!==old.workflow_status)throw new HttpError(409,'La garantía cambió. Actualiza el ciclo antes de continuar');
    const target=input.workflowStatus || ({ABIERTA:old.workflow_status==='RECIBIDO'?'RECIBIDO':'SOLICITADA','EN PROCESO':'EN PROCESO',RESUELTA:'ENTREGADO',RECHAZADA:'RECHAZADA'})[input.status] || old.workflow_status;
    const resolution=input.resolution ?? old.resolution,note=input.note || '';
    if(target===old.workflow_status && resolution===old.resolution && !note)return old.id;
    mutable(old);
    if(target===old.workflow_status){
      if(!note && !resolution.trim())throw new HttpError(400,'Escribe la actualización para el cliente');
      db.prepare('UPDATE warranties SET resolution=?,updated_at=? WHERE id=?').run(resolution,at,old.id);
      audit(old,target,note || resolution,'UPDATE',at);return old.id;
    }
    const next=({SOLICITADA:'RECIBIDO',RECIBIDO:'EN PROCESO','EN PROCESO':'FINALIZADO',FINALIZADO:'ENTREGADO'})[old.workflow_status];
    if(target!=='RECHAZADA' && target!==next)throw new HttpError(409,'Avanza en orden: recepción, nueva revisión, en proceso, finalizado y entregado');
    if(['EN PROCESO','FINALIZADO'].includes(target) && !reviewed(old))throw new HttpError(409,'Comparte una nueva revisión de garantía con notas y al menos una foto antes de trabajar');
    const conclusion=resolution.trim() || note.trim();
    if(['FINALIZADO','RECHAZADA'].includes(target) && !conclusion)throw new HttpError(400,target==='RECHAZADA'?'Explica por qué se rechaza la garantía':'Describe el trabajo realizado al finalizar la garantía');
    const descriptions={RECIBIDO:'Equipo recibido de nuevo para atender la garantía. Debe realizarse una nueva revisión con fotos y notas.','EN PROCESO':'Comenzó el trabajo de garantía después de compartir la nueva revisión.',FINALIZADO:'Trabajo de garantía finalizado.',ENTREGADO:'Equipo entregado después de la atención de garantía. Ciclo cerrado.',RECHAZADA:'Solicitud de garantía rechazada.'};
    const stamps={RECIBIDO:'received_at','EN PROCESO':'started_at',FINALIZADO:'finalized_at',ENTREGADO:'delivered_at'};
    const stamp=stamps[target],finalResolution=['FINALIZADO','RECHAZADA'].includes(target)?conclusion:resolution;
    db.prepare(`UPDATE warranties SET workflow_status=?,status=?,resolution=?,updated_at=?${stamp?`,${stamp}=?`:''} WHERE id=?`).run(target,legacyStatus(target),finalResolution,at,...(stamp?[at]:[]),old.id);
    audit(old,target,[descriptions[target],note || (['FINALIZADO','RECHAZADA'].includes(target)?conclusion:'')].filter(Boolean).join(' '),'STAGE',at);
    return old.id;
  }).immediate();

  app.post('/api/public/orders/:token/warranties',identityLimiter,originGuard,(req,res)=>{
    const value=parse(text(64,30),req.params.token),input=parse(detailsSchema.extend({itemCode:text(120,1)}),req.body);
    const row=db.prepare('SELECT id FROM orders WHERE tracking_token=?').get(value);if(!row)throw new HttpError(404,'No se encontró la orden');
    createWarranty({orderId:row.id,itemCode:input.itemCode,description:input.description,requestedBy:'CLIENTE'});
    res.status(201).json({order:publicOrder(getOrder(db,row.id,isoNow()))});
  });
  app.get('/api/admin/warranties',(_req,res)=>res.json({warranties:db.prepare('SELECT w.* FROM warranties w JOIN orders o ON o.id=w.order_id ORDER BY w.id DESC').all().map(row=>warrantyFromRow(db,row))}));
  app.get('/api/admin/warranties/:id',(req,res)=>reply(res,req.params.id));
  app.post('/api/admin/warranties',(req,res)=>{const input=parse(detailsSchema.extend({orderId:id,itemId:id}),req.body);reply(res,createWarranty({...input,requestedBy:'TIENDA'}),201);});
  app.patch('/api/admin/warranties/:id',(req,res)=>{
    const input=parse(z.object({workflowStatus:z.enum(warrantyStages).optional(),expectedWorkflowStatus:z.enum(warrantyStages).optional(),status:z.enum(['ABIERTA','EN PROCESO','RESUELTA','RECHAZADA']).optional(),resolution:text(3000).optional(),note:text(3000).optional()}).refine(value=>value.workflowStatus || value.status || value.resolution!==undefined || value.note,'Indica una etapa o una actualización'),req.body);
    reply(res,transition(req.params.id,input));
  });
  app.post('/api/admin/warranties/:id/receive',(req,res)=>{parse(z.object({}),req.body ?? {});reply(res,transition(req.params.id,{workflowStatus:'RECIBIDO'}));});
  app.patch('/api/admin/warranties/:id/intake',(req,res)=>{
    const input=parse(z.object({notes:text(3000)}),req.body);
    db.transaction(()=>{const row=rowFor(req.params.id);editableIntake(row);db.prepare('UPDATE warranties SET intake_notes=?,updated_at=? WHERE id=?').run(input.notes,isoNow(),row.id);}).immediate();
    reply(res,req.params.id);
  });
  app.post('/api/admin/warranties/:id/intake/share',(req,res)=>{
    parse(z.object({}),req.body ?? {});
    db.transaction(()=>{const row=rowFor(req.params.id);if(row.intake_shared_at)return;editableIntake(row);
      if(!row.intake_notes.trim())throw new HttpError(400,'Escribe las notas de la nueva revisión de garantía');
      if(!db.prepare("SELECT id FROM warranty_evidence WHERE warranty_id=? AND purpose='INITIAL_REVIEW'").get(row.id))throw new HttpError(400,'Adjunta al menos una foto de esta nueva revisión de garantía');
      const at=isoNow();db.prepare('UPDATE warranties SET intake_shared_at=?,updated_at=? WHERE id=?').run(at,at,row.id);
      db.prepare("UPDATE warranty_evidence SET visible=1 WHERE warranty_id=? AND purpose='INITIAL_REVIEW'").run(row.id);
      audit(row,row.workflow_status,'Se compartió la nueva revisión de garantía con sus notas y fotos.','INTAKE_SHARED',at);
    }).immediate();reply(res,req.params.id);
  });
  app.post('/api/admin/warranties/:id/updates',(req,res)=>{
    const input=parse(z.object({note:text(3000,1)}),req.body);
    db.transaction(()=>{const row=rowFor(req.params.id);mutable(row);const at=isoNow();db.prepare('UPDATE warranties SET updated_at=? WHERE id=?').run(at,row.id);audit(row,row.workflow_status,input.note,'UPDATE',at);}).immediate();reply(res,req.params.id);
  });
  const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:8*1024*1024,files:8,fields:3,fieldSize:3000,parts:11}});
  for(const [suffix,purpose] of [['intake/photos','INITIAL_REVIEW'],['evidence','WORK']]){
    const allowed=row=>{if(purpose==='INITIAL_REVIEW'){if(!row.intake_shared_at)editableIntake(row);}else{mutable(row);if(row.workflow_status==='SOLICITADA')throw new HttpError(409,'Recibe el equipo antes de agregar evidencias del trabajo de garantía');}};
    app.post(`/api/admin/warranties/:id/${suffix}`,(req,_res,next)=>{allowed(rowFor(req.params.id));next();},upload.array('photos',8),(req,res)=>{
      const caption=parse(text(2000),req.body.caption || ''),requestedVisible=req.body.visible===true || req.body.visible==='true' || req.body.visible==='1';
      const files=imageFiles(req.files),saved=[];
      try{db.transaction(()=>{const row=rowFor(req.params.id);allowed(row);const count=db.prepare('SELECT count(*) AS n FROM warranty_evidence WHERE warranty_id=? AND purpose=?').get(row.id,purpose).n;
        if(count+files.length>(purpose==='INITIAL_REVIEW'?20:80))throw new HttpError(400,'Superaste el máximo de fotos de este ciclo de garantía');
        const visible=purpose==='INITIAL_REVIEW'?!!row.intake_shared_at:requestedVisible;
        const at=isoNow();for(const file of files){fs.writeFileSync(path.join(uploadsDir,file.filename),file.buffer,{flag:'wx'});saved.push(file.filename);
          db.prepare('INSERT INTO warranty_evidence(warranty_id,purpose,filename,mime_type,caption,visible,created_at) VALUES(?,?,?,?,?,?,?)').run(row.id,purpose,file.filename,file.mime,caption,+visible,at);}
        db.prepare('UPDATE warranties SET updated_at=? WHERE id=?').run(at,row.id);
        if(purpose==='WORK' && visible)audit(row,row.workflow_status,caption?`Se publicaron nuevas evidencias: ${caption}`:'Se publicaron nuevas fotos del trabajo de garantía.','EVIDENCE',at);
        if(purpose==='INITIAL_REVIEW' && row.intake_shared_at)audit(row,row.workflow_status,'Se añadieron fotos a la revisión inicial de garantía ya compartida.','EVIDENCE',at);
      }).immediate();}catch(error){removeEvidenceFiles(uploadsDir,saved);throw error;}
      reply(res,req.params.id,201);
    });
  }
  const photoFor=value=>{const photo=db.prepare('SELECT * FROM warranty_evidence WHERE id=?').get(paramId(value));if(!photo)throw new HttpError(404,'No se encontró la evidencia de garantía');return photo;};
  const photoAudit=(row,photo,action,reason,at)=>{
    const shared=photo.visible || (photo.purpose==='INITIAL_REVIEW' && row.intake_shared_at);
    const note=`Se ${action} la foto #${photo.id} de ${photo.purpose==='INITIAL_REVIEW'?'la revisión inicial':'las evidencias del trabajo'} de garantía.${shared&&reason?` Motivo: ${reason}`:''}`;
    audit(row,row.workflow_status,note,'EVIDENCE_CORRECTED',at);
  };
  app.delete('/api/admin/warranty-evidence/:id',(req,res)=>{
    const input=parse(z.object({reason:text(1000).optional()}),req.body ?? {});
    const result=db.transaction(()=>{
      const photo=photoFor(req.params.id),row=rowFor(photo.warranty_id),at=isoNow();
      db.prepare('DELETE FROM warranty_evidence WHERE id=?').run(photo.id);
      db.prepare('UPDATE warranties SET updated_at=? WHERE id=?').run(at,row.id);
      photoAudit(row,photo,'eliminó',input.reason,at);
      return {filename:photo.filename,warrantyId:row.id};
    }).immediate();
    removeEvidenceFiles(uploadsDir,[result.filename]);reply(res,result.warrantyId);
  });
  const replacementUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:8*1024*1024,files:1,fields:2,fieldSize:3000,parts:3}});
  app.post('/api/admin/warranty-evidence/:id/replace',(req,_res,next)=>{photoFor(req.params.id);next();},replacementUpload.single('photo'),(req,res)=>{
    const input=parse(z.object({reason:text(1000).optional(),caption:text(2000).optional()}),req.body ?? {});
    const [file]=imageFiles(req.file?[req.file]:[]),saved=[];
    let result;
    try{result=db.transaction(()=>{
      const photo=photoFor(req.params.id),row=rowFor(photo.warranty_id),at=isoNow();
      fs.writeFileSync(path.join(uploadsDir,file.filename),file.buffer,{flag:'wx'});saved.push(file.filename);
      db.prepare('UPDATE warranty_evidence SET filename=?,mime_type=?,caption=?,created_at=? WHERE id=?').run(file.filename,file.mime,input.caption ?? photo.caption,at,photo.id);
      db.prepare('UPDATE warranties SET updated_at=? WHERE id=?').run(at,row.id);
      photoAudit(row,photo,'reemplazó',input.reason,at);
      return {filename:photo.filename,warrantyId:row.id};
    }).immediate();}catch(error){removeEvidenceFiles(uploadsDir,saved);throw error;}
    removeEvidenceFiles(uploadsDir,[result.filename]);reply(res,result.warrantyId);
  });
  const sendPhoto=(res,photo)=>{const filename=path.basename(photo.filename),target=path.resolve(uploadsDir,filename);if(filename!==photo.filename || path.dirname(target)!==path.resolve(uploadsDir) || !fs.existsSync(target))throw new HttpError(404,'No se encontró la evidencia de garantía');res.type(photo.mime_type).set('Content-Disposition',`inline; filename="garantia-${photo.id}${path.extname(filename)}"`).sendFile(target);};
  app.get('/api/admin/warranty-evidence/:id',(req,res)=>{const photo=db.prepare('SELECT * FROM warranty_evidence WHERE id=?').get(paramId(req.params.id));if(!photo)throw new HttpError(404,'No se encontró la evidencia de garantía');sendPhoto(res,photo);});
  app.get('/api/public/warranty-evidence/:id',(req,res)=>{
    const value=parse(text(64,30),req.query.token);
    const photo=db.prepare(`SELECT e.* FROM warranty_evidence e JOIN warranties w ON w.id=e.warranty_id JOIN orders o ON o.id=w.order_id
      WHERE e.id=? AND e.visible=1 AND o.tracking_token=? AND (e.purpose='WORK' OR w.intake_shared_at IS NOT NULL)`).get(paramId(req.params.id),value);
    if(!photo)throw new HttpError(404,'No se encontró la evidencia de garantía');sendPhoto(res,photo);
  });
}
