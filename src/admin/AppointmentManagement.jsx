import React, {useEffect, useState} from 'react';
import {dateTime} from '../lib/api';
import {appointmentReminderNotice, appointmentNoShowNotice} from '../lib/orderMessages';
import {Badge, Icon, Modal} from '../components/UI';
import './appointments.css';

export default function AppointmentManagement({order, settings, mutate, refresh, toast, notifyOrder, disabled}) {
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const appointment = order.appointment || {};
  const isDelivery = !!order.deliveryRequested;
  const pickupConfirmed = isDelivery && order.bookingStatus === 'APROBADA';
  const cancelled = order.bookingStatus === 'CANCELADA';
  const waiting = order.bookingStatus === 'APROBADA' && order.status === 'RECIBIDO' && !appointment.arrivedAt;
  const appointmentTime = new Date(order.appointmentStart).getTime();
  const graceDeadline = appointment.graceDeadline || (Number.isFinite(appointmentTime) ? new Date(appointmentTime + 10 * 60000).toISOString() : null);
  const deadlinePassed = !!appointment.noShowEligible || (!!graceDeadline && now >= new Date(graceDeadline).getTime());
  const hasReceivedActivity = !!order.evidence?.length || (order.items || []).some(item => item.notes?.trim() || item.intake?.notes?.trim() || item.intake?.photos?.length || item.intake?.status === 'COMPARTIDA');
  const canNoShow = waiting && !order.deliveryRequested && !hasReceivedActivity && (appointment.noShowEligible || deadlinePassed);
  const canReminder = waiting && !hasReceivedActivity && !!appointment.reminderEligible && now < appointmentTime;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {setError('');setConflict(false);}, [order.id, order.appointmentStart, order.bookingStatus]);
  const record = async action => {
    setBusy(true);setError('');setConflict(false);
    try {
      const {order: updated} = await mutate(`/admin/orders/${order.id}/appointment`, {action, expectedAppointmentStart:order.appointmentStart, expectedAppointmentEnd:order.appointmentEnd});
      setCancelling(false);
      toast(action === 'arrive' ? (isDelivery ? 'Recogida de equipos registrada' : 'Llegada del cliente registrada') : 'Cita cancelada: el bloque quedó disponible');
      if(action === 'no-show') notifyOrder(updated, appointmentNoShowNotice());
    } catch(failure) {setError(failure.message);setConflict(failure.status === 409);}
    finally {setBusy(false);}
  };
  const blocked = disabled || busy;
  return <div className="appointment-management">
    {cancelled ? <div className="appointment-attendance cancelled">
      <Badge tone="warning">Cancelada por inasistencia · Sin reserva</Badge>
      <p>{appointment.cancelledAt ? `Registrada el ${dateTime(appointment.cancelledAt)}. ` : ''}El cliente puede reabrir la misma orden desde el seguimiento y solicitar otra fecha sin repetir sus datos.</p>
      <button type="button" className="btn secondary full-width" onClick={() => notifyOrder(order, appointmentNoShowNotice())}><Icon name="MessageCircle" size={17}/>Preparar aviso para reagendar</button>
    </div> : <>
      <div className="appointment-attendance">
        {appointment.arrivedAt ? <><Badge tone="success">{isDelivery ? 'Equipos recogidos' : 'Cliente recibido'}</Badge><p>{isDelivery ? 'Recogida registrada' : 'Llegada registrada'}: {dateTime(appointment.arrivedAt)}</p></>
          : pickupConfirmed ? <><Badge tone="success">Recogida confirmada por la tienda</Badge><p>{appointment.confirmedAt ? `Confirmación: ${dateTime(appointment.confirmedAt)}. ` : ''}No requiere confirmación de asistencia del cliente. Registra la recogida cuando recibas los equipos en el domicilio.</p></>
          : appointment.confirmedAt ? <><Badge tone="success">El cliente confirmó que asistirá</Badge><p>Confirmación: {dateTime(appointment.confirmedAt)}. Registra la llegada cuando recibas al cliente.</p></>
          : waiting ? <><Badge tone="neutral">Asistencia por confirmar</Badge><p>El cliente puede confirmar o solicitar otro horario desde el seguimiento.</p></> : null}
      </div>
      {!order.deliveryRequested && waiting && <div className={`appointment-wait-policy ${deadlinePassed ? 'overdue' : ''}`}>
        <strong>{deadlinePassed ? 'Pasaron los 10 minutos de espera' : 'Encuentro en el Punto Demo · Espera de 10 minutos'}</strong>
        <p>{deadlinePassed ? 'Verifica si el cliente llegó. La cita sigue activa hasta que registres su llegada o marques la inasistencia.' : `Espera máxima hasta ${dateTime(graceDeadline)}. La tienda marca la inasistencia; la cita no se cancela automáticamente.`}</p>
        {hasReceivedActivity && deadlinePassed && <p>Ya hay revisión, notas o evidencias del equipo. Esta orden conserva su atención y no puede cancelarse por inasistencia.</p>}
      </div>}
      {waiting && <div className="appointment-actions stack">
        {canReminder && <button type="button" className="btn secondary full-width" disabled={busy} onClick={() => notifyOrder(order, appointmentReminderNotice(order, settings))}><Icon name="MessageCircle" size={17}/>{isDelivery ? 'Preparar recordatorio de recogida' : 'Preparar recordatorio de cita'}</button>}
        {appointment.canArrive && <button type="button" className="btn primary full-width" disabled={blocked} onClick={() => record('arrive')}><Icon name={isDelivery ? 'PackageCheck' : 'UserCheck'} size={17}/>{busy ? 'Guardando…' : isDelivery ? 'Registrar recogida de equipos' : 'Registrar llegada del cliente'}</button>}
        {canNoShow && <button type="button" className="btn ghost danger-text full-width" disabled={blocked} onClick={() => setCancelling(true)}><Icon name="UserX" size={17}/>Marcar inasistencia</button>}
        {disabled && <p className="muted small-text">{isDelivery ? 'Guarda los cambios del trabajo antes de registrar la recogida.' : 'Guarda los cambios del trabajo antes de registrar la llegada o la inasistencia.'}</p>}
      </div>}
    </>}
    {error && !cancelling && <div className="alert error" role="alert">{error}</div>}
    {conflict && !cancelling && <button type="button" className="btn secondary full-width" disabled={busy} onClick={refresh}>Actualizar cita</button>}
    {cancelling && <Modal title="Registrar inasistencia" onClose={() => {if(!busy)setCancelling(false);}}>
      <div className="stack">
        <div className="detail-summary"><strong>{order.number}</strong><span>Cita: {dateTime(order.appointmentStart)}</span><span>Espera máxima: {dateTime(graceDeadline)}</span></div>
        <p>Confirma que el cliente no llegó después de los 10 minutos de espera. Se cancela la cita y se libera su bloque de agenda.</p>
        <p>Se conservan la orden, los equipos, los pagos y el historial. El cliente podrá reabrirla desde su seguimiento y pedir otra fecha para aprobación de la tienda.</p>
        {error && <div className="alert error" role="alert">{error}</div>}
        {conflict && <button type="button" className="btn secondary" disabled={busy} onClick={() => {setCancelling(false);refresh();}}>Cerrar y actualizar cita</button>}
        <div className="form-actions"><button type="button" className="btn secondary" disabled={busy} onClick={() => setCancelling(false)}>Volver</button><button type="button" className="btn danger" disabled={blocked || !canNoShow} onClick={() => record('no-show')}>{busy ? 'Guardando…' : 'Marcar inasistencia y cancelar cita'}</button></div>
      </div>
    </Modal>}
  </div>;
}
