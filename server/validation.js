import { z } from 'zod';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const text = (max = 200, min = 0) => z.string().trim().min(min).max(max);
export const money = z.number().int().min(0).max(10_000_000_000);
export const cost = z.number().finite().min(0).max(10_000_000_000);
export const paymentChannel = z.enum(['CASH', 'KEY', 'LINK']);
const url = text(500).refine(v => { if (!v) return true; try { const u = new URL(v); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password; } catch { return false; } }, 'URL inválida');
const assetUrl = z.union([url.refine(v => !v || /^https?:\/\//.test(v), 'URL inválida'), text(500).regex(/^\/assets\/[\w./-]+$/).refine(v => !v.includes('..'), 'Ruta de imagen inválida')]);
export const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida').refine(v => {
  const d = new Date(`${v}T12:00:00-05:00`);
  return !isNaN(d.valueOf()) && d.toISOString().slice(0, 10) === v;
}, 'Fecha inválida');
export const instant = z.string().max(40).datetime({ offset: true }).transform(v => new Date(v).toISOString());
export const phone = text(25, 7).transform(v => v.replace(/[^\d]/g, '')).refine(v => /^\d{8,15}$/.test(v), 'Teléfono inválido').transform(v => v.length === 10 ? `57${v}` : v);
export const document = text(25, 3).regex(/^[\dA-Za-z.-]+$/, 'Documento inválido').transform(v => v.replace(/[.-]/g, '').toUpperCase()).refine(v => /^[\dA-Z]{3,25}$/.test(v), 'Documento inválido');
export const customerSchema = z.object({ firstName: text(80, 1), lastName: text(80, 1), document, phone, address: text(250).default('') });
export const complexity = z.enum(['BASICA', 'MEDIA', 'ALTA']);
export const estimatedDays = z.number().int().min(0).max(90);
export const timelineNotes = text(700);
export const bookingItemSchema = z.object({ serviceId: id, device: text(100, 1), brand: text(80).default(''), model: text(100).default(''), serial: text(100).default(''), issue: text(2000, 1),
  laborCost: money.optional(), complexity: complexity.optional(), estimatedDays: estimatedDays.optional(), timelineNotes: timelineNotes.optional() });
export const bookingSchema = z.object({ customer: customerSchema, items: z.array(bookingItemSchema).min(1).max(20), appointmentStart: instant,
  deliveryRequested: z.boolean().default(false), deliveryAddress: text(250).default(''), deliveryNeighborhood: text(120).default(''), deliveryNotes: text(1500).default(''),
  consent: z.boolean().optional(), bookingStatus: z.enum(['PENDIENTE', 'APROBADA']).optional(), priceConfirmed: z.boolean().optional(), paymentChannel: paymentChannel.optional(),
}).superRefine((v, ctx) => { if (v.deliveryRequested && !v.deliveryAddress) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['deliveryAddress'], message: 'Indica la dirección del domicilio' }); });
export const serviceSchema = z.object({ name: text(120, 1), description: text(2000).default(''), category: text(80).optional(), categoryId: id.nullable().optional(), durationMinutes: z.number().int().min(15).max(1440), laborCost: money, warrantyDays: z.number().int().min(0).max(3650).default(30), active: z.boolean().default(true) })
  .refine(v => v.categoryId || v.category, { path: ['categoryId'], message: 'Selecciona una categoría para el servicio' });
export const inventorySchema = z.object({ sku: text(60, 1), name: text(160, 1), category: text(80, 1).default('Mercancía'), categoryId: id.nullable().optional(), description: text(3000).default(''), visible: z.boolean().default(false),
  stockManaged: z.boolean().default(false), hasAvailability: z.boolean().default(true),
  cost, markup: z.number().min(0).max(10000), price: money.optional(), stock: z.number().int().min(0).max(1000000).default(0), minStock: z.number().int().min(0).max(1000000).default(1) });
export const partSchema = z.object({ inventoryId: id, quantity: z.number().int().positive().max(10000), unitPrice: money.optional(), name: text(160).optional(), unitCost: cost.optional() });
export const quoteItemSchema = z.object({ id, laborCost: money.optional(), complexity: complexity.optional(), estimatedDays: estimatedDays.optional(), timelineNotes: timelineNotes.optional() });
export const itemPatchSchema = quoteItemSchema.extend({ warrantyDays: z.number().int().min(0).max(3650).optional(), notes: text(3000).optional(), partLines: z.array(partSchema).max(100).optional() });
export const orderPatchSchema = z.object({ status: z.enum(['RECIBIDO', 'EN PROCESO', 'FINALIZADO', 'ENTREGADO']).optional(), priceConfirmed: z.boolean().optional(), priceChangeReason: text(2000).optional(), paymentChannel: paymentChannel.optional(), startWithoutDeposit: z.boolean().optional(), startWithoutDepositReason: text(2000).optional(), publicNotes: text(5000).optional(), internalNotes: text(10000).optional(), deliveryNotes: text(1500).optional(), items: z.array(itemPatchSchema).max(20).optional() });
export const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Hora inválida. Usa HH:mm');
const hours = z.object({ day: z.number().int().min(0).max(6), enabled: z.boolean(), start: time, end: time }).refine(v => !v.enabled || v.end > v.start, 'La hora de cierre debe ser posterior a la apertura');
export const dateOverrideSchema = z.object({ date, enabled: z.boolean(), start: time, end: time }).refine(v => !v.enabled || v.end > v.start, 'La hora de cierre debe ser posterior a la apertura');
export const agendaBlockSchema = z.object({ date, start: time, end: time, note: text(2000).default('') }).refine(v => v.end > v.start, 'El bloqueo debe terminar después de comenzar, dentro del mismo día');
export const settingsSchema = z.object({ businessName: text(120, 1), ownerName: text(160), taxId: text(40), phone: z.union([z.literal(''), phone]),
  publicUrl: text(300).refine(v => !v || /^https?:\/\//.test(v), 'Usa una URL HTTP o HTTPS').refine(v => { if (!v) return true; try { const u = new URL(v); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash; } catch { return false; } }, 'URL inválida'),
  meetingPoint: text(500, 1), paymentKey: text(100, 1), diagnosticFee: money, warrantyDays: z.number().int().min(0).max(3650), deliveryFee: money,
  deliveryZone: text(700), slotMinutes: z.number().int().min(15).max(240), workingHours: z.array(hours).length(7).refine(v => new Set(v.map(r => r.day)).size === 7, 'Debe existir un horario por día'), blockedDates: z.array(date).max(3660),
  dateOverrides: z.array(dateOverrideSchema).max(3660).refine(v => new Set(v.map(r => r.date)).size === v.length, 'Sólo puede existir un horario especial por fecha').default([]),
  paymentLink: url, paymentSurchargePercent: z.number().finite().min(0).max(100), paymentQrUrl: assetUrl, logoUrl: assetUrl, instagramUrl: url, tiktokUrl: url, facebookUrl: url, facebookReviewUrl: url,
});
export function parse(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new HttpError(400, `${issue.path.join('.') || 'Datos'}: ${issue.message}`);
  }
  return result.data;
}
export function paramId(value) {
  if (!/^\d+$/.test(String(value))) throw new HttpError(400, 'Identificador inválido');
  return parse(id, Number(value));
}
