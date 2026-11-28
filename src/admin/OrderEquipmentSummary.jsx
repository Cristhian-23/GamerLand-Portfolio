import React from 'react';

export default function OrderEquipmentSummary({items = []}) {
  if (!items.length) return <span className="order-equipment-empty">Sin equipos registrados</span>;
  return <span className="order-equipment-summary" role="list" aria-label="Equipos de la orden">
    {items.map((item,index) => <span className="order-equipment-summary-item" role="listitem" key={item.id || item.code || index}>
      <strong>{[item.device,item.brand,item.model].filter(Boolean).join(' ') || 'Equipo'}</strong>
      {item.code && <small className="order-equipment-code">{item.code}</small>}
      {item.serviceName && <small>{item.serviceName}</small>}
    </span>)}
  </span>;
}
