import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import { HttpError, parse, paramId, text } from './validation.js';
import { getOrder, addHistory } from './domain.js';
import { imageFiles } from './uploads.js';
import { removeEvidenceFiles } from './order-deletion.js';

function itemFor(db, orderId, itemId) {
  const order = getOrder(db, orderId), item = db.prepare('SELECT * FROM order_items WHERE id=?').get(itemId);
  if (!item) throw new HttpError(404, 'No se encontró el equipo');
  if (item.order_id !== orderId) throw new HttpError(400, 'El equipo no pertenece a esta orden');
  return { order, item };
}
function editable(order, item) {
  if (order.bookingStatus === 'CANCELADA') throw new HttpError(409, 'La cita está cancelada. El cliente debe reabrirla y la tienda aprobar la nueva fecha antes de registrar una revisión.');
  if (item.intake_shared_at) throw new HttpError(409, 'La revisión inicial ya fue compartida y se conserva como registro. Agrega nuevas observaciones en el avance del trabajo.');
  if (!['RECIBIDO', 'EN PROCESO'].includes(order.status)) throw new HttpError(409, 'La revisión inicial se registra antes de trabajar este equipo, con la orden recibida o en proceso');
}
function editablePhotos(order,item) {
  // Correcting photos preserves the notes and the original publication of the review.
  if(!item.intake_shared_at)editable(order,item);
}

