import React, {useEffect,useId,useMemo,useState} from 'react';
import {Badge,Empty,Icon,Spinner} from '../components/UI';
import {dateOnly} from '../lib/api';
import {getRepairTimelines} from '../lib/repairTimelines';
import './dashboard-repair-timelines.css';

const dayCount=value=>`${value} ${value===1?'día':'días'}`;
const normalized=value=>String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es');
const pendingCategories=['MISSING_RECEIPT','MISSING_ESTIMATE'];

function useTimelineClock(asOf) {
  const [now,setNow]=useState(()=>new Date(Number.isFinite(new Date(asOf || '').getTime())?asOf:Date.now()));
  useEffect(()=>{
    const reported=new Date(asOf || '').getTime(),base=Number.isFinite(reported)?reported:Date.now(),started=Date.now();
    // Include time spent suspended on a phone while retaining the server's initial clock offset.
    const update=()=>setNow(new Date(base+Math.max(0,Date.now()-started)));
    const visible=()=>{if(document.visibilityState!=='hidden')update();};
    update();const timer=setInterval(update,60000);document.addEventListener('visibilitychange',visible);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[asOf]);
  return now;
}

function Situation({row}) {
  const text=row.category==='OVERDUE'?`Excedido ${dayCount(row.overdueDays)}`
    :row.category==='DUE_TODAY'?'Plazo para hoy'
    :row.category==='ON_TRACK'?`Faltan ${dayCount(row.remainingDays)}`
    :row.category==='AWAITING_RECEIPT'?(row.deliveryRequested?'Por recoger':'Por recibir')
    :row.category==='MISSING_RECEIPT'?'Recepción por verificar':row.kind==='warranty'?'Plazo de garantía por confirmar':'Plazo por confirmar';
  return <><Badge tone={row.tone || 'neutral'}>{text}</Badge><small className="repair-timelines-status">{row.statusLabel}</small></>;
}

export default function DashboardRepairTimelines({orders=[],warranties=[],asOf,onOpenOrder,onOpenWarranty,loading=false,error='',onRetry}) {
  const titleId=useId(),searchId=useId(),filterId=useId(),now=useTimelineClock(asOf);
  const [search,setSearch]=useState(''),[filter,setFilter]=useState(''),[limit,setLimit]=useState(6);
  const rows=useMemo(()=>getRepairTimelines(orders,{now,warranties}),[orders,warranties,now]);
  const query=normalized(search.trim());
  const filtered=rows.filter(row=>(!filter || (filter==='PENDING'?pendingCategories.includes(row.category):row.category===filter))
    && (!query || normalized([row.orderNumber,row.itemCode,row.equipmentName,row.serviceName,row.customerName].filter(Boolean).join(' ')).includes(query)));
  const shown=filtered.slice(0,limit),overdue=rows.filter(row=>row.category==='OVERDUE').length,today=rows.filter(row=>row.category==='DUE_TODAY').length;
  const clear=()=>{setSearch('');setFilter('');setLimit(6);};
  return <section className="card dashboard-repair-timelines" aria-labelledby={titleId} aria-busy={loading}>
    <header className="repair-timelines-heading"><div><h2 id={titleId}><Icon name="CalendarClock" size={22}/>Plazos de los trabajos</h2><p>Días calendario de Bogotá desde la recepción o recogida real de cada equipo.</p></div><div className="repair-timelines-counts"><span>{rows.length} {rows.length===1?'equipo':'equipos'}</span>{overdue>0&&<Badge tone="danger">{overdue} con plazo superado</Badge>}{today>0&&<Badge tone="warning">{today} para hoy</Badge>}</div></header>
    {error&&<div className="alert error" role="alert"><div><p>{error}</p>{onRetry&&<button type="button" className="btn secondary small" disabled={loading} onClick={onRetry}>Volver a cargar los plazos</button>}</div></div>}
    {loading&&!rows.length?<div className="repair-timelines-loading"><Spinner/><span>Cargando los equipos del taller…</span></div>:!rows.length&&!error?<Empty icon="Clock" title="Sin trabajos pendientes" description="Los equipos por recibir, recibidos y en proceso aparecerán aquí con su plazo estimado."/>:rows.length>0&&<>
      <div className="repair-timelines-filters"><label htmlFor={searchId}><span>Buscar equipo</span><input id={searchId} type="search" value={search} placeholder="Orden, equipo o cliente" onChange={event=>{setSearch(event.target.value);setLimit(6);}}/></label><label htmlFor={filterId}><span>Situación del plazo</span><select id={filterId} value={filter} onChange={event=>{setFilter(event.target.value);setLimit(6);}}><option value="">Todos los equipos</option><option value="OVERDUE">Plazo estimado superado</option><option value="DUE_TODAY">Para hoy</option><option value="ON_TRACK">Con tiempo disponible</option><option value="PENDING">Datos del plazo por verificar</option><option value="AWAITING_RECEIPT">Por recibir o recoger</option></select></label></div>
      <div className="repair-timelines-results" role="status"><span>{filtered.length} {filtered.length===1?'equipo coincide':'equipos coinciden'} · Los plazos superados aparecen primero.</span>{loading&&<span>Actualizando…</span>}</div>
      {shown.length?<div className="repair-timelines-table-wrap"><table className="repair-timelines-table"><thead><tr><th scope="col">Equipo y cliente</th><th scope="col">Tiempo en taller</th><th scope="col">Plazo informado</th><th scope="col">Situación</th><th scope="col">Acciones</th></tr></thead><tbody>{shown.map(row=><tr key={row.key}>
        <td data-label="Equipo y cliente"><div className="repair-timelines-equipment"><strong>{row.equipmentName || 'Equipo en reparación'}</strong><code>{row.itemCode}</code>{row.kind==='warranty'&&<small className="repair-timelines-warranty">{row.warranty?.reference || 'Garantía'} · plazo propio por confirmar</small>}{row.serviceName&&<small>{row.serviceName}</small>}<small>{row.orderNumber} · {row.customerName || 'Cliente registrado'}</small></div></td>
        <td data-label="Tiempo en taller"><strong className="repair-timelines-days">{row.elapsedDays==null?(row.category==='AWAITING_RECEIPT'?'Sin iniciar':'Sin fecha'):dayCount(row.elapsedDays)}</strong><small>{row.startedAt?(row.startSource==='ITEM_ADDED'?'Incorporado: ':row.deliveryRequested?'Recogido: ':'Recibido: ')+dateOnly(row.startedAt):row.category==='AWAITING_RECEIPT'?'Cuenta al recibir el equipo.':'Fecha de recepción sin registrar.'}</small></td>
        <td data-label="Plazo informado"><strong>{row.estimatedDays==null?'Por confirmar':row.estimatedDays===0?'Mismo día':dayCount(row.estimatedDays)}</strong><small>{row.dueDate?'Estimado para '+dateOnly(row.dueDate):row.category==='AWAITING_RECEIPT'?'Se calcula al recibir.':row.category==='MISSING_RECEIPT'?'Falta verificar la recepción.':'Sin fecha estimada.'}</small>{row.timelineNotes&&<details className="repair-timelines-note"><summary>Nota del plazo</summary><p>{row.timelineNotes}</p></details>}</td>
        <td data-label="Situación"><Situation row={row}/></td>
        <td data-label="Acciones"><button type="button" className="btn secondary small" aria-label={row.kind==='warranty'?`Gestionar garantía ${row.warranty?.reference || ''} del equipo ${row.itemCode}`:`Ver orden ${row.orderNumber} del equipo ${row.itemCode}`} onClick={()=>row.kind==='warranty'?onOpenWarranty(row.warranty):onOpenOrder(row.orderId)}>{row.kind==='warranty'?'Ver garantía':'Ver orden'}<Icon name="ChevronRight" size={16}/></button></td>
      </tr>)}</tbody></table></div>:<div className="repair-timelines-no-results"><p>No hay equipos con estos filtros.</p><button type="button" className="btn secondary small" onClick={clear}>Limpiar filtros de plazos</button></div>}
      <footer className="repair-timelines-footer"><span>Mostrando {shown.length} de {filtered.length} {filtered.length===1?'equipo':'equipos'}.</span>{filtered.length>shown.length&&<button type="button" className="btn secondary small" onClick={()=>setLimit(value=>value+6)}>Ver más equipos<Icon name="ChevronRight" size={16}/></button>}</footer>
      <p className="repair-timelines-help">Los plazos son aproximados y pueden ajustarse según el diagnóstico y los repuestos. Los equipos incorporados después empiezan a contar desde su ingreso a la orden.</p>
    </>}
  </section>;
}
