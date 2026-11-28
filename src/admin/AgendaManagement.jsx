import React, {useState} from 'react';
import {Icon, Badge, Modal, Field} from '../components/UI';
import {dateOnly} from '../lib/api';
import DeleteRecordModal from './DeleteRecordModal';

const weekdays=['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
const weekOrder=[1,2,3,4,5,6,0];
const weekFor=settings=>Array.from({length:7},(_,day)=>({...({day,enabled:false,start:'09:00',end:'18:00'}),...settings.workingHours?.find(hour=>hour.day===day)}));

function Actions({busy,onClose,label='Guardar horario'}) {
  return <div className="form-actions"><button type="button" className="btn secondary" disabled={busy} onClick={onClose}>Cancelar</button><button className="btn primary" disabled={busy}>{busy?'Guardando…':label}</button></div>;
}

export function effectiveHours(settings,date) {
  const override=(settings.dateOverrides || []).find(hour=>hour.date===date);
  const weekday=new Date(`${date}T12:00:00-05:00`).getUTCDay();
  const hours=override || settings.workingHours?.find(hour=>hour.day===weekday);
  return {...hours,enabled:!!hours?.enabled && !(settings.blockedDates || []).includes(date),custom:!!override};
}

export function AgendaManagement({settings,date,blocks,mutate,toast}) {
  const [modal,setModal]=useState(null),[deleting,setDeleting]=useState(null);
  const current=effectiveHours(settings,date);
  const selectedBlocks=(blocks || []).filter(block=>block.date===date).sort((a,b)=>a.start.localeCompare(b.start));
  const overrides=(settings.dateOverrides || []).filter(hour=>hour.date>=date).sort((a,b)=>a.date.localeCompare(b.date));
  return <section className="card agenda-management">
    <div className="section-title"><div><p className="admin-eyebrow">TU DISPONIBILIDAD</p><h2>Horarios y pausas del taller</h2></div><Icon name="CalendarClock" size={23}/></div>
    <p className="muted">Define el horario habitual o una excepción para una fecha. Los bloqueos de horas reservan tiempo para tus asuntos personales y aparecen como ocupado para los clientes.</p>
    <div className="agenda-management-actions"><button className="btn secondary" onClick={()=>setModal({kind:'week'})}><Icon name="CalendarDays" size={18}/>Horario semanal</button><button className="btn secondary" onClick={()=>setModal({kind:'date',date})}><Icon name="CalendarClock" size={18}/>Horario de una fecha</button><button className="btn primary" onClick={()=>setModal({kind:'block',block:{date,start:current.start || '09:00',end:current.end || '10:00',note:''}})}><Icon name="CalendarX" size={18}/>Bloquear horas</button></div>
    <div className="agenda-selected-hours"><strong>{dateOnly(date)}</strong><Badge tone={current.enabled?'success':'neutral'}>{current.enabled?`${current.start} — ${current.end}`:'Sin atención'}</Badge>{current.custom && <Badge tone="info">Horario particular</Badge>}</div>
    {selectedBlocks.length?<div className="agenda-block-list">{selectedBlocks.map(block=><article className="agenda-block-row" key={block.id}><div><Badge tone="neutral">Ocupado</Badge><strong>{block.start} — {block.end}</strong><p>{block.note || 'Sin nota privada'}</p></div><div className="catalog-actions"><button className="btn secondary small" onClick={()=>setModal({kind:'block',block})}><Icon name="Pencil" size={17}/>Editar bloqueo</button><button className="btn ghost small danger-text" onClick={()=>setDeleting({kind:'block',block})}><Icon name="Trash2" size={17}/>Eliminar bloqueo</button></div></article>)}</div>:<p className="muted small-text">No hay pausas de horas registradas para esta fecha.</p>}
    {overrides.length>0 && <details className="agenda-overrides"><summary>Horarios particulares desde esta fecha ({overrides.length})</summary><div className="agenda-block-list">{overrides.map(hour=><article className="agenda-block-row" key={hour.date}><div><strong>{dateOnly(hour.date)}</strong><span>{hour.enabled?`${hour.start} — ${hour.end}`:'Día completo sin atención'}</span></div><div className="catalog-actions"><button className="btn secondary small" onClick={()=>setModal({kind:'date',date:hour.date})}>Editar horario</button><button className="btn ghost small" onClick={()=>setDeleting({kind:'override',hour})}>Volver al horario semanal</button></div></article>)}</div></details>}
    <p className="muted small-text">Las notas de los bloqueos son privadas. Los bloqueos de horas y horarios particulares deben respetar las citas aprobadas y propuestas.</p>
    {modal?.kind==='week' && <WeeklyHoursModal settings={settings} mutate={mutate} toast={toast} onClose={()=>setModal(null)}/>}
    {modal?.kind==='date' && <DateHoursModal settings={settings} date={modal.date} mutate={mutate} toast={toast} onClose={()=>setModal(null)}/>}
    {modal?.kind==='block' && <AgendaBlockModal block={modal.block} mutate={mutate} toast={toast} onClose={()=>setModal(null)}/>}
    {deleting && <DeleteRecordModal title={deleting.kind==='block'?'Eliminar bloqueo de horas':'Quitar horario particular'} name={deleting.kind==='block'?`${dateOnly(deleting.block.date)} · ${deleting.block.start} — ${deleting.block.end}`:dateOnly(deleting.hour.date)} description={deleting.kind==='block'?'Este intervalo volverá a estar disponible según el horario y las citas de ese día.':'Esta fecha volverá a utilizar el horario semanal del taller.'} onClose={()=>setDeleting(null)} onDelete={async()=>{if(deleting.kind==='block')await mutate(`/admin/agenda-blocks/${deleting.block.id}`,undefined,'DELETE');else await mutate('/admin/settings',{dateOverrides:(settings.dateOverrides || []).filter(hour=>hour.date!==deleting.hour.date)},'PATCH');toast('Disponibilidad actualizada');}}/>}
  </section>;
}

function WeeklyHoursModal({settings,mutate,toast,onClose}) {
  const [hours,setHours]=useState(()=>weekFor(settings)),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const update=(day,key,value)=>setHours(current=>current.map(hour=>hour.day===day?{...hour,[key]:value}:hour));
  const submit=async event=>{event.preventDefault();setError('');if(hours.some(hour=>hour.enabled && hour.start>=hour.end)){setError('La hora de cierre debe ser posterior a la apertura.');return;}setBusy(true);try{await mutate('/admin/settings',{workingHours:hours},'PATCH');toast('Horario semanal guardado');onClose();}catch(error){setError(error.message);}finally{setBusy(false);}};
  return <Modal title="Horario semanal del taller" onClose={onClose} wide><form className="stack" onSubmit={submit}><p className="muted">Este horario se aplica cada semana. Las fechas con horario particular conservan su propia disponibilidad. Las citas ya registradas mantienen su reserva: revísalas en la agenda si cambias el horario habitual.</p>{error && <div className="alert error" role="alert">{error}</div>}<div className="schedule-grid">{weekOrder.map(day=>{const hour=hours.find(item=>item.day===day);return <div className={`schedule-row ${hour.enabled?'':'closed'}`} key={day}><label className="check-line"><input type="checkbox" checked={hour.enabled} onChange={event=>update(day,'enabled',event.target.checked)}/><strong>{weekdays[day]}</strong></label><Field label="Apertura"><input type="time" required={hour.enabled} disabled={!hour.enabled} value={hour.start} onChange={event=>update(day,'start',event.target.value)}/></Field><span className="schedule-separator">a</span><Field label="Cierre"><input type="time" required={hour.enabled} disabled={!hour.enabled} value={hour.end} onChange={event=>update(day,'end',event.target.value)}/></Field><Badge tone={hour.enabled?'success':'neutral'}>{hour.enabled?'Abierto':'Cerrado'}</Badge></div>;})}</div><Actions busy={busy} onClose={onClose}/></form></Modal>;
}

function DateHoursModal({settings,date,mutate,toast,onClose}) {
  const previous=(settings.dateOverrides || []).find(hour=>hour.date===date);
  const initial=effectiveHours(settings,date);
  const [form,setForm]=useState({date,enabled:previous?.enabled ?? initial.enabled,start:previous?.start || initial.start || '09:00',end:previous?.end || initial.end || '18:00'}),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const update=(key,value)=>setForm(current=>({...current,[key]:value}));
  const submit=async event=>{event.preventDefault();setError('');if(form.enabled && form.start>=form.end){setError('La hora de cierre debe ser posterior a la apertura.');return;}setBusy(true);try{await mutate('/admin/settings',{dateOverrides:[...(settings.dateOverrides || []).filter(hour=>hour.date!==form.date),form],blockedDates:(settings.blockedDates || []).filter(blocked=>blocked!==form.date)},'PATCH');toast(form.enabled?'Horario particular guardado':'Día completo bloqueado');onClose();}catch(error){setError(error.message);}finally{setBusy(false);}};
  return <Modal title="Horario para una fecha" onClose={onClose}><form className="stack" onSubmit={submit}><p className="muted">Este cambio se aplica solo a la fecha indicada y reemplaza su horario semanal.</p>{error && <div className="alert error" role="alert">{error}</div>}<Field label="Fecha"><input type="date" required value={form.date} onChange={event=>update('date',event.target.value)}/></Field><label className="check-line"><input type="checkbox" checked={form.enabled} onChange={event=>update('enabled',event.target.checked)}/>Atender en esta fecha</label><div className="grid-2"><Field label="Apertura"><input type="time" required={form.enabled} disabled={!form.enabled} value={form.start} onChange={event=>update('start',event.target.value)}/></Field><Field label="Cierre"><input type="time" required={form.enabled} disabled={!form.enabled} value={form.end} onChange={event=>update('end',event.target.value)}/></Field></div>{!form.enabled && <div className="alert"><Icon name="CalendarX" size={18}/>Se bloqueará el día completo. Los clientes no podrán solicitar una cita en esta fecha.</div>}<p className="muted small-text">Si hay una cita aprobada o propuesta dentro del período que quieres cerrar, primero debes acordar su nueva disponibilidad.</p><Actions busy={busy} onClose={onClose} label={form.enabled?'Guardar horario particular':'Bloquear día completo'}/></form></Modal>;
}

export function AgendaBlockModal({block,mutate,toast,onClose}) {
  const [form,setForm]=useState({date:block.date,start:block.start,end:block.end,note:block.note || ''}),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const update=(key,value)=>setForm(current=>({...current,[key]:value}));
  const submit=async event=>{event.preventDefault();setError('');if(form.start>=form.end){setError('El fin del bloqueo debe ser posterior al inicio.');return;}setBusy(true);try{await mutate(`/admin/agenda-blocks${block.id?`/${block.id}`:''}`,form,block.id?'PATCH':'POST');toast('Bloqueo de horas guardado');onClose();}catch(error){setError(error.message);}finally{setBusy(false);}};
  return <Modal title={block.id?'Editar bloqueo de horas':'Bloquear horas en la agenda'} onClose={onClose}><form className="stack" onSubmit={submit}><p className="muted">Reserva tiempo para compromisos, descansos o tareas del taller. Este intervalo aparecerá como ocupado.</p>{error && <div className="alert error" role="alert">{error}</div>}<Field label="Fecha"><input type="date" required value={form.date} onChange={event=>update('date',event.target.value)}/></Field><div className="grid-2"><Field label="Desde"><input type="time" required value={form.start} onChange={event=>update('start',event.target.value)}/></Field><Field label="Hasta"><input type="time" required value={form.end} onChange={event=>update('end',event.target.value)}/></Field></div><Field label="Nota privada (opcional)" hint="Solo tú puedes ver esta nota."><textarea rows={3} maxLength={2000} value={form.note} onChange={event=>update('note',event.target.value)}/></Field><Actions busy={busy} onClose={onClose} label="Guardar bloqueo"/></form></Modal>;
}
