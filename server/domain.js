import crypto from 'node:crypto';
import { customerFromRow, saveCustomer, serviceFromRow } from './database.js';
import { HttpError, parse, date } from './validation.js';
import { reservedStock } from './stock.js';
import { warrantiesForOrder, publicWarranty } from './warranty-domain.js';
import { evidenceVersion } from './uploads.js';

export const BOGOTA_OFFSET = 5 * 60 * 60 * 1000;
export const bogotaDate = value => new Date(new Date(value).getTime() - BOGOTA_OFFSET).toISOString().slice(0, 10);
export const token = () => crypto.randomBytes(32).toString('base64url');
export const hashToken = value => crypto.createHash('sha256').update(value).digest('hex');
export const paymentMethodLabel = method => method === 'Enlace de pago' ? 'Link de pago' : method;
export const paymentChannelLabel = channel => ({ KEY: 'Bre-B (llave o QR)', CASH: 'efectivo', LINK: 'link de pago' }[channel] || channel);
export const agendaEndSql = (alias = '') => {
  const prefix = alias ? `${alias}.` : '';
  return `CASE WHEN ${prefix}finalized_at IS NOT NULL THEN MAX(${prefix}appointment_start,MIN(${prefix}appointment_end,${prefix}finalized_at)) ELSE ${prefix}appointment_end END`;
};
export const effectiveAgendaEnd = (start, end, finalizedAt) => finalizedAt
  ? new Date(Math.max(new Date(start).getTime(), Math.min(new Date(end).getTime(), new Date(finalizedAt).getTime()))).toISOString()
  : end;
