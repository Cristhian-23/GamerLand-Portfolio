import {getWorkStage} from './workQueue.js';

const DAY=86400000;
const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Bogota',year:'numeric',month:'2-digit',day:'2-digit'});
const stamp=value=>{if(!value)return null;const n=new Date(value).getTime();return Number.isFinite(n)?n:null;};
const calendarDay=timestamp=>{
  if(timestamp==null)return null;
  const parts=Object.fromEntries(formatter.formatToParts(new Date(timestamp)).map(part=>[part.type,part.value]));
  return Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day))/DAY;
};
const estimate=value=>{
  if(value==null || value==='')return null;
  const n=Number(value);
  return Number.isInteger(n)&&n>=0&&n<=90?n:null;
};
const compare=(a,b)=>a<b?-1:a>b?1:0;
const ranks={OVERDUE:0,DUE_TODAY:1,ON_TRACK:2,MISSING_RECEIPT:3,MISSING_ESTIMATE:3,AWAITING_RECEIPT:4};
const tones={OVERDUE:'danger',DUE_TODAY:'warning',ON_TRACK:'info',MISSING_RECEIPT:'warning',MISSING_ESTIMATE:'neutral',AWAITING_RECEIPT:'neutral'};

// The server records added equipment by code. Its intake cannot predate this addition.
function addedTimestamp(order,item) {
  const prefix='Se añadieron equipos a esta orden: ';
  const dates=(order.history || []).filter(entry=>{
    if(!entry.note?.startsWith(prefix))return false;
    const items=entry.note.slice(prefix.length).split('. Motivo: ')[0].split('; ');
    return items.some(description=>description.slice(0,description.indexOf(':')).trim()===item.code);
  }).map(entry=>stamp(entry.at)).filter(value=>value!=null);
  return dates.length?Math.min(...dates):null;
}

export function getRepairTimelines(orders=[],{now=new Date(),warranties=[]}={}) {
  const clock=stamp(now),today=calendarDay(clock),rows=[];
  for(const order of orders) {
    if(order.bookingStatus!=='APROBADA' || !['RECIBIDO','EN PROCESO'].includes(order.status))continue;
    const stage=getWorkStage(order),received=stamp(order.appointment?.arrivedAt);
    const waiting=stage.key==='AWAITING_RECEIPT';
    for(const item of order.items || []) {
      const added=addedTimestamp(order,item),newItem=received!=null && added!=null && added>received;
      const start=newItem?added:received;
      const validStart=clock!=null && start!=null && start<=clock;
      const days=estimate(item.estimatedDays),startDay=validStart?calendarDay(start):null;
      const elapsedDays=startDay!=null&&today!=null?Math.max(0,today-startDay):null;
      const deadline=startDay!=null&&days!=null?startDay+days:null;
      const remainingDays=deadline!=null&&today!=null?deadline-today:null;
      const category=waiting?'AWAITING_RECEIPT':!validStart?'MISSING_RECEIPT':days==null?'MISSING_ESTIMATE':remainingDays<0?'OVERDUE':remainingDays===0?'DUE_TODAY':'ON_TRACK';
      rows.push({
        key:String(order.id)+'-'+String(item.id ?? item.code),kind:'work',orderId:order.id,orderNumber:order.number,
        itemId:item.id,itemCode:item.code,equipmentName:[item.device,item.brand,item.model].filter(Boolean).join(' ') || 'Equipo',
        serviceName:item.serviceName,customerName:[order.customer?.firstName,order.customer?.lastName].filter(Boolean).join(' ') || 'Cliente registrado',
        statusLabel:stage.label,deliveryRequested:!!order.deliveryRequested,
        startedAt:validStart&&!waiting?new Date(start).toISOString():null,
        startSource:validStart&&!waiting?(newItem?'ITEM_ADDED':'RECEIPT'):'UNKNOWN',
        elapsedDays:waiting?null:elapsedDays,estimatedDays:days,
        dueDate:!waiting&&deadline!=null?new Date(deadline*DAY).toISOString().slice(0,10):null,
        remainingDays:waiting?null:remainingDays,overdueDays:!waiting&&remainingDays!=null?Math.max(0,-remainingDays):0,
        category,tone:tones[category],priority:ranks[category],timelineNotes:item.timelineNotes || '',
      });
    }
  }
  // Warranty cycles have their own reception; the original repair estimate is not a new promise.
  for(const warranty of warranties) {
    const stage=warranty.workflowStatus || ({ABIERTA:'SOLICITADA','EN PROCESO':'RECIBIDO'})[warranty.status];
    if(!['SOLICITADA','RECIBIDO','EN PROCESO'].includes(stage))continue;
    const synthetic={id:warranty.orderId,number:warranty.orderNumber,bookingStatus:'APROBADA',
      status:stage==='SOLICITADA'?'RECIBIDO':'EN PROCESO',appointment:{arrivedAt:stage==='SOLICITADA'?null:warranty.receivedAt},
      deliveryRequested:warranty.deliveryRequested,customer:{firstName:warranty.customerName},
      items:[{id:warranty.itemId ?? warranty.id,code:warranty.itemCode,device:warranty.itemName || 'Equipo',serviceName:'Atención en garantía',estimatedDays:null}],
    };
    const row=getRepairTimelines([synthetic],{now})[0];
    rows.push({...row,key:'warranty-'+warranty.id,kind:'warranty',warranty,
      statusLabel:getWorkStage({status:'ENTREGADO',bookingStatus:'APROBADA',deliveryRequested:warranty.deliveryRequested,warranties:[warranty]}).label,
      timelineNotes:'La garantía tiene su propia recepción y su plazo está por confirmar.'});
  }
  return rows.sort((a,b)=>a.priority-b.priority
    || compare(a.remainingDays ?? Infinity,b.remainingDays ?? Infinity)
    || compare(stamp(a.startedAt) ?? Infinity,stamp(b.startedAt) ?? Infinity)
    || String(a.orderNumber || '').localeCompare(String(b.orderNumber || ''),'en',{numeric:true})
    || String(a.itemCode || '').localeCompare(String(b.itemCode || ''),'en',{numeric:true}));
}
