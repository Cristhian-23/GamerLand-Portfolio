import React, {useEffect, useRef, useState} from 'react';
import {api, dateTime, statusTone} from '../lib/api';
import {warrantyMessage} from '../lib/warrantyMessages';
import {useNavigationFocus} from '../lib/useNavigationFocus';
import {Badge, Field, Icon, Modal, Spinner} from '../components/UI';
import {WorkspaceTabs, WorkspacePanel} from './WorkspaceTabs';
import EvidencePhotoManager from './EvidencePhotoManager';
import './warranty-workspace.css';

const STAGES=['SOLICITADA','RECIBIDO','EN PROCESO','FINALIZADO','ENTREGADO'];
const LABELS={SOLICITADA:'Recepción pendiente',RECIBIDO:'Recibido · nueva revisión', 'EN PROCESO':'En proceso',FINALIZADO:'Finalizado · por entregar',ENTREGADO:'Entregado',RECHAZADA:'Rechazada'};
const NEXT={SOLICITADA:'RECIBIDO',RECIBIDO:'EN PROCESO','EN PROCESO':'FINALIZADO',FINALIZADO:'ENTREGADO'};
const KIND={RECIBIDO:'received','EN PROCESO':'started',FINALIZADO:'finished',ENTREGADO:'delivered',RECHAZADA:'rejected'};
export const warrantyWorkflowStage=warranty=>warranty.workflowStatus || ({ABIERTA:'SOLICITADA','EN PROCESO':'RECIBIDO',RESUELTA:'ENTREGADO',RECHAZADA:'RECHAZADA'})[warranty.status] || 'SOLICITADA';
export const warrantyWorkflowLabel=warranty=>LABELS[warrantyWorkflowStage(warranty)] || warrantyWorkflowStage(warranty);
const closedStage=stage=>['ENTREGADO','RECHAZADA'].includes(stage);

function Photos({photos=[],title,onManage,disabled}) {
  return <section className="warranty-photo-section" aria-label={title}><h3>{title}</h3>{photos.length?<div className="warranty-photo-grid">{photos.map(photo=><figure key={photo.id || photo.url}><a href={photo.url} target="_blank" rel="noopener noreferrer" aria-label={'Abrir foto: '+(photo.caption || title)}><img src={photo.url} alt={photo.caption || title} loading="lazy"/></a><figcaption>{photo.caption || title}</figcaption><div className="warranty-photo-actions"><button type="button" className="btn secondary small" disabled={disabled} onClick={()=>onManage(photo,'replace')} aria-label={`Reemplazar foto de garantía ${photo.id}`}><Icon name="RefreshCw" size={16}/>Reemplazar foto</button><button type="button" className="btn danger small" disabled={disabled} onClick={()=>onManage(photo,'delete')} aria-label={`Eliminar foto de garantía ${photo.id}`}><Icon name="Trash2" size={16}/>Eliminar foto</button></div></figure>)}</div>:<p className="muted small-text">Todavía no hay fotos en esta sección del ciclo de garantía.</p>}</section>;
}

