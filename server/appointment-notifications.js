import { appointmentState, bogotaDate, getOrder } from './domain.js';

const label = value => new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));

export function resetAppointmentNotices(db, orderId) {
  db.prepare(`DELETE FROM owner_notifications WHERE read_at IS NULL AND id IN
    (SELECT notification_id FROM appointment_notification_events WHERE order_id=?)`).run(orderId);
  db.prepare('DELETE FROM appointment_notification_events WHERE order_id=?').run(orderId);
}

export function createAppointmentNotices({ db, isoNow }) {
  db.exec(`CREATE TABLE IF NOT EXISTS appointment_notification_events (
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    appointment_start TEXT NOT NULL, type TEXT NOT NULL,
    notification_id INTEGER REFERENCES owner_notifications(id) ON DELETE SET NULL,
    PRIMARY KEY(order_id,appointment_start,type)
  )`);
  const collect = () => db.transaction(() => {
    const timestamp = isoNow(), time = new Date(timestamp).getTime();
    // A new reservation cycle may return to an earlier hour. Its previous reminder must not suppress the new one.
    const superseded = db.prepare(`SELECT e.notification_id FROM appointment_notification_events e JOIN orders o ON o.id=e.order_id
      WHERE o.booking_status!='APROBADA' OR o.appointment_start!=e.appointment_start`).all();
    for (const event of superseded) db.prepare('DELETE FROM owner_notifications WHERE id=? AND read_at IS NULL').run(event.notification_id);
    db.prepare(`DELETE FROM appointment_notification_events WHERE order_id IN (SELECT id FROM orders WHERE booking_status!='APROBADA')
      OR appointment_start!=(SELECT o.appointment_start FROM orders o WHERE o.id=appointment_notification_events.order_id)`).run();
    const orders = db.prepare("SELECT id FROM orders WHERE booking_status='APROBADA' AND status='RECIBIDO' AND finalized_at IS NULL").all();
    const current = new Map(orders.map(row => { const order = getOrder(db, row.id); return [order.id, { order, state: appointmentState(order, timestamp) }]; }));
    // A reminder for a superseded appointment must never be delivered after rescheduling or arrival.
    const pending = db.prepare(`SELECT e.* FROM appointment_notification_events e JOIN owner_notifications n ON n.id=e.notification_id WHERE n.read_at IS NULL`).all();
    for (const event of pending) {
      const value = current.get(event.order_id);
      const valid = value && value.order.appointmentStart === event.appointment_start &&
        (event.type === 'appointment_reminder'
          ? value.state.reminderEligible && time < new Date(event.appointment_start).getTime()
          : value.state.noShowEligible && bogotaDate(event.appointment_start) === bogotaDate(timestamp));
      if (!valid) db.prepare('DELETE FROM owner_notifications WHERE id=?').run(event.notification_id);
    }
    for (const { order, state } of current.values()) {
      const start = new Date(order.appointmentStart).getTime();
      const reminderDue = state.reminderEligible && time >= start - 15 * 60000 && time < start;
      const attendanceDue = state.noShowEligible && bogotaDate(order.appointmentStart) === bogotaDate(timestamp);
      const type = reminderDue ? 'appointment_reminder' : attendanceDue ? 'attendance_due' : null;
      if (!type || db.prepare('SELECT 1 FROM appointment_notification_events WHERE order_id=? AND appointment_start=? AND type=?').get(order.id, order.appointmentStart, type)) continue;
      const title = type === 'appointment_reminder' ? order.deliveryRequested ? 'Recogida próxima: domicilio confirmado' : 'Cita próxima: prepara el recordatorio' : 'Se cumplieron los 10 minutos de espera';
      const body = `${order.number} · ${label(order.appointmentStart)}. ${type === 'appointment_reminder'
        ? order.deliveryRequested ? 'La cita ya está confirmada. Revisa la dirección en la orden, prepara la recogida y avisa al cliente por WhatsApp.' : 'Abre la cita para enviar el recordatorio por WhatsApp.'
        : 'Verifica la llegada y registra la inasistencia si corresponde. La cita no se cancela automáticamente.'}`;
      const result = db.prepare("INSERT INTO owner_notifications(type,entity_type,entity_id,title,body,created_at) VALUES(?,'work',?,?,?,?)").run(type, order.id, title, body, timestamp);
      db.prepare('INSERT INTO appointment_notification_events(order_id,appointment_start,type,notification_id) VALUES(?,?,?,?)').run(order.id, order.appointmentStart, type, Number(result.lastInsertRowid));
    }
  }).immediate();
  const deliveryOptions = event => {
    if (!['appointment_reminder', 'attendance_due'].includes(event.type)) return { TTL: 86400 };
    const marker = db.prepare('SELECT * FROM appointment_notification_events WHERE notification_id=?').get(event.id);
    if (!marker) return null;
    const timestamp = isoNow(), order = getOrder(db, marker.order_id, timestamp), state = order.appointment;
    if (order.appointmentStart !== marker.appointment_start) return null;
    if (event.type === 'appointment_reminder') {
      const seconds = Math.floor((new Date(order.appointmentStart).getTime() - new Date(timestamp).getTime()) / 1000);
      return state.reminderEligible && seconds > 0 ? { TTL: Math.min(900, seconds) } : null;
    }
    return state.noShowEligible && bogotaDate(order.appointmentStart) === bogotaDate(timestamp) ? { TTL: 1800 } : null;
  };
  return { collect, deliveryOptions };
}