export function settingsFor(db, publicUrl = '') {
  const s = JSON.parse(db.prepare('SELECT value FROM settings WHERE id=1').get().value);
  if (publicUrl) s.publicUrl = publicUrl.replace(/\/$/, '');
  return s;
}
export function publicSettings(settings) {
  const { ownerName, taxId, ...safe } = settings;
  return safe;
}
export function appointmentState(order, now = new Date().toISOString()) {
  const attendance = order.appointment || {};
  const start = new Date(order.appointmentStart).getTime(), clock = new Date(now).getTime();
  const graceDeadline = new Date(start + 10 * 60000).toISOString();
  const hasIntake = order.items.some(item => item.notes.trim() || item.intake.sharedAt || item.intake.notes.trim() || item.intake.photos.length) || order.evidence.length > 0;
  const awaiting = order.status === 'RECIBIDO' && !attendance.arrivedAt && !hasIntake;
  const active = awaiting && order.bookingStatus === 'APROBADA';
  const beforeDeadline = clock < new Date(graceDeadline).getTime();
  return {
    confirmedAt: attendance.confirmedAt || null, arrivedAt: attendance.arrivedAt || null,
    confirmedByStore: !!order.deliveryRequested && order.bookingStatus === 'APROBADA',
    cancelledAt: attendance.cancelledAt || null, cancellationReason: attendance.cancellationReason || null,
    waitMinutes: 10, graceDeadline, reminderAt: new Date(start - 15 * 60000).toISOString(),
    canConfirm: active && !order.deliveryRequested && clock <= start,
    canReschedule: awaiting && ['PENDIENTE', 'PROPUESTA', 'APROBADA'].includes(order.bookingStatus) && beforeDeadline,
    canReopen: awaiting && order.bookingStatus === 'CANCELADA' && attendance.cancellationReason === 'NO_ASISTIO',
    canArrive: active,
    noShowEligible: active && !order.deliveryRequested && !beforeDeadline,
    reminderEligible: active && clock < start,
  };
}
export function getOrder(db, orderId, now = new Date().toISOString()) {
  const r = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
  if (!r) throw new HttpError(404, 'No se encontró la orden');
  const items = db.prepare('SELECT * FROM order_items WHERE order_id=? ORDER BY id').all(r.id).map(i => ({
    id: i.id, code: i.code, device: i.device, brand: i.brand, model: i.model, serial: i.serial, issue: i.issue,
    serviceId: i.service_id, serviceName: i.service_name, durationMinutes: i.duration_minutes, laborCost: i.labor_cost,
    warrantyDays: i.warranty_days, notes: i.notes, complexity: i.complexity, estimatedDays: i.estimated_days, timelineNotes: i.timeline_notes,
    intake: { notes: i.intake_notes, status: i.intake_shared_at ? 'COMPARTIDA' : 'PENDIENTE', sharedAt: i.intake_shared_at,
      photos: db.prepare("SELECT id,filename,caption,visible,created_at FROM evidence WHERE order_id=? AND item_id=? AND purpose='INITIAL_REVIEW' ORDER BY id").all(r.id, i.id)
        .map(p => ({ id: p.id, url: `/api/admin/evidence/${p.id}?v=${evidenceVersion(p.filename)}`, version: evidenceVersion(p.filename), caption: p.caption, visible: !!p.visible, createdAt: p.created_at })),
    },
    warrantyUntil: r.delivered_at && i.warranty_days ? new Date(new Date(r.delivered_at).getTime() + i.warranty_days * 86400000).toISOString() : null,
    partLines: db.prepare('SELECT * FROM order_parts WHERE item_id=? ORDER BY id').all(i.id).map(p => ({ inventoryId: p.inventory_id, name: p.name, quantity: p.quantity, unitCost: p.unit_cost, unitPrice: p.unit_price })),
  }));
  const payments = db.prepare('SELECT * FROM payments WHERE order_id=? ORDER BY at,id').all(r.id).map(p => ({ id: p.id, amount: p.amount, method: paymentMethodLabel(p.method), at: p.at }));
  const paid = payments.reduce((sum, p) => sum + p.amount, 0);
  const subtotal = items.reduce((sum, i) => sum + i.laborCost + i.partLines.reduce((s, p) => s + p.unitPrice * p.quantity, 0), 0);
  const baseTotal = Math.max(r.diagnostic_fee, subtotal) + r.delivery_fee;
  const paymentFee = r.payment_channel === 'LINK' ? Math.round(baseTotal * r.payment_surcharge_percent / 100) : 0;
  const total = baseTotal + paymentFee;
  const untils = items.map(i => i.warrantyUntil).filter(Boolean).sort();
  const order = {
    id: r.id, number: r.number, customer: customerFromRow(db.prepare('SELECT * FROM customers WHERE id=?').get(r.customer_id)),
    bookingStatus: r.booking_status, status: r.status, appointmentStart: r.appointment_start, appointmentEnd: r.appointment_end,
    durationMinutes: (new Date(r.appointment_end).getTime() - new Date(r.appointment_start).getTime()) / 60000,
    baseDurationMinutes: items.reduce((sum, item) => sum + item.durationMinutes, 0),
    agendaEnd: effectiveAgendaEnd(r.appointment_start, r.appointment_end, r.finalized_at), finalizedAt: r.finalized_at, pickupDeadline: r.pickup_deadline,
    startWithoutDeposit: !!r.start_without_deposit, startWithoutDepositReason: r.start_without_deposit_reason, startWithoutDepositAt: r.start_without_deposit_at,
    deliveryRequested: !!r.delivery_requested, deliveryAddress: r.delivery_address, deliveryNeighborhood: r.delivery_neighborhood || '', deliveryNotes: r.delivery_notes,
    appointment: { confirmedAt: r.appointment_confirmed_at, arrivedAt: r.appointment_arrived_at,
      cancelledAt: r.appointment_cancelled_at, cancellationReason: r.appointment_cancellation_reason },
    publicNotes: r.public_notes, internalNotes: r.internal_notes, priceConfirmed: !!r.price_confirmed, diagnosticFee: r.diagnostic_fee, deliveryFee: r.delivery_fee,
    createdAt: r.created_at, updatedAt: r.updated_at, deliveredAt: r.delivered_at, trackingToken: r.tracking_token, inventoryCommitted: !!r.inventory_committed,
    items, payments, baseTotal, paymentFee, paymentChannel: r.payment_channel, paymentSurchargePercent: r.payment_surcharge_percent,
    diagnosticPaymentTotal: r.diagnostic_fee + (r.payment_channel === 'LINK' ? Math.round(r.diagnostic_fee * r.payment_surcharge_percent / 100) : 0),
    total, paid, balance: Math.max(0, total - paid), credit: Math.max(0, paid - total), warrantyUntil: untils.at(-1) || null,
    evidence: db.prepare("SELECT * FROM evidence WHERE order_id=? AND purpose='WORK' ORDER BY id").all(r.id).map(e => ({ id: e.id, url: `/api/admin/evidence/${e.id}?v=${evidenceVersion(e.filename)}`, version: evidenceVersion(e.filename), caption: e.caption, visible: !!e.visible, createdAt: e.created_at })),
    history: db.prepare('SELECT status,note,at FROM history WHERE order_id=? ORDER BY id').all(r.id).map(entry => ({ ...entry, note: String(entry.note || '').replace(
      /^El dueño autorizó iniciar sin completar el abono de revisión\. Motivo: /,
      'La tienda autorizó iniciar sin completar el abono de revisión. Motivo: ',
    ) })),
    warranties: warrantiesForOrder(db,r.id),
  };
  order.appointment = appointmentState(order, now);
  return order;
}
export function publicOrder(order) {
  const closed = ['FINALIZADO', 'ENTREGADO'].includes(order.status);
  const financial = closed || (order.bookingStatus === 'APROBADA' && order.priceConfirmed);
  const showTimeline = order.bookingStatus === 'APROBADA' || closed;
  return {
    number: order.number, trackingToken: order.trackingToken, bookingStatus: order.bookingStatus, status: order.status,
    customer: { firstName: order.customer.firstName, lastName: order.customer.lastName },
    appointmentStart: order.appointmentStart, appointmentEnd: order.appointmentEnd,
    appointment: order.appointment,
    durationMinutes: order.durationMinutes, baseDurationMinutes: order.baseDurationMinutes,
    agendaEnd: order.agendaEnd, finalizedAt: order.finalizedAt, pickupDeadline: order.pickupDeadline,
    startWithoutDeposit: order.startWithoutDeposit, startWithoutDepositReason: order.startWithoutDepositReason, startWithoutDepositAt: order.startWithoutDepositAt,
    deliveryRequested: order.deliveryRequested, deliveryAddress: order.deliveryAddress, deliveryNeighborhood: order.deliveryNeighborhood, publicNotes: order.publicNotes, createdAt: order.createdAt, updatedAt: order.updatedAt,
    deliveredAt: order.deliveredAt, priceConfirmed: order.priceConfirmed, priceVisible: financial, diagnosticFee: order.diagnosticFee, warrantyUntil: order.warrantyUntil,
    paymentChannel: order.paymentChannel, paymentSurchargePercent: order.paymentSurchargePercent,
    diagnosticPaymentTotal: order.diagnosticPaymentTotal, paid: order.paid,
    items: order.items.map(i => ({ code: i.code, device: i.device, brand: i.brand, model: i.model, issue: i.issue,
      serviceName: i.serviceName, durationMinutes: i.durationMinutes, warrantyDays: i.warrantyDays, warrantyUntil: i.warrantyUntil,
      intake: { status: i.intake.status, sharedAt: i.intake.sharedAt, notes: i.intake.sharedAt ? i.intake.notes : '',
        photos: i.intake.sharedAt ? i.intake.photos.filter(p => p.visible).map(({ visible, ...p }) => ({ ...p, url: `/api/public/evidence/${p.id}?token=${order.trackingToken}${p.version?`&v=${p.version}`:''}` })) : [],
      },
      ...(showTimeline ? { complexity: i.complexity, estimatedDays: i.estimatedDays, timelineNotes: i.timelineNotes } : {}),
      ...(financial ? { laborCost: i.laborCost, partLines: i.partLines.map(({ name, quantity, unitPrice }) => ({ name, quantity, unitPrice })) } : {}),
    })),
    evidence: order.evidence.filter(e => e.visible).map(e => ({ id: e.id, url: `/api/public/evidence/${e.id}?token=${order.trackingToken}${e.version?`&v=${e.version}`:''}`, version: e.version, caption: e.caption, createdAt: e.createdAt })),
    history: order.history,
    warranties: order.warranties.map(warranty=>publicWarranty(warranty,order.trackingToken)),
    ...(financial ? { baseTotal: order.baseTotal, paymentFee: order.paymentFee, total: order.total, paid: order.paid, balance: order.balance, credit: order.credit, deliveryFee: order.deliveryFee,
      payments: order.payments, invoiceUrl: order.status === 'ENTREGADO' ? `/api/public/invoice/${order.trackingToken}` : null } : {}),
  };
}
export function addHistory(db, orderId, status, note, now) {
  db.prepare('INSERT INTO history(order_id,status,note,at) VALUES(?,?,?,?)').run(orderId, status, note || '', now);
}
const cop = value => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(value);
export function recordPriceChange(db, before, after, reason, now, fallback = '') {
  const priceChanged = before.total !== after.total || before.priceConfirmed !== after.priceConfirmed;
  const channelChanged = before.paymentChannel !== after.paymentChannel;
  if (!priceChanged && !channelChanged) return;
  const wasVisible = publicOrder(before).priceVisible, isVisible = publicOrder(after).priceVisible;
  if (wasVisible && priceChanged && !reason) throw new HttpError(400, 'Indica el motivo del cambio de precio para informar al cliente');
  if (after.total < after.paid && !reason) throw new HttpError(409, 'Para reducir el total por debajo de los abonos, indica el motivo del ajuste');
  const details = isVisible
    ? `${wasVisible ? `Total anterior: ${cop(before.total)}. ` : ''}Total ${['FINALIZADO', 'ENTREGADO'].includes(after.status) ? 'final' : 'confirmado'}: ${cop(after.total)}. Pagos registrados: ${cop(after.paid)}. Saldo por pagar: ${cop(after.balance)}.${after.credit ? ` Saldo a favor del cliente: ${cop(after.credit)}; la tienda debe acordar su devolución o aplicación. No se registró un reembolso automático.` : ''}`
    : `${wasVisible ? `Precio confirmado anterior: ${cop(before.total)}. ` : ''}El valor total queda pendiente de confirmar al finalizar. ${after.bookingStatus === 'APROBADA' ? `Pagos registrados: ${cop(after.paid)}.` : 'No realices pagos hasta que la tienda apruebe la solicitud.'}`;
  const method = channelChanged ? ` Medio de pago: ${paymentChannelLabel(after.paymentChannel)}.${after.paymentChannel === 'LINK' ? ` El recargo aplicable es del ${after.paymentSurchargePercent}%.` : ' Este medio no tiene recargo.'}` : '';
  const description = reason || (channelChanged ? 'La tienda actualizó el medio de pago.' : isVisible ? fallback : '');
  const note = `${priceChanged ? 'Actualización del precio.' : 'Medio de pago actualizado.'} ${details}${method}${description ? ` Motivo: ${description}` : ''}`;
  addHistory(db, after.id, after.status, note, now);
}
export function insertWorkItems(db, order, items, services, admin = true) {
  const next = order.items.reduce((max, item) => Math.max(max, Number(item.code.match(/-P(\d+)$/)?.[1] || 0)), 0) + 1;
  items.forEach((item, index) => {
    const service = services[index], maintenance = service.name.toLowerCase().includes('mantenimiento');
    db.prepare(`INSERT INTO order_items(order_id,code,device,brand,model,serial,issue,service_id,service_name,duration_minutes,labor_cost,warranty_days,complexity,estimated_days,timeline_notes)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(order.id, `${order.number}-P${String(next + index).padStart(2, '0')}`, item.device, item.brand, item.model, item.serial, item.issue,
      service.id, service.name, service.durationMinutes, admin ? item.laborCost ?? service.laborCost : service.laborCost, service.warrantyDays,
      admin ? item.complexity ?? (maintenance ? 'BASICA' : 'MEDIA') : maintenance ? 'BASICA' : 'MEDIA',
      admin ? item.estimatedDays ?? (maintenance ? 0 : 3) : maintenance ? 0 : 3, admin ? item.timelineNotes || '' : '');
  });
}
export function getServices(db, ids) {
  return ids.map(id => {
    const service = serviceFromRow(db.prepare('SELECT * FROM services WHERE id=? AND active=1').get(id));
    if (!service) throw new HttpError(400, 'Selecciona un trabajo activo para cada equipo');
    return service;
  });
}
export function durationFor(db, ids) {
  const minutes = getServices(db, ids).reduce((sum, s) => sum + s.durationMinutes, 0);
  if (minutes > 1440) throw new HttpError(400, 'La duración de los equipos excede un día. Divide la solicitud en varias citas.');
  return minutes;
}
export function occupied(db, start, end, excludeId) {
  const effectiveEnd = agendaEndSql();
  return db.prepare(`SELECT id FROM orders WHERE booking_status IN ('APROBADA','PROPUESTA') AND (${effectiveEnd})>appointment_start AND appointment_start < ? AND (${effectiveEnd}) > ? AND id != ? LIMIT 1`).get(end, start, excludeId || -1);
}
export function effectiveHours(settings, day) {
  const override = (settings.dateOverrides || []).find(h => h.date === day);
  const weekday = new Date(`${day}T12:00:00-05:00`).getUTCDay();
  return override || settings.workingHours.find(h => h.day === weekday);
}
export function agendaBlockedRanges(db, day) {
  return db.prepare('SELECT start,end FROM agenda_blocks WHERE date=? ORDER BY start,end,id').all(day).map(row => ({
    start: new Date(`${day}T${row.start}:00-05:00`).toISOString(), end: new Date(`${day}T${row.end}:00-05:00`).toISOString(),
  }));
}
const overlapsRange = (ranges, start, end) => ranges.some(range => range.start < end && range.end > start);
export function validateDateOverrides(db, previous, next, now) {
  const before = new Map((previous.dateOverrides || []).map(row => [row.date, row]));
  const after = new Map((next.dateOverrides || []).map(row => [row.date, row]));
  const changed = new Set([...before.keys(), ...after.keys()].filter(day => JSON.stringify(before.get(day)) !== JSON.stringify(after.get(day))));
  if (!changed.size) return;
  // Changes to weekly hours and whole-day closures preserve their established behavior.
  // Only an edited/removed date override is guarded here; it never moves an existing appointment.
  const effectiveEnd = agendaEndSql();
  const appointments = db.prepare(`SELECT number,appointment_start,(${effectiveEnd}) AS appointment_end FROM orders WHERE booking_status IN ('APROBADA','PROPUESTA') AND (${effectiveEnd})>appointment_start AND (${effectiveEnd})>? ORDER BY appointment_start`).all(now);
  for (const row of appointments) {
    const day = bogotaDate(row.appointment_start);
    if (!changed.has(day)) continue;
    const hours = effectiveHours(next, day);
    const open = hours?.enabled ? new Date(`${day}T${hours.start}:00-05:00`).toISOString() : null;
    const close = hours?.enabled ? new Date(`${day}T${hours.end}:00-05:00`).toISOString() : null;
    if (!open || next.blockedDates.includes(day) || row.appointment_start < open || row.appointment_end > close) {
      throw new HttpError(409, `El horario especial dejaría la cita ${row.number} fuera del horario de atención. Reprograma esa cita antes de cambiarlo.`);
    }
  }
}
function appointmentWindow(settings, start, duration) {
  if (!Number.isInteger(duration) || duration < 15 || duration > 1440) throw new HttpError(400, 'La duración del bloque debe ser entre 15 y 1440 minutos');
  const when = new Date(start);
  const day = bogotaDate(start);
  const hours = effectiveHours(settings, day);
  if (!hours?.enabled || settings.blockedDates.includes(day)) throw new HttpError(409, 'No hay atención para ese día');
  const open = new Date(`${day}T${hours.start}:00-05:00`).getTime();
  const close = new Date(`${day}T${hours.end}:00-05:00`).getTime();
  const end = new Date(when.getTime() + duration * 60000).toISOString();
  if (when.getTime() < open || new Date(end).getTime() > close) {
    throw new HttpError(409, 'El trabajo no cabe en el horario de atención o no empieza en un bloque disponible');
  }
  return { when, end, open };
}
export function validateAppointment(db, settings, start, duration, now, excludeId) {
  if (new Date(start).getTime() <= new Date(now).getTime()) throw new HttpError(400, 'Selecciona un horario futuro disponible');
  const { when, end, open } = appointmentWindow(settings, start, duration);
  if ((when.getTime() - open) % (settings.slotMinutes * 60000) !== 0) throw new HttpError(409, 'El trabajo no empieza en un bloque disponible');
  if (occupied(db, when.toISOString(), end, excludeId)) throw new HttpError(409, 'Ese horario ya está reservado. Selecciona otra disponibilidad.');
  if (overlapsRange(agendaBlockedRanges(db, bogotaDate(start)), when.toISOString(), end)) throw new HttpError(409, 'Ese intervalo está bloqueado por la tienda. Selecciona otra disponibilidad.');
  return end;
}
export function validateAppointmentExtension(db, settings, order, duration, now) {
  const start = order.appointmentStart;
  const started = new Date(start).getTime() <= new Date(now).getTime();
  if (started && bogotaDate(start) !== bogotaDate(now)) throw new HttpError(409, 'Sólo puedes ampliar una cita iniciada durante el mismo día');
  const { when, end } = appointmentWindow(settings, start, duration);
  if (new Date(end).getTime() <= new Date(now).getTime()) throw new HttpError(409, 'El nuevo fin del bloque debe ser posterior a la hora actual');
  // Its original start is fixed: a changed slot size must not reprogram an existing appointment.
  if (occupied(db, when.toISOString(), end, order.id)) throw new HttpError(409, 'La ampliación se cruza con otro horario reservado. No se modificó ninguna cita.');
  if (overlapsRange(agendaBlockedRanges(db, bogotaDate(start)), when.toISOString(), end)) throw new HttpError(409, 'La ampliación se cruza con un bloqueo de la tienda. No se modificó la cita.');
  return end;
}
export function availability(db, settings, day, duration, now, excludeId) {
  parse(date, day);
  if (day < bogotaDate(now)) return [];
  const hours = effectiveHours(settings, day);
  if (!hours?.enabled || settings.blockedDates.includes(day)) return [];
  const open = new Date(`${day}T${hours.start}:00-05:00`).getTime();
  const close = new Date(`${day}T${hours.end}:00-05:00`).getTime();
  const blocks = agendaBlockedRanges(db, day);
  const rows = [];
  for (let t = open; t + duration * 60000 <= close; t += settings.slotMinutes * 60000) {
    if (t <= new Date(now).getTime()) continue;
    const start = new Date(t).toISOString();
    const end = new Date(t + duration * 60000).toISOString();
    if (!occupied(db, start, end, excludeId) && !overlapsRange(blocks, start, end)) rows.push({ start, end, label: new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(t)) });
  }
  return rows;
}
export function createBooking(db, input, settings, now, admin = false) {
  return db.transaction(() => {
    const services = getServices(db, input.items.map(i => i.serviceId));
    const duration = durationFor(db, input.items.map(i => i.serviceId));
    const end = validateAppointment(db, settings, input.appointmentStart, duration, now);
    const customer = saveCustomer(db, input.customer, now);
    const next = Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='orders'").get()?.seq || 0) + 1;
    const year = bogotaDate(now).slice(0, 4);
    const number = `GL-${year}-${String(next).padStart(5, '0')}`;
    const trackingToken = token();
    const bookingStatus = admin ? input.bookingStatus || 'APROBADA' : 'PENDIENTE';
    const saved = db.prepare(`INSERT INTO orders(number,customer_id,booking_status,appointment_start,appointment_end,delivery_requested,
      delivery_address,delivery_neighborhood,delivery_notes,diagnostic_fee,delivery_fee,created_at,updated_at,tracking_token,price_confirmed,payment_channel,payment_surcharge_percent,first_booking_response_at,appointment_confirmed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      number, customer.id, bookingStatus, input.appointmentStart, end, input.deliveryRequested ? 1 : 0, input.deliveryAddress,
      input.deliveryRequested ? input.deliveryNeighborhood || '' : '', input.deliveryNotes, settings.diagnosticFee, input.deliveryRequested ? settings.deliveryFee : 0, now, now, trackingToken, admin && input.priceConfirmed ? 1 : 0,
      input.paymentChannel || 'KEY', settings.paymentSurchargePercent, admin && bookingStatus === 'APROBADA' ? now : null,
      admin && bookingStatus === 'APROBADA' && input.deliveryRequested ? now : null);
    const orderId = Number(saved.lastInsertRowid);
    insertWorkItems(db, { id: orderId, number, items: [] }, input.items, services, admin);
    addHistory(db, orderId, 'RECIBIDO', bookingStatus === 'APROBADA' ? 'Orden creada y cita aprobada por la tienda.' : 'Solicitud recibida. La tienda debe confirmar la disponibilidad.', now);
    const order = getOrder(db, orderId, now);
    if (!Number.isSafeInteger(order.total) || order.total > 100_000_000_000) throw new HttpError(400, 'El valor total de la orden es demasiado grande');
    return order;
  }).immediate();
}
export function consumeOrderStock(db, order) {
  const demand = new Map();
  for (const item of order.items) for (const part of item.partLines) demand.set(part.inventoryId, (demand.get(part.inventoryId) || 0) + part.quantity);
  for (const [inventoryId, quantity] of demand) {
    const inventory = db.prepare('SELECT stock_managed,manual_available FROM inventory WHERE id=?').get(inventoryId);
    if (inventory?.stock_managed === 0) {
      if (!inventory.manual_available) throw new HttpError(409, 'Un repuesto se marcó sin disponibilidad. Confirma que ya lo tienes antes de entregar.');
      db.prepare('UPDATE order_parts SET stock_deducted=0 WHERE inventory_id=? AND item_id IN (SELECT id FROM order_items WHERE order_id=?)').run(inventoryId, order.id);
      continue;
    }
    const reserved = reservedStock(db, inventoryId);
    const result = db.prepare('UPDATE inventory SET stock=stock-? WHERE id=? AND stock>=?').run(quantity, inventoryId, quantity + reserved);
    if (!result.changes) throw new HttpError(409, 'No hay stock suficiente de un repuesto. Actualiza las existencias antes de entregar.');
  }
}
