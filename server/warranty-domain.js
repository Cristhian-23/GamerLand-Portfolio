import {evidenceVersion} from './uploads.js';

export const warrantyStages=['SOLICITADA','RECIBIDO','EN PROCESO','FINALIZADO','ENTREGADO','RECHAZADA'];
export const activeWarrantySql=alias=>`${alias}.workflow_status IN ('SOLICITADA','RECIBIDO','EN PROCESO','FINALIZADO')`;
export function warrantyFromRow(db,row){
  const item=db.prepare('SELECT * FROM order_items WHERE id=? AND order_id=?').get(row.item_id,row.order_id);
  const order=db.prepare('SELECT o.*,c.first_name,c.last_name,c.phone FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.id=?').get(row.order_id);
  const photos=db.prepare('SELECT * FROM warranty_evidence WHERE warranty_id=? ORDER BY id').all(row.id)
    .map(photo=>({id:photo.id,url:`/api/admin/warranty-evidence/${photo.id}?v=${evidenceVersion(photo.filename)}`,version:evidenceVersion(photo.filename),caption:photo.caption,visible:!!photo.visible,createdAt:photo.created_at,purpose:photo.purpose}));
  return {id:row.id,reference:`GAR-${row.id}`,orderId:row.order_id,orderNumber:order?.number,itemId:row.item_id,
    itemCode:item?.code || 'Equipo no disponible',itemName:item?[item.device,item.brand,item.model].filter(Boolean).join(' '):'',
    customerName:order?[order.first_name,order.last_name].filter(Boolean).join(' '):'',customerPhone:order?.phone || '',
    deliveryRequested:!!order?.delivery_requested,description:row.description,related:true,status:row.status,workflowStatus:row.workflow_status,
    resolution:row.resolution,requestedBy:row.requested_by,createdAt:row.created_at,updatedAt:row.updated_at,
    receivedAt:row.received_at,startedAt:row.started_at,finalizedAt:row.finalized_at,deliveredAt:row.delivered_at,
    warrantyUntil:order?.delivered_at && item?.warranty_days?new Date(new Date(order.delivered_at).getTime()+item.warranty_days*86400000).toISOString():null,
    intake:{notes:row.intake_notes,status:row.intake_shared_at?'COMPARTIDA':'PENDIENTE',sharedAt:row.intake_shared_at,photos:photos.filter(photo=>photo.purpose==='INITIAL_REVIEW')},
    evidence:photos.filter(photo=>photo.purpose==='WORK'),
    history:db.prepare('SELECT stage,note,at FROM warranty_history WHERE warranty_id=? ORDER BY id').all(row.id)};
}
export function warrantiesForOrder(db,orderId){return db.prepare('SELECT * FROM warranties WHERE order_id=? ORDER BY id DESC').all(orderId).map(row=>warrantyFromRow(db,row));}
export function publicWarranty(warranty,token){
  const {id,itemId,orderId,customerName,customerPhone,orderNumber,related,warrantyUntil,...safe}=warranty;
  const photoView=photo=>({id:photo.id,url:`/api/public/warranty-evidence/${photo.id}?token=${encodeURIComponent(token)}${photo.version?`&v=${photo.version}`:''}`,version:photo.version,caption:photo.caption,createdAt:photo.createdAt});
  return {...safe,intake:{status:warranty.intake.status,sharedAt:warranty.intake.sharedAt,notes:warranty.intake.sharedAt?warranty.intake.notes:'',
    photos:warranty.intake.sharedAt?warranty.intake.photos.filter(photo=>photo.visible).map(photoView):[]},evidence:warranty.evidence.filter(photo=>photo.visible).map(photoView)};
}
