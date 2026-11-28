import {getWorkStage} from './workQueue.js';

const workflowStage = warranty => warranty.workflowStatus || ({ABIERTA:'SOLICITADA','EN PROCESO':'RECIBIDO',RESUELTA:'ENTREGADO',RECHAZADA:'RECHAZADA'})[warranty.status];
const timestamp = value => {const date=new Date(value || '').getTime();return Number.isFinite(date)?date:Number.POSITIVE_INFINITY;};

// Read the warranty records directly so an old original order need not be in the recent-order list.
export function getActiveWarrantyReminders(warranties=[],shopWarranties=[]) {
  const work=warranties.filter(warranty=>['SOLICITADA','RECIBIDO','EN PROCESO','FINALIZADO'].includes(workflowStage(warranty))).map(warranty=>{
    const stage=getWorkStage({status:'ENTREGADO',bookingStatus:'APROBADA',deliveryRequested:warranty.deliveryRequested,warranties:[warranty]});
    const label=stage.label.replace(/^Garantía · /,'');
    return {key:'work-'+warranty.id,type:'workWarranty',warranty,reference:warranty.reference || 'GAR-'+warranty.id,
      stageLabel:label.charAt(0).toUpperCase()+label.slice(1),priority:stage.priority,
      tone:stage.key==='READY'?'success':stage.key==='IN_PROGRESS'||stage.key==='RECEIVED_REVIEWED'?'info':'warning'};
  });
  const shop=shopWarranties.filter(warranty=>['ABIERTA','EN PROCESO'].includes(warranty.status)).map(warranty=>({
    key:'shop-'+warranty.id,type:'shopWarranty',warranty,reference:'Garantía de producto',
    stageLabel:warranty.status==='EN PROCESO'?'En proceso':'Solicitud por revisar',priority:warranty.status==='EN PROCESO'?2:4,
    tone:warranty.status==='EN PROCESO'?'info':'warning',
  }));
  return [...work,...shop].sort((a,b)=>a.priority-b.priority
    || (timestamp(a.warranty.receivedAt || a.warranty.createdAt)-timestamp(b.warranty.receivedAt || b.warranty.createdAt) || 0)
    || a.key.localeCompare(b.key,'en',{numeric:true}));
}
