import React, { useEffect, useRef, useState } from 'react';
import { api, money, dateTime, whatsapp } from '../lib/api.js';
import { shopQuotePending } from '../lib/shopQuotes';
import { Icon, Spinner } from './UI.jsx';
import './reviews.css';

export const PAYMENT_LABELS = { CASH: 'Efectivo', KEY: 'Llave Bre-B / QR', LINK: 'Link de pago' };

export function PaymentMethodChoices({ settings = {}, value, onChange, disabled = false, name = 'payment-channel', required = true, kind = 'work', legend = 'Elige cómo pagarás después de la confirmación' }) {
  const rate = Number(settings.paymentSurchargePercent ?? 5);
  return <fieldset className="payment-options" disabled={disabled}>
    <legend>{legend}</legend>
    <label className={value === 'KEY' ? 'selected' : ''}><input type="radio" name={name} value="KEY" required={required} checked={value === 'KEY'} onChange={() => onChange('KEY')}/><span><strong>Llave Bre-B / QR <span className="payment-recommended">Recomendado</span></strong><small>Sin recargo de GAMERLAND PC. Envía el pantallazo del pago por WhatsApp para que la tienda lo verifique.</small></span></label>
    <label className={value === 'CASH' ? 'selected' : ''}><input type="radio" name={name} value="CASH" required={required} checked={value === 'CASH'} onChange={() => onChange('CASH')}/><span><strong>Efectivo</strong><small>{kind === 'shop' ? 'Pago en efectivo coordinado con la tienda. Si hay envío, se verifica antes del despacho.' : 'Paga la revisión en efectivo al entregar tu equipo al taller.'} Sin recargo.</small></span></label>
    <label className={value === 'LINK' ? 'selected' : ''}><input type="radio" name={name} value="LINK" required={required} checked={value === 'LINK'} onChange={() => onChange('LINK')}/><span><strong>Link de pago: banco o tarjeta</strong><small>Recargo de GAMERLAND PC del {rate}% sobre el valor base, una sola vez.</small></span></label>
  </fieldset>;
}