export default function WarrantyWorkspace({warranty,order:initialOrder,onClose,mutate,toast,notifyOrder}) {
  const [current,setCurrent]=useState(warranty),[order,setOrder]=useState(initialOrder || null);
  const [loading,setLoading]=useState(true),[loaded,setLoaded]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(''),[retry,setRetry]=useState(0);
  const [tab,setTab]=useState('tracking'),[notes,setNotes]=useState(''),[files,setFiles]=useState([]),[caption,setCaption]=useState('');
  const [progress,setProgress]=useState(''),[progressFiles,setProgressFiles]=useState([]),[progressCaption,setProgressCaption]=useState('');
  const [resolution,setResolution]=useState(''),[rejecting,setRejecting]=useState(false),[rejectReason,setRejectReason]=useState('');
  const [prepared,setPrepared]=useState(null),[discarding,setDiscarding]=useState(false);
  const [photoEditing,setPhotoEditing]=useState(null);
  const locked=useRef(false),mounted=useRef(true),reviewInput=useRef(null),progressInput=useRef(null),workspaceRef=useRef(null),noticeRef=useRef(null),photoManagerRef=useRef(null);
  const id=warranty.id,base='/admin/warranties/'+id,workspaceId='warranty-'+id;
  useNavigationFocus(workspaceRef,tab,{enabled:loaded,selector:'#'+workspaceId+'-panel-'+tab,skipInitial:true});
  useNavigationFocus(noticeRef,prepared,{enabled:!!prepared,skipInitial:true});
  useNavigationFocus(photoManagerRef,photoEditing,{enabled:!!photoEditing,skipInitial:true});
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    let live=true;setLoading(true);setLoaded(false);setError('');
    api(base).then(async result=>{
      if(!live)return;
      const detail=result.warranty;setCurrent(detail);setNotes(detail.intake?.notes || '');setResolution(detail.resolution || '');
      const response=await api('/admin/orders/'+detail.orderId);
      if(live){setOrder(response.order);setLoaded(true);}
    }).catch(issue=>{if(live)setError(issue.message);}).finally(()=>{if(live)setLoading(false);});
    return()=>{live=false;};
  },[id,retry]);
  const stage=warrantyWorkflowStage(current),closed=closedStage(stage),intake=current.intake || {notes:'',photos:[],status:'PENDIENTE'};
  const published=intake.status==='COMPARTIDA' && !!intake.sharedAt;
  const reviewPhotos=intake.photos || [],isDelivery=!!(order?.deliveryRequested ?? current.deliveryRequested);
  const reviewDirty=notes!==(intake.notes || '') || files.length>0;
  const progressDirty=!!progress.trim() || progressFiles.length>0;
  const resolutionDirty=resolution!==(current.resolution || '');
  const dirty=reviewDirty || progressDirty || resolutionDirty || !!rejectReason.trim() || !!caption.trim() || !!progressCaption.trim();
  const pendingEvidence=!!progressCaption.trim() && !progressFiles.length;
  const next=NEXT[stage],canReview=loaded && !loading && stage==='RECIBIDO' && !published && !busy;
  const canAddReviewPhotos=loaded && !loading && !busy && (published || stage==='RECIBIDO');
  const canStart=published && notes.trim() && reviewPhotos.length>0;
  const canMove=loaded && !loading && !busy && !reviewDirty && !progressDirty && !pendingEvidence && !!next && (stage!=='RECIBIDO' || canStart) && (stage!=='EN PROCESO' || (canStart && !!resolution.trim()));
  const close=()=>{if(busy)return;if(dirty){setDiscarding(true);return;}onClose();};
  const commit=result=>{const updated=result.warranty;if(!updated)throw new Error('No pudimos actualizar el ciclo. Cierra y vuelve a abrir la garantía.');if(mounted.current)setCurrent(updated);return updated;};
  const send=async(path,body,method='POST')=>commit(await mutate(path,body,method));
  const perform=async(label,operation)=>{
    if(locked.current)return;locked.current=true;setBusy(label);setError('');setDiscarding(false);
    try{await operation();}catch(issue){if(mounted.current)setError(issue.message);}
    finally{locked.current=false;if(mounted.current)setBusy('');}
  };
  const selectPhotos=(event,setValue,existing=0,maximum=100)=>{
    const selected=Array.from(event.target.files || []);
    if(selected.length>8 || existing+selected.length>maximum || selected.some(file=>file.size>8*1024*1024 || !['image/jpeg','image/png','image/webp'].includes(file.type))){
      setError('Selecciona hasta 8 fotos JPEG, PNG o WebP de máximo 8 MB cada una'+(maximum===20?', sin superar 20 fotos de revisión.':'.'));event.target.value='';setValue([]);return;
    }
    setError('');setValue(selected);
  };
  const persistReview=async()=>{
    let updated=current;
    if(notes!==(intake.notes || ''))updated=await send(base+'/intake',{notes},'PATCH');
    if(files.length){
      const body=new FormData();files.forEach(file=>body.append('photos',file));body.append('caption',caption);
      updated=await send(base+'/intake/photos',body);
      setFiles([]);setCaption('');if(reviewInput.current)reviewInput.current.value='';
    }
    setNotes(updated.intake?.notes || '');return updated;
  };
  const saveReview=event=>{event.preventDefault();perform('review',async()=>{await persistReview();toast('Borrador de revisión de garantía guardado; todavía es privado');});};
  const addPublishedPhotos=()=>perform('review-photos',async()=>{const updated=await persistReview();setPrepared({warranty:updated,kind:'review'});toast('Fotos añadidas a la revisión publicada de garantía');});
  const publishReview=()=>perform('publish',async()=>{
    await persistReview();const updated=await send(base+'/intake/share',{});setNotes(updated.intake?.notes || '');setCaption('');
    setPrepared({warranty:updated,kind:'review'});toast('Nueva revisión de garantía publicada en el seguimiento');setTab('tracking');
  });
  const move=()=>perform('stage',async()=>{
    const body={workflowStatus:next,expectedWorkflowStatus:stage,...(stage==='EN PROCESO'?{resolution:resolution.trim()}: {})};
    const updated=await send(base,body,'PATCH');setResolution(updated.resolution || '');setPrepared({warranty:updated,kind:KIND[next]});
    toast(next==='RECIBIDO'?(isDelivery?'Recogida de garantía registrada':'Recepción de garantía registrada'):next==='ENTREGADO'?'Entrega de garantía registrada':'Etapa de garantía actualizada');
  });
  const reject=()=>perform('reject',async()=>{
    const updated=await send(base,{workflowStatus:'RECHAZADA',expectedWorkflowStatus:stage,resolution:rejectReason.trim()},'PATCH');
    setRejecting(false);setRejectReason('');setResolution(updated.resolution || '');setPrepared({warranty:updated,kind:'rejected'});toast('Garantía rechazada con motivo registrado');
  });
  const saveProgress=event=>{event.preventDefault();perform('progress',async()=>{
    const publicNote=progress.trim();let updated=current,kind='update';
    if(publicNote){updated=await send(base+'/updates',{note:publicNote});setProgress('');setPrepared({warranty:updated,kind:'update',note:publicNote});}
    if(progressFiles.length){
      const body=new FormData();progressFiles.forEach(file=>body.append('photos',file));body.append('caption',progressCaption.trim());body.append('visible','true');
      updated=await send(base+'/evidence',body);kind='evidence';setProgressFiles([]);setProgressCaption('');if(progressInput.current)progressInput.current.value='';
    }
    setPrepared({warranty:updated,kind,note:publicNote});toast('Avance de garantía publicado para el cliente');
  });};
  const showWhatsApp=()=>{if(!order || !prepared || dirty || busy)return;onClose();notifyOrder(order,warrantyMessage(prepared.warranty,prepared.kind,prepared.note));};
  const managePhoto=(photo,action)=>{if(busy || dirty)return;setPhotoEditing({photo,action});setError('');};
  const photoUpdated=result=>{const updated=commit(result);setNotes(updated.intake?.notes || '');setPrepared(null);};
  const nextLabel=stage==='SOLICITADA'?(isDelivery?'Registrar recogida de garantía':'Registrar recepción de garantía'):stage==='RECIBIDO'?'Iniciar trabajo de garantía':stage==='EN PROCESO'?'Finalizar trabajo de garantía':'Registrar entrega de garantía';
  const statusToneValue=stage==='SOLICITADA'?'warning':stage==='RECHAZADA'?'danger':['FINALIZADO','ENTREGADO'].includes(stage)?'success':stage==='EN PROCESO'?'info':'neutral';
  return <Modal title={'Atención de garantía · '+(current.reference || 'GAR-'+id)} onClose={close} wide>
    <div className="warranty-workspace" ref={workspaceRef} aria-busy={loading || !!busy}>
      {loading?<div className="warranty-loading"><Spinner/><span>Abriendo el ciclo de garantía…</span></div>:loaded&&<>
        <div className="warranty-work-summary"><div><span className="admin-eyebrow">NUEVO CICLO DE ATENCIÓN</span><h3>{current.itemName || current.itemCode}</h3><p>{current.orderNumber || order?.number} · {current.itemCode}</p><p className="muted small-text">{current.customerName || [order?.customer?.firstName,order?.customer?.lastName].filter(Boolean).join(' ')} · Registrada el {dateTime(current.createdAt)}</p></div><Badge tone={statusToneValue}>{LABELS[stage] || stage}</Badge></div>
        <div className="warranty-claim"><strong>Falla reportada</strong><p>{current.description}</p></div>
        <p className="muted small-text">Este ciclo vuelve a revisar y atender este equipo. La entrega, los pagos y las evidencias del trabajo original se conservan. No se vuelve a cobrar el abono de revisión por abrir esta garantía.</p>
        {prepared&&<section className="warranty-message-ready" ref={noticeRef} tabIndex={-1} aria-label="Aviso de garantía preparado"><div><Icon name="MessageCircle" size={20}/><strong>Aviso listo para el cliente</strong></div><pre>{warrantyMessage(prepared.warranty,prepared.kind,prepared.note)}</pre><button type="button" className="btn secondary small" disabled={!!busy || dirty || !order?.customer?.phone} onClick={showWhatsApp}>Revisar aviso por WhatsApp<Icon name="ArrowUpRight" size={17}/></button>{dirty&&<p className="small-text">Guarda o descarta los cambios pendientes antes de abrir el aviso.</p>}</section>}
        <WorkspaceTabs id={workspaceId} label="Secciones de la garantía" value={tab} onChange={setTab} tabs={[{id:'tracking',label:'Seguimiento',icon:'Wrench'},{id:'intake',label:'Revisión inicial',icon:'Camera'},{id:'updates',label:'Avances y fotos',icon:'Images'},{id:'history',label:'Historial',icon:'History'}]}/>
        <WorkspacePanel id={workspaceId} name="tracking" active={tab==='tracking'}>
          <div className="warranty-tracking-panel">
            <ol className="warranty-work-stepper" aria-label="Etapas de la garantía">{STAGES.map((value,index)=><li key={value} className={stage!=='RECHAZADA'&&index<=STAGES.indexOf(stage)?'complete':''}><span>{index+1}</span><strong>{value==='SOLICITADA'?'Solicitada':value==='RECIBIDO'?'Recepción':value==='EN PROCESO'?'Trabajo':value==='FINALIZADO'?'Finalizada':'Entregada'}</strong></li>)}</ol>
            {stage==='SOLICITADA'&&<div className="alert"><Icon name={isDelivery?'Truck':'PackageCheck'} size={20}/><div><strong>Coordina una nueva recepción con el cliente.</strong><p>{isDelivery?'Registra la recogida cuando recibas el equipo en el domicilio.':'Registra la recepción cuando recibas nuevamente el equipo.'} Este ciclo no reutiliza la cita ni el bloque anterior de agenda.</p></div></div>}
            {stage==='RECIBIDO'&&<div className={'alert '+(canStart?'success':'warning')}><Icon name="ShieldCheck" size={20}/><div><strong>{canStart?'Nueva revisión publicada. Ya puedes iniciar.':published?'Añade una foto a la revisión inicial para continuar.':'Falta la revisión inicial de este ciclo.'}</strong><p>La revisión anterior del trabajo no sustituye esta recepción. Debes registrar notas y al menos una foto nueva, y compartirlas con el cliente.</p>{!canStart&&<button type="button" className="btn secondary small" onClick={()=>setTab('intake')}>Revisar este equipo</button>}</div></div>}
            {stage==='EN PROCESO'&&<Field label="Resultado del trabajo de garantía" hint="Obligatorio para finalizar. Resume las pruebas realizadas, la corrección y el resultado; el cliente podrá consultarlo."><textarea aria-label="Resultado del trabajo de garantía" rows={4} maxLength={3000} value={resolution} disabled={!!busy} onChange={event=>setResolution(event.target.value)}/></Field>}
            {stage==='EN PROCESO'&&!canStart&&<div className="alert warning"><Icon name="Camera" size={20}/><div><p>La revisión inicial necesita notas y al menos una foto publicada para finalizar el trabajo. Puedes añadir una foto correcta sin cambiar el estado actual.</p><button type="button" className="btn secondary small" disabled={!!busy} onClick={()=>setTab('intake')}>Ver fotos de revisión</button></div></div>}
            {current.resolution&&stage!=='EN PROCESO'&&<div className="issue-box"><small>{stage==='RECHAZADA'?'MOTIVO DEL RECHAZO':'RESULTADO DE LA GARANTÍA'}</small><p>{current.resolution}</p></div>}
            {stage==='FINALIZADO'&&<div className="alert success"><Icon name="PackageCheck" size={20}/>El trabajo de garantía está finalizado. Registra la entrega cuando el cliente reciba el equipo.</div>}
            {stage==='ENTREGADO'&&<div className="alert success"><Icon name="CircleCheck" size={20}/>Ciclo de garantía cerrado con la entrega del equipo. Sus revisiones, evidencias y avances permanecen en el seguimiento.</div>}
            {!closed&&<div className="warranty-next-actions"><button type="button" className="btn primary" disabled={!canMove} onClick={move}><Icon name={stage==='SOLICITADA'?(isDelivery?'Truck':'PackageCheck'):stage==='RECIBIDO'?'Wrench':stage==='EN PROCESO'?'CircleCheck':'PackageCheck'} size={18}/>{busy==='stage'?'Guardando…':nextLabel}</button><button type="button" className="btn ghost danger-text" disabled={!!busy || reviewDirty || progressDirty} onClick={()=>setRejecting(value=>!value)}>Rechazar garantía</button></div>}
            {(!closed&&(reviewDirty || progressDirty || pendingEvidence))&&<p className="muted small-text">Guarda el borrador de revisión y los avances pendientes antes de cambiar la etapa.</p>}
            <button type="button" className="btn secondary small" disabled={!!busy || dirty} onClick={()=>setPrepared({warranty:current,kind:stage==='RECIBIDO'&&published?'review':KIND[stage] || 'update',note:stage==='SOLICITADA'?'La solicitud de garantía quedó registrada. Coordina con la tienda la nueva recepción del equipo.':''})}><Icon name="MessageCircle" size={17}/>Preparar aviso del estado actual</button>
            {rejecting&&<section className="warranty-reject-panel"><h3>Explicar el rechazo</h3><Field label="Motivo para rechazar la garantía"><textarea aria-label="Motivo para rechazar la garantía" rows={3} maxLength={3000} value={rejectReason} disabled={!!busy} onChange={event=>setRejectReason(event.target.value)}/></Field><div className="heading-actions"><button type="button" className="btn secondary" disabled={!!busy} onClick={()=>{setRejecting(false);setRejectReason('');}}>Conservar garantía</button><button type="button" className="btn danger" disabled={!!busy || !rejectReason.trim()} onClick={reject}>Registrar rechazo y preparar aviso</button></div></section>}
          </div>
        </WorkspacePanel>
        <WorkspacePanel id={workspaceId} name="intake" active={tab==='intake'}>
          <form className="stack warranty-review-panel" onSubmit={saveReview}>
            <div className="section-title"><h3>Revisión de este ciclo de garantía</h3><Badge tone={published?'success':'warning'}>{published?'Compartida con el cliente':'Pendiente de compartir'}</Badge></div>
            {stage==='SOLICITADA'&&<p className="alert">Registra primero la recepción o recogida del equipo desde Seguimiento.</p>}
            <Field label="Notas de revisión de garantía" hint="Describe el estado del equipo, las pruebas de recepción y la falla encontrada. Este borrador es privado hasta publicarlo."><textarea aria-label="Notas de revisión de garantía" rows={5} maxLength={3000} value={notes} readOnly={!canReview} onChange={event=>setNotes(event.target.value)}/></Field>
            <Photos photos={reviewPhotos} title="Fotos nuevas de la revisión" onManage={managePhoto} disabled={!!busy || dirty}/>
            {published&&<p className="muted small-text">Publicada el {dateTime(intake.sharedAt)}. Puedes corregir o añadir fotos; las notas y la fecha de publicación original se conservan. Las correcciones quedan registradas en el historial.</p>}
            {published&&!reviewPhotos.length&&<p className="alert warning">Esta revisión publicada ya no tiene fotos. Añade una nueva foto para completar sus evidencias.</p>}
            {canAddReviewPhotos&&<><Field label="Fotos de revisión de garantía" hint="Hasta 8 archivos por carga y 20 fotos de revisión. JPEG, PNG o WebP de máximo 8 MB cada una."><input ref={reviewInput} aria-label="Fotos de revisión de garantía" type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={event=>selectPhotos(event,setFiles,reviewPhotos.length,20)}/></Field>{files.length>0&&<p className="inline-success">{files.length} foto(s) listas para guardar.</p>}<Field label="Descripción de fotos de revisión de garantía (opcional)"><textarea aria-label="Descripción de fotos de revisión de garantía" rows={2} maxLength={2000} value={caption} onChange={event=>setCaption(event.target.value)}/></Field></>}
            <div className="warranty-next-actions">{canReview&&<><button type="submit" className="btn secondary" disabled={!!busy || !reviewDirty}><Icon name="Save" size={18}/>Guardar borrador de revisión</button><button type="button" className="btn primary" disabled={!!busy || !notes.trim() || (!reviewPhotos.length && !files.length)} onClick={publishReview}><Icon name="MessageCircle" size={18}/>Publicar revisión y preparar aviso</button></>}{published&&canAddReviewPhotos&&<button type="button" className="btn secondary" disabled={!!busy || !files.length} onClick={addPublishedPhotos}><Icon name="Upload" size={18}/>Añadir fotos a la revisión publicada</button>}{published&&<button type="button" className="btn secondary" disabled={!!busy || dirty} onClick={()=>setPrepared({warranty:current,kind:'review'})}><Icon name="MessageCircle" size={18}/>Preparar aviso de revisión</button>}</div>
          </form>
        </WorkspacePanel>
        <WorkspacePanel id={workspaceId} name="updates" active={tab==='updates'}>
          <div className="stack"><Photos photos={current.evidence || []} title="Evidencias y avances de la garantía" onManage={managePhoto} disabled={!!busy || dirty}/>{!closed&&<form className="stack warranty-progress-form" onSubmit={saveProgress}><h3>Publicar un avance para el cliente</h3><Field label="Avance de garantía para el cliente"><textarea aria-label="Avance de garantía para el cliente" rows={4} maxLength={3000} value={progress} disabled={!!busy} onChange={event=>setProgress(event.target.value)}/></Field>{stage!=='SOLICITADA'&&<><Field label="Fotos de avance de garantía" hint="Hasta 8 fotos por carga. JPEG, PNG o WebP, máximo 8 MB por foto."><input ref={progressInput} aria-label="Fotos de avance de garantía" type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={!!busy} onChange={event=>selectPhotos(event,setProgressFiles)}/></Field><Field label="Descripción de fotos de avance de garantía (opcional)"><textarea aria-label="Descripción de fotos de avance de garantía" rows={2} maxLength={2000} value={progressCaption} disabled={!!busy} onChange={event=>setProgressCaption(event.target.value)}/></Field></>}<p className="muted small-text">Este avance y sus fotos serán visibles para el cliente en el seguimiento de la orden. Se prepara un aviso breve por WhatsApp; las fotos se consultan en la web.</p><button type="submit" className="btn primary" disabled={!!busy || !progressDirty || pendingEvidence}><Icon name="MessageCircle" size={18}/>{busy==='progress'?'Publicando…':'Publicar avance y preparar aviso'}</button></form>}</div>
        </WorkspacePanel>
        <WorkspacePanel id={workspaceId} name="history" active={tab==='history'}>
          <section className="warranty-cycle-history"><h3>Historial de este ciclo</h3><p className="muted small-text">Cada recepción, revisión compartida, avance y cambio de etapa conserva su fecha. El historial del trabajo anterior permanece en la orden original.</p>{current.history?.length?<ol>{current.history.map((entry,index)=><li key={index}><Badge tone={statusTone(entry.stage)}>{LABELS[entry.stage] || entry.stage}</Badge><time>{dateTime(entry.at)}</time><p>{entry.note}</p></li>)}</ol>:<p className="muted">Todavía no hay eventos adicionales en este ciclo.</p>}</section>
        </WorkspacePanel>
      </>}
      {photoEditing&&<div ref={photoManagerRef} tabIndex={-1}><EvidencePhotoManager key={photoEditing.photo.id+'-'+photoEditing.action} inline photo={photoEditing.photo} initialAction={photoEditing.action} basePath="/admin/warranty-evidence" kindLabel={photoEditing.photo.purpose==='INITIAL_REVIEW'?'Foto de revisión de garantía':'Evidencia del trabajo de garantía'} publicPhoto={!!photoEditing.photo.visible || (photoEditing.photo.purpose==='INITIAL_REVIEW'&&published)} mutate={mutate} toast={toast} onUpdated={photoUpdated} onBusyChange={value=>setBusy(value?'photo':'')} onClose={()=>setPhotoEditing(null)}/></div>}
      {error&&<div className="alert error" role="alert"><p>{error}</p>{!loaded&&!loading&&<button type="button" className="btn secondary small" onClick={()=>setRetry(value=>value+1)}>Volver a cargar garantía</button>}</div>}
      {discarding&&<div className="alert warning warranty-discard" role="alert"><div><strong>Tienes cambios sin guardar.</strong><p>Puedes continuar editando o cerrar descartando únicamente este borrador.</p><div className="heading-actions"><button type="button" className="btn secondary" onClick={()=>setDiscarding(false)}>Seguir editando</button><button type="button" className="btn ghost danger-text" onClick={onClose}>Descartar borrador y cerrar</button></div></div></div>}
      <div className="warranty-workspace-footer"><button type="button" className="btn secondary" disabled={!!busy} onClick={close}>Cerrar atención de garantía</button></div>
    </div>
  </Modal>;
}
