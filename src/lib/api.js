export async function api(path, options = {}) {
  const { body, headers, ...rest } = options;
  const multipart = typeof FormData !== 'undefined' && body instanceof FormData;
  const response = await fetch(`/api${path}`, {
    credentials: 'same-origin', ...rest,
    headers: { ...(!multipart && body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: multipart || typeof body === 'string' ? body : JSON.stringify(body) } : {})
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(data.error || (response.status === 401 ? 'Inicia sesión para continuar.' : 'No se pudo completar la solicitud. Intenta de nuevo.')); error.status = response.status; throw error; }
  return data;
}
export const money = value => value == null ? '—' : new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Number(value));
export function dateTime(value) {
  if (!value) return 'Por definir';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Por definir';
  return new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Bogota' }).format(date);
}
export function dateOnly(value) {
  if (!value) return '—';
  const date = new Date(String(value).length === 10 ? `${value}T12:00:00-05:00` : value);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeZone: 'America/Bogota' }).format(date);
}
export function localDate(value = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
}
export function whatsapp(phone, text = '') {
  let digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) digits = `57${digits}`;
  return digits ? `https://gamerland.example/contact-demo/${digits}?text=${encodeURIComponent(text)}` : '';
}
export function phoneDisplay(phone) {
  const value = String(phone || '');
  const digits = value.replace(/\D/g, '');
  return digits.length === 12 && digits.startsWith('57') ? digits.slice(2) : value;
}
export function trackingUrl(order, settings = {}) {
  const base = settings.publicUrl || window.location.origin;
  return `${base.replace(/\/$/, '')}/?${order.orderType === 'shop' ? 'pedido' : 'seguimiento'}=${encodeURIComponent(order.trackingToken || '')}`;
}
export function reviewUrl(order, settings = {}) {
  const base = settings.publicUrl || window.location.origin;
  return `${base.replace(/\/$/, '')}/?resena=${encodeURIComponent(order.trackingToken || '')}&tipo=${order.orderType === 'shop' ? 'shop' : 'work'}#resena-calificacion`;
}
export function reviewInvitation(order, settings = {}) {
  const facebook = settings.facebookReviewUrl || settings.facebookUrl;
  return `*¿Cómo te fue?*\nDeja tu reseña en nuestra web: ${reviewUrl(order, settings)}\nTodas las calificaciones son bienvenidas. Allí puedes autorizar que tu opinión sea pública.${facebook ? `\nFacebook (opcional): ${facebook}` : ''}`;
}
export function statusTone(value) {
  return ({ RECIBIDO: 'neutral', 'EN PROCESO': 'info', FINALIZADO: 'success', ENTREGADO: 'success', PENDIENTE: 'warning', APROBADA: 'success', RECHAZADA: 'danger', CANCELADA: 'danger', PROPUESTA: 'info', ABIERTA: 'warning', RESUELTA: 'success', SOLICITADO: 'warning', CONFIRMADO: 'info', 'EN PREPARACION': 'info', LISTO: 'success', ENVIADO: 'info', CANCELADO: 'danger' })[value] || 'neutral';
}
