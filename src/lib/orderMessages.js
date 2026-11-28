import { dateTime, dateOnly, money, trackingUrl, reviewInvitation } from './api.js';
import {shopQuotePending} from './shopQuotes.js';
import {getActiveWarranties} from './workQueue.js';

const short = (value, max = 240) => {
  const text = String(value || '').trim().replace(/\s+/g, ' ');
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};
const section = (title, lines) => `*${title}*\n${lines.filter(Boolean).join('\n')}`;
const join = (...blocks) => blocks.filter(Boolean).join('\n\n');
const knownPrice = order => order.priceConfirmed || ['FINALIZADO', 'ENTREGADO'].includes(order.status);
const itemName = item => [item.device, item.brand, item.model].filter(Boolean).join(' · ');
const pickupAddress = order => [order.deliveryAddress, order.deliveryNeighborhood ? `barrio ${order.deliveryNeighborhood}` : ''].filter(Boolean).join(', ');
const returnDeliveryPrompt = count => `¿Qué día y a qué hora podemos llevarte ${count===1?'el equipo':'los equipos'} a domicilio?`;
const few = (items, describe, max = 3) => [
  ...items.slice(0, max).map(item => `• ${describe(item)}`),
  ...(items.length > max ? [`• ${items.length - max} más: consulta el seguimiento.`] : []),
];
const credit = order => Math.max(0, Number(order.credit || 0), Number(order.paid || 0) - Number(order.total || 0));
const reviewPayable = order => Number(order.diagnosticPaymentTotal ?? (Number(order.diagnosticFee || 20000) * (order.paymentChannel === 'LINK' ? 1 + Number(order.paymentSurchargePercent ?? 5) / 100 : 1)));
const priceLines = order => knownPrice(order) ? [
  `Total ${['FINALIZADO', 'ENTREGADO'].includes(order.status) ? 'final' : 'confirmado actualmente'}: ${money(order.total)}`,
  `Abonos: ${money(order.paid || 0)}`,
  credit(order) ? `Saldo a tu favor: ${money(credit(order))}. Coordina la diferencia con la tienda.` : `Saldo por pagar: ${money(Math.max(0, Number(order.balance ?? order.total) || 0))}`,
] : ['Valor total pendiente: lo confirmaremos al finalizar.', Number(order.paid) > 0 ? `Abonos conservados: ${money(order.paid)}` : ''];

// gamerland.example/contact-demo prepares a draft; it cannot tell whether the customer was sent a message.
// Only the first response (or an explicit resend) should opt into the private link.
export function orderMessage(order, settings, body, { includeTracking = false } = {}) {
  const type = order.orderType === 'shop' ? 'Pedido' : 'Orden';
  return join(`*${settings.businessName || 'GAMERLAND PC'} · ${type} ${order.number}*${includeTracking && order.customer?.firstName ? `\nHola, ${short(order.customer.firstName, 80)}.` : ''}`, body,
    includeTracking && order.trackingToken ? section('Guarda tu seguimiento y fotos', [trackingUrl(order, settings)]) : '');
}

export function paymentInstructions(order, settings) {
  const amount = reviewPayable(order);
  const remaining = Math.max(0, Math.round(amount) - Number(order.paid || 0));
  if (!remaining) return 'Revisión ya abonada. No debes pagarla de nuevo.';
  const method = order.paymentChannel === 'CASH' ? 'Págala en efectivo al entregar el equipo.' : order.paymentChannel === 'LINK'
    ? `Link de pago (+${order.paymentSurchargePercent ?? 5}%): ${settings.paymentLink || 'Disponible en el seguimiento.'}`
    : `Llave Bre-B: ${settings.paymentKey}. También puedes usar el QR del seguimiento.`;
  return section('Revisión inicial obligatoria', [
    `${Number(order.paid) > 0 ? 'Pendiente de abonar: ' : ''}${money(remaining)}${order.paymentChannel === 'LINK' ? ' (recargo incluido)' : ''}, abonables al trabajo.`,
    Number(order.paid) > 0 ? 'Tus abonos se conservan; sólo falta este importe.' : '', method,
    order.paymentChannel !== 'CASH' ? 'Envía el pantallazo por WhatsApp para validar.' : '',
    order.paymentChannel === 'KEY' ? 'Si no abonas por llave/QR, págala en efectivo al entregar tus equipos a la tienda.' : '',
    'Obligatoria antes de trabajar, salvo autorización expresa de la tienda.',
  ]);
}

export function paymentKeyNotice(settings) {
  const key = String(settings?.paymentKey || '').trim();
  return key ? section('Llave Bre-B · Nequi Negocios', [key, 'Envíanos el pantallazo para validar tu pago.']) : '';
}