export function registerIntake(app, { db, uploadsDir, isoNow }) {
  const base = '/api/admin/orders/:id/items/:itemId/intake';
  const ids = req => ({ orderId: paramId(req.params.id), itemId: paramId(req.params.itemId) });
  const photoFor=value=>{
    const photo=db.prepare('SELECT * FROM evidence WHERE id=?').get(paramId(value));
    if(!photo)throw new HttpError(404,'No se encontró la evidencia');
    return photo;
  };
  const recordCorrection=(photo,action,reason,at)=>{
    const order=db.prepare('SELECT status FROM orders WHERE id=?').get(photo.order_id);
    const item=photo.item_id?db.prepare('SELECT code,intake_shared_at FROM order_items WHERE id=? AND order_id=?').get(photo.item_id,photo.order_id):null;
    const label=photo.purpose==='INITIAL_REVIEW'?`foto de revisión inicial${item?.code?' del equipo '+item.code:''}`:'foto de evidencias generales';
    const shared=!!photo.visible || !!(photo.purpose==='INITIAL_REVIEW' && item?.intake_shared_at);
    addHistory(db,photo.order_id,order.status,`La tienda ${action} la ${label} (foto #${photo.id}).${shared&&reason?' Motivo: '+reason:''}`,at);
  };
  app.patch(base, (req, res) => {
    const { orderId, itemId } = ids(req), input = parse(z.object({ notes: text(3000) }), req.body);
    const order = db.transaction(() => {
      const { order, item } = itemFor(db, orderId, itemId);
      editable(order, item);
      db.prepare('UPDATE order_items SET intake_notes=? WHERE id=?').run(input.notes, itemId);
      db.prepare('UPDATE orders SET updated_at=? WHERE id=?').run(isoNow(), orderId);
      return getOrder(db, orderId);
    }).immediate();
    res.json({ order });
  });
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 8, fields: 1, fieldSize: 3000, parts: 9 } });
  app.post(`${base}/photos`, (req, _res, next) => {
    const { orderId, itemId } = ids(req), { order, item } = itemFor(db, orderId, itemId);
    editablePhotos(order, item); next();
  }, upload.array('photos', 8), (req, res) => {
    const { orderId, itemId } = ids(req), caption = parse(text(2000), req.body.caption || ''), files = imageFiles(req.files), saved = [];
    let order;
    try {
      order = db.transaction(() => {
        const { order, item } = itemFor(db, orderId, itemId);
        editablePhotos(order, item);
        const count = db.prepare("SELECT COUNT(*) AS n FROM evidence WHERE item_id=? AND purpose='INITIAL_REVIEW'").get(itemId).n;
        if (count + files.length > 20) throw new HttpError(400, 'Adjunta como máximo 20 fotos en la revisión inicial de cada equipo');
        const at=isoNow();
        for (const file of files) {
          fs.writeFileSync(path.join(uploadsDir, file.filename), file.buffer, { flag: 'wx' }); saved.push(file.filename);
          db.prepare("INSERT INTO evidence(order_id,item_id,purpose,filename,mime_type,caption,visible,created_at) VALUES(?,?,'INITIAL_REVIEW',?,?,?,?,?)").run(orderId, itemId, file.filename, file.mime, caption, +!!item.intake_shared_at, at);
        }
        if(item.intake_shared_at)addHistory(db,orderId,order.status,`La tienda agregó ${files.length} foto(s) a la revisión inicial del equipo ${item.code}. Se conserva la publicación original.`,at);
        db.prepare('UPDATE orders SET updated_at=? WHERE id=?').run(at, orderId);
        return getOrder(db, orderId);
      }).immediate();
    } catch (error) { removeEvidenceFiles(uploadsDir, saved); throw error; }
    res.status(201).json({ order });
  });
  app.post(`${base}/share`, (req, res) => {
    const { orderId, itemId } = ids(req);
    parse(z.object({}), req.body ?? {});
    const order = db.transaction(() => {
      const { order, item } = itemFor(db, orderId, itemId);
      if (item.intake_shared_at) return order; // A retry must not change the original publication time.
      editable(order, item);
      if (order.bookingStatus !== 'APROBADA') throw new HttpError(409, 'Aprueba la solicitud antes de compartir la revisión inicial');
      if (!item.intake_notes.trim()) throw new HttpError(400, 'Escribe las notas de revisión de este equipo antes de compartir');
      if (!db.prepare("SELECT id FROM evidence WHERE order_id=? AND item_id=? AND purpose='INITIAL_REVIEW' LIMIT 1").get(orderId, itemId)) throw new HttpError(400, 'Adjunta por lo menos una foto de este equipo antes de compartir su revisión');
      const timestamp = isoNow();
      db.prepare('UPDATE order_items SET intake_shared_at=? WHERE id=?').run(timestamp, itemId);
      db.prepare("UPDATE evidence SET visible=1 WHERE order_id=? AND item_id=? AND purpose='INITIAL_REVIEW'").run(orderId, itemId);
      db.prepare('UPDATE orders SET updated_at=? WHERE id=?').run(timestamp, orderId);
      addHistory(db, orderId, order.status, `Se publicó la revisión inicial del equipo ${item.code}, con sus notas y fotografías, en el enlace de seguimiento.`, timestamp);
      return getOrder(db, orderId);
    }).immediate();
    res.json({ order });
  });

  app.patch('/api/admin/evidence/:id', (req, res) => {
    const evidenceId = paramId(req.params.id), input = parse(z.object({ caption: text(2000).optional(), visible: z.boolean().optional() }), req.body);
    const order = db.transaction(() => {
      const photo = db.prepare('SELECT * FROM evidence WHERE id=?').get(evidenceId);
      if (!photo) throw new HttpError(404, 'No se encontró la evidencia');
      if (photo.purpose === 'INITIAL_REVIEW') {
        const current = itemFor(db, photo.order_id, photo.item_id); editable(current.order, current.item);
        if (input.visible === true) throw new HttpError(409, 'Publica la revisión completa con notas y foto desde Compartir revisión');
      }
      db.prepare('UPDATE evidence SET caption=?,visible=? WHERE id=?').run(input.caption ?? photo.caption, input.visible === undefined ? photo.visible : +input.visible, evidenceId);
      db.prepare('UPDATE orders SET updated_at=? WHERE id=?').run(isoNow(), photo.order_id);
      return getOrder(db, photo.order_id);
    }).immediate();
    res.json({ order });
  });
  app.delete('/api/admin/evidence/:id', (req, res) => {
    const evidenceId = paramId(req.params.id), input=parse(z.object({reason:text(1000).optional()}),req.body ?? {});
    const result = db.transaction(() => {
      const photo = photoFor(evidenceId),at=isoNow();
      db.prepare('DELETE FROM evidence WHERE id=?').run(evidenceId);
      recordCorrection(photo,'eliminó',input.reason || '',at);
      db.prepare('UPDATE orders SET updated_at=? WHERE id=?').run(at, photo.order_id);
      return { filename: photo.filename, order: getOrder(db, photo.order_id) };
    }).immediate();
    removeEvidenceFiles(uploadsDir, [result.filename]);
    res.json({ deleted: true, order: result.order });
  });

  const replacementUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:8*1024*1024,files:1,fields:2,fieldSize:3000,parts:3}});
  app.post('/api/admin/evidence/:id/replace',(req,_res,next)=>{photoFor(req.params.id);next();},replacementUpload.single('photo'),(req,res)=>{
    const reason=parse(text(1000),req.body?.reason ?? ''),caption=req.body?.caption===undefined?undefined:parse(text(2000),req.body.caption);
    const [file]=imageFiles(req.file?[req.file]:[]),saved=[];
    let result;
    try{
      result=db.transaction(()=>{
        const photo=photoFor(req.params.id),at=isoNow();
        fs.writeFileSync(path.join(uploadsDir,file.filename),file.buffer,{flag:'wx'});saved.push(file.filename);
        db.prepare('UPDATE evidence SET filename=?,mime_type=?,caption=?,created_at=? WHERE id=?').run(file.filename,file.mime,caption ?? photo.caption,at,photo.id);
        recordCorrection(photo,'reemplazó',reason,at);
        db.prepare('UPDATE orders SET updated_at=? WHERE id=?').run(at,photo.order_id);
        return {filename:photo.filename,order:getOrder(db,photo.order_id)};
      }).immediate();
    }catch(error){removeEvidenceFiles(uploadsDir,saved);throw error;}
    removeEvidenceFiles(uploadsDir,[result.filename]);
    res.json({order:result.order});
  });
}
