import { useEffect, useRef, useState } from 'react';
import { useNavigationFocus } from '../lib/useNavigationFocus';
import { useScrollReveal } from '../lib/useScrollReveal';
import { useCustomerRegistration } from '../lib/useCustomerRegistration';
import { api, money, dateTime, dateOnly, whatsapp, trackingUrl, statusTone, phoneDisplay } from '../lib/api';
import { Icon, Badge, Empty, Field, Spinner, Brand } from '../components/UI';
import { PaymentPanel, PaymentMethodChoices, PAYMENT_LABELS, ReviewPanel, DeliveredReviewInvitation } from '../components/Commerce';
import PublicReviews from './PublicReviews';
import WorkWarranty, {isWarrantyActive} from './WorkWarranty';
import AppointmentActions, { AppointmentAttendanceNotice } from './AppointmentActions';
import ShopApp from '../shop/ShopApp';
import './public.css';

const DEFAULTS = { businessName: 'GAMERLAND PC', meetingPoint: 'Punto de encuentro de prueba (ubicación ficticia)', diagnosticFee: 20000, paymentKey: 'DEMO-NO-PAGAR', warrantyDays: 30, deliveryFee: 10000, phone: '0000000000' };
const blankCustomer = { firstName: '', lastName: '', phone: '', document: '', address: '' };
const createItem = () => ({ key: `${Date.now()}-${Math.random()}`, serviceId: '', device: 'Consola', brand: '', model: '', serial: '', issue: '' });
const stepNames = ['Tu equipo', 'Fecha y hora', 'Tus datos', 'Revisar solicitud'];
const statusSteps = ['RECIBIDO', 'EN PROCESO', 'FINALIZADO', 'ENTREGADO'];
const bookingLabels = { PENDIENTE: 'Solicitud pendiente', APROBADA: 'Cita aprobada', RECHAZADA: 'Solicitud rechazada', PROPUESTA: 'Nueva fecha propuesta', CANCELADA: 'Cita cancelada' };
const todayBogota = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const dateObject = (date) => new Date(`${date}T12:00:00-05:00`);
const dateLabel = (date) => new Intl.DateTimeFormat('es-CO', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/Bogota' }).format(dateObject(date));
const durationLabel = (minutes = 0) => minutes >= 60 ? `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}` : `${minutes} min`;
const hoursForDate = (date, workingHours = [], dateOverrides = []) => dateOverrides.find((entry) => entry.date === date) || workingHours.find((entry) => Number(entry.day) === dateObject(date).getUTCDay());
const scheduleTime = (value, selectedDate) => {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Por definir';
  const localDate = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'America/Bogota' }).format(date);
  return new Intl.DateTimeFormat('es-CO', { ...(localDate !== selectedDate ? { day: 'numeric', month: 'short' } : {}), hour: 'numeric', minute: '2-digit', timeZone: 'America/Bogota' }).format(date);
};

function ConsolePhoto({ loading = 'lazy' }) {
  return <img className="console-photo" src="/assets/demo-workshop.svg" width="1536" height="1024" alt="Consolas PlayStation 5, Xbox Series X y Nintendo Switch con sus controles" loading={loading}/>;
}

function AppointmentWindow({ order }) {
  if (!order.appointmentStart || !order.appointmentEnd) return null;
  const minutes = order.durationMinutes || Math.round((new Date(order.appointmentEnd) - new Date(order.appointmentStart)) / 60000);
  const pending = order.bookingStatus === 'PENDIENTE';
  const rejected = order.bookingStatus === 'RECHAZADA';
  const cancelled = order.bookingStatus === 'CANCELADA';
  const closed = ['FINALIZADO', 'ENTREGADO'].includes(order.status);
  return <div className="appointment-window" aria-label="Horario de atención">
    <strong>{cancelled ? 'Cita cancelada · bloque liberado' : pending ? 'Bloque solicitado' : rejected ? 'Horario rechazado' : closed ? 'Horario original de tu cita' : 'Bloque de atención'} · {durationLabel(minutes)}</strong>
    <dl><div><dt>Inicio</dt><dd>{dateTime(order.appointmentStart)}</dd></div><div><dt>Fin del bloque</dt><dd>{dateTime(order.appointmentEnd)}</dd></div></dl>
    <p>{cancelled ? 'Esta cita fue cancelada; este bloque ya no está reservado para tu orden.' : pending ? 'Este horario está solicitado y pendiente de aprobación; todavía no tiene una reserva confirmada.' : rejected ? 'Este horario fue rechazado y no está reservado en la agenda.' : closed ? 'Este fue el horario de atención de tu cita. El trabajo ya está finalizado; coordina su recogida si todavía no lo has recibido.' : 'Este es el tiempo reservado en la agenda.'} El plazo aproximado de entrega se indica por equipo y puede variar. Los cambios de horario y sus motivos aparecen en el historial.</p>
  </div>;
}

function Calendar({ value, onChange, blockedDates = [], workingHours = [], dateOverrides = [] }) {
  const today = todayBogota();
  const [month, setMonth] = useState((value || today).slice(0, 7));
  const [year, monthNumber] = month.split('-').map(Number);
  const firstDay = new Date(year, monthNumber - 1, 1).getDay();
  const offset = (firstDay + 6) % 7;
  const days = new Date(year, monthNumber, 0).getDate();
  const monthName = new Intl.DateTimeFormat('es-CO', { month: 'long', year: 'numeric' }).format(new Date(year, monthNumber - 1, 1));
  const changeMonth = (direction) => {
    const next = new Date(year, monthNumber - 1 + direction, 1);
    setMonth(`${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`);
  };
  return <div className="public-calendar">
    <div className="calendar-heading"><button className="btn ghost small" type="button" disabled={month <= today.slice(0, 7)} onClick={() => changeMonth(-1)} aria-label="Mes anterior"><Icon name="ChevronLeft" size={18}/></button><strong>{monthName}</strong><button className="btn ghost small" type="button" onClick={() => changeMonth(1)} aria-label="Mes siguiente"><Icon name="ChevronRight" size={18}/></button></div>
    <div className="calendar-grid" aria-label="Selecciona el día"><div className="calendar-weekday">Lun</div><div className="calendar-weekday">Mar</div><div className="calendar-weekday">Mié</div><div className="calendar-weekday">Jue</div><div className="calendar-weekday">Vie</div><div className="calendar-weekday">Sáb</div><div className="calendar-weekday">Dom</div>
      {Array.from({ length: offset }, (_, i) => <span key={`empty-${i}`}/>)}
      {Array.from({ length: days }, (_, i) => {
        const date = `${month}-${String(i + 1).padStart(2, '0')}`;
        const hours = hoursForDate(date, workingHours, dateOverrides);
        const disabled = date < today || blockedDates.includes(date) || !hours?.enabled;
        return <button key={date} type="button" className={`calendar-day ${date === value ? 'selected' : ''} ${date === today ? 'today' : ''}`} disabled={disabled} aria-label={`${dateLabel(date)}${disabled ? ' · No disponible' : ''}`} aria-pressed={date === value} onClick={() => onChange(date)}>{i + 1}</button>;
      })}
    </div><div className="calendar-legend"><span><i className="legend-dot"/> Fecha seleccionada</span><span><i className="legend-unavailable"/> No disponible</span></div>
  </div>;
}

function UnavailableTimes({ ranges, date }) {
  if (!ranges.length) return null;
  return <section className="unavailable-times" aria-labelledby="unavailable-times-heading">
    <h4 id="unavailable-times-heading"><Icon name="CalendarX" size={20}/> Horarios no disponibles</h4>
    <p>En estos intervalos no se reciben citas. Elige uno de los botones de horarios disponibles.</p>
    <ul>{ranges.map((range, index) => <li key={`${range.start}-${range.end}-${index}`}><span>No disponible</span><p>De <time dateTime={range.start}>{scheduleTime(range.start, date)}</time> a <time dateTime={range.end}>{scheduleTime(range.end, date)}</time></p></li>)}</ul>
  </section>;
}