export function approvalNotice(order, settings, note = '', { initial = true } = {}) {
  const appointment = section(order.deliveryRequested ? 'Recogida confirmada por la tienda' : 'Cita aprobada', [
    `Fecha y hora: ${dateTime(order.appointmentStart)}`,
    short(order.deliveryRequested ? `Recogida a domicilio: ${pickupAddress(order)}` : `Punto de encuentro con cita (sin local): ${settings.meetingPoint}`, 200),
    `Bloque hasta: ${dateTime(order.appointmentEnd)}. El plazo de reparación puede variar.`,
    order.deliveryRequested ? 'Ten listos tus equipos y mantente pendiente del teléfono. Si necesitas reagendar, usa tu seguimiento.' : 'Confirma tu asistencia o solicita reagendar desde el seguimiento.',
    !order.deliveryRequested ? 'Llega con anticipación. Esperamos 10 minutos; si no asistes, la tienda puede cancelar la cita.' : '',
  ]);
  if (!initial) {
    const remaining = Math.max(0, Math.round(reviewPayable(order)) - Number(order.paid || 0));
    return join(appointment, knownPrice(order) ? section('Cuenta actual', priceLines(order)) : 'Valor total pendiente de confirmar.',
      remaining ? `Revisión pendiente: ${money(remaining)}${order.paymentChannel === 'LINK' ? ` (+${order.paymentSurchargePercent ?? 5}% incluido)` : ''}, abonables al trabajo. Obligatoria antes de iniciar, salvo autorización expresa de la tienda.` : 'Tu revisión abonada se conserva; no debes pagarla de nuevo.',
      note ? section('Nota de la tienda', [short(note, 160)]) : '');
  }
  return join(appointment, section('Equipos y plazo estimado', few(order.items || [], item => `${short(itemName(item), 45)} · ${short(item.serviceName, 45)}${Number(item.estimatedDays) > 0 ? ` · aprox. ${item.estimatedDays} día(s)` : ' · según revisión'}`, 2)),
  section('Valor del trabajo', priceLines(order)), paymentInstructions(order, settings),
  'Revisaremos cada equipo y publicaremos notas y fotos antes de trabajar. Coordina su entrega en máximo 30 días después de finalizar.',
  note ? section('Nota de la tienda', [short(note, 160)]) : '');
}

export function startNotice(order) {
  return join(section('Trabajo en proceso', ['Comenzamos a trabajar en tus equipos.']),
    order.startWithoutDeposit ? section('Inicio autorizado sin abono inicial', [short(order.startWithoutDepositReason), 'Esta autorización no registra un pago.']) : '',
    order.startWithoutDeposit ? section('Cuenta de tu trabajo', priceLines(order)) : '');
}

export function finishNotice(order) {
  return join(section('Trabajo finalizado', [order.deliveryRequested ? (order.items?.length===1?'Tu equipo está listo.':'Tus equipos están listos.') : 'Tus equipos están listos. Coordinemos la entrega.']),
    section('Cuenta final', priceLines(order)), section(order.deliveryRequested?'Entrega a domicilio':'Recogida', [
      order.deliveryRequested ? returnDeliveryPrompt(order.items?.length) : '',
      order.pickupDeadline ? `Fecha límite: ${dateOnly(order.pickupDeadline)}` : 'Máximo 30 días desde la finalización.',
    ]));
}

export function intakeNotice(item) {
  return join(section('Revisión inicial de tu equipo', [`${item.code} · ${short(itemName(item), 70)}`, short(item.intake?.notes, 200)]),
    'Fotos y anotaciones completas en el seguimiento que te compartimos.');
}

export function receiptNotice() {
  return section('Equipo recibido', ['Lo revisaremos antes de trabajar y compartiremos el estado inicial con notas y fotos.']);
}

export function deliveredNotice(order, settings) {
  return join(section('Entrega registrada', ['Gracias por confiar en nosotros. Tu comprobante y la garantía están en el seguimiento.']),
    credit(order) ? section('Saldo a tu favor', [`${money(credit(order))}. Coordina la diferencia con la tienda.`]) : '',
    reviewInvitation(order, settings));
}

export function priceChangeNotice(before, after, reason = '') {
  return join(section('Actualización del valor', [
    knownPrice(before) ? `Total anterior: ${money(before.total)}` : '', ...priceLines(after),
    reason ? `Motivo: ${short(reason, 280)}` : '',
    !['FINALIZADO', 'ENTREGADO'].includes(after.status) ? 'El valor final se confirma al terminar. Te avisaremos de cualquier ajuste.' : '',
  ]));
}

