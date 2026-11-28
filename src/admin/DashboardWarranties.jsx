import React, {useId} from 'react';
import {Badge,Icon} from '../components/UI';
import {dateOnly} from '../lib/api';
import {getActiveWarrantyReminders} from '../lib/warrantyReminders';
import './dashboard-warranties.css';

export default function DashboardWarranties({warranties=[],shopWarranties=[],onOpen,onViewAll}) {
  const titleId=useId(),rows=getActiveWarrantyReminders(warranties,shopWarranties),visible=rows.slice(0,5);
  if(!rows.length)return <section className="dashboard-warranties-empty" aria-label="Garantías activas"><Icon name="ShieldCheck" size={19}/><span>Sin garantías activas</span><button type="button" className="text-link" onClick={onViewAll}>Ver todas las garantías</button></section>;
  return <section className="card dashboard-warranties" aria-labelledby={titleId}>
    <header className="dashboard-warranty-heading"><div><span className="dashboard-warranty-icon"><Icon name="ShieldCheck" size={23}/></span><div><h2 id={titleId}>Garantías activas <Badge tone="warning">{rows.length}</Badge></h2><p>Atenciones pendientes de recibir, revisar, trabajar o entregar.</p></div></div><button type="button" className="text-link" onClick={onViewAll}>Ver todas las garantías<Icon name="ChevronRight" size={16}/></button></header>
    <ul className="dashboard-warranty-list">{visible.map(({key,type,warranty,reference,stageLabel,tone})=><li key={key}>
      <div className="dashboard-warranty-info"><div className="dashboard-warranty-reference"><strong>{reference}</strong><Badge tone={tone}>{stageLabel}</Badge></div><h3>{warranty.itemName || warranty.itemCode || (type==='shopWarranty'?'Producto vendido':'Equipo en garantía')}</h3><p>{warranty.orderNumber || (type==='shopWarranty'?'Pedido ':'Orden ')+warranty.orderId}{warranty.itemCode?' · '+warranty.itemCode:''}</p><p className="muted">{warranty.customerName || 'Cliente registrado'} · Solicitada el {dateOnly(warranty.createdAt)}</p></div>
      <button type="button" className="btn secondary small" aria-label={`Gestionar garantía ${type==='shopWarranty'?'de producto '+warranty.id:reference} de ${warranty.orderNumber || warranty.orderId}`} onClick={()=>onOpen(warranty,type)}>Gestionar garantía<Icon name="ChevronRight" size={16}/></button>
    </li>)}</ul>
    {rows.length>visible.length&&<p className="dashboard-warranty-more">Mostrando {visible.length} de {rows.length}. En Garantías puedes consultar todas las atenciones activas.</p>}
  </section>;
}