export function PaymentPanel({ settings = {}, order, onChannelChange, pending = false }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  if (!order) return null;
  const channel = order.paymentChannel || 'KEY';
  const rate = Number(order.paymentSurchargePercent ?? settings.paymentSurchargePercent ?? 5);
  const knownPrice = order.orderType === 'shop' ? !shopQuotePending(order) : order.priceVisible === true || order.total != null;
  const paid = Number(order.paid || 0), revision = Number(order.diagnosticFee ?? settings.diagnosticFee ?? 20000);
  const finalPrice = ['FINALIZADO', 'ENTREGADO'].includes(order.status);
  const credit = knownPrice ? Math.max(0, Number(order.credit ?? paid - Number(order.total))) : 0;
  const revisionTotal = Number(order.diagnosticPaymentTotal ?? Math.round(revision * (channel === 'LINK' ? 1 + rate / 100 : 1)));
  const due = Math.max(0, knownPrice ? Number(order.balance ?? Number(order.total) - paid) : revisionTotal - paid);
  async function change(next) {
    if (busy || next === channel || !onChannelChange) return;
    setBusy(true); setError('');
    try { await onChannelChange(next); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  if (order.orderType === 'shop' && !knownPrice) return <section className="commerce-payment card" aria-label="Precio del pedido por confirmar"><h3><Icon name="Wallet"/>Precio por confirmar</h3><div className="payment-price-state"><strong>Espera la cotización de la tienda</strong><p>Revisaremos los productos que solicitas, la disponibilidad, el plazo y el valor completo. Todavía no debes pagar ni enviar un abono.</p></div><p className="payment-selected-method"><strong>Medio elegido para después de la confirmación:</strong> {PAYMENT_LABELS[channel] || channel}</p>{channel === 'LINK' && <p>Si eliges el link de pago, se agrega el {rate}% al precio confirmado, una sola vez.</p>}{paid > 0 && <p>Pagos verificados anteriormente: <strong>{money(paid)}</strong>. La tienda coordinará contigo cualquier ajuste.</p>}<p className="payment-adjustment-note">Cuando la tienda confirme el precio, aquí aparecerán el total y las instrucciones de pago.</p></section>;
  return <section className="commerce-payment card" aria-label="Cómo pagar">
    <h3><Icon name="Wallet" />Pago y valor de tu orden</h3>
    <div className="payment-price-state"><strong>{knownPrice ? finalPrice ? order.orderType === 'shop' ? 'Total final del pedido' : 'Total final del trabajo' : order.orderType === 'shop' ? 'Valor del pedido' : 'Valor confirmado por la tienda' : 'Valor del trabajo por confirmar'}</strong><p>{knownPrice ? finalPrice ? 'Consulta el total actualizado y los pagos registrados.' : 'Puedes ver el valor actual de tu orden y tus abonos.' : 'El diagnóstico, los repuestos y los trabajos necesarios definen el total.'}</p></div>
    <dl className="payment-breakdown">
      {knownPrice && <><div><dt>Valor base</dt><dd>{money(order.baseTotal ?? (Number(order.total) - Number(order.paymentFee || 0)))}</dd></div>{Number(order.paymentFee || 0) > 0 && <div><dt>Recargo por link de pago ({rate}%)</dt><dd>{money(order.paymentFee)}</dd></div>}<div><dt>{finalPrice ? 'Total final actual' : 'Total actual'}</dt><dd>{money(order.total)}</dd></div></>}
      {!knownPrice && <div><dt>Revisión abonable{channel === 'LINK' ? ` + ${rate}%` : ''}</dt><dd>{money(revisionTotal)}</dd></div>}
      <div><dt>Pagos verificados</dt><dd>{money(paid)}</dd></div>
      <div className="payment-due"><dt>{credit > 0 ? 'Saldo a tu favor' : pending ? knownPrice ? 'Saldo al aprobar' : 'Revisión al aprobar' : knownPrice ? 'Saldo pendiente' : 'Revisión pendiente'}</dt><dd>{money(credit > 0 ? credit : due)}</dd></div>
    </dl>
    {credit > 0 && <p className="payment-credit-note">Tus pagos superan el total actual en <strong>{money(credit)}</strong>. Coordina con la tienda cómo gestionar este saldo a tu favor.</p>}
    {order.orderType !== 'shop' && order.status !== 'ENTREGADO' && <p className="payment-adjustment-note">El valor puede cambiar si se añaden trabajos o repuestos, o si algo no se puede completar. Te informaremos el nuevo total y el motivo de cada ajuste.</p>}
    <p className="payment-selected-method"><strong>Medio elegido:</strong> {PAYMENT_LABELS[channel] || channel}</p>
    {pending ? <p>Tu solicitud está en revisión. Elegir el medio de pago no realiza ningún cobro. Espera la confirmación de GAMERLAND PC antes de pagar; te informaremos la disponibilidad y los siguientes pasos.</p> : <>
      {!knownPrice && paid < revisionTotal && <p>{order.startWithoutDeposit ? `La tienda autorizó comenzar sin el abono. Puedes coordinar la revisión pendiente de ${money(due)}; el total sigue por confirmar.` : `Por ahora paga únicamente la revisión pendiente de ${money(due)}, abonable al trabajo. Puedes abonar más cuando confirmemos el precio.`}</p>}
      {order.orderType !== 'shop' && order.status === 'RECIBIDO' && !order.startWithoutDeposit && paid < revisionTotal && <p className="payment-required-note"><strong>Antes de empezar: revisión de {money(revision)} obligatoria.</strong> Salvo autorización expresa de la tienda.{channel === 'LINK' && <> Con tu link de pago suma {money(revisionTotal)}, incluido el {rate}%.</>}</p>}
      {order.startWithoutDeposit && <details className="payment-start-exception payment-details"><summary>Inicio sin abono autorizado por la tienda</summary><p>Esta autorización permite iniciar el trabajo; no registra un pago ni descuenta dinero del saldo.</p>{order.startWithoutDepositReason && <p>{order.startWithoutDepositReason}</p>}{order.startWithoutDepositAt && <time dateTime={order.startWithoutDepositAt}>Autorizado: {dateTime(order.startWithoutDepositAt)}</time>}</details>}
      {paid === 0 && !['ENTREGADO', 'CANCELADO'].includes(order.status) && onChannelChange && <details className="payment-details"><summary>Cambiar mi medio de pago</summary><PaymentMethodChoices settings={{ ...settings, paymentSurchargePercent: rate }} value={channel} onChange={change} disabled={busy} name={`payment-${order.number}`} kind={order.orderType === 'shop' ? 'shop' : 'work'} legend="Medio de pago de tu orden"/></details>}
      {paid > 0 && <p className="field-hint">El medio de pago queda establecido al registrar el primer abono. Si necesitas cambiarlo, comunícate con la tienda.</p>}
      {busy && <Spinner small />}
      {error && <p className="alert error" role="alert">{error}</p>}
      {channel === 'LINK' && <p className="field-hint">El {rate}% se calcula sobre el total base completo y se cobra una sola vez. Los abonos y su recargo ya pagado se descuentan del saldo; no se aplica otro {rate}% al saldo.</p>}
      {due > 0 ? <div className="payment-key-panel">
        <h4 className="payment-step-title">Pago simulado</h4>
        <p>Este entorno no recibe dinero ni emite comprobantes reales. Registra un abono ficticio desde el panel del taller para recorrer este flujo.</p>
        <img src="/assets/demo-payment.svg" className="payment-qr" alt="Demostración. No realizar pagos." loading="lazy"/>
      </div> : <p className="alert info"><Icon name="CircleCheck" size={18}/>El abono de prueba quedó registrado en esta copia local.</p>}
    </>}
  </section>;
}

function scrollToReview(target) {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const compactViewport = window.matchMedia('(max-width: 600px), (max-height: 600px)').matches;
  target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: compactViewport ? 'start' : 'center', inline: 'nearest' });
}