export function itemsAddedNotice(before, after, reason = '') {
  const ids = new Set((before.items || []).map(item => item.code));
  const added = (after.items || []).filter(item => !ids.has(item.code));
  return join(section(added.length > 1 ? 'Equipos añadidos a tu orden' : 'Equipo añadido a tu orden', few(added, item => `${item.code} · ${short(itemName(item), 80)} · ${short(item.serviceName, 80)}`)),
    section('Qué cambia', [reason ? `Motivo: ${short(reason, 160)}` : '', 'Conservamos el mismo número de orden y horario de cita.', 'Publicaremos su revisión inicial antes de trabajarlo.']),
    section('Cuenta actualizada', priceLines(after)));
}

export function extensionNotice(order, minutes, reason) {
  return section('Necesitamos más tiempo', [`Añadimos ${minutes} minutos al bloque de atención.`, `Motivo: ${short(reason, 180)}`, `Nuevo fin del bloque: ${dateTime(order.appointmentEnd)}`, 'La entrega sigue siendo estimada.']);
}

export function proposalNotice(order, note = '') {
  return join(section(order.deliveryRequested ? 'Te proponemos otro horario de recogida' : 'Te proponemos otro horario', [`Fecha y hora: ${dateTime(order.appointmentStart)}`, order.deliveryRequested ? short(`Recogida a domicilio: ${pickupAddress(order)}`, 200) : '', `Bloque hasta: ${dateTime(order.appointmentEnd)}`, 'Acepta o rechaza la propuesta desde tu seguimiento.', !order.deliveryRequested ? 'Llega con anticipación: esperamos 10 minutos.' : '']), note ? section('Motivo', [short(note, 180)]) : '');
}

export function appointmentReminderNotice(order, settings) {
  if (order.deliveryRequested) return section('Recordatorio de recogida a domicilio', [
    `Fecha y hora: ${dateTime(order.appointmentStart)}`,
    short(`Recogida a domicilio: ${pickupAddress(order)}`, 230),
    'Recogeremos tus equipos en la dirección y hora acordadas. Tenlos listos y mantente pendiente del teléfono.',
    'Si necesitas reagendar, usa tu seguimiento; la nueva fecha requiere aprobación de la tienda.',
  ]);
  return section('Recordatorio de tu cita', [
    `Fecha y hora: ${dateTime(order.appointmentStart)}`,
    short(`Punto de encuentro: ${settings.meetingPoint}`, 230),
    'Encuentro con cita, sin local comercial. Esperamos 10 minutos; la tienda puede cancelar si no asistes.',
    'Confirma que asistirás o elige otro horario desde tu seguimiento.',
    'Al reagendar se libera el bloque anterior; la nueva cita espera aprobación.',
  ]);
}

export function appointmentNoShowNotice() {
  return section('Cita cancelada por inasistencia', [
    'La tienda registró que no asististe después de 10 minutos de espera. El bloque quedó disponible.',
    'Puedes reabrir esta misma orden desde tu seguimiento, sin repetir tus datos ni equipos.',
    'Elige otra fecha; queda pendiente de aprobación.',
  ]);
}

export function rejectionNotice(note = '') {
  return section('Solicitud no aprobada', [short(note) || 'Contacta a la tienda para coordinar otra disponibilidad.']);
}

export function statusNotice(order) {
  const warranties=getActiveWarranties(order);
  if(warranties.length) {
    const labels={SOLICITADA:'Nueva recepción pendiente',RECIBIDO:'Equipo recibido · nueva revisión', 'EN PROCESO':'Trabajo en proceso',FINALIZADO:'Finalizada · por entregar'};
    return join(section('Estado de la atención en garantía',few(warranties,warranty=>`${warranty.reference || 'Garantía'} · ${short(warranty.itemCode,60)} · ${labels[warranty.workflowStatus] || 'Atención abierta'}`)),
      order.deliveryRequested && warranties.every(warranty=>warranty.workflowStatus==='FINALIZADO') ? section('Entrega a domicilio',[returnDeliveryPrompt(warranties.length)]) : '',
      'Las notas y fotos están en tu seguimiento.');
  }
  if (order.bookingStatus === 'CANCELADA') return appointmentNoShowNotice();
  return join(section('Estado de tu trabajo', [order.status, knownPrice(order) ? credit(order) ? `Saldo a tu favor: ${money(credit(order))}. Coordina la diferencia con la tienda.` : `Saldo por pagar: ${money(Math.max(0, order.balance || 0))}` : 'El precio total se confirmará al finalizar.']),
    order.deliveryRequested && order.status==='FINALIZADO' ? section('Entrega a domicilio',[returnDeliveryPrompt(order.items?.length)]) : '');
}