function Booking({ config, initialServiceId, onBack, onTrack }) {
  const { settings, services } = config;
  const rate = Number(settings.paymentSurchargePercent ?? 5);
  const [step, setStep] = useState(0);
  const [items, setItems] = useState([{ ...createItem(), serviceId: initialServiceId || '' }]);
  const [date, setDate] = useState(todayBogota());
  const [slot, setSlot] = useState(null);
  const [slots, setSlots] = useState([]);
  const [blockedRanges, setBlockedRanges] = useState([]);
  const [slotLoading, setSlotLoading] = useState(false);
  const [slotError, setSlotError] = useState('');
  const { customer, changeCustomer, lookup, lookupBusy, lookupStatus, findCustomer, customerConfirmed, confirmCustomer, confirmationBusy, confirmationMessage, confirmationError, readyToContinue } = useCustomerRegistration({ active: step === 2, initialCustomer: blankCustomer });
  const [deliveryRequested, setDeliveryRequested] = useState(false);
  const [deliveryNotes, setDeliveryNotes] = useState('');
  const [deliveryNeighborhood,setDeliveryNeighborhood]=useState('');
  const [urbanConfirmed, setUrbanConfirmed] = useState(false);
  const [consent, setConsent] = useState(false);
  const [paymentChannel, setPaymentChannel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(null);
  const [copied, setCopied] = useState(false);
  const stepRef = useRef(null);
  const serviceIds = items.map((item) => item.serviceId).filter(Boolean).join(',');
  const duration = items.reduce((sum, item) => sum + Number(services.find((service) => String(service.id) === String(item.serviceId))?.durationMinutes || 0), 0);
  const selectedHours = hoursForDate(date, settings.workingHours, settings.dateOverrides);
  const contactEditable = !lookupBusy && !confirmationBusy && ['found', 'new'].includes(lookupStatus);
  useEffect(() => {
    if (!serviceIds || step !== 1) return;
    let cancelled = false;
    setSlotLoading(true); setSlotError(''); setSlot(null); setBlockedRanges([]);
    api(`/public/availability?date=${date}&serviceIds=${encodeURIComponent(serviceIds)}`).then((data) => { if (!cancelled) { setSlots(data.slots || []); setBlockedRanges(data.blockedRanges || []); } }).catch((err) => { if (!cancelled) { setSlotError(err.message); setSlots([]); setBlockedRanges([]); } }).finally(() => { if (!cancelled) setSlotLoading(false); });
    return () => { cancelled = true; };
  }, [date, serviceIds, step]);
  useNavigationFocus(stepRef, success ? `success:${success.number}` : `step:${step}`, { skipInitial: true });
  const updateItem = (key, field, value) => setItems((old) => old.map((item) => item.key === key ? { ...item, [field]: value } : item));
  const advance = (event) => {
    event.preventDefault(); setError('');
    if (step === 0 && items.some((item) => !item.serviceId || !item.device.trim() || !item.issue.trim())) { setError('Selecciona un servicio y describe qué sucede con cada equipo.'); return; }
    if (step === 1 && !slot) { setError('Selecciona un horario disponible para continuar.'); return; }
    if (step === 2 && !readyToContinue) { setError(confirmationBusy ? 'Espera un momento mientras guardamos tus datos.' : lookupBusy ? 'Espera un momento mientras buscamos tu documento.' : lookupStatus === 'error' ? 'Vuelve a buscar tu documento antes de continuar.' : 'Revisa tus datos y pulsa “Confirmar y guardar mis datos” antes de continuar.'); return; }
    if (step === 2 && deliveryRequested && !deliveryNeighborhood.trim()) { setError('Escribe el barrio de recogida y entrega para continuar.'); return; }
    if (step === 2 && deliveryRequested && !urbanConfirmed) { setError('Confirma que tu dirección está en Villa Ejemplo urbana, fuera de Barrio Ejemplo, veredas y afueras.'); return; }
    setStep((old) => Math.min(old + 1, 3));
  };
  const submit = async (event) => {
    event.preventDefault(); if (!consent) { setError('Autoriza el uso de tus datos para gestionar tu solicitud.'); return; }
    if (!paymentChannel) { setError('Elige efectivo, llave Bre-B / QR o link de pago antes de enviar tu solicitud.'); return; }
    if (deliveryRequested && (!customer.address.trim() || !deliveryNeighborhood.trim())) { setError('Completa la dirección y el barrio del domicilio en el paso de tus datos.'); return; }
    setBusy(true); setError('');
    try {
      const data = await api('/public/bookings', { method: 'POST', body: { customer: { firstName: customer.firstName.trim(), lastName: customer.lastName.trim(), document: customer.document.trim(), phone: customer.phone.trim(), address: customer.address.trim() }, items: items.map(({ key, ...item }) => ({ ...item, serviceId: Number(item.serviceId) })), appointmentStart: slot.start, deliveryRequested, deliveryAddress: deliveryRequested ? customer.address.trim() : '', deliveryNeighborhood: deliveryRequested ? deliveryNeighborhood.trim() : '', deliveryNotes: deliveryRequested ? deliveryNotes.trim() : '', paymentChannel, consent: true } });
      setSuccess({ ...data.order, trackingToken: data.trackingToken || data.order.trackingToken });
    } catch (err) { setError(err.status === 409 ? 'Este horario acaba de ocuparse. Regresa al paso de fecha y elige otro horario.' : err.message); } finally { setBusy(false); }
  };
  if (success) {
    const link = trackingUrl(success, settings);
    return <main className="public-shell booking-shell"><section className="booking-success card" ><span className="success-symbol"><Icon name="Check" size={32}/></span><span className="eyebrow">SOLICITUD ENVIADA</span><h1 ref={stepRef} className="navigation-scroll-target" tabIndex={-1}>¡Tu equipo está un paso más cerca de volver al juego!</h1><p>Recibimos tu solicitud. La tienda debe aprobarla antes de que la cita quede confirmada.</p><div className="success-order"><span>Número de orden</span><strong>{success.number}</strong><Badge tone="warning">Pendiente de aprobación</Badge></div><p className="muted">Fecha solicitada: <strong>{dateTime(success.appointmentStart || slot.start)}</strong>. Te contactaremos si necesitamos proponerte otro horario.</p>{deliveryRequested && <p className="muted"><strong>Domicilio solicitado:</strong> {customer.address} · Barrio: {deliveryNeighborhood}.</p>}<div className="alert"><Icon name="Link" size={20}/><div><strong>Guarda tu enlace de seguimiento</strong><p>Con él podrás confirmar que llegarás a tiempo, reagendar tu cita y revisar el avance del trabajo y tus evidencias. Mantén este enlace privado.</p><input aria-label="Enlace privado de seguimiento" value={link} readOnly onFocus={(event) => event.target.select()}/></div></div><div className="success-actions"><button className="btn primary" onClick={() => onTrack(success.trackingToken)}>Ver mi solicitud <Icon name="ArrowRight" size={18}/></button><button className="btn secondary" onClick={async () => { try { await navigator.clipboard.writeText(link); setCopied(true); } catch { setCopied(false); } }}>{copied ? 'Enlace copiado' : 'Copiar enlace'} <Icon name={copied ? 'Check' : 'Copy'} size={17}/></button></div><p className="booking-payment"><strong>Medio elegido: {PAYMENT_LABELS[success.paymentChannel || paymentChannel]}.</strong> Aún no debes pagar: espera la aprobación del taller. Después, la revisión será de <strong>{money(settings.diagnosticFee)}</strong>, abonable al total. Recomendamos pagar por llave Bre-B y enviar el pantallazo por WhatsApp; si elegiste efectivo, pagas al entregar el equipo. El link de pago agrega el {rate}% de recargo. Si el taller confirma el precio, también podrás abonar o pagar el total.</p><ReceiptAndPickupNotice deliveryRequested={deliveryRequested}/><button className="btn ghost" onClick={onBack}>Volver al inicio</button></section></main>;
  }
  return <main className="public-shell booking-shell"><button className="public-back btn ghost small" disabled={busy || confirmationBusy} onClick={onBack}><Icon name="ArrowLeft" size={17}/> Volver al inicio</button><div className="booking-heading"><span className="eyebrow">VAMOS A PONERLO A PUNTO</span><h1 className="navigation-scroll-target" tabIndex={-1}>Agenda tu servicio</h1><p>Completa estos 4 pasos para solicitar una cita. El taller revisará tu solicitud y te confirmará el horario antes de que debas pagar.</p></div>
    <ol className="booking-steps">{stepNames.map((name, index) => <li key={name} className={`${index === step ? 'current' : ''} ${index < step ? 'done' : ''}`} aria-current={index === step ? 'step' : undefined}><span>{index < step ? <Icon name="Check" size={15}/> : index + 1}</span><strong>{name}</strong></li>)}</ol>
    <div className="booking-layout"><form className="booking-panel card" aria-busy={busy || confirmationBusy} onSubmit={step === 3 ? submit : advance} >
      {error && <div className="alert error" role="alert">{error}</div>}
      <fieldset className="booking-fieldset" disabled={busy || confirmationBusy}>
      {step === 0 && <><div className="step-title navigation-scroll-target" ref={stepRef} tabIndex={-1}><span className="step-kicker">Paso 1 de 4</span><h2>¿Qué equipo traes?</h2><p>Elige el tipo de equipo y el servicio. Después, cuéntanos qué sucede. Puedes agregar más equipos a la misma solicitud.</p></div>{items.map((item, index) => <section className="equipment-form" key={item.key}><div className="equipment-title"><strong><Icon name={item.device === 'Control' ? 'Gamepad2' : 'Monitor'} size={18}/> Equipo {index + 1}</strong>{items.length > 1 && <button className="btn ghost small remove-equipment" type="button" aria-label={`Eliminar equipo ${index + 1}`} onClick={() => setItems((old) => old.filter((entry) => entry.key !== item.key))}><Icon name="Trash2" size={20}/> Quitar</button>}</div><div className="grid-2"><Field label="Tipo de equipo"><select required value={item.device} onChange={(event) => updateItem(item.key, 'device', event.target.value)}><option>Consola</option><option>Control</option><option>Accesorio</option><option>Otro</option></select></Field><Field label="Servicio que necesitas"><select required value={item.serviceId} onChange={(event) => updateItem(item.key, 'serviceId', event.target.value)}><option value="">Selecciona un servicio</option>{services.map((service) => <option key={service.id} value={service.id}>{service.name} · {durationLabel(service.durationMinutes)}</option>)}</select></Field><Field label="Marca (opcional)"><input value={item.brand} placeholder="Ej. Sony, Microsoft, Nintendo" maxLength={80} onChange={(event) => updateItem(item.key, 'brand', event.target.value)}/></Field><Field label="Modelo (opcional)"><input value={item.model} placeholder="Ej. PlayStation 5" maxLength={100} onChange={(event) => updateItem(item.key, 'model', event.target.value)}/></Field></div><ServicePreview service={services.find((service) => String(service.id) === String(item.serviceId))}/><Field label="¿Qué sucede con tu equipo?" hint="Describe la falla o el mantenimiento que necesitas."><textarea required rows={3} value={item.issue} maxLength={2000} placeholder="Cuéntanos qué has notado…" onChange={(event) => updateItem(item.key, 'issue', event.target.value)}/></Field><Field label="Número de serie (opcional)"><input value={item.serial} maxLength={100} placeholder="Si lo tienes a mano" onChange={(event) => updateItem(item.key, 'serial', event.target.value)}/></Field></section>)}<button className="btn secondary add-equipment" type="button" disabled={items.length >= 10} onClick={() => setItems((old) => [...old, createItem()])}><Icon name="Plus" size={18}/> Agregar otro equipo</button>{!services.length && <div className="alert warning">Estamos preparando el catálogo de servicios. Intenta nuevamente más tarde.</div>}</>}
      {step === 1 && <><div className="step-title navigation-scroll-target" ref={stepRef} tabIndex={-1}><span className="step-kicker">Paso 2 de 4</span><h2>Elige el día y la hora de tu cita</h2><p className="schedule-instruction">Primero selecciona un día en el calendario. Después elige uno de los horarios disponibles.</p><p>La cita tendrá un bloque de atención de <strong>{durationLabel(duration)}</strong> para los servicios seleccionados. Este bloque no representa el plazo de entrega del trabajo.</p></div><div className="schedule-picker"><Calendar value={date} onChange={setDate} blockedDates={settings.blockedDates || []} workingHours={settings.workingHours || []} dateOverrides={settings.dateOverrides || []}/><div className="schedule-slots"><h3>{dateLabel(date)}</h3>{selectedHours?.enabled && !(settings.blockedDates || []).includes(date) ? <p className="schedule-hours">Horario de atención: <strong>{scheduleTime(`${date}T${selectedHours.start}:00-05:00`, date)} a {scheduleTime(`${date}T${selectedHours.end}:00-05:00`, date)}</strong></p> : <p className="schedule-hours">Este día no recibe citas. Selecciona otra fecha disponible.</p>}<span className="muted">Horarios de Villa Ejemplo (Bogotá)</span>{slotLoading ? <div className="slot-state"><Spinner/><p>Consultando disponibilidad…</p></div> : slotError ? <div className="alert error" role="alert">{slotError}</div> : slots.length ? <div className="time-slots">{slots.map((entry) => <button className={`time-slot ${slot?.start === entry.start ? 'selected' : ''}`} type="button" key={entry.start} onClick={() => setSlot(entry)} aria-pressed={slot?.start === entry.start}><Icon name="Clock" size={16}/>{entry.label || new Intl.DateTimeFormat('es-CO', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Bogota' }).format(new Date(entry.start))}{slot?.start === entry.start && <Icon name="Check" size={16}/>}</button>)}</div> : <div className="slot-state"><Icon name="CalendarX" size={30}/><strong>Sin bloques disponibles</strong><p>Prueba otro día para encontrar un espacio que alcance para tus equipos.</p></div>}{!slotLoading && !slotError && <UnavailableTimes ranges={blockedRanges} date={date}/>}</div></div><AppointmentAttendanceNotice/><div className="inline-note"><Icon name="Info" size={18}/><p>Tu cita se confirma cuando el taller apruebe la solicitud. Trabajamos con cuidado y sin afán: una reparación puede requerir varios días, según el diagnóstico y los repuestos.</p></div></>}
      {step === 2 && <><div className="step-title navigation-scroll-target" ref={stepRef} tabIndex={-1}><span className="step-kicker">Paso 3 de 4</span><h2>Escribe tus datos de contacto</h2><p>No necesitas contraseña. Tus datos nos permiten identificar tu equipo y contactarte.</p></div><div className="lookup-box"><h3><Icon name="UserRound" size={18}/> ¿Ya nos has visitado?</h3><p>Escribe sólo tu número de documento. Si ya eres cliente, completaremos tus datos, incluido tu teléfono. Si es tu primera vez, podrás completar el formulario después de la búsqueda.</p><Field label="Número de documento"><input required inputMode="numeric" autoComplete="off" value={customer.document} minLength={3} maxLength={25} placeholder="Sin puntos ni espacios" onChange={(event) => changeCustomer('document', event.target.value)}/></Field><button type="button" className="btn secondary small" disabled={lookupBusy || confirmationBusy} onClick={findCustomer}>{lookupBusy ? <Spinner/> : <Icon name="Search" size={16}/>} Buscar mi documento</button>{lookup && <p className={`lookup-result customer-lookup-notice ${lookupStatus}`} role={lookupStatus === 'error' ? 'alert' : 'status'}>{lookupStatus === 'found' && <Icon name="CircleCheck" size={22}/>}<span>{lookup}</span></p>}</div><Field label="Teléfono de WhatsApp" hint="Se completa al encontrar tu documento. Puedes corregirlo si cambió."><input disabled={!contactEditable} required type="tel" autoComplete="tel" value={customer.phone} minLength={7} maxLength={25} placeholder="Ej. 12025550134" onChange={(event) => changeCustomer('phone', event.target.value)}/></Field><div className="grid-2"><Field label="Nombre"><input disabled={!contactEditable} required autoComplete="given-name" maxLength={80} value={customer.firstName} placeholder="Tu nombre" onChange={(event) => changeCustomer('firstName', event.target.value)}/></Field><Field label="Apellido"><input disabled={!contactEditable} required autoComplete="family-name" maxLength={80} value={customer.lastName} placeholder="Tu apellido" onChange={(event) => changeCustomer('lastName', event.target.value)}/></Field></div><Field label={deliveryRequested ? 'Dirección de recogida y entrega' : 'Dirección (opcional)'}><input disabled={!contactEditable} required={deliveryRequested} autoComplete="street-address" value={customer.address} maxLength={250} placeholder="Calle, número y complemento" onChange={(event) => {changeCustomer('address', event.target.value);setUrbanConfirmed(false);}}/></Field><p className="customer-data-hint">Puedes corregir tu nombre, apellido, WhatsApp o dirección. Revisa que los datos estén correctos y pulsa “Confirmar y guardar mis datos”. Se guardan de inmediato en tu mismo registro, sin esperar a enviar toda la solicitud.</p><div className="customer-data-confirmation"><button type="button" className="btn secondary" disabled={!contactEditable} onClick={() => { setError(''); void confirmCustomer(); }}>{confirmationBusy ? <><Spinner/> Guardando tus datos…</> : <><Icon name={customerConfirmed ? 'CircleCheck' : 'Save'} size={20}/> Confirmar y guardar mis datos</>}</button><p className="customer-save-consent">Al confirmar, autorizas a {settings.businessName} a guardar tus datos para gestionar tus solicitudes y contactarte.</p>{confirmationMessage && <p className="customer-save-result" role="status"><Icon name="CircleCheck" size={21}/><span>{confirmationMessage}</span></p>}{confirmationError && <p className="customer-save-result error" role="alert"><Icon name="CircleAlert" size={21}/><span>{confirmationError}</span></p>}</div><div className={`delivery-option ${deliveryRequested ? 'active' : ''}`}><label className="checkbox-row"><input type="checkbox" checked={deliveryRequested} onChange={(event) => { setDeliveryRequested(event.target.checked); setUrbanConfirmed(false); }}/><div><strong><Icon name="Truck" size={19}/> Quiero recogida y entrega a domicilio</strong><span>{money(settings.deliveryFee)} ida y vuelta · Solo Villa Ejemplo urbana</span></div></label>{deliveryRequested ? <div className="delivery-details"><Field label="Barrio de recogida y entrega" hint="Escribe el barrio por separado para que la tienda ubique tu domicilio."><input required maxLength={120} aria-label="Barrio de recogida y entrega" autoComplete="address-level3" value={deliveryNeighborhood} onChange={(event)=>{setDeliveryNeighborhood(event.target.value);setUrbanConfirmed(false);}} placeholder="Ej. Centro, Santa Rita"/></Field><p>La cobertura excluye <strong>Barrio Ejemplo, veredas y afueras</strong>. La tienda confirmará tu dirección al aprobar la solicitud.</p>{customer.address.trim() && <a className="text-link" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${customer.address}, ${deliveryNeighborhood}, Villa Ejemplo, Colombia`)}`}><Icon name="MapPin" size={16}/> Revisar dirección en Google Maps <Icon name="ArrowUpRight" size={15}/></a>}<Field label="Indicaciones para el domicilio (opcional)"><textarea rows={2} maxLength={1000} value={deliveryNotes} onChange={(event) => setDeliveryNotes(event.target.value)} placeholder="Ej. número de apartamento, punto de referencia"/></Field><label className="checkbox-row urban-confirmation"><input required type="checkbox" checked={urbanConfirmed} onChange={(event) => setUrbanConfirmed(event.target.checked)}/><span>Confirmo que la dirección está en Villa Ejemplo urbana y no está en Barrio Ejemplo, veredas ni afueras.</span></label></div> : <div className="meeting-details"><Icon name="MapPin" size={19}/><p><strong>Punto de encuentro de tu cita</strong><br/>Coordinamos día y hora para entregar o recoger tus equipos. No tenemos un local comercial en este punto.<br/>{settings.meetingPoint.replace(/[.\s]+$/, "")}.</p></div>}</div></>}
      {step === 3 && <><div className="step-title navigation-scroll-target" ref={stepRef} tabIndex={-1}><span className="step-kicker">Paso 4 de 4</span><h2>Revisa y envía tu solicitud</h2><p>Comprueba los equipos, el horario y tus datos. Marca la autorización al final y pulsa “Enviar solicitud”. La cita necesita aprobación del taller.</p></div><div className="review-section"><div className="review-heading"><h3>Equipos y servicios</h3><button type="button" className="text-button" onClick={() => setStep(0)}>Editar</button></div>{items.map((item, index) => <div className="review-item" key={item.key}><span className="review-number">{index + 1}</span><div><strong>{[item.device, item.brand, item.model].filter(Boolean).join(' · ')}</strong><p>{services.find((service) => String(service.id) === String(item.serviceId))?.name}</p><span className="muted">{item.issue}</span></div></div>)}</div><div className="review-section"><div className="review-heading"><h3>Tu cita</h3><button type="button" className="text-button" onClick={() => setStep(1)}>Editar</button></div><p><Icon name="CalendarDays" size={18}/> {dateTime(slot?.start)}</p><p><Icon name="Clock" size={18}/> Bloque de atención de la cita: {durationLabel(duration)}</p><Badge tone="warning">Requiere aprobación de la tienda</Badge></div><div className="review-section"><div className="review-heading"><h3>Contacto y entrega</h3><button type="button" className="text-button" onClick={() => setStep(2)}>Editar</button></div><p><Icon name="UserRound" size={18}/> {customer.firstName} {customer.lastName}</p><p><Icon name="Phone" size={18}/> {phoneDisplay(customer.phone)}</p><p><Icon name={deliveryRequested ? 'Truck' : 'MapPin'} size={18}/> {deliveryRequested ? `${customer.address} · Barrio: ${deliveryNeighborhood} · Domicilio ida y vuelta: ${money(settings.deliveryFee)}` : settings.meetingPoint}</p></div><BookingPaymentInstructions settings={settings} paymentChannel={paymentChannel} onChange={setPaymentChannel}/><ReceiptAndPickupNotice deliveryRequested={deliveryRequested}/><label className="checkbox-row consent-row"><input required type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)}/><span>Autorizo a {settings.businessName} a guardar mis datos de contacto y los datos de mis equipos para gestionar esta solicitud, mis trabajos y su garantía. He leído la información de revisión y entrega.</span></label></>}
      <div className="booking-actions">{step > 0 ? <button className="btn secondary" type="button" disabled={busy || confirmationBusy} onClick={() => { setError(''); setStep((old) => old - 1); }}><Icon name="ArrowLeft" size={17}/> Anterior</button> : <span/>}<button type="submit" className="btn primary" disabled={busy || confirmationBusy || (step === 0 && !services.length) || (step === 2 && !readyToContinue)}>{busy ? <><Spinner/> Enviando solicitud…</> : step === 3 ? <>Enviar solicitud <Icon name="Send" size={17}/></> : <>{["Elegir fecha y hora", "Continuar con mis datos", "Revisar mi solicitud"][step]} <Icon name="ArrowRight" size={20}/></>}</button></div>
      </fieldset>
    </form><aside className="booking-aside"><div className="booking-summary"><span className="eyebrow">TU PRÓXIMA PARTIDA</span><h3>En buenas manos.</h3><p>Nos encargamos de tu equipo para que tú te encargues de jugar.</p><dl><div><dt><Icon name="Gamepad2" size={18}/> Equipos</dt><dd>{items.length}</dd></div><div><dt><Icon name="Clock" size={18}/> Bloque de cita</dt><dd>{duration ? durationLabel(duration) : 'Por definir'}</dd></div><div><dt><Icon name="ShieldCheck" size={18}/> Garantía del servicio</dt><dd>Cobertura al confirmar</dd></div></dl><div className="aside-foot"><Icon name="MessageCircle" size={21}/><p>Te mantenemos al tanto del avance de tu trabajo por WhatsApp.</p></div></div><p className="aside-privacy"><Icon name="LockKeyhole" size={15}/> Tus datos y evidencias se consultan mediante verificación o enlace privado.</p></aside></div>
  </main>;
}

function BookingPaymentInstructions({ settings, paymentChannel, onChange }) {
  const rate = Number(settings.paymentSurchargePercent ?? 5);
  const revisionWithLink = Math.round(Number(settings.diagnosticFee) * (1 + rate / 100));
  return <section className="booking-payment-choice" aria-labelledby="booking-payment-title">
    <h3 id="booking-payment-title">¿Cómo pagarás cuando aprobemos tu cita?</h3>
    <p>Debes elegir un medio para enviar la solicitud. Esta elección no realiza un cobro. <strong>No pagues antes de la aprobación del taller.</strong></p>
    <PaymentMethodChoices settings={settings} value={paymentChannel} onChange={onChange} name="booking-payment-channel"/>
    <div className="diagnostic-notice"><Icon name="Info" size={23}/><div><h3>Revisión abonable: {money(settings.diagnosticFee)}</h3><p><strong>Al recibir tus equipos, el abono de revisión de {money(settings.diagnosticFee)} es obligatorio antes de empezar a trabajar, salvo autorización expresa de la tienda.</strong> Después de aprobar la cita, puedes abonarlo por la llave Bre-B <strong>{settings.paymentKey}</strong> o por QR y enviar el pantallazo por WhatsApp para verificarlo, o pagarlo en efectivo al recibir tus equipos en el taller. Recomendamos la llave o el QR. Por link de pago, la revisión suma {money(revisionWithLink)}, incluido el {rate}% de recargo.</p><p>El precio final del trabajo se confirma según el diagnóstico, los repuestos y la mano de obra. Si el precio ya está confirmado, podrás hacer abonos o pagar el total. Confirmar un precio no autoriza por sí solo iniciar sin la revisión abonada: esa excepción sólo la puede autorizar expresamente la tienda.</p></div></div>
  </section>;
}

function ReceiptAndPickupNotice({ deliveryRequested = false }) {
  return <>{!deliveryRequested && <AppointmentAttendanceNotice/>}<section className="receipt-pickup-notice" aria-label="Recepción y recogida del equipo"><h3><Icon name="Camera" size={21}/> Revisamos tu equipo al recibirlo</h3><p>Antes de intervenir cada equipo, el taller revisa su estado y publica notas y fotos de recepción. Podrás consultarlas en tu enlace privado de seguimiento. Las fotos quedan en la web; el aviso por WhatsApp te lleva a ese enlace.</p><p><strong>Recoge tu equipo dentro de los 30 días siguientes a la finalización del trabajo.</strong> Te mostraremos la fecha límite en el seguimiento para que puedas coordinar la recogida.</p></section></>;
}

function ItemIntake({ item }) {
  const intake = item.intake;
  const shared = intake?.status === 'COMPARTIDA';
  return <section className="item-intake" aria-label={'Revisión de recepción del equipo ' + item.code}>
    <div className="item-intake-heading"><h4><Icon name="Camera" size={20}/> Revisión al recibir tu equipo</h4><Badge tone={shared ? 'success' : 'warning'}>{shared ? 'Recepción publicada' : 'Pendiente de publicar'}</Badge></div>
    {shared ? <>{intake.sharedAt && <time dateTime={intake.sharedAt}>Publicado: {dateTime(intake.sharedAt)}</time>}{intake.notes && <p className="item-intake-notes">{intake.notes}</p>}{intake.photos?.length > 0 && <div className="intake-photo-grid">{intake.photos.map(photo => <figure key={photo.id}><a href={photo.url} target="_blank" rel="noreferrer" aria-label={photo.caption ? 'Abrir foto de recepción: ' + photo.caption : 'Abrir foto del equipo al recibirlo'}><img src={photo.url} alt={photo.caption || 'Estado del equipo al recibirlo en GAMERLAND PC'} loading="lazy"/></a><figcaption>{photo.caption && <span>{photo.caption}</span>}{photo.createdAt && <time dateTime={photo.createdAt}>Foto: {dateTime(photo.createdAt)}</time>}</figcaption></figure>)}</div>}<p className="intake-explanation">Estas evidencias corresponden a la revisión antes de intervenir el equipo. Las notas y fotos publicadas quedan disponibles aquí mediante tu enlace privado.</p></> : <p>El taller revisará el equipo al recibirlo y compartirá sus notas y fotos antes de intervenirlo. En este espacio verás la revisión cuando esté publicada.</p>}
  </section>;
}

function PickupNotice({ order, whatsappLink }) {
  if (!order.finalizedAt || order.status === 'ENTREGADO') return null;
  return <section className="pickup-deadline card" aria-label="Plazo de recogida"><h3><Icon name="CalendarDays" size={22}/> Coordina la recogida de tu equipo</h3><p>El trabajo finalizó el <strong>{dateTime(order.finalizedAt)}</strong>. El plazo máximo de recogida es de <strong>30 días desde la finalización</strong>.</p>{order.pickupDeadline && <p className="pickup-deadline-date">Fecha límite: <strong>{dateOnly(order.pickupDeadline)}</strong></p>}<p>{order.deliveryRequested ? 'Coordina con el taller la entrega a domicilio dentro de este plazo.' : 'Coordina con el taller la entrega en el punto de encuentro.'}</p>{whatsappLink && <a className="btn secondary" href={whatsappLink} target="_blank" rel="noreferrer"><Icon name="MessageCircle" size={20}/> Coordinar por WhatsApp</a>}</section>;
}

function ItemTimeline({ item }) {
  const complexity = { BASICA: 'Básica', MEDIA: 'Media', ALTA: 'Alta' }[item.complexity];
  if (!complexity && item.estimatedDays == null && !item.timelineNotes) return null;
  return <div className="item-estimate">{complexity && <span className="item-complexity">Complejidad: <strong>{complexity}</strong></span>}{item.estimatedDays != null && <p><Icon name="CalendarClock" size={14}/><strong>Plazo aproximado:</strong> {Number(item.estimatedDays) === 0 ? 'mismo día' : `aprox. ${item.estimatedDays} ${Number(item.estimatedDays) === 1 ? 'día' : 'días'} desde la recepción`}</p>}{item.timelineNotes && <p className="item-timeline-description">{item.timelineNotes}</p>}</div>;
}

function workNextStep(order) {
  const activeWarranties=(order.warranties || []).filter(isWarrantyActive);
  if(activeWarranties.length) return {title:'Orden en atención por garantía',description:`Hay ${activeWarranties.length} atención(es) de garantía en curso. Consulta su nueva recepción, revisión, fotos y avances. El trabajo original y sus pagos se conservan.`,target:'orden-garantia',action:'Ver seguimiento de garantía'};
  if (order.bookingStatus === 'CANCELADA') return { title: order.appointment?.canReopen ? 'Reabre tu orden con otra cita' : 'Tu cita fue cancelada', description: order.appointment?.canReopen ? 'Puedes elegir otro día y hora sin registrar de nuevo tus datos ni tus equipos. La tienda revisará la nueva cita; el horario anterior ya está libre.' : 'La cita ya no ocupa un bloque en la agenda. Consulta el motivo de la cancelación y contacta con la tienda si necesitas ayuda.', target: 'orden-cita', action: 'Revisar mi cita' };
  if (order.bookingStatus === 'PROPUESTA') return { title: 'Confirma el nuevo horario', description: 'La tienda propuso otra disponibilidad. Revisa la cita y acepta el horario si te funciona.', target: 'orden-cita', action: 'Revisar horario' };
  if (order.bookingStatus === 'RECHAZADA') return { title: 'Coordina una nueva disponibilidad', description: 'Esta solicitud no tiene una cita reservada. Habla con la tienda o envía una nueva solicitud.' };
  if (order.bookingStatus === 'PENDIENTE') return { title: 'Espera la aprobación de la tienda', description: 'Recibimos tu solicitud. Aún no debes pagar ni entregar tus equipos; te avisaremos cuando la cita esté aprobada.' };
  if (order.status === 'ENTREGADO') return { title: 'Tu orden fue entregada', description: 'Puedes consultar tus evidencias, descargar el comprobante y dejar una reseña de tu experiencia.', target: 'orden-pagos', action: 'Ver comprobante y pago' };
  if (order.status === 'FINALIZADO') return { title: 'Tu trabajo está listo', description: 'Revisa el total actualizado y coordina la recogida con la tienda. El plazo máximo es de 30 días desde la finalización.', target: 'orden-pagos', action: 'Revisar saldo' };
  if (order.status === 'EN PROCESO') {
    const pendingIntakes = (order.items || []).filter((item) => item.intake?.status !== 'COMPARTIDA').length;
    return pendingIntakes ? { title: 'Revisamos los equipos pendientes de recepción', description: 'Los equipos incorporados a esta orden se revisan antes de intervenirlos. Aquí publicaremos sus notas y fotos.', target: 'orden-equipos', action: 'Ver mis equipos' } : { title: 'Estamos trabajando en tus equipos', description: 'Consulta las notas y fotos del avance. Los plazos son aproximados y pueden variar según el diagnóstico y los repuestos.', target: 'orden-avances', action: 'Ver últimos avances' };
  }
  return { title: 'Prepara la entrega de tus equipos', description: order.startWithoutDeposit ? 'La cita está aprobada y la tienda autorizó iniciar sin el abono de revisión. Consulta los detalles de la recepción y los pagos.' : 'La cita está aprobada. Al recibir los equipos, la revisión es obligatoria antes de empezar, salvo autorización expresa de la tienda.', target: 'orden-pagos', action: 'Consultar revisión y pago' };
}

function OrderEquipment({ order }) {
  return <section id="orden-equipos" className="card track-equipment navigation-scroll-target" tabIndex={-1} aria-labelledby="order-equipment-title">
    <div className="section-title"><h3 id="order-equipment-title">Equipos de esta orden</h3><span className="track-count">{order.items?.length || 0}</span></div>
    <p className="equipment-timeline-note">Cada equipo tiene su código, revisión y evidencias. El plazo de entrega es aproximado y puede variar; el bloque de tu cita organiza la agenda.</p>
    {(order.items || []).map((item, index) => <article key={item.id || item.code} className="track-device">
      <span className="device-symbol"><Icon name={item.device === 'Control' ? 'Gamepad2' : 'Monitor'} size={23}/></span>
      <div className="track-device-content"><span className="track-device-number">Equipo {index + 1} · {item.code}</span><h4>{[item.device, item.brand, item.model].filter(Boolean).join(' · ')}</h4><p className="track-device-service">{item.serviceName || item.service?.name}</p>
        {(item.issue || item.notes) && <dl className="track-device-notes">{item.issue && <div><dt>Solicitud</dt><dd>{item.issue}</dd></div>}{item.notes && <div><dt>Nota de la tienda</dt><dd>{item.notes}</dd></div>}</dl>}
        {order.bookingStatus === 'APROBADA' && <ItemTimeline item={item}/>}<ItemIntake item={item}/>
        {item.warrantyUntil && <p className="item-warranty"><Icon name="ShieldCheck" size={14}/> Garantía: {item.warrantyDays} días · hasta {dateOnly(item.warrantyUntil)}</p>}
      </div>
    </article>)}
  </section>;
}

function OrderHistory({ history = [] }) {
  const entries = [...history].reverse();
  const renderEntries = (list, offset = 0) => <ol>{list.map((entry, index) => {
    const note = String(entry.note || '');
    const title = /^El cliente reabrió la cita/i.test(note) ? 'Orden reabierta · Nueva cita solicitada' : /^El cliente solicitó reagendar/i.test(note) ? 'Cambio de cita solicitado' : /^El cliente confirmó que llegará/i.test(note) ? 'Puntualidad confirmada' : /^La tienda canceló la cita por inasistencia/i.test(note) ? 'Cita cancelada por inasistencia' : /^La tienda registró la llegada/i.test(note) ? 'Llegada registrada' : /precio|total|cotizaci[oó]n|valor.*(?:cambi|ajust)/i.test(note) ? 'Actualización del valor' : /(?:equipo|producto).*(?:a[ñn]adi|agrega|incorpora)|(?:a[ñn]adi|agrega|incorpora).*(?:equipo|producto)/i.test(note) ? 'Equipo incorporado a la orden' : /(?:pago|abono).*(?:registr|verific)|(?:registr|verific).*(?:pago|abono)/i.test(note) ? 'Pago registrado' : { RECIBIDO: 'Recibido', 'EN PROCESO': 'En proceso', FINALIZADO: 'Trabajo finalizado', ENTREGADO: 'Orden entregada' }[entry.status] || 'Actualización de la tienda';
    return <li key={`${entry.at}-${offset + index}`}><span className="history-dot"/><div><strong>{title}</strong>{entry.note && <p>{entry.note}</p>}<time dateTime={entry.at}>{dateTime(entry.at)}</time></div></li>;
  })}</ol>;
  return <section id="orden-avances" className="card track-history navigation-scroll-target" tabIndex={-1} aria-labelledby="order-history-title"><div className="section-title"><h3 id="order-history-title">Últimos avances</h3><span className="track-count">{entries.length}</span></div><p className="muted">Los avisos más recientes aparecen primero. Aquí quedan los equipos añadidos, los cambios de valor y sus motivos.</p>{entries.length ? <>{renderEntries(entries.slice(0, 4))}{entries.length > 4 && <details className="track-history-more"><summary>Ver {entries.length - 4} {entries.length - 4 === 1 ? 'avance anterior' : 'avances anteriores'}</summary>{renderEntries(entries.slice(4), 4)}</details>}</> : <p className="muted">Verás aquí las novedades que publique la tienda.</p>}</section>;
}

function ServicePreview({ service }) {
  if (!service?.photos?.length) return null;
  return <div className="booking-service-preview"><div>{service.photos.slice(0, 3).map((photo) => <a key={photo.id || photo.url} href={photo.url} target="_blank" rel="noreferrer" aria-label={`Ver foto de ${service.name}`}><img src={photo.url} alt={photo.caption || service.name} loading="lazy"/></a>)}</div><p>{service.description || service.name}</p></div>;
}

function PaymentSummary({ order, settings, token, onChannelChange }) {
  return <div className="repair-payment-section"><PaymentPanel order={order} settings={settings} onChannelChange={onChannelChange} pending={order.bookingStatus !== 'APROBADA'}/>{order.status === 'ENTREGADO' && token && <a className="btn primary" href={`/api/public/invoice/${encodeURIComponent(token)}`} target="_blank" rel="noreferrer"><Icon name="Download" size={18}/> Descargar comprobante PDF</a>}</div>;
}
function Track({ settings, initialToken, initialLookup, reviewToken = '', navigationVersion, onBack, onShopOrder }) {
  const [number, setNumber] = useState('');
  const [identity, setIdentity] = useState(initialLookup?.identity || '');
  const [lookupIdentity, setLookupIdentity] = useState(initialLookup?.identity || '');
  const [matches, setMatches] = useState(null);
  const entryRef = useRef(null);
  const resultsRef = useRef(null);
  const detailRef = useRef(null);
  const sectionRef = useRef(null);
  const [sectionFocusVersion, setSectionFocusVersion] = useState(0);
  useNavigationFocus(sectionRef, sectionFocusVersion, { skipInitial: true });
  const showOrderSection = (target) => { dismissReviewFocus(); sectionRef.current = document.getElementById(target); setSectionFocusVersion((version) => version + 1); };
  const [order, setOrder] = useState(null);
  const [token, setToken] = useState(initialToken || '');
  const reviewRouteKey = `${navigationVersion}:${initialToken || ''}:${reviewToken}`;
  const [reviewNavigation, setReviewNavigation] = useState({ key: reviewRouteKey, dismissed: false, exited: false });
  const currentReviewNavigation = reviewNavigation.key === reviewRouteKey ? reviewNavigation : { key: reviewRouteKey, dismissed: false, exited: false };
  useEffect(() => { setReviewNavigation((previous) => previous.key === reviewRouteKey ? previous : { key: reviewRouteKey, dismissed: false, exited: false }); }, [reviewRouteKey]);
  const dismissReviewFocus = () => setReviewNavigation({ ...currentReviewNavigation, dismissed: true });
  const reviewEntry = Boolean(reviewToken && !currentReviewNavigation.exited && initialToken === reviewToken && token === reviewToken && order?.trackingToken === reviewToken && order?.status === 'ENTREGADO');
  const reviewFocusRequested = reviewEntry && !currentReviewNavigation.dismissed;
  const [busy, setBusy] = useState(false);
  const [proposalBusy, setProposalBusy] = useState(false);
  const [appointmentBusy, setAppointmentBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [focusRequest, setFocusRequest] = useState({ target: initialToken || initialLookup ? 'detail' : 'entry', sequence: 0 });
  const requestFocus = (target) => setFocusRequest((old) => ({ target, sequence: old.sequence + 1 }));
  const focusRef = focusRequest.target === 'detail' ? detailRef : focusRequest.target === 'results' ? resultsRef : entryRef;
  useNavigationFocus(focusRef, `${navigationVersion}:${focusRequest.sequence}`, { enabled: focusRequest.target !== 'detail' || Boolean(order) && !reviewEntry });
  const request = useRef(0);
  useEffect(() => () => { request.current += 1; }, []);
  const requestOrder = async (payload) => {
    const id = ++request.current; setBusy(true); setError(''); setNotice('');
    try {
      const data = await api('/public/track', { method: 'POST', body: payload });
      if (id !== request.current) return;
      setOrder(data.order); setToken(data.trackingToken || data.order.trackingToken || payload.token || '');
      if (order?.number !== data.order.number) requestFocus('detail');
    } catch (err) { if (id === request.current) { setError(err.message); setOrder(null); if (order || initialToken || initialLookup) requestFocus(matches !== null ? 'results' : 'entry'); } }
    finally { if (id === request.current) setBusy(false); }
  };
  const findOrders = async (event) => {
    event.preventDefault();
    const lookupValue = identity.trim();
    if (!lookupValue) return;
    const id = ++request.current; setBusy(true); setError(''); setNotice(''); setMatches(null); setLookupIdentity(lookupValue);
    try {
      const data = await api('/public/my-orders', { method: 'POST', body: { identity: lookupValue } });
      if (id !== request.current) return;
      setMatches(Array.isArray(data.orders) ? data.orders : []);
      requestFocus('results');
    } catch (err) { if (id === request.current) setError(err.message); } finally { if (id === request.current) setBusy(false); }
  };
  const openMatch = (entry) => {
    if (entry.orderType === 'shop') { onShopOrder(entry.number, lookupIdentity); return; }
    setNumber(entry.number);
    requestOrder({ number: entry.number, identity: lookupIdentity });
  };
  const backToSearch = () => {
    request.current += 1; setReviewNavigation({ ...currentReviewNavigation, dismissed: true, exited: true });
    setOrder(null); setToken(''); setError(''); setNotice('');
    requestFocus(matches !== null ? 'results' : 'entry');
    window.history.replaceState({}, '', window.location.pathname);
  };
  useEffect(() => {
    if (initialToken) requestOrder({ token: initialToken });
    else if (initialLookup?.number && initialLookup?.identity) {
      setNumber(initialLookup.number); setIdentity(initialLookup.identity); setLookupIdentity(initialLookup.identity);
      requestOrder({ number: initialLookup.number, identity: initialLookup.identity });
    }
  }, [initialToken, initialLookup]);
  const changePaymentChannel = async (paymentChannel) => { const result = await api(`/public/orders/${encodeURIComponent(token)}/payment-channel`, { method: 'POST', body: { paymentChannel } }); setOrder(result.order); };
  const respondProposal = async (accept) => {
    setProposalBusy(true); setError(''); setNotice('');
    try { const data = await api(`/public/proposals/${encodeURIComponent(token)}`, { method: 'POST', body: { accept } }); setOrder(data.order); setNotice(accept ? 'Aceptaste el horario propuesto. Tu cita está aprobada.' : 'Rechazaste el horario propuesto. Contacta al taller para buscar otra disponibilidad.'); } catch (err) { setError(err.message); } finally { setProposalBusy(false); }
  };
  const waitingForBooking = order && (order.bookingStatus === 'CANCELADA' || order.bookingStatus !== 'APROBADA' && order.status === 'RECIBIDO');
  const progress = order && !waitingForBooking ? statusSteps.indexOf(order.status) : -1;
  const nextStep = order ? workNextStep(order) : null;
  const hasWarrantyAttention=!!order?.warranties?.some(isWarrantyActive);
  const hasWarrantyRecords=!!order?.warranties?.length;
  const showWarrantyWorkspace=order && (order.status==='ENTREGADO' || hasWarrantyRecords);
  const whatsappLink = settings.phone ? whatsapp(settings.phone, `Hola GAMERLAND PC, quiero consultar sobre mi orden ${order?.number || ''}.`) : null;
  return <main className="public-shell tracking-shell"><button className="public-back btn ghost small" onClick={onBack}><Icon name="ArrowLeft" size={17}/> Volver al inicio</button><div className="tracking-heading"><span className="eyebrow">SIN PERDERLE LA PISTA</span><h1 className="navigation-scroll-target" tabIndex={-1} ref={entryRef}>{order ? "¿Cómo va tu reparación?" : "Consulta tus reparaciones y pedidos"}</h1><p>{order ? "Consulta tu cita, el avance del trabajo y las evidencias de tus equipos." : "Escribe tu documento o teléfono registrado. Verás tus solicitudes y podrás elegir la que deseas consultar."}</p></div>{error && <div className="alert error" role="alert">{error}</div>}{notice && <div className="alert success" role="status">{notice}</div>}
    {!order && <>
      <div className="tracking-entry">
        <form className="tracking-form card" aria-busy={busy} onSubmit={findOrders}>
          <span className="tracking-icon"><Icon name="Search" size={25}/></span>
          <h2>Busca con tus datos</h2>
          <p className="muted">Escribe uno de estos datos: tu número de documento o tu teléfono registrado. No necesitas recordar el número de orden.</p>
          <Field label="Documento o teléfono registrado" hint="Usa el mismo dato que diste al solicitar tu servicio o pedido.">
            <input id="my-orders-search" required disabled={busy} autoComplete="off" inputMode="numeric" value={identity} minLength={3} maxLength={30} onChange={(event) => { setIdentity(event.target.value); setMatches(null); setLookupIdentity(''); setError(''); setNotice(''); }} placeholder="Tu documento o teléfono"/>
          </Field>
          <button className="btn primary" type="submit" disabled={busy}>{busy ? <><Spinner/> Buscando tus solicitudes…</> : <>Buscar mis solicitudes <Icon name="Search" size={20}/></>}</button>
          <div className="tracking-private"><Icon name="LockKeyhole" size={18}/> Tu documento o teléfono se usa para esta consulta y no se incluye en el enlace de la página.</div>
        </form>
        <div className="tracking-help"><ConsolePhoto/><h3>Todas tus solicitudes en un lugar.</h3><p>Consulta tus reparaciones y tus compras con un solo dato. También puedes abrir el enlace privado que te compartimos por WhatsApp.</p><div><Icon name="CalendarDays" size={20}/><span>Revisa la confirmación de tu cita</span></div><div><Icon name="Images" size={20}/><span>Consulta fotos y notas de tus equipos</span></div><div><Icon name="ShoppingBag" size={20}/><span>Sigue la preparación y entrega de tus pedidos</span></div></div>
      </div>
      {matches !== null && <section className="tracking-results navigation-scroll-target" aria-labelledby="tracking-results-title" tabIndex={-1} ref={resultsRef}>
        <div className="tracking-results-heading"><div><span className="eyebrow">TUS SOLICITUDES</span><h2 id="tracking-results-title">{matches.length ? "Elige la que deseas consultar" : "No encontramos solicitudes"}</h2><p role="status">{matches.length ? matches.length + " " + (matches.length === 1 ? 'solicitud encontrada' : 'solicitudes encontradas') + '. Selecciona “Ver detalles” para conocer su avance.' : "Revisa que el documento o teléfono sea el que registraste. Puedes corregirlo arriba y buscar nuevamente."}</p></div></div>
        {matches.length > 0 && <ol className="tracking-result-list">{matches.map((entry) => {
          const isShop = entry.orderType === 'shop';
          const waiting = !isShop && entry.bookingStatus && (entry.bookingStatus === 'CANCELADA' || entry.bookingStatus !== 'APROBADA' && entry.status === 'RECIBIDO');
          const activeWarranty=!isShop && !!entry.warrantyActive;
          const state = activeWarranty?'Atención en garantía':waiting ? (bookingLabels[entry.bookingStatus] || entry.bookingStatus) : entry.status;
          const warrantyProgress={SOLICITADA:'Nueva recepción por coordinar',RECIBIDO:'Revisión de garantía','EN PROCESO':'Garantía en proceso',FINALIZADO:'Garantía lista para entregar'}[entry.warrantyWorkflowStatus];
          return <li key={entry.orderType + '-' + entry.number}><article className="tracking-result-card card">
            <div className="tracking-result-info"><span className="tracking-result-kind"><Icon name={isShop ? 'ShoppingBag' : 'Wrench'} size={22}/>{isShop ? 'Pedido de tienda' : 'Servicio de reparación'}</span><h3>{entry.number}</h3><p className="tracking-result-summary">{entry.summary || (isShop ? 'Productos de la tienda' : 'Mantenimiento o reparación de tus equipos')}</p><p className="tracking-result-date"><Icon name="CalendarDays" size={19}/> Solicitado: <time>{dateTime(entry.createdAt)}</time></p><Badge tone={activeWarranty?'info':statusTone(waiting ? entry.bookingStatus : entry.status)}>{state}</Badge>{activeWarranty&&<p className="tracking-result-warranty">Trabajo original entregado.{warrantyProgress?' '+warrantyProgress+'.':''}</p>}</div>
            <button className="btn primary" type="button" disabled={busy} onClick={() => openMatch(entry)} aria-label={'Ver detalles de ' + (isShop ? 'pedido' : 'reparación') + ' ' + entry.number}>Ver detalles <Icon name="ArrowRight" size={20}/></button>
          </article></li>;
        })}</ol>}
      </section>}
    </>}
    {order && <div className="track-order navigation-scroll-target" ref={detailRef} tabIndex={-1}>
      <div className="track-order-top"><div><span className="eyebrow">TU ORDEN</span><h2>{order.number}</h2><p>{order.customer?.firstName ? `Hola, ${order.customer.firstName}. ` : ''}Todos tus equipos, pagos y avances están en este mismo seguimiento.</p></div><div className="track-order-actions"><button className="btn ghost small" disabled={busy || proposalBusy || appointmentBusy} onClick={backToSearch}><Icon name="ArrowLeft" size={20}/>{matches ? 'Volver a mis solicitudes' : 'Buscar otra solicitud'}</button><button className="btn secondary small" disabled={busy || proposalBusy || appointmentBusy} onClick={() => requestOrder(token ? { token } : { number, identity: lookupIdentity || identity.trim() })}>{busy ? <Spinner/> : <Icon name="RefreshCw" size={16}/>} Actualizar</button></div></div>
      <nav className="track-section-nav" aria-label="Secciones de tu orden">{[{ target: 'orden-resumen', label: 'Resumen', icon: 'FileText' }, { target: 'orden-cita', label: 'Cita', icon: 'CalendarDays' }, { target: 'orden-equipos', label: 'Equipos', icon: 'Gamepad2' }, { target: 'orden-pagos', label: 'Pago', icon: 'Wallet' }, { target: 'orden-avances', label: 'Avances', icon: 'MessageSquare' }, { target: 'orden-garantia', label: 'Garantía', icon: 'ShieldCheck' }].map((section) => <button type="button" key={section.target} onClick={() => showOrderSection(section.target)}><Icon name={section.icon} size={19}/>{section.label}</button>)}</nav>
      <section id="orden-resumen" className="card work-progress track-overview navigation-scroll-target" tabIndex={-1} aria-labelledby="order-overview-title">
        <div className="section-title"><h3 id="order-overview-title">{hasWarrantyAttention?'Orden en atención por garantía':'Estado de tu orden'}</h3><Badge tone={hasWarrantyAttention?'info':waitingForBooking ? 'warning' : statusTone(order.status)}>{hasWarrantyAttention?'Garantía activa':waitingForBooking ? bookingLabels[order.bookingStatus] || 'Cita sin confirmar' : order.status}</Badge></div>
        <div className="track-next-step"><span className="eyebrow">QUÉ SIGUE AHORA</span><h4>{nextStep.title}</h4><p>{nextStep.description}</p>{nextStep.target && <button type="button" className="btn secondary small" onClick={() => showOrderSection(nextStep.target)}>{nextStep.action}<Icon name="ArrowRight" size={17}/></button>}</div>
        {hasWarrantyRecords&&order.status==='ENTREGADO'&&<div className="original-work-delivered"><Icon name="CircleCheck" size={21}/><div><strong>Trabajo original entregado</strong><p>Estas etapas y los pagos corresponden al servicio original. Cada atención de garantía tiene su propio seguimiento abajo.</p></div></div>}
        <ol className="status-timeline" aria-label={hasWarrantyRecords?'Etapas del trabajo original':'Etapas del trabajo'}>{statusSteps.map((status, index) => <li key={status} className={`${index <= progress ? 'complete' : ''} ${index === progress ? 'active' : ''}`}><span>{index < progress ? <Icon name="Check" size={15}/> : index + 1}</span><strong>{status.toLowerCase()}</strong></li>)}</ol>
        {order.publicNotes && <div className="public-notes"><Icon name="MessageSquare" size={20}/><div><strong>Última nota de la tienda</strong><p>{order.publicNotes}</p></div></div>}
      </section>
      {showWarrantyWorkspace&&<WorkWarranty key={order.number} order={order} token={token} whatsappLink={whatsappLink} onOrderChange={setOrder}/>}
      <section id="orden-cita" className="booking-status-card appointment-status-card card navigation-scroll-target" tabIndex={-1} aria-labelledby="order-appointment-title">
        <div><span className="status-icon"><Icon name={order.bookingStatus === 'APROBADA' ? 'CalendarCheck' : ['RECHAZADA', 'CANCELADA'].includes(order.bookingStatus) ? 'CalendarX' : 'CalendarClock'} size={25}/></span><div>
          <h3 id="order-appointment-title">{hasWarrantyRecords?'Cita del trabajo original':'Tu cita'} · {bookingLabels[order.bookingStatus] || order.bookingStatus}</h3>
          <p>{order.bookingStatus === 'CANCELADA' ? 'La cita fue cancelada y su bloque quedó libre. Los datos y equipos de esta orden se conservan.' : order.bookingStatus === 'PENDIENTE' ? 'Este horario aún necesita aprobación. Espera la confirmación de la tienda antes de dirigirte al punto de encuentro.' : order.bookingStatus === 'PROPUESTA' ? 'Revisa el horario propuesto y confirma si te funciona.' : order.bookingStatus === 'RECHAZADA' ? 'Este horario no quedó reservado. Coordina otra disponibilidad con la tienda.' : ['FINALIZADO', 'ENTREGADO'].includes(order.status) ? 'Este fue el bloque reservado para tu orden.' : order.status === 'EN PROCESO' ? 'La cita fue aprobada y tus equipos están en proceso.' : 'Tu horario está aprobado. La tienda coordina contigo la recepción de tus equipos.'}</p>
          <AppointmentWindow order={order}/>{hasWarrantyAttention&&<p>Este horario pertenece al trabajo original. La tienda coordinará contigo una nueva recepción para la garantía; esta cita no se reutiliza.</p>}{order.bookingNote && <p><strong>Nota sobre la cita</strong>{order.bookingNote}</p>}
        </div></div>
        {order.bookingStatus === 'PROPUESTA' && token && <div className="proposal-actions"><button className="btn primary small" disabled={proposalBusy || appointmentBusy} onClick={() => respondProposal(true)}>{proposalBusy ? <Spinner/> : <Icon name="Check" size={16}/>} Aceptar horario</button><button className="btn secondary small" disabled={proposalBusy || appointmentBusy} onClick={() => respondProposal(false)}>No me funciona</button></div>}
        <AppointmentActions key={order.id || order.number} order={order} token={token} disabled={busy || proposalBusy} onBusyChange={setAppointmentBusy} onOrderChange={setOrder} onRefresh={() => requestOrder({ token })}/>
        {!order.deliveryRequested && !['FINALIZADO', 'ENTREGADO'].includes(order.status) && <AppointmentAttendanceNotice/>}
      </section>
      <PickupNotice order={order} whatsappLink={whatsappLink}/><DeliveredReviewInvitation order={order}/>
      <div className="track-columns"><div className="track-main">
        <OrderEquipment order={order}/>
        {(order.evidence || []).length > 0 && <section className="card track-evidence"><div className="section-title"><h3>Evidencias del trabajo</h3><span className="muted">{order.evidence.length} fotos</span></div><div className="evidence-grid">{order.evidence.map((photo) => { const url = photo.url || (token ? `/api/public/evidence/${photo.id}?token=${encodeURIComponent(token)}${photo.version?`&v=${encodeURIComponent(photo.version)}`:''}` : undefined); return <figure key={photo.id}><a href={url} target="_blank" rel="noreferrer" aria-label={photo.caption ? `Abrir evidencia: ${photo.caption}` : 'Abrir foto de evidencia'}><img src={url} alt={photo.caption || 'Evidencia del trabajo realizado'} loading="lazy"/></a>{photo.caption && <figcaption>{photo.caption}</figcaption>}</figure>; })}</div></section>}
        <OrderHistory history={order.history}/>
        {order.status === 'ENTREGADO' && <ReviewPanel settings={settings} order={order} kind="work" focusRequested={reviewFocusRequested}/>}
      </div><aside className="track-aside">
        <div id="orden-pagos" className="navigation-scroll-target" tabIndex={-1}><PaymentSummary order={order} settings={settings} token={token} onChannelChange={changePaymentChannel}/></div>
        <section className="card delivery-summary"><h3><Icon name={order.deliveryRequested ? 'Truck' : 'MapPin'} size={20}/> {order.deliveryRequested ? 'Servicio a domicilio' : 'Entrega y recogida'}</h3><p>{order.deliveryRequested ? [order.deliveryAddress, order.deliveryNeighborhood ? 'Barrio: '+order.deliveryNeighborhood : '', 'Villa Ejemplo urbana. La tienda coordinará la recogida y entrega contigo.'].filter(Boolean).join(' · ') : settings.meetingPoint}</p>{!order.deliveryRequested && <p>Es el punto de encuentro para tu cita. Coordinamos día y hora contigo; no tenemos un local comercial allí. Llega con anticipación: la espera máxima es de 10 minutos después de la hora acordada.</p>}</section>
        {!showWarrantyWorkspace&&<WorkWarranty key={order.number} order={order} token={token} whatsappLink={whatsappLink} onOrderChange={setOrder}/>}
        {whatsappLink && <a className="btn secondary" href={whatsappLink} target="_blank" rel="noreferrer"><Icon name="MessageCircle" size={18}/> Hablar con la tienda por WhatsApp</a>}
        <button className="btn ghost small" disabled={busy || proposalBusy || appointmentBusy} onClick={backToSearch}>{matches ? 'Volver a mis solicitudes' : 'Buscar con mi documento o teléfono'}</button>
      </aside></div>
    </div>}
  </main>;
}

export default function PublicApp() {
  const query = new URLSearchParams(window.location.search);
  const reviewToken = query.get('resena') || '';
  const reviewKind = query.get('tipo') || 'work';
  const initialToken = query.get('seguimiento') || (query.get('tipo') !== 'shop' ? reviewToken : '');
  const initialShopToken = query.get('pedido') || (query.get('tipo') === 'shop' ? reviewToken : '');
  const [view, setView] = useState(initialShopToken ? 'shop' : initialToken ? 'track' : 'home');
  const [trackToken, setTrackToken] = useState(initialToken);
  const [trackLookup, setTrackLookup] = useState(null);
  const [shopToken, setShopToken] = useState(initialShopToken);
  const [shopLookup, setShopLookup] = useState(null);
  const [shopStartPage, setShopStartPage] = useState('catalog');
  const [shopVersion, setShopVersion] = useState(0);
  const [bookingServiceId, setBookingServiceId] = useState('');
  const [config, setConfig] = useState(null);
  const [loading, setLoading] = useState(true);
  const [configError, setConfigError] = useState('');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [navigationVersion, setNavigationVersion] = useState(0);
  const [navigationTarget, setNavigationTarget] = useState('heading');
  const contentRef = useRef(null);
  useScrollReveal(contentRef);
  useNavigationFocus(contentRef, `${view}:${navigationVersion}`, {
    enabled: !loading && !configError && (view === 'home' || view === 'booking'),
    selector: navigationTarget === 'services' ? '#servicios' : navigationTarget === 'reviews' ? '#opiniones' : 'h1',
    skipInitial: true,
  });
  const loadConfig = () => { setLoading(true); setConfigError(''); Promise.all([api('/public/config'), api('/public/catalog').catch(() => null)]).then(([data, catalog]) => setConfig({ settings: { ...DEFAULTS, ...data.settings }, services: (catalog?.services || data.services || []).filter((service) => service.active !== false) })).catch((err) => setConfigError(err.message)).finally(() => setLoading(false)); };
  useEffect(() => { loadConfig(); }, []);
  const settings = config?.settings || DEFAULTS;
  const rate = Number(settings.paymentSurchargePercent ?? 5);
  const diagnosticWithLink = Math.round(Number(settings.diagnosticFee) * (1 + rate / 100));
  const goTo = (next, token = '', serviceId = '', startPage = 'catalog') => {
    setView(next); setMobileMenu(false);
    setNavigationTarget('heading'); setNavigationVersion((old) => old + 1);
    if (next === 'track') { setTrackToken(token); setTrackLookup(null); }
    if (next === 'booking') setBookingServiceId(serviceId);
    if (next === 'shop') { setShopLookup(null); setShopToken(token); setShopStartPage(startPage); setShopVersion((old) => old + 1); }
    const queryKey = next === 'shop' ? 'pedido' : 'seguimiento';
    if ((next === 'track' || next === 'shop') && token) window.history.replaceState({}, '', `?${queryKey}=${encodeURIComponent(token)}`);
    else window.history.replaceState({}, '', window.location.pathname);
  };
  const goShopOrder = (number, identity) => { goTo('shop', '', '', 'track'); setShopLookup({ number, identity }); };
  const goWorkOrder = (number, identity) => { goTo('track'); setTrackLookup({ number, identity }); };
  const showServices = (event) => { event.preventDefault(); goTo('home'); setNavigationTarget('services'); };
  const showReviews = (event) => { event.preventDefault(); goTo('home'); setNavigationTarget('reviews'); };
  return <div className="public-app"><a className="skip-link" href="#public-content">Saltar al contenido</a><header className="public-header"><div className="public-header-inner"><button className="brand-button" aria-label="Gamerland, inicio" onClick={() => goTo('home')}><Brand/></button><nav aria-label="Navegación principal" id="public-navigation" className={mobileMenu ? 'public-nav open' : 'public-nav'}><a href="#servicios" onClick={showServices}>Servicios</a><a href="#opiniones" onClick={showReviews}>Reseñas</a><button className={view === 'booking' ? 'active' : ''} onClick={() => goTo('booking')}>Agendar cita</button><button className={view === 'shop' ? 'active' : ''} onClick={() => goTo('shop')}>Tienda</button><button className={view === 'track' ? 'active' : ''} onClick={() => goTo('track')}>Mis solicitudes</button><a href="/admin" className="owner-nav"><Icon name="LockKeyhole" size={14}/> Acceso de la tienda</a></nav><button className="btn primary small header-cta" onClick={() => goTo('booking')}>Agendar servicio <Icon name="ArrowUpRight" size={16}/></button><button className="mobile-nav-toggle btn ghost small" aria-label={mobileMenu ? 'Cerrar menú' : 'Abrir menú'} aria-expanded={mobileMenu} aria-controls="public-navigation" onClick={() => setMobileMenu((old) => !old)}><Icon name={mobileMenu ? 'X' : 'Menu'} size={23}/></button></div></header>
    <div id="public-content" tabIndex={-1} ref={contentRef}>{loading ? <main className="public-loading"><Spinner/><p>Cargando servicios y disponibilidad…</p></main> : configError ? <main className="public-shell public-config-error"><Empty icon="WifiOff" title="No pudimos conectar con el taller" description={configError}/><button className="btn primary" onClick={loadConfig}><Icon name="RefreshCw" size={18}/> Intentar de nuevo</button></main> : view === 'booking' ? <Booking config={config} initialServiceId={bookingServiceId} onBack={() => goTo('home')} onTrack={(token) => goTo('track', token)}/> : view === 'track' ? <Track navigationVersion={navigationVersion} settings={settings} initialToken={trackToken} initialLookup={trackLookup} reviewToken={reviewKind === 'work' ? reviewToken : ''} onBack={() => goTo('home')} onShopOrder={goShopOrder}/> : view === 'shop' ? <ShopApp key={`shop-${shopVersion}-${shopToken}`} settings={settings} initialToken={shopToken} initialLookup={shopLookup} reviewToken={reviewKind === 'shop' ? reviewToken : ''} initialPage={shopStartPage} onWorkOrder={goWorkOrder} onHome={() => goTo('home')}/> : <main>
      <section className="hero-section"><div className="public-shell hero-layout"><div className="hero-copy"><div className="hero-location"><span/> TALLER GAMING · VILLA EJEMPLO</div><h1 className="navigation-scroll-target" tabIndex={-1}>Tu consola vuelve<br/>a la <span>partida.</span></h1><p>En GAMERLAND PC cuidamos tus consolas y controles con mantenimiento y reparación en Villa Ejemplo, Región Ejemplo. Agenda desde casa y sigue cada paso del trabajo.</p><div className="hero-actions"><button className="btn primary" onClick={() => goTo('booking')}>Agendar mi servicio <Icon name="ArrowUpRight" size={20}/></button><button className="hero-track-link" onClick={() => goTo('track')}>Consultar mis solicitudes <Icon name="ArrowRight" size={18}/></button></div><div className="hero-proof"><span><Icon name="ShieldCheck" size={18}/> Trabajo garantizado</span><i/><span><Icon name="MapPin" size={18}/> Villa Ejemplo, Colombia</span></div></div><figure className="hero-visual"><ConsolePhoto loading="eager"/><figcaption><Icon name="Wrench" size={24}/><span><strong>Cuidamos lo que te mueve.</strong>Repara. Mantén. Vuelve a jugar.</span></figcaption></figure></div></section>
      <section className="process-ribbon"><div className="public-shell"><div data-scroll-reveal><span>01</span><p><strong>Agenda tu espacio</strong>Elige servicio, día y hora.</p></div><div data-scroll-reveal><span>02</span><p><strong>Confirmamos contigo</strong>El taller aprueba tu solicitud.</p></div><div data-scroll-reveal><span>03</span><p><strong>Sigue tu reparación</strong>Consulta estados y evidencias.</p></div><div data-scroll-reveal><span>04</span><p><strong>Vuelve a la partida</strong>Recibe tu equipo con garantía.</p></div></div></section>
      <section className="public-shell services-section navigation-scroll-target" id="servicios" tabIndex={-1} aria-labelledby="services-heading"><div className="public-section-heading"><div><span className="eyebrow">EL SIGUIENTE NIVEL DE CUIDADO</span><h2 id="services-heading">¿En qué te ayudamos?</h2></div><p>De un mantenimiento preventivo a esa falla que interrumpe tu juego. Aquí empieza la solución.</p></div>{config.services.length ? <div className="public-service-list">{config.services.map((service, index) => <article key={service.id} data-scroll-reveal className={`public-service ${service.photos?.length ? 'service-with-photo' : ''}`}>{service.photos?.[0] && <img className="public-service-image" src={service.photos[0].url} alt={service.photos[0].caption || service.name} loading="lazy"/>}<span className="service-symbol"><Icon name={/control/i.test(service.name + service.category) ? 'Gamepad2' : /repar|diagn/i.test(service.name) ? 'Wrench' : 'Monitor'} size={26}/></span><div><span className="service-category">{service.category || 'SERVICIO TÉCNICO'}</span><h3>{service.name}</h3><p>{service.description || 'Revisión y cuidado especializado para tu equipo de videojuegos.'}</p><span className="service-duration"><Icon name="Clock" size={15}/> Bloque de atención: {durationLabel(service.durationMinutes)}</span></div><button className="service-arrow" aria-label={`Agendar ${service.name}`} onClick={() => goTo('booking', '', service.id)}>Agendar este servicio <Icon name="ArrowUpRight" size={22}/></button></article>)}</div> : <div className="card"><Empty icon="Wrench" title="Estamos preparando nuestros servicios" description="Pronto podrás consultar los servicios y solicitar tu cita desde aquí."/></div>}<div className="services-footnote"><Icon name="Info" size={17}/><span>El taller confirma el precio según el diagnóstico, los repuestos y la mano de obra. El bloque de cita y el plazo de entrega son distintos.</span></div></section>
      <section data-scroll-reveal className="public-shell public-shop-promo"><div><span className="eyebrow">MÁS FORMAS DE SEGUIR JUGANDO</span><h2>Todo para tu próxima partida.</h2><p>Consolas, controles, repuestos y accesorios. Explora el catálogo, arma tu carrito y solicita tu pedido. La tienda confirma disponibilidad y plazo antes de pedirte el pago.</p><div><button className="btn primary" onClick={() => goTo('shop')}>Explorar la tienda <Icon name="ShoppingBag" size={18}/></button><button className="btn ghost" onClick={() => goTo('shop', '', '', 'track')}>Consultar mi pedido <Icon name="ArrowRight" size={16}/></button></div></div><img src="/assets/demo-logo.svg" alt="GAMERLAND PC"/></section>
      <PublicReviews key={navigationVersion} onConsult={() => goTo('track')}/>
      <section className="visit-section"><div className="public-shell visit-layout"><div data-scroll-reveal className="visit-copy"><span className="eyebrow">CERCA DE TI, EN VILLA EJEMPLO</span><h2>Tú eliges cómo<br/>entregarnos tu equipo.</h2><p>Trabajamos desde un taller en casa y coordinamos cada entrega con cita. Así podemos dedicarle el tiempo que merece a tu reparación.</p><button className="btn secondary" onClick={() => goTo('booking')}>Consultar disponibilidad <Icon name="CalendarDays" size={18}/></button></div><div data-scroll-reveal className="visit-options"><article><span className="visit-icon"><Icon name="MapPin" size={23}/></span><div><h3>Punto de encuentro para tu cita</h3><p>{settings.meetingPoint.replace(/[.\s]+$/, "")}. Nos reunimos aquí para entregar o recoger tus equipos en el día y la hora de tu cita. No tenemos un local comercial en el Punto Demo.</p><p>Llega con anticipación: esperamos como máximo <strong>10 minutos después de la hora de tu cita</strong>. Si no asistes, la tienda podrá cancelarla. Desde tu seguimiento podrás solicitar otra fecha con la misma orden.</p><a className="text-link" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${settings.meetingPoint}, Colombia`)}`}>Ver punto de encuentro <Icon name="ArrowUpRight" size={15}/></a></div></article><article><span className="visit-icon"><Icon name="Truck" size={23}/></span><div><h3>O recogemos tu equipo</h3><p>Domicilio de ida y vuelta por <strong>{money(settings.deliveryFee)}</strong> dentro de Villa Ejemplo urbana.</p><span className="delivery-exclusions">No incluye Barrio Ejemplo, veredas ni afueras.</span></div></article></div></div></section>
      <section data-scroll-reveal className="public-shell repair-cta"><div><span className="eyebrow">¿YA DEJASTE TU EQUIPO?</span><h2>Tu reparación, a un clic.</h2><p>Revisa el estado, las notas del taller y las fotos de tu trabajo.</p></div><button className="btn primary" onClick={() => goTo('track')}>Consultar mis solicitudes <Icon name="ArrowRight" size={19}/></button></section>
      <section data-scroll-reveal className="public-shell public-faq"><span className="eyebrow">ANTES DE AGENDAR</span><h2>Unas cosas que debes saber.</h2><details><summary>¿Cómo funciona el pago de la revisión?<Icon name="Plus" size={18}/></summary><p>Al solicitar la cita debes escoger efectivo, llave Bre-B / QR o link de pago. No pagues antes de que el taller apruebe la solicitud. Después de la aprobación, recomendamos abonar la revisión de {money(settings.diagnosticFee)} por la llave Bre-B {settings.paymentKey} y enviar el pantallazo por WhatsApp. Si eliges efectivo, paga la revisión al entregar el equipo. La revisión es abonable al total; por link de pago suma {money(diagnosticWithLink)}, incluido el {rate} % de recargo, que se aplica una sola vez al valor base. Abrir el link de pago o enviar un comprobante no registra un pago. Si el precio está confirmado, puedes abonar o pagar el total; iniciar sin la revisión abonada requiere autorización expresa de la tienda.</p></details><details><summary>¿Mi cita queda confirmada al enviar la solicitud?<Icon name="Plus" size={18}/></summary><p>La solicitud llega al taller para revisión. La tienda puede aprobarla, rechazarla o proponerte otro horario. Consulta el estado desde tu enlace de seguimiento y acepta la nueva fecha si te funciona.</p></details><details><summary>¿Qué pasa si voy a llegar tarde o no puedo asistir?<Icon name="Plus" size={18}/></summary><p>En el Punto Demo coordinamos el encuentro por cita; no tenemos un local comercial allí. Te recomendamos llegar con anticipación. La espera máxima es de 10 minutos después de la hora acordada. Si no asistes dentro de ese tiempo, la tienda puede cancelar la cita y liberar el bloque. Usa tu seguimiento para confirmar que llegarás a tiempo o solicitar otra fecha antes de la cita. Si la tienda cancela por inasistencia, puedes reabrir la misma orden y reagendar sin volver a escribir tus datos ni tus equipos. La nueva cita necesita aprobación.</p></details><details><summary>¿El bloque de mi cita indica cuándo estará listo el equipo?<Icon name="Plus" size={18}/></summary><p>No. El bloque de atención nos ayuda a organizar la agenda. Después de aprobar tu solicitud, el taller indica la complejidad y un plazo estimado para cada equipo. Un mantenimiento puede quedar el mismo día; las reparaciones pueden necesitar varios días. Trabajamos con cuidado y sin afán, y el plazo puede extenderse según el diagnóstico y los repuestos.</p></details><details><summary>¿Cómo conozco el estado del equipo al recibirlo?<Icon name="Plus" size={18}/></summary><p>Antes de intervenir cada equipo, el taller revisa su estado y publica notas y fotos de recepción en tu enlace privado. El aviso por WhatsApp comparte el enlace; las fotos quedan disponibles en la web. Revisa esa información junto con las evidencias del trabajo.</p></details><details><summary>¿Cuánto tiempo tengo para recoger mi equipo?<Icon name="Plus" size={18}/></summary><p>El plazo máximo es de 30 días desde la finalización del trabajo. Tu seguimiento muestra la fecha límite para coordinar la recogida en el punto de encuentro o la entrega a domicilio.</p></details><details><summary>¿Qué cubre la garantía?<Icon name="Plus" size={18}/></summary><p>La cobertura y el plazo de garantía dependen de cada servicio y producto. Te los confirmamos al revisar tu solicitud y quedan indicados en tu comprobante. La garantía aplica a fallas relacionadas con el trabajo realizado. Contacta al taller para revisar tu caso.</p></details><details><summary>¿Necesito crear una cuenta o recordar una contraseña?<Icon name="Plus" size={18}/></summary><p>No. Guardamos tu perfil cuando pulsas “Confirmar y guardar mis datos”. En tus siguientes visitas, sólo necesitas tu documento para recuperar tus datos, incluido el teléfono. Revisa o corrige la información y confirma que está correcta; se guarda de inmediato en el mismo registro de cliente, sin esperar a enviar la solicitud. Para consultar tus reparaciones y pedidos, escribe tu documento o teléfono y elige una solicitud de la lista. También puedes abrir tu enlace privado.</p></details></section>
    </main>}</div>
    <footer className="public-footer"><div className="public-shell footer-main"><div><Brand/><p>El cuidado que tu equipo merece.<br/>Villa Ejemplo, Región Ejemplo.</p></div><div><strong>Tu taller, conectado</strong><button onClick={() => goTo('booking')}>Agendar un servicio</button><button onClick={() => goTo('track')}>Consultar mi reparación</button><button onClick={() => goTo('shop')}>Explorar la tienda</button><button onClick={() => goTo('shop', '', '', 'track')}>Consultar mi pedido</button><a href="#opiniones" onClick={showReviews}>Reseñas de clientes</a>{(settings.facebookUrl || settings.facebookReviewUrl) && <a href={settings.facebookUrl || settings.facebookReviewUrl} target="_blank" rel="noreferrer">Facebook <Icon name="ArrowUpRight" size={14}/></a>}{settings.instagramUrl && <a href={settings.instagramUrl} target="_blank" rel="noreferrer">Instagram <Icon name="ArrowUpRight" size={14}/></a>}{settings.tiktokUrl && <a href={settings.tiktokUrl} target="_blank" rel="noreferrer">TikTok <Icon name="ArrowUpRight" size={14}/></a>}{settings.phone && <a href={whatsapp(settings.phone, 'Hola GAMERLAND PC, quisiera información sobre sus servicios.')} target="_blank" rel="noreferrer">WhatsApp <Icon name="ArrowUpRight" size={14}/></a>}</div><div><strong>Revisión y garantía</strong><p>Revisión de {money(settings.diagnosticFee)} después de aprobar la cita, abonable al trabajo.<br/>Garantía según el servicio y producto.</p><span className="footer-payment">Llave: {settings.paymentKey}</span></div></div><div className="public-shell footer-bottom"><span>© {new Date().getFullYear()} {settings.businessName}</span><a href="/admin"><Icon name="LockKeyhole" size={13}/> Acceso al taller</a></div></footer>
  </div>;
}
