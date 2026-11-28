import {useEffect, useId, useRef, useState} from 'react';
import {api, dateOnly, dateTime} from '../lib/api';
import {Badge, Field, Icon, Spinner} from '../components/UI';
import {useNavigationFocus} from '../lib/useNavigationFocus';

const stages=['SOLICITADA','RECIBIDO','REVISION','EN PROCESO','FINALIZADO','ENTREGADO'];
const stageLabels={SOLICITADA:'Solicitud registrada',RECIBIDO:'Recibido para garantía','EN PROCESO':'En proceso',FINALIZADO:'Finalizado · por entregar',ENTREGADO:'Garantía entregada',RECHAZADA:'Garantía rechazada'};
const stageTone=stage=>stage==='RECHAZADA'?'danger':['ENTREGADO','FINALIZADO'].includes(stage)?'success':stage==='SOLICITADA'?'warning':'info';
const equipmentName=item=>[item.device,item.brand,item.model].filter(Boolean).join(' · ');
export const warrantyWorkflowStage=entry=>entry.workflowStatus || ({ABIERTA:'SOLICITADA','EN PROCESO':'RECIBIDO',RESUELTA:'ENTREGADO',RECHAZADA:'RECHAZADA'}[entry.status] || 'SOLICITADA');
export const isWarrantyActive=entry=>!['ENTREGADO','RECHAZADA'].includes(warrantyWorkflowStage(entry));

function WarrantyPhotos({photos=[],title,empty}) {
  const visible=photos.filter(photo=>photo.url);
  return <div className="warranty-cycle-photos"><h5><Icon name="Images" size={18}/>{title}</h5>{visible.length?<div className="warranty-cycle-photo-grid">{visible.map((photo,index)=><figure key={photo.id || photo.url || index}>
    <a href={photo.url} target="_blank" rel="noopener noreferrer" aria-label={`Abrir foto de esta garantía${photo.caption?': '+photo.caption:''}`}><img src={photo.url} alt={photo.caption || 'Evidencia de la atención de garantía'} loading="lazy" referrerPolicy="no-referrer"/></a>
    {(photo.caption || photo.createdAt) && <figcaption>{photo.caption&&<span>{photo.caption}</span>}{photo.createdAt&&<time dateTime={photo.createdAt}>{dateTime(photo.createdAt)}</time>}</figcaption>}
  </figure>)}</div>:<p>{empty}</p>}</div>;
}

function WarrantyHistory({history=[]}) {
  const entries=[...history].reverse();
  const list=(rows,offset=0)=><ol className="warranty-cycle-history">{rows.map((entry,index)=><li key={`${entry.at}-${offset+index}`}><span aria-hidden="true"/><div><strong>{stageLabels[entry.stage] || 'Actualización de la garantía'}</strong>{entry.note&&<p>{entry.note}</p>}{entry.at&&<time dateTime={entry.at}>{dateTime(entry.at)}</time>}</div></li>)}</ol>;
  return <section className="warranty-cycle-history-section"><h5><Icon name="History" size={18}/>Historial de esta atención</h5><p>Las novedades más recientes aparecen primero.</p>{entries.length?<>{list(entries.slice(0,4))}{entries.length>4&&<details className="warranty-cycle-older"><summary>Ver {entries.length-4} novedad(es) anterior(es)</summary>{list(entries.slice(4),4)}</details>}</>:<p>Las actualizaciones que publique la tienda quedarán registradas aquí.</p>}</section>;
}

