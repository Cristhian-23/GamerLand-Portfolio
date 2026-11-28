import { z } from 'zod';
import { HttpError, parse, text, instant, date, paramId } from './validation.js';
import { getOrder, publicOrder, appointmentState, availability, agendaBlockedRanges, validateAppointment, addHistory } from './domain.js';
import { resetAppointmentNotices } from './appointment-notifications.js';

const expectedSchedule = z.object({ expectedAppointmentStart: instant, expectedAppointmentEnd: instant });
const label = value => new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
function assertCurrent(order, input) {
  if (input.expectedAppointmentStart !== order.appointmentStart || input.expectedAppointmentEnd !== order.appointmentEnd) {
    throw new HttpError(409, 'El horario de esta cita ya cambió. Actualiza el seguimiento antes de continuar.');
  }
}
function byToken(db, value, now) {
  const token = parse(text(64, 30), value);
  const row = db.prepare('SELECT id FROM orders WHERE tracking_token=?').get(token);
  if (!row) throw new HttpError(404, 'No se encontró la cita');
  return getOrder(db, row.id, now);
}

export function registerPublicAppointments(app, { db, settings, isoNow, identityLimiter, originGuard }) {
  app.get('/api/public/orders/:token/appointment/availability', identityLimiter, (req, res) => {
    const timestamp = isoNow(), order = byToken(db, req.params.token, timestamp);
    const state = appointmentState(order, timestamp);
    if (!state.canReschedule && !state.canReopen) throw new HttpError(409, 'Esta cita no se puede reagendar desde el seguimiento. Contacta a la tienda.');
    const day = parse(date, req.query.date);
    res.json({ slots: availability(db, settings(), day, order.durationMinutes, timestamp, order.id),
      durationMinutes: order.durationMinutes, blockedRanges: agendaBlockedRanges(db, day) });
  });
  app.post('/api/public/orders/:token/appointment', identityLimiter, originGuard, (req, res) => {
    const input = parse(expectedSchedule.extend({ action: z.enum(['confirm', 'reschedule', 'reopen']), appointmentStart: instant.optional() }), req.body);
    const order = db.transaction(() => {
      const timestamp = isoNow(), current = byToken(db, req.params.token, timestamp);
      assertCurrent(current, input);
      const state = appointmentState(current, timestamp);
      if (input.action === 'confirm') {
        // Approved home pickups are confirmed by the store; this legacy action
        // is a read-only retry and must never claim the customer confirmed arrival.
        if (state.confirmedByStore) return current;
        if (current.bookingStatus === 'APROBADA' && state.confirmedAt) return current;
        if (!state.canConfirm) throw new HttpError(409, 'Esta cita ya no permite confirmar asistencia. Actualiza el seguimiento o contacta a la tienda.');
        db.prepare('UPDATE orders SET appointment_confirmed_at=?,updated_at=? WHERE id=?').run(timestamp, timestamp, current.id);
        addHistory(db, current.id, current.status, `El cliente confirmó que llegará a la hora acordada: ${label(current.appointmentStart)}.`, timestamp);
      } else {
        const reopen = input.action === 'reopen';
        if (reopen ? !state.canReopen : !state.canReschedule) throw new HttpError(409, reopen
          ? 'Sólo puedes reabrir una cita cancelada por inasistencia, antes de recibir o trabajar los equipos.'
          : 'Esta cita no se puede reagendar desde el seguimiento. Contacta a la tienda.');
        if (!input.appointmentStart) throw new HttpError(400, 'Selecciona un nuevo horario disponible.');
        if (input.appointmentStart === current.appointmentStart) throw new HttpError(400, 'Selecciona una fecha u hora diferente de la cita anterior.');
        const end = validateAppointment(db, settings(), input.appointmentStart, current.durationMinutes, timestamp, current.id);
        resetAppointmentNotices(db, current.id);
        db.prepare(`UPDATE orders SET booking_status='PENDIENTE',appointment_start=?,appointment_end=?,
          appointment_confirmed_at=NULL,appointment_arrived_at=NULL,appointment_cancelled_at=NULL,appointment_cancellation_reason=NULL,updated_at=? WHERE id=?`)
          .run(input.appointmentStart, end, timestamp, current.id);
        addHistory(db, current.id, current.status, `${reopen ? 'El cliente reabrió la cita cancelada por inasistencia' : 'El cliente solicitó reagendar la cita'}. Horario anterior: ${label(current.appointmentStart)} a ${label(current.appointmentEnd)}. Nuevo horario solicitado: ${label(input.appointmentStart)} a ${label(end)}. Se liberó el bloque anterior. La nueva cita está pendiente de aprobación de la tienda; se conservan la orden, los equipos y los pagos registrados.`, timestamp);
      }
      return getOrder(db, current.id, timestamp);
    }).immediate();
    res.json({ order: publicOrder(order) });
  });
}

export function registerAdminAppointments(app, { db, isoNow }) {
  app.post('/api/admin/orders/:id/appointment', (req, res) => {
    const input = parse(expectedSchedule.extend({ action: z.enum(['arrive', 'no-show']) }), req.body);
    const order = db.transaction(() => {
      const timestamp = isoNow(), current = getOrder(db, paramId(req.params.id), timestamp);
      assertCurrent(current, input);
      const state = appointmentState(current, timestamp);
      if (input.action === 'arrive') {
        if (current.bookingStatus === 'APROBADA' && state.arrivedAt) return current;
        if (!state.canArrive) throw new HttpError(409, `${current.deliveryRequested ? 'La recogida' : 'La llegada'} sólo se registra para una cita aprobada, antes de revisar o trabajar los equipos.`);
        resetAppointmentNotices(db, current.id);
        db.prepare('UPDATE orders SET appointment_arrived_at=?,updated_at=? WHERE id=?').run(timestamp, timestamp, current.id);
        addHistory(db, current.id, current.status, current.deliveryRequested
          ? 'La tienda registró la recogida de los equipos en el domicilio del cliente.'
          : 'La tienda registró la llegada del cliente y la recepción de los equipos para la cita.', timestamp);
      } else {
        if (current.bookingStatus === 'CANCELADA' && state.cancellationReason === 'NO_ASISTIO') return current;
        if (!state.noShowEligible) throw new HttpError(409, 'Puedes cancelar por inasistencia una cita en el Punto Demo sólo cuando hayan transcurrido 10 minutos y no se haya registrado llegada, revisión inicial ni trabajo.');
        resetAppointmentNotices(db, current.id);
        db.prepare("UPDATE orders SET booking_status='CANCELADA',appointment_cancelled_at=?,appointment_cancellation_reason='NO_ASISTIO',updated_at=? WHERE id=?")
          .run(timestamp, timestamp, current.id);
        addHistory(db, current.id, current.status, `La tienda canceló la cita por inasistencia después de los 10 minutos de espera. Horario de la cita: ${label(current.appointmentStart)} a ${label(current.appointmentEnd)}. Se liberó el bloque de agenda. El cliente puede reabrir esta misma orden desde su seguimiento y solicitar una nueva cita sin volver a registrar sus equipos.`, timestamp);
      }
      return getOrder(db, current.id, timestamp);
    }).immediate();
    res.json({ order });
  });
}
