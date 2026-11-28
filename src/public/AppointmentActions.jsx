import { useEffect, useRef, useState } from 'react';
import { api, dateOnly, dateTime, localDate, money } from '../lib/api';
import { useNavigationFocus } from '../lib/useNavigationFocus';
import { Badge, Field, Icon, Spinner } from '../components/UI';

const durationLabel = (minutes) => minutes >= 60 ? `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}` : `${minutes} min`;

export function AppointmentAttendanceNotice() {
  return <section className="appointment-attendance-notice" aria-label="Puntualidad de las citas en el Punto Demo">
    <Icon name="Clock" size={22}/><div><h3>Llega con anticipación a tu cita</h3><p>En el punto de encuentro del Punto Demo esperamos un máximo de <strong>10 minutos después de la hora acordada</strong>. Si no asistes dentro de ese tiempo, la tienda podrá cancelar la cita. Podrás elegir otra fecha y reabrir esta misma orden desde tu seguimiento, sin volver a escribir tus datos ni tus equipos.</p><p>Si sabes que no podrás llegar a tiempo, reagenda desde tu seguimiento antes de la cita. La nueva fecha necesita aprobación de la tienda.</p></div>
  </section>;
}

export default function AppointmentActions({ order, token, disabled = false, onOrderChange, onBusyChange, onRefresh }) {
  const appointment = order.appointment || {};
  const [editing, setEditing] = useState(null);
  const [date, setDate] = useState(localDate());
  const [slots, setSlots] = useState([]);
  const [durationMinutes, setDurationMinutes] = useState(order.durationMinutes || 0);
  const [slot, setSlot] = useState(null);
  const [step, setStep] = useState('choose');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [reloadVersion, setReloadVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [focusVersion, setFocusVersion] = useState(0);
  const [clock, setClock] = useState(() => Date.now());
  const focusRef = useRef(null);
  useNavigationFocus(focusRef, `${editing?.action || 'overview'}:${step}:${focusVersion}`, { skipInitial: true });
  const locked = disabled || busy;
  const noShow = order.bookingStatus === 'CANCELADA' && appointment.cancellationReason === 'NO_ASISTIO';
  const appointmentStart = new Date(order.appointmentStart).getTime();
  const graceDeadline = new Date(appointment.graceDeadline || appointmentStart + 10 * 60000).getTime();
  const pickupConfirmed = order.deliveryRequested && order.bookingStatus === 'APROBADA';
  const canConfirm = !order.deliveryRequested && appointment.canConfirm && !appointment.confirmedAt && clock <= appointmentStart;
  const canReschedule = appointment.canReschedule && clock < graceDeadline;
  const awaitingStore = order.bookingStatus === 'APROBADA' && order.status === 'RECIBIDO' && !appointment.arrivedAt && clock >= graceDeadline && !canConfirm && !canReschedule;

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!editing || step !== 'choose' || !date) return;
    let cancelled = false;
    setLoading(true); setLoadError(''); setSlot(null); setSlots([]);
    api(`/public/orders/${encodeURIComponent(token)}/appointment/availability?date=${encodeURIComponent(date)}`)
      .then((data) => { if (!cancelled) { setSlots((data.slots || []).filter((entry) => editing.action === 'reopen' || new Date(entry.start).getTime() !== new Date(editing.expectedAppointmentStart).getTime())); setDurationMinutes(data.durationMinutes || order.durationMinutes || 0); } })
      .catch((err) => { if (!cancelled) setLoadError(err.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [editing, date, step, token, reloadVersion]);

  const focusNext = () => setFocusVersion((version) => version + 1);
  const begin = (action) => {
    setEditing({ action, expectedAppointmentStart: order.appointmentStart, expectedAppointmentEnd: order.appointmentEnd });
    setDate(localDate()); setStep('choose'); setSlot(null); setNotice(''); setError(''); focusNext();
  };
  const cancel = () => { setEditing(null); setError(''); setLoadError(''); focusNext(); };
  const save = async (action) => {
    if (busy) return;
    if (action === 'reschedule' && !canReschedule) { setError(order.deliveryRequested ? 'El horario para cambiar esta recogida terminó. Contacta a la tienda para coordinar otro horario.' : 'El plazo para cambiar esta cita terminó. Vuelve a tu cita y contacta a la tienda para verificar la asistencia o solicitar que registre la cancelación por inasistencia.'); focusNext(); return; }
    if (action === 'confirm' && !canConfirm) { setError('La hora de tu cita ya llegó o tu puntualidad ya está confirmada. Actualiza tu cita para revisar su estado.'); focusNext(); return; }
    setBusy(true); onBusyChange?.(true); setError(''); setNotice('');
    const expected = editing || { expectedAppointmentStart: order.appointmentStart, expectedAppointmentEnd: order.appointmentEnd };
    try {
      const data = await api(`/public/orders/${encodeURIComponent(token)}/appointment`, { method: 'POST', body: {
        action, expectedAppointmentStart: expected.expectedAppointmentStart, expectedAppointmentEnd: expected.expectedAppointmentEnd,
        ...(action !== 'confirm' ? { appointmentStart: slot.start } : {})
      } });
      onOrderChange(data.order); setEditing(null); setStep('choose');
      setNotice(action === 'confirm' ? 'Avisaste a la tienda que llegarás a la hora acordada. Tu cita conserva el mismo horario.' : action === 'reopen' ? 'Reabriste tu misma orden. La nueva cita quedó pendiente de aprobación; conservamos tus datos, equipos y registros anteriores.' : 'Solicitaste la nueva cita. El bloque anterior se liberó y el nuevo horario quedó pendiente de aprobación de la tienda.');
      focusNext();
    } catch (err) { setError(err.message); focusNext(); }
    finally { setBusy(false); onBusyChange?.(false); }
  };
  const review = (event) => { event.preventDefault(); if (!slot) { setError('Selecciona una hora disponible para continuar.'); focusNext(); return; } setError(''); setStep('review'); focusNext(); };

  if (!token) return null;
  return <div className="appointment-client-actions" aria-busy={busy}>
    <div className="appointment-action-focus navigation-scroll-target" tabIndex={-1} ref={focusRef}>
      {notice && <div className="alert success" role="status"><Icon name="CircleCheck" size={21}/><p>{notice}</p></div>}
      {error && <div className="alert error" role="alert"><Icon name="CircleAlert" size={21}/><div><p>{error}</p>{!busy && <button className="btn secondary small" type="button" onClick={() => { cancel(); onRefresh?.(); }}>Actualizar mi cita</button>}</div></div>}
      {Number(order.paid) > 0 && ['CANCELADA', 'PENDIENTE'].includes(order.bookingStatus) && <div className="alert"><Icon name="Wallet" size={21}/><div><p><b>Abonos registrados: {money(order.paid)}.</b> Siguen asociados a esta misma orden y se conservan al reagendar o reabrir la cita.</p></div></div>}
      {!editing && <>
        {noShow && <div className="appointment-cancelled-note"><h4><Icon name="CalendarX" size={21}/> Cita cancelada por inasistencia</h4><p>La tienda registró que no asististe dentro de los 10 minutos de espera. Ese bloque ya está libre. Puedes reabrir esta misma orden y solicitar otra cita; tus datos, equipos, pagos y evidencias se conservan.</p></div>}
        {appointment.arrivedAt ? <p className="appointment-arrival-state"><Icon name="Check" size={20}/> {order.deliveryRequested ? 'La tienda registró la recogida de tus equipos el ' : 'La tienda registró tu llegada el '}{dateTime(appointment.arrivedAt)}</p>
          : pickupConfirmed ? <p className="appointment-arrival-state"><Icon name="CircleCheck" size={20}/> Tu recogida a domicilio está confirmada por la tienda. No necesitas confirmar asistencia. Ten listos tus equipos y estate pendiente del teléfono a la hora acordada.</p>
          : appointment.confirmedAt && order.bookingStatus === 'APROBADA' ? <p className="appointment-arrival-state"><Icon name="CircleCheck" size={20}/> Avisaste que llegarás a la hora acordada. La tienda registra la llegada cuando te recibe.</p> : null}
        {canConfirm && <p>¿Puedes llegar a la hora acordada? Confirma tu puntualidad para avisarle a la tienda o elige otra fecha si necesitas cambiarla.</p>}
        {awaitingStore && <div className="alert"><Icon name="Info" size={21}/><p>{order.deliveryRequested ? 'El horario reservado ya pasó. Contacta a la tienda para revisar la recogida a domicilio y coordinar los siguientes pasos.' : 'Ya pasó el tiempo de espera de esta cita. Contacta a la tienda para verificar tu asistencia. Si no asististe, la tienda debe registrar la cancelación; después podrás reabrir esta misma orden y solicitar otro horario desde aquí.'}</p></div>}
        <div className="appointment-action-buttons">
          {canConfirm && <button className="btn primary" type="button" disabled={locked} onClick={() => save('confirm')}>{busy ? <Spinner/> : <Icon name="CalendarCheck" size={20}/>} Confirmar que llegaré a tiempo</button>}
          {canReschedule && <button className="btn secondary" type="button" disabled={locked} onClick={() => begin('reschedule')}><Icon name="CalendarDays" size={20}/> Reagendar mi cita</button>}
          {appointment.canReopen && <button className="btn primary" type="button" disabled={locked} onClick={() => begin('reopen')}><Icon name="CalendarDays" size={20}/> Reabrir y reagendar esta orden</button>}
        </div>
      </>}
      {editing && <form className="appointment-reschedule-form" onSubmit={step === 'choose' ? review : (event) => { event.preventDefault(); void save(editing.action); }}>
        <fieldset disabled={locked}>
          <span className="eyebrow">MISMA ORDEN · {order.number}</span>
          <h4>{step === 'choose' ? editing.action === 'reopen' ? 'Elige la nueva cita para reabrir tu orden' : 'Elige otra fecha y hora' : 'Revisa el cambio de cita'}</h4>
          <p>Conservaremos tus datos y todos los equipos de esta orden. El nuevo horario necesita aprobación de la tienda.</p>
          {step === 'choose' ? <>
            <Field label="Día de la nueva cita" hint="Horarios de Villa Ejemplo (Bogotá)."><input type="date" required min={localDate()} value={date} onChange={(event) => { setDate(event.target.value); setSlot(null); setSlots([]); setLoading(Boolean(event.target.value)); setLoadError(''); setError(''); }}/></Field>
            <p className="appointment-duration">Bloque para tus equipos: <b>{durationLabel(durationMinutes)}</b>.</p>
            <div className="appointment-availability" aria-live="polite" aria-busy={loading}>
              {!date ? <p>Selecciona un día para consultar los horarios disponibles.</p> : loading ? <div className="slot-state"><Spinner/><p>Consultando los horarios disponibles…</p></div> : loadError ? <div className="alert error" role="alert"><div><p>{loadError}</p><button type="button" className="btn secondary small" onClick={() => setReloadVersion((version) => version + 1)}>Volver a consultar horarios</button></div></div> : slots.length ? <><h5>Horarios disponibles · {dateOnly(date)}</h5><div className="time-slots">{slots.map((entry) => <button className={`time-slot ${slot?.start === entry.start ? 'selected' : ''}`} type="button" key={entry.start} aria-pressed={slot?.start === entry.start} onClick={() => { setSlot(entry); setError(''); }}><Icon name="Clock" size={18}/>{entry.label || dateTime(entry.start)}{slot?.start === entry.start && <Icon name="Check" size={18}/>}</button>)}</div></> : <div className="slot-state"><Icon name="CalendarX" size={27}/><b>Sin bloques disponibles en este día</b><p>Selecciona otra fecha para encontrar un bloque completo para tus equipos.</p></div>}
            </div>
          </> : <>
            <dl className="appointment-change-summary"><div><dt>{editing.action === 'reopen' ? 'Cita cancelada' : 'Cita anterior'}</dt><dd>{dateTime(editing.expectedAppointmentStart)}</dd></div><div><dt>Nueva cita solicitada</dt><dd>{dateTime(slot.start)}<span>Hasta {dateTime(slot.end)}</span></dd></div></dl>
            <Badge tone="warning">Pendiente de aprobación al confirmar</Badge>
            <p>{editing.action === 'reopen' ? 'La cita cancelada no se vuelve a reservar. Al confirmar, reabrimos esta misma orden con el nuevo horario solicitado.' : 'Al confirmar este cambio, se libera el bloque anterior. La nueva cita sólo quedará confirmada cuando la tienda apruebe tu solicitud.'}</p>
          </>}
          {editing.action === 'reschedule' && !canReschedule && <div className="alert" role="status"><p>{order.deliveryRequested ? 'El horario para cambiar la recogida terminó. Contacta a la tienda para coordinar otro horario.' : 'El plazo para cambiar esta cita terminó. Vuelve a tu cita y contacta a la tienda para verificar tu asistencia. Si la tienda cancela por inasistencia, podrás reabrir esta misma orden.'}</p></div>}
          <div className="appointment-action-buttons"><button className="btn secondary" type="button" onClick={step === 'review' ? () => { setStep('choose'); setError(''); focusNext(); } : cancel}>{step === 'review' ? 'Cambiar horario' : editing.action === 'reopen' ? 'Volver a mi orden' : 'Mantener mi cita actual'}</button><button className="btn primary" type="submit" disabled={locked || (editing.action === 'reschedule' && !canReschedule) || (step === 'choose' && (loading || !slot || !date))}>{busy ? <><Spinner/> Guardando nueva cita…</> : step === 'choose' ? <>Revisar nueva cita <Icon name="ArrowRight" size={19}/></> : editing.action === 'reopen' ? 'Reabrir y solicitar cita' : 'Confirmar cambio de cita'}</button></div>
          {step === 'review' && <button className="btn ghost small" type="button" onClick={cancel}>Cancelar este cambio</button>}
        </fieldset>
      </form>}
    </div>
  </div>;
}