function WarrantyCycle({entry,order}) {
  const titleId=useId(),stage=warrantyWorkflowStage(entry),active=isWarrantyActive(entry);
  const item=(order.items || []).find(item=>item.code===entry.itemCode);
  const intake=entry.intake || {},shared=intake.status==='COMPARTIDA' && !!intake.sharedAt;
  const historicalClosed=stage==='ENTREGADO' && !shared;
  const current={
    SOLICITADA:{title:'Coordina la nueva recepción',body:'La atención de garantía ya está abierta. La tienda revisará tu solicitud y coordinará contigo cómo recibir nuevamente este equipo. La cita del trabajo original no se reutiliza.'},
    RECIBIDO:{title:shared?'Nueva revisión inicial publicada':'Tu equipo está en revisión de garantía',body:shared?'Consulta abajo las notas y fotos de esta nueva recepción. La tienda podrá comenzar el trabajo de garantía después de esta revisión.':'La tienda recibió el equipo para esta atención. Antes de trabajar, publicará una nueva revisión con sus notas y fotos.'},
    'EN PROCESO':{title:'Estamos trabajando en la garantía',body:'Consulta la revisión, las fotografías y las novedades de esta atención. La tienda te avisará de cada cambio; los tiempos dependen de la falla y del trabajo necesario.'},
    FINALIZADO:{title:'El trabajo de garantía está listo',body:'Revisa el resultado y coordina con la tienda la entrega de este equipo. La atención se cerrará cuando se registre su entrega.'},
    ENTREGADO:{title:'Atención de garantía entregada',body:'Este ciclo de atención terminó. Sus revisiones, evidencias y actualizaciones siguen disponibles aquí, junto con el registro del trabajo original.'},
    RECHAZADA:{title:'Revisa la respuesta de la tienda',body:'Esta solicitud de garantía fue rechazada. Consulta el motivo y contacta a la tienda si necesitas aclarar tu caso.'},
  }[stage] || {title:'Atención de garantía',body:'Consulta las actualizaciones de la tienda.'};
  const progress=stage==='RECIBIDO'?2:stages.indexOf(stage);
  return <article className={`warranty-cycle ${active?'warranty-cycle-active':''}`} aria-labelledby={titleId}>
    <header className="warranty-cycle-heading"><div><span className="eyebrow">ATENCIÓN EN GARANTÍA</span><h4 id={titleId}>{entry.reference || 'Garantía'} · {entry.itemCode}</h4><p>{entry.itemName || equipmentName(item || {}) || 'Equipo de esta orden'}</p></div><Badge tone={stageTone(stage)}>{stageLabels[stage] || stage}</Badge></header>
    <dl className="warranty-cycle-dates"><div><dt>Solicitada</dt><dd>{dateTime(entry.createdAt)}</dd></div>{entry.receivedAt&&<div><dt>{order.deliveryRequested?'Recogida de garantía':'Recepción de garantía'}</dt><dd>{dateTime(entry.receivedAt)}</dd></div>}{entry.startedAt&&<div><dt>Inicio del trabajo</dt><dd>{dateTime(entry.startedAt)}</dd></div>}{entry.finalizedAt&&<div><dt>Finalizada</dt><dd>{dateTime(entry.finalizedAt)}</dd></div>}{entry.deliveredAt&&<div><dt>Entregada</dt><dd>{dateTime(entry.deliveredAt)}</dd></div>}</dl>
    <div className="warranty-cycle-issue"><strong>Falla reportada en esta garantía</strong><p>{entry.description}</p></div>
    <div className="warranty-cycle-current" role="status"><strong>{current.title}</strong><p>{current.body}</p></div>
    {!historicalClosed && stage!=='RECHAZADA' && <ol className="warranty-cycle-steps" aria-label={`Etapas de ${entry.reference || 'esta garantía'}`}>{stages.map((step,index)=><li key={step} className={`${index<=progress?'complete':''} ${index===progress?'active':''}`} aria-current={index===progress?'step':undefined}><span>{index<progress?<Icon name="Check" size={15}/>:index+1}</span><strong>{['Solicitud','Recepción','Nueva revisión','En proceso','Finalizado','Entregado'][index]}</strong></li>)}</ol>}
    {historicalClosed&&<p className="warranty-cycle-legacy">Atención cerrada registrada anteriormente. Las nuevas atenciones documentan su revisión y cada paso por separado.</p>}
    {entry.resolution&&<div className="warranty-cycle-resolution"><strong>{stage==='RECHAZADA'?'Motivo informado por la tienda':'Resultado del trabajo de garantía'}</strong><p>{entry.resolution}</p></div>}
    <details className="warranty-cycle-details" open={active || undefined}><summary>Ver revisión, fotos e historial de esta atención</summary><div className="warranty-cycle-detail-grid">
      <section className="warranty-cycle-intake" aria-label={`Revisión inicial de ${entry.reference || entry.itemCode}`}><h5><Icon name="Camera" size={19}/>Nueva revisión inicial de garantía</h5>
        {shared?<><Badge tone="success">Revisión publicada</Badge><time dateTime={intake.sharedAt}>Publicada: {dateTime(intake.sharedAt)}</time>{intake.notes&&<p className="warranty-cycle-intake-notes">{intake.notes}</p>}<WarrantyPhotos photos={intake.photos} title="Fotos de la nueva recepción" empty="No hay fotografías disponibles en este registro."/></>:<p>{historicalClosed?'No se registró una revisión independiente en esta atención antigua.':'La tienda publicará aquí las nuevas notas y fotos antes de empezar el trabajo de garantía. Las evidencias del servicio original se conservan por separado.'}</p>}
      </section>
      <div className="warranty-cycle-progress"><WarrantyPhotos photos={entry.evidence} title="Fotos del avance de garantía" empty="Las fotos de avance aparecerán aquí cuando la tienda las publique."/><WarrantyHistory history={entry.history}/></div>
    </div></details>
  </article>;
}

