import React, {useEffect,useRef,useState} from 'react';
import {Field,Icon,Modal} from '../components/UI';
import {useNavigationFocus} from '../lib/useNavigationFocus';
import './evidence-photo-manager.css';

const imageTypes=['image/jpeg','image/png','image/webp'];

export default function EvidencePhotoManager({photo,basePath='/admin/evidence',initialAction='replace',inline=false,publicPhoto=!!photo?.visible,kindLabel='Foto del trabajo',mutate,toast,onUpdated,onClose,onBusyChange}) {
  const [action,setAction]=useState(initialAction),[file,setFile]=useState(null),[preview,setPreview]=useState('');
  const [caption,setCaption]=useState(photo.caption || ''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const locked=useRef(false),panel=useRef(null),busyCallback=useRef(onBusyChange);
  busyCallback.current=onBusyChange;
  useNavigationFocus(panel,photo.id+'-'+action,{enabled:inline});
  useEffect(()=>{busyCallback.current?.(busy);},[busy]);
  useEffect(()=>()=>{busyCallback.current?.(false);},[]);
  useEffect(()=>{
    if(!file){setPreview('');return;}
    const url=URL.createObjectURL(file);setPreview(url);return()=>URL.revokeObjectURL(url);
  },[file]);
  const close=()=>{if(!locked.current)onClose?.();};
  const choose=event=>{
    const chosen=event.target.files?.[0];setError('');
    if(chosen && (!imageTypes.includes(chosen.type) || chosen.size>8*1024*1024)){
      event.target.value='';setFile(null);setError('Selecciona una sola foto JPEG, PNG o WebP de máximo 8 MB.');return;
    }
    setFile(chosen || null);
  };
  const submit=async()=>{
    if(locked.current || (action==='replace'&&!file))return;
    locked.current=true;setBusy(true);setError('');
    try{
      let result;
      if(action==='replace'){
        const body=new FormData();body.append('photo',file);if(reason.trim())body.append('reason',reason.trim());
        if(caption!==(photo.caption || ''))body.append('caption',caption);
        result=await mutate(`${basePath}/${photo.id}/replace`,body);
      }else result=await mutate(`${basePath}/${photo.id}`,reason.trim()?{reason:reason.trim()}:{},'DELETE');
      onUpdated?.(result);toast?.(action==='replace'?'Foto reemplazada':'Foto eliminada');onClose?.();
    }catch(issue){setError(issue.message);}
    finally{locked.current=false;setBusy(false);}
  };
  const content=<section className="evidence-photo-manager" ref={panel} tabIndex={-1} aria-label={action==='replace'?'Reemplazar foto seleccionada':'Eliminar foto seleccionada'} aria-busy={busy}>
    {inline&&<h3>{action==='replace'?'Reemplazar foto':'Eliminar foto'}</h3>}
    <p className="muted small-text">{kindLabel} · {publicPhoto?'Publicada en el seguimiento del cliente':'Privada para la tienda'}</p>
    <div className="evidence-photo-action-picker" aria-label="Acción de la foto"><button type="button" className={'btn small '+(action==='replace'?'primary':'secondary')} disabled={busy} onClick={()=>{setAction('replace');setError('');}}><Icon name="RefreshCw" size={17}/>Reemplazar foto</button><button type="button" className={'btn small '+(action==='delete'?'danger':'secondary')} disabled={busy} onClick={()=>{setAction('delete');setError('');}}><Icon name="Trash2" size={17}/>Eliminar foto</button></div>
    <div className="evidence-photo-comparison"><figure><img src={photo.url || `/api${basePath}/${photo.id}`} alt={photo.caption || kindLabel}/><figcaption>Foto actual{photo.caption?': '+photo.caption:''}</figcaption></figure>{action==='replace'&&preview&&<figure><img src={preview} alt="Vista previa de la foto de reemplazo"/><figcaption>Foto nueva · {file?.name}</figcaption></figure>}</div>
    {error&&<div className="alert error" role="alert">{error}</div>}
    {action==='replace'?<><Field label="Nueva foto" hint="Una imagen JPEG, PNG o WebP de máximo 8 MB. La foto actual se conserva hasta guardar el reemplazo."><input aria-label="Nueva foto de reemplazo" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={choose}/></Field><Field label="Descripción de la foto" hint="Puedes conservar la descripción actual o corregirla con el reemplazo."><textarea aria-label="Descripción de la foto de reemplazo" rows={2} maxLength={2000} value={caption} disabled={busy} onChange={event=>setCaption(event.target.value)}/></Field></>:<div className="alert warning"><Icon name="TriangleAlert" size={20}/><p>La foto se eliminará de esta orden y dejará de estar disponible en el seguimiento. Confirma que seleccionaste la imagen correcta.</p></div>}
    <Field label="Motivo del cambio (opcional)" hint={publicPhoto?'El motivo quedará en el historial y podrá verlo el cliente.':'La corrección queda registrada sin publicar el motivo ni la descripción de la foto privada.'}><textarea aria-label="Motivo del cambio de foto" rows={2} maxLength={1000} value={reason} disabled={busy} onChange={event=>setReason(event.target.value)}/></Field>
    <div className="evidence-photo-manager-actions"><button type="button" className="btn secondary" disabled={busy} onClick={close}>Cancelar cambio de foto</button><button type="button" className={'btn '+(action==='delete'?'danger':'primary')} disabled={busy || (action==='replace'&&!file)} onClick={submit}><Icon name={action==='delete'?'Trash2':'Save'} size={18}/>{busy?'Guardando…':action==='delete'?'Confirmar eliminación':'Guardar reemplazo'}</button></div>
  </section>;
  return inline?content:<Modal title={action==='replace'?'Reemplazar foto':'Eliminar foto'} onClose={close} wide>{content}</Modal>;
}