function focusReviewRating(group) {
  if (!group?.isConnected) return false;
  const radio = group.querySelector('input[type="radio"]:checked:not(:disabled)') || group.querySelector('input[type="radio"]:not(:disabled)');
  if (!radio) return false;
  radio.focus({ preventScroll: true });
  scrollToReview(group);
  return true;
}

export function ReviewPanel({ settings = {}, order, kind = 'work', focusRequested = false }) {
  const eligible = Boolean(['work', 'shop'].includes(kind) && order?.status === 'ENTREGADO' && order?.trackingToken);
  const token = order?.trackingToken || '';
  const [rating, setRating] = useState(0), [comment, setComment] = useState('');
  const [publicationConsent, setPublicationConsent] = useState(false);
  const [review, setReview] = useState(null);
  const [loadedKey, setLoadedKey] = useState('');
  const [loading, setLoading] = useState(true), [loadError, setLoadError] = useState(''), [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const currentRequest = useRef(0);
  const ratingGroup = useRef(null);
  const reviewLoadError = useRef(null);
  const focusedRequest = useRef('');
  const focusedErrorRequest = useRef('');
  const facebookUrl = settings.facebookReviewUrl || settings.facebookUrl;
  const requestKey = `${kind}:${token}`;
  const isLoading = loading || loadedKey !== requestKey;

  useEffect(() => {
    if (!eligible) return;
    const controller = new AbortController();
    const request = ++currentRequest.current;
    setLoading(true); setLoadError(''); setError(''); setNotice(''); setReview(null); setBusy(false);
    api(`/public/reviews/${encodeURIComponent(token)}?kind=${encodeURIComponent(kind)}`, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted || request !== currentRequest.current) return;
        setReview(data.review || null); setRating(Number(data.review?.rating || 0)); setComment(data.review?.comment || ''); setPublicationConsent(data.review?.publicationConsent === true);
      })
      .catch((failure) => { if (!controller.signal.aborted && request === currentRequest.current) setLoadError(failure.message); })
      .finally(() => { if (!controller.signal.aborted && request === currentRequest.current) { setLoadedKey(`${kind}:${token}`); setLoading(false); } });
    return () => { controller.abort(); currentRequest.current += 1; };
  }, [eligible, token, kind, reload]);

  useEffect(() => {
    if (!focusRequested || !eligible || isLoading || focusedRequest.current === requestKey) return;
    if (loadError && focusedErrorRequest.current === requestKey) return;
    const frame = window.requestAnimationFrame(() => {
      if (loadError) {
        const target = reviewLoadError.current;
        if (!target?.isConnected) return;
        target.focus({ preventScroll: true });
        scrollToReview(target);
        focusedErrorRequest.current = requestKey;
      } else if (focusReviewRating(ratingGroup.current)) focusedRequest.current = requestKey;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusRequested, eligible, isLoading, loadError, requestKey]);

  if (!order || order.status !== 'ENTREGADO') return null;
  async function saveReview({ withdraw = false } = {}) {
    if (!eligible || isLoading || loadError || busy) return;
    const request = currentRequest.current;
    setError(''); setNotice(''); setBusy(true);
    try {
      const data = await api('/public/reviews', { method: 'POST', body: { token, kind, rating: withdraw ? review.rating : rating, comment: withdraw ? review.comment : comment, publicationConsent: withdraw ? false : publicationConsent } });
      if (request !== currentRequest.current) return;
      setReview(data.review); setRating(Number(data.review.rating)); setComment(data.review.comment || ''); setPublicationConsent(data.review.publicationConsent === true);
      setNotice(withdraw ? 'Retiramos tu reseña de la página pública. Tu opinión sigue guardada para el taller.' : data.review.publicationConsent ? 'Gracias. Tu reseña quedó guardada y publicada para otros clientes.' : 'Gracias. Tu opinión quedó guardada de forma privada para el taller.');
    } catch (failure) { if (request === currentRequest.current) setError(failure.message); }
    finally { if (request === currentRequest.current) setBusy(false); }
  }
  function submit(event) { event.preventDefault(); saveReview(); }
  return <section className="commerce-review card navigation-scroll-target" id="resena" tabIndex={-1} aria-labelledby="review-panel-title"><h3 id="review-panel-title">¿Cómo fue tu experiencia?</h3><p>Ya recibiste {kind === 'shop' ? 'tu pedido' : 'tu equipo'}. Te invitamos a dejar una reseña de la orden <strong>{order.number}</strong> aquí: tu experiencia ayuda a otros clientes y nos permite mejorar.</p><p>Participar es opcional. Si envías una opinión, elige de 1 a 5 estrellas; el comentario es opcional. Todas las calificaciones son bienvenidas.</p>
    {!eligible ? <p className="alert warning">Abre el enlace privado de seguimiento de esta orden para dejar tu reseña.</p> : isLoading ? <p className="review-saved-visibility" role="status"><Spinner small/> Consultando tu reseña guardada…</p> : loadError ? <div ref={reviewLoadError} className="public-review-state navigation-scroll-target" tabIndex={-1} role="group" aria-label="No pudimos consultar tu reseña"><p role="alert">No pudimos consultar tu reseña: {loadError}</p><button type="button" className="btn secondary" onClick={() => setReload((value) => value + 1)}><Icon name="RefreshCw" size={18}/> Intentar de nuevo</button></div> : <>
      {review && <p className="review-saved-visibility"><Icon name={review.publicationConsent ? 'Eye' : 'LockKeyhole'} size={19}/>{review.publicationConsent ? 'Tu reseña guardada está publicada como “Cliente verificado”. Puedes editarla o retirarla de la página pública.' : 'Tu opinión guardada es privada para el taller. Puedes editarla o autorizar su publicación.'}</p>}
      <form className="review-form" onSubmit={submit}><fieldset disabled={busy}><fieldset ref={ratingGroup} id="resena-calificacion" className="review-stars navigation-scroll-target"><legend>Tu calificación: de 1 a 5 estrellas</legend>{[1, 2, 3, 4, 5].map((value) => <label key={value} className={value <= rating ? 'chosen' : ''}><input required type="radio" name={`rating-${kind}-${order.number}`} value={value} checked={value === rating} onChange={() => { setRating(value); setNotice(''); }}/><Icon name="Star" size={28} fill={value <= rating ? 'currentColor' : 'none'}/><span className="sr-only">{value} {value === 1 ? 'estrella' : 'estrellas'}</span></label>)}</fieldset><label className="field"><span className="field-label">Cuéntanos más (opcional)</span><textarea value={comment} onChange={(event) => { setComment(event.target.value); setNotice(''); }} maxLength={1500} rows={4} placeholder="¿Cómo te fue con el servicio, el producto y la atención?"/><span className="field-hint">Evita escribir nombres completos, documentos, teléfonos, direcciones u otros datos personales en el comentario.</span></label><label className="checkbox-row review-publication-consent"><input type="checkbox" checked={publicationConsent} onChange={(event) => { setPublicationConsent(event.target.checked); setNotice(''); }}/><span><strong>Autorizo que otros clientes vean esta reseña en la web.</strong>Se mostrarán las estrellas, tu comentario si lo escribes, la fecha y si fue un servicio o una compra, con el nombre “Cliente verificado”. Tus datos de contacto y número de orden permanecen privados. Si no marcas esta opción, sólo el taller recibe tu opinión. Puedes volver a este enlace para editarla o retirar la autorización.</span></label>{error && <p className="alert error" role="alert">{error}</p>}<div className="review-form-actions"><button type="submit" className="btn primary" disabled={busy || !rating}>{busy ? <><Spinner small/> Guardando…</> : review ? 'Guardar cambios de mi reseña' : 'Enviar mi reseña'}</button>{review?.publicationConsent && <button type="button" className="btn secondary" disabled={busy} onClick={() => saveReview({ withdraw: true })}>Retirar de la página pública</button>}</div></fieldset></form>
      {notice && <p className="alert info" role="status"><Icon name="CircleCheck" size={20}/>{notice}</p>}
    </>}
    {facebookUrl && <div className="facebook-review-cta"><p>Si también puedes, comparte tu experiencia en Facebook. Es opcional y está disponible para cualquier calificación, aunque no envíes una reseña aquí.</p><a className="btn secondary" href={facebookUrl} target="_blank" rel="noopener noreferrer"><Icon name="Facebook" size={18}/> Compartir mi experiencia en Facebook</a></div>}
  </section>;
}

export function DeliveredReviewInvitation({ order, kind = 'work' }) {
  if (order?.status !== 'ENTREGADO') return null;
  function showReview(event) {
    const target = document.getElementById('resena');
    if (!target) return;
    event.preventDefault();
    if (focusReviewRating(target.querySelector('#resena-calificacion'))) return;
    target.focus({ preventScroll: true });
    scrollToReview(target);
  }
  return <section className="card delivered-review-invite" aria-label="Invitación a dejar una reseña"><div><h3>Tu experiencia ayuda a otros clientes</h3><p>Gracias por confiar en GAMERLAND PC. Ahora que recibiste {kind === 'shop' ? 'tu pedido' : 'tu equipo'}, te recomendamos dejar una reseña aquí y, si puedes, compartirla también en Facebook.</p></div><a className="btn secondary" href="#resena" onClick={showReview}><Icon name="Star" size={19}/> Dejar mi reseña</a></section>;
}