export function shopStatusNotice(order, settings, reason = '') {
  if (shopQuotePending(order) && !['CANCELADO', 'ENTREGADO'].includes(order.status)) return section('Solicitud en revisión', ['Confirmaremos precio, disponibilidad, plazo y garantía.', 'Todavía no debes pagar ni enviar abonos.']);
  const labels = { CONFIRMADO: 'Pedido confirmado', 'EN PREPARACION': 'Estamos preparando tu pedido', LISTO: 'Tu pedido está listo', ENVIADO: 'Pedido enviado', ENTREGADO: 'Entrega registrada', CANCELADO: 'Pedido cancelado' };
  const detail = { 'EN PREPARACION': 'Te avisaremos cuando esté listo.', LISTO: 'Coordinemos la recogida o el envío.', ENVIADO: short(order.publicNotes, 280) || 'Coordinemos contigo la recepción.', ENTREGADO: 'Tu comprobante está disponible en el seguimiento.', CANCELADO: short(reason) || 'Contacta a la tienda si necesitas coordinar otra compra.' };
  const payment = order.paymentChannel === 'CASH' ? ['Medio elegido: efectivo. Coordina el pago con la tienda.'] : order.paymentChannel === 'LINK'
    ? [`Link de pago (+${order.paymentSurchargePercent ?? 5}% incluido en el total): ${settings.paymentLink || 'Disponible en el seguimiento.'}`, 'Envía el pantallazo por WhatsApp para validar.']
    : [`Llave Bre-B: ${settings.paymentKey}. QR en el seguimiento.`, 'Envía el pantallazo por WhatsApp para validar.'];
  return join(section(labels[order.status] || 'Estado de tu pedido', [order.status === 'CONFIRMADO' ? `Plazo: ${order.estimatedDays ? `aprox. ${order.estimatedDays} día(s)` : 'por confirmar con la tienda'}` : detail[order.status]]),
    order.status === 'CONFIRMADO' ? section('Pago después de confirmar', [`Total: ${money(order.total)}`, `Abonado: ${money(order.paid || 0)}`, `Saldo: ${money(Math.max(0, order.balance || 0))}`, ...payment]) : order.status === 'SOLICITADO' ? section('Cotización de tu pedido', [`Valor actual: ${money(order.total)}`, 'Espera la aprobación de la tienda antes de pagar.']) : '',
    order.status === 'CONFIRMADO' ? section('Productos', few(order.items || [], item => `${short(item.name, 80)} · ${item.leadDays ? `aprox. ${item.leadDays} día(s)` : 'plazo por confirmar'} · ${item.warrantyDays ? `${item.warrantyDays} días de garantía` : 'garantía por confirmar'}`)) : '',
    order.status === 'ENTREGADO' ? reviewInvitation({ ...order, orderType: 'shop' }, settings) : '');
}

export function shopUpdateNotice(before, after) {
  const changes = [];
  const quoteChanged = shopQuotePending(before) !== shopQuotePending(after);
  const valueChanged = Number(before.total) !== Number(after.total);
  if (quoteChanged || valueChanged) {
    if (shopQuotePending(after)) changes.push('Valor del pedido pendiente de confirmar. No envíes abonos todavía.');
    else changes.push(`${!shopQuotePending(before) ? `Total anterior: ${money(before.total)}\n` : ''}Total actualizado: ${money(after.total)}\nAbonado: ${money(after.paid || 0)}\nSaldo: ${money(Math.max(0, after.balance || 0))}`);
  }
  if (before.paymentChannel !== after.paymentChannel) {
    const channel = after.paymentChannel === 'CASH' ? 'efectivo' : after.paymentChannel === 'LINK' ? `link de pago (+${after.paymentSurchargePercent ?? 5}%${!shopQuotePending(after) ? ' incluido en el total' : ''})` : 'llave Bre-B / QR';
    changes.push(`Medio de pago actualizado: ${channel}.`);
  }
  if (Number(before.estimatedDays || 0) !== Number(after.estimatedDays || 0)) changes.push(`Plazo actualizado: ${Number(after.estimatedDays) > 0 ? `aprox. ${after.estimatedDays} día(s) desde la confirmación` : 'por confirmar'}.`);
  const policies = (after.items || []).filter(item => {
    const previous = (before.items || []).find(old => item.id != null ? old.id === item.id : old.inventoryId === item.inventoryId);
    return previous && (Number(previous.leadDays || 0) !== Number(item.leadDays || 0) || Number(previous.warrantyDays || 0) !== Number(item.warrantyDays || 0));
  });
  if (policies.length) changes.push(...few(policies, item => `${short(item.name, 65)}: ${item.leadDays ? `aprox. ${item.leadDays} día(s)` : 'plazo por confirmar'} · ${item.warrantyDays ? `${item.warrantyDays} días de garantía` : 'garantía por confirmar'}`));
  if ((before.publicNotes || '') !== (after.publicNotes || '')) changes.push(after.publicNotes ? `Nota de la tienda: ${short(after.publicNotes, 280)}` : 'La tienda retiró la nota anterior.');
  return changes.length ? section('Novedad de tu pedido', changes) : '';
}