export default function WorkWarranty({order,token,whatsappLink,onOrderChange}) {
  const [expanded,setExpanded]=useState(false),[itemCode,setItemCode]=useState('');
  const [description,setDescription]=useState(''),[related,setRelated]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[focusVersion,setFocusVersion]=useState(0);
  const fieldRef=useRef(null),resultRef=useRef(null),mounted=useRef(true),submitting=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useNavigationFocus(expanded?fieldRef:resultRef,focusVersion,{skipInitial:true,enabled:expanded || !!notice});
  const entries=order.warranties || [],activeCount=entries.filter(isWarrantyActive).length,delivered=order.status==='ENTREGADO';
  const sorted=[...entries].sort((a,b)=>Number(isWarrantyActive(b))-Number(isWarrantyActive(a)) || (new Date(b.createdAt).getTime() || 0)-(new Date(a.createdAt).getTime() || 0));
  const eligible=(order.items || []).filter(item=>delivered && item.warrantyUntil && Number.isFinite(new Date(item.warrantyUntil).getTime())
    && new Date(item.warrantyUntil).getTime()>=Date.now() && !entries.some(entry=>entry.itemCode===item.code && isWarrantyActive(entry)));
  const selected=eligible.find(item=>item.code===itemCode);
  const openRequest=()=>{setItemCode(eligible[0]?.code || '');setDescription('');setRelated(false);setError('');setNotice('');setExpanded(true);setFocusVersion(version=>version+1);};
  const submit=async event=>{
    event.preventDefault();if(submitting.current)return;
    if(!selected || !related || !description.trim()){setError('Selecciona el equipo, describe la falla y confirma que está relacionada con el trabajo realizado.');return;}
    submitting.current=true;setBusy(true);setError('');setNotice('');
    try{
      const result=await api('/public/orders/'+encodeURIComponent(token)+'/warranties',{method:'POST',body:{itemCode,description:description.trim(),related:true}});
      if(!mounted.current)return;
      onOrderChange(result.order);setExpanded(false);setDescription('');setRelated(false);
      setNotice('Solicitud de garantía registrada. Se abrió una nueva atención para tu equipo. La tienda coordinará contigo la recepción y publicará cada paso aquí.');setFocusVersion(version=>version+1);
    }catch(err){if(mounted.current)setError(err.message);}
    finally{submitting.current=false;if(mounted.current)setBusy(false);}
  };
  return <section id="orden-garantia" className="card warranty-summary warranty-workspace-public navigation-scroll-target" tabIndex={-1} aria-labelledby="order-warranty-title">
    <div className="work-warranty-section-heading"><div><span className="eyebrow">SEGUIMIENTO DE GARANTÍA</span><h3 id="order-warranty-title"><Icon name="ShieldCheck" size={24}/>Garantía de tus equipos</h3></div>{activeCount>0&&<Badge tone="info">{activeCount} atención(es) activa(s)</Badge>}</div>
    <p>Cubre fallas relacionadas con el trabajo realizado. Cada atención tiene una recepción y revisión nuevas, con sus propias fotos, anotaciones y estados. El trabajo original conserva sus pagos, evidencias y plazo de garantía.</p>
    {delivered&&<details className="work-warranty-original-coverage"><summary>Consultar los plazos del trabajo original</summary><ul className="work-warranty-coverage">{(order.items || []).map(item=><li key={item.code}><strong>{equipmentName(item) || 'Equipo'} · {item.code}</strong><span>{item.warrantyUntil?`${new Date(item.warrantyUntil).getTime()>=Date.now()?'Cobertura hasta':'Plazo finalizado el'} ${dateOnly(item.warrantyUntil)}`:'Consulta el plazo y la cobertura con la tienda.'}</span></li>)}</ul></details>}
    {!delivered&&<p>Cuando recibas tu equipo y la orden esté entregada, podrás registrar aquí una solicitud de garantía.</p>}
    {notice&&<div ref={resultRef} tabIndex={-1} className="alert success work-warranty-notice navigation-scroll-target" role="status"><Icon name="CircleCheck" size={20}/><span>{notice}</span></div>}
    {delivered&&token&&eligible.length>0&&!expanded&&<button type="button" className="btn secondary work-warranty-start" onClick={openRequest}><Icon name="ShieldCheck" size={19}/>{activeCount?'Solicitar garantía de otro equipo':'Solicitar garantía'}</button>}
    {expanded&&<form className="work-warranty-form" onSubmit={submit} aria-busy={busy}><h4>Registrar solicitud de garantía</h4><p>Describe qué volvió a fallar. La tienda verificará que la falla esté cubierta y relacionada con el trabajo realizado. Después coordinará una nueva recepción de tu equipo.</p>{error&&<div className="alert error" role="alert">{error}</div>}<fieldset disabled={busy}>
      <Field label="Equipo para la garantía"><select ref={fieldRef} aria-label="Equipo para la garantía" required value={itemCode} onChange={event=>setItemCode(event.target.value)}><option value="">Selecciona el equipo</option>{eligible.map(item=><option key={item.code} value={item.code}>{item.code} · {equipmentName(item)}</option>)}</select></Field>
      {selected&&<p className="work-warranty-deadline">Plazo del trabajo original para este equipo: hasta {dateOnly(selected.warrantyUntil)}.</p>}
      <Field label="¿Qué falla presenta el equipo?" hint="Explica qué ocurre y cómo se relaciona con el trabajo que se realizó."><textarea aria-label="¿Qué falla presenta el equipo?" required maxLength={3000} rows={4} value={description} onChange={event=>setDescription(event.target.value)}/></Field>
      <label className="checkbox-row"><input required type="checkbox" checked={related} onChange={event=>setRelated(event.target.checked)}/><span>La falla está relacionada con el trabajo realizado por la tienda.</span></label>
      <div className="work-warranty-actions"><button className="btn primary" type="submit" disabled={!selected}>{busy?<Spinner/>:<Icon name="Send" size={18}/>}Enviar solicitud</button><button className="btn ghost" type="button" onClick={()=>{setExpanded(false);setError('');}}>Cancelar</button></div>
    </fieldset></form>}
    {delivered&&eligible.length===0&&<p>{activeCount?'Cada equipo con una garantía abierta debe terminar esa atención antes de registrar otra. Consulta su avance abajo.':'No hay equipos con garantía vigente disponible para solicitar desde esta orden. Consulta a la tienda si necesitas revisar tu caso.'}</p>}
    {sorted.length>0&&<div className="work-warranty-cycles">{sorted.map(entry=><WarrantyCycle key={entry.reference || `${entry.itemCode}-${entry.createdAt}`} entry={entry} order={order}/>)}</div>}
    {whatsappLink&&<a className="text-link" href={whatsappLink} target="_blank" rel="noopener noreferrer">Coordinar la atención con la tienda <Icon name="ArrowUpRight" size={15}/></a>}
  </section>;
}
