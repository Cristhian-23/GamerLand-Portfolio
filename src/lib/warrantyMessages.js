const short = (value,max=260) => {
  const text=String(value || '').trim().replace(/\s+/g,' ');
  return text.length>max?text.slice(0,max-1).trimEnd()+'…':text;
};

export function warrantyMessage(warranty,kind,note='') {
  const reference=short(warranty.reference || warranty.itemCode || 'Garantía',100);
  const equipment=short(warranty.itemName || warranty.itemCode || 'tu equipo',100);
  const detail=short(note || warranty.resolution);
  const messages={
    received:[`Recibimos nuevamente ${equipment}.`,'Haremos una nueva revisión antes de trabajar.'],
    review:warranty.intake?.status==='COMPARTIDA'
      ? ['Publicamos la nueva revisión de tu equipo.',short(warranty.intake.notes),'Las fotos y notas completas están en tu seguimiento.']
      : ['La nueva revisión de tu equipo sigue pendiente de publicación.'],
    started:['Iniciamos el trabajo en garantía de tu equipo.'],
    finished:['El trabajo en garantía está finalizado.',detail?'Resultado: '+detail:'',warranty.deliveryRequested?'¿Qué día y a qué hora podemos llevarte el equipo a domicilio?':'Coordinemos la entrega de tu equipo.'],
    delivered:['Registramos la entrega de tu equipo tras la atención en garantía.','El historial y las evidencias se conservan en tu seguimiento.'],
    rejected:['La tienda revisó tu solicitud de garantía.',detail?'Motivo: '+detail:'Consulta con la tienda el resultado de la revisión.'],
    update:[short(note,350)],
    evidence:['Publicamos nuevas fotos del trabajo en garantía.',short(note),'Puedes verlas en tu seguimiento.'],
  };
  return [`*Atención en garantía · ${reference}*`,...(messages[kind] || [detail]).filter(Boolean)].join('\n');
}
