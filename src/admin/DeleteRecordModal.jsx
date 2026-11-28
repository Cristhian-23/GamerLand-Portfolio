import React, {useState} from 'react';
import {Icon, Modal} from '../components/UI';

export default function DeleteRecordModal({title='Eliminar registro',name,description,onDelete,onClose,hint,restoreStockLabel}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[restoreStock,setRestoreStock]=useState(false);
  const remove=async()=>{
    setBusy(true);setError('');
    try {await onDelete({restoreStock:!!restoreStockLabel && restoreStock});onClose();}
    catch(error){setError(error.message);}
    finally {setBusy(false);}
  };
  return <Modal title={title} onClose={()=>{if(!busy)onClose();}}>
    <div className="delete-record-summary"><Icon name="Trash2" size={25}/><strong>{name}</strong></div>
    <p className="muted">{description}</p>
    <p className="muted small-text">{hint || 'Esta acción elimina el registro. Si tiene historial o está en uso, el sistema impedirá borrarlo y mostrará el motivo.'}</p>
    {restoreStockLabel && <div className="stack"><label className="check-line"><input type="checkbox" checked={restoreStock} disabled={busy} onChange={event=>setRestoreStock(event.target.checked)}/>{restoreStockLabel}</label><p className="muted small-text">Marca esta opción solo si recuperaste físicamente estos artículos. El inventario no se devuelve automáticamente al eliminar un trabajo o una venta entregados.</p></div>}
    {error && <div className="alert error" role="alert">{error}</div>}
    <div className="form-actions"><button type="button" className="btn secondary" disabled={busy} onClick={onClose}>Conservar registro</button><button type="button" className="btn danger" disabled={busy} onClick={remove}><Icon name="Trash2" size={18}/>{busy?'Eliminando…':'Eliminar definitivamente'}</button></div>
  </Modal>;
}
