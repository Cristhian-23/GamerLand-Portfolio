import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { openDatabase, customerFromRow, saveCustomer, serviceFromRow, inventoryFromRow } from './database.js';
import { HttpError, parse, paramId, text, money, id, date, instant, phone, document, customerSchema, bookingSchema,
  serviceSchema, inventorySchema, orderPatchSchema, quoteItemSchema, bookingItemSchema, settingsSchema, paymentChannel } from './validation.js';
import { settingsFor, publicSettings, getOrder as storedOrder, publicOrder, addHistory, durationFor, validateAppointment, validateAppointmentExtension, availability, agendaBlockedRanges, validateDateOverrides,
  createBooking, consumeOrderStock, getServices, insertWorkItems, recordPriceChange, token, hashToken, bogotaDate, agendaEndSql, effectiveAgendaEnd, paymentMethodLabel, paymentChannelLabel } from './domain.js';
import { sendInvoice } from './invoice.js';
import { registerCommerce, inventoryFor, serviceFor, resolveCategory, resolveServiceCategory, getShopOrder } from './commerce.js';
import { reservedStock, availableForManual } from './stock.js';
import { createNotifications } from './notifications.js';
import { registerOrderDeletion } from './order-deletion.js';
import { registerAdminManagement } from './admin-management.js';
import { registerIntake } from './intake.js';
import { renderSeoHtml, registerSearchFiles } from './seo.js';
import { registerPublicAppointments, registerAdminAppointments } from './appointments.js';
import { resetAppointmentNotices } from './appointment-notifications.js';
import { registerCatalogImport } from './catalog-import.js';
import { registerWorkWarranties } from './work-warranties.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const escapeLike = s => s.replace(/[\\%_]/g, '\\$&');
const boolValue = v => v === true || v === 'true' || v === '1';
const statusSequence = ['RECIBIDO', 'EN PROCESO', 'FINALIZADO', 'ENTREGADO'];
const appointmentDuration = z.number().int().min(15).max(1440);
const appointmentLabel = value => new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
const cookieName = 'gamerland_session';
const cookieValue = req => {
  const part = String(req.headers.cookie || '').split(';').find(c => c.trim().startsWith(`${cookieName}=`));
  return part ? part.trim().slice(cookieName.length + 1) : '';
};
const boundedTotal = (value, message = 'El valor total es demasiado grande') => {
  if (!Number.isSafeInteger(value) || value > 100_000_000_000) throw new HttpError(400, message);
  return value;
};
const boundedCost = (value, message = 'El costo total es demasiado grande') => {
  if (!Number.isFinite(value) || value < 0 || value > 100_000_000_000) throw new HttpError(400, message);
  return value;
};

export function createApp({ dataDir = path.join(rootDir, 'data'), adminPassword = '', publicUrl = '', production = false, now = () => new Date(), sessionDays = 7, notificationSender } = {}) {
  dataDir = path.resolve(dataDir);
  const app = express();
  const db = openDatabase(dataDir);
  const uploadsDir = path.join(dataDir, 'uploads');
  const isoNow = () => new Date(now()).toISOString();
  const getOrder = (database, orderId) => storedOrder(database, orderId, isoNow());
  const settings = () => settingsFor(db, publicUrl);
  // Hash the whole input before bcrypt so long UTF-8 passwords cannot collide at bcrypt's 72-byte boundary.
  const passwordInput = value => crypto.createHash('sha256').update(value).digest('hex');
  const previousHash = db.prepare('SELECT password_hash FROM auth_config WHERE id=1').get()?.password_hash;
  let passwordHash = null;
  if (adminPassword) {
    if (adminPassword.length < 12) { db.close(); throw new Error('ADMIN_PASSWORD debe tener al menos 12 caracteres'); }
    if (previousHash && bcrypt.compareSync(passwordInput(adminPassword), previousHash)) passwordHash = previousHash;
    else {
      passwordHash = bcrypt.hashSync(passwordInput(adminPassword), 12);
      db.transaction(() => {
        db.prepare('DELETE FROM sessions').run();
        db.prepare('INSERT INTO auth_config(id,password_hash) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET password_hash=excluded.password_hash').run(passwordHash);
      })();
    }
  } else {
    db.prepare('DELETE FROM sessions').run();
    db.prepare('DELETE FROM auth_config').run();
  }
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: production, path: '/' };
  const notifications = createNotifications({ db, isoNow, ownerKey: passwordHash, publicUrl, ...(notificationSender ? { sendNotification: notificationSender } : {}) });
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"],
    styleSrcAttr: ["'unsafe-inline'"], imgSrc: ["'self'", 'data:', 'blob:'], connectSrc: ["'self'"], fontSrc: ["'self'"], objectSrc: ["'none'"],
    baseUri: ["'self'"], formAction: ["'self'"], frameSrc: ["'self'", 'https://www.google.com'], frameAncestors: ["'none'"], upgradeInsecureRequests: production ? [] : null } },
    crossOriginResourcePolicy: { policy: 'same-origin' }, referrerPolicy: { policy: 'no-referrer' } }));
  app.use(express.json({ limit: '1mb' }));
  app.use(notifications.middleware);
  app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Robots-Tag', 'noindex, nofollow'); next(); });
  const originGuard = (req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('origin');
    if (origin) {
      const allowed = new Set([`${req.protocol}://${req.get('host')}`]);
      if (settings().publicUrl) { try { allowed.add(new URL(settings().publicUrl).origin); } catch {} }
      if (!production) { allowed.add('http://localhost:5173'); allowed.add('http://127.0.0.1:5173'); }
      if (!allowed.has(origin)) return next(new HttpError(403, 'Origen de la solicitud no autorizado'));
    }
    if (req.is('application/json') || req.is('multipart/form-data') || (!req.get('content-type') && !Number(req.get('content-length') || 0) && !req.get('transfer-encoding'))) return next();
    return next(new HttpError(415, 'Envía JSON o un formulario de fotos'));
  };
  const loggedIn = req => {
    const value = cookieValue(req);
    if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
    return !!db.prepare('SELECT token_hash FROM sessions WHERE token_hash=? AND expires_at>?').get(hashToken(value), new Date(now()).getTime());
  };
  const requireAuth = (req, _res, next) => loggedIn(req) ? next() : next(new HttpError(401, 'Inicia sesión en el panel de la tienda para continuar'));
  const loginLimiter = rateLimit({ windowMs: 15 * 60000, limit: 8, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Demasiados intentos. Vuelve a intentar en 15 minutos.' } });
  const publicLimiter = rateLimit({ windowMs: 15 * 60000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Demasiadas solicitudes. Espera unos minutos.' } });
  const identityLimiter = rateLimit({ windowMs: 15 * 60000, limit: 35, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Demasiadas consultas. Espera unos minutos para continuar.' } });

  app.get(['/health', '/api/health'], (_req, res) => { db.prepare('SELECT 1').get(); res.json({ ok: true }); });
  app.get('/api/auth/session', (req, res) => res.json({ authenticated: loggedIn(req), configured: !!passwordHash }));
  app.post('/api/auth/login', loginLimiter, originGuard, (req, res) => {
    if (!passwordHash) throw new HttpError(503, 'El acceso de la tienda aún no está configurado. Define ADMIN_PASSWORD en el servidor.');
    const input = parse(z.object({ password: z.string().min(1).max(128) }), req.body);
    if (!bcrypt.compareSync(passwordInput(input.password), passwordHash)) throw new HttpError(401, 'Contraseña incorrecta');
    const value = token();
    const expires = new Date(now()).getTime() + Math.min(Math.max(sessionDays, 1), 30) * 86400000;
    db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(new Date(now()).getTime());
    const old = cookieValue(req);
    if (old) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hashToken(old));
    db.prepare('INSERT INTO sessions(token_hash,expires_at) VALUES(?,?)').run(hashToken(value), expires);
    res.cookie(cookieName, value, { ...cookieOptions, maxAge: expires - new Date(now()).getTime() });
    res.json({ authenticated: true });
  });
  app.post('/api/auth/logout', originGuard, (req, res) => {
    const value = cookieValue(req);
    if (value) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hashToken(value));
    res.clearCookie(cookieName, cookieOptions);
    res.json({ authenticated: false });
  });

  app.use('/api/public', publicLimiter);
  registerPublicAppointments(app, { db, settings, isoNow, identityLimiter, originGuard });
  app.get('/api/public/config', (_req, res) => res.json({ settings: publicSettings(settings()),
    services: db.prepare('SELECT * FROM services WHERE active=1 ORDER BY category,id').all().map(s => serviceFor(db, s, false)).map(({ laborCost, ...s }) => s) }));
  app.get('/api/public/availability', (req, res) => {
    const day = parse(date, req.query.date);
    const idsString = parse(text(200, 1), req.query.serviceIds);
    const ids = idsString.split(',').map(paramId);
    if (!ids.length || ids.length > 20) throw new HttpError(400, 'Selecciona entre uno y veinte equipos');
    const durationMinutes = durationFor(db, ids);
    res.json({ slots: availability(db, settings(), day, durationMinutes, isoNow()), durationMinutes, blockedRanges: agendaBlockedRanges(db, day) });
  });
  app.post('/api/public/customer-lookup', identityLimiter, originGuard, (req, res) => {
    const input = parse(z.object({ document }), req.body);
    const customer = db.prepare('SELECT * FROM customers WHERE document=?').get(input.document);
    res.json({ customer: customer ? { firstName: customer.first_name, lastName: customer.last_name,
      document: customer.document, phone: customer.phone, address: customer.address } : null });
  });
  app.post('/api/public/customer-confirmation', identityLimiter, originGuard, (req, res) => {
    const input = parse(z.object({ customer: customerSchema, confirmed: z.literal(true) }), req.body);
    const customer = saveCustomer(db, input.customer, isoNow());
    res.json({ customer: { firstName: customer.first_name, lastName: customer.last_name,
      document: customer.document, phone: customer.phone, address: customer.address } });
  });
  app.post('/api/public/bookings', identityLimiter, (req, res) => {
    const input = parse(bookingSchema, req.body);
    if (input.deliveryRequested && !input.deliveryNeighborhood) throw new HttpError(400, 'Indica el barrio del domicilio dentro de Villa Ejemplo urbana');
    if (input.consent !== true) throw new HttpError(400, 'Acepta el uso de tus datos para gestionar la solicitud');
    const order = createBooking(db, input, settings(), isoNow());
    res.status(201).json({ order: publicOrder(order), trackingToken: order.trackingToken });
  });
  app.post('/api/public/my-orders', identityLimiter, (req, res) => {
    const input = parse(z.object({ identity: z.union([document, phone]).refine(v => v.length >= 3, 'Indica tu documento o teléfono registrado') }), req.body);
    const digits = input.identity.replace(/[^\d]/g, '');
    const normalizedPhone = digits.length === 10 ? `57${digits}` : digits;
    const normalizedDocument = input.identity.replace(/[.-]/g, '').toUpperCase();
    const rows = db.prepare(`SELECT 'work' AS order_type,o.id AS id,o.number,o.status,o.booking_status,o.created_at AS created_at
      FROM orders o JOIN customers c ON c.id=o.customer_id WHERE c.document=? OR c.phone=?
      UNION ALL
      SELECT 'shop' AS order_type,o.id,o.number,o.status,NULL AS booking_status,o.created_at
      FROM shop_orders o JOIN customers c ON c.id=o.customer_id WHERE c.document=? OR c.phone=?
      ORDER BY created_at DESC,order_type,id DESC LIMIT 200`).all(normalizedDocument, normalizedPhone, normalizedDocument, normalizedPhone);
    const workItems = db.prepare('SELECT service_name AS name FROM order_items WHERE order_id=? ORDER BY id');
    const shopItems = db.prepare('SELECT name FROM shop_order_items WHERE order_id=? ORDER BY id');
    const orders = rows.map(row => {
      const items = (row.order_type === 'work' ? workItems : shopItems).all(row.id);
      const names = [...new Set(items.map(item => item.name))];
      const summary = names.slice(0, 2).join(' · ') + (names.length > 2 ? ` · y ${names.length - 2} más` : '');
      const activeWarranty=row.order_type==='work' && row.status==='ENTREGADO' && row.booking_status==='APROBADA'
        ? db.prepare(`SELECT w.workflow_status FROM warranties w WHERE w.order_id=? AND w.workflow_status IN ('SOLICITADA','RECIBIDO','EN PROCESO','FINALIZADO')
          ORDER BY CASE w.workflow_status WHEN 'RECIBIDO' THEN CASE WHEN w.intake_shared_at IS NOT NULL AND length(trim(w.intake_notes))>0 AND EXISTS(SELECT 1 FROM warranty_evidence e WHERE e.warranty_id=w.id AND e.purpose='INITIAL_REVIEW') THEN 1 ELSE 0 END WHEN 'EN PROCESO' THEN 2 WHEN 'FINALIZADO' THEN 3 ELSE 4 END,w.id LIMIT 1`).get(row.id):null;
      return { orderType: row.order_type,number: row.number,status: row.status,
        ...(row.order_type === 'work' ? { bookingStatus: row.booking_status,...(activeWarranty?{warrantyActive:true,warrantyWorkflowStatus:activeWarranty.workflow_status}:{}) } : {}),
        createdAt: row.created_at,summary: summary.slice(0, 400) };
    });
    res.json({ orders });
  });
  app.post('/api/public/track', identityLimiter, (req, res) => {
    const input = parse(z.object({ token: text(64, 30).optional(), number: text(50, 3).optional(), identity: text(30, 3).optional() }).refine(v => v.token || (v.number && v.identity), 'Indica el número de orden y documento o teléfono'), req.body);
    let row;
    if (input.token) row = db.prepare('SELECT id FROM orders WHERE tracking_token=?').get(input.token);
    else {
      const digits = input.identity.replace(/[^\d]/g, '');
      const normalizedPhone = digits.length === 10 ? `57${digits}` : digits;
      const normalizedDocument = input.identity.replace(/[.-]/g, '').toUpperCase();
      row = db.prepare('SELECT o.id FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.number=? AND (c.document=? OR c.phone=?)').get(input.number.toUpperCase(), normalizedDocument, normalizedPhone);
    }
    if (!row) throw new HttpError(404, 'No encontramos una orden con esos datos. Verifica el número y tu documento o teléfono.');
    res.json({ order: publicOrder(getOrder(db, row.id)) });
  });
  app.post('/api/public/proposals/:token', identityLimiter, (req, res) => {
    const value = parse(text(64, 30), req.params.token);
    const { accept } = parse(z.object({ accept: z.boolean() }), req.body);
    const order = db.transaction(() => {
      const row = db.prepare('SELECT id FROM orders WHERE tracking_token=?').get(value);
      if (!row) throw new HttpError(404, 'No se encontró la solicitud');
      const existing = getOrder(db, row.id);
      if (existing.bookingStatus !== 'PROPUESTA') throw new HttpError(409, 'Esta solicitud no tiene una propuesta pendiente');
      if (existing.status !== 'RECIBIDO' || existing.appointment.arrivedAt || !existing.appointment.canReschedule) throw new HttpError(409, 'La propuesta ya venció o los equipos ya fueron recibidos. Contacta a la tienda.');
      if (accept) validateAppointment(db, settings(), existing.appointmentStart, existing.durationMinutes, isoNow(), existing.id);
      const status = accept ? 'APROBADA' : 'PENDIENTE';
      db.prepare('UPDATE orders SET booking_status=?,updated_at=?,appointment_confirmed_at=? WHERE id=?').run(status, isoNow(), accept && existing.deliveryRequested ? isoNow() : null, existing.id);
      addHistory(db, existing.id, existing.status, accept ? 'El cliente aceptó el nuevo horario. Cita confirmada.' : 'El cliente rechazó el horario propuesto. La tienda debe ofrecer otra fecha.', isoNow());
      return getOrder(db, existing.id);
    }).immediate();
    res.json({ order: publicOrder(order) });
  });
  app.post('/api/public/orders/:token/payment-channel', identityLimiter, (req, res) => {
    const value = parse(text(64, 30), req.params.token);
    const { paymentChannel: channel } = parse(z.object({ paymentChannel }), req.body);
    const order = db.transaction(() => {
      const row = db.prepare('SELECT id FROM orders WHERE tracking_token=?').get(value);
      if (!row) throw new HttpError(404, 'No se encontró la orden');
      const current = getOrder(db, row.id);
      if (current.bookingStatus !== 'APROBADA' || current.status === 'ENTREGADO') throw new HttpError(409, 'Selecciona el medio de pago después de aprobar la solicitud y antes de entregar');
      if (current.paid > 0 && channel !== current.paymentChannel) throw new HttpError(409, 'El medio de pago ya no se puede cambiar porque hay abonos registrados');
      db.prepare('UPDATE orders SET payment_channel=?,updated_at=? WHERE id=?').run(channel, isoNow(), row.id);
      const updated = getOrder(db, row.id);
      boundedTotal(updated.total);
      recordPriceChange(db, current, updated, `El cliente seleccionó ${paymentChannelLabel(channel)}.`, isoNow());
      return getOrder(db, row.id);
    }).immediate();
    res.json({ order: publicOrder(order) });
  });
  app.get('/api/public/evidence/:id', (req, res) => {
    const value = parse(text(64, 30), req.query.token);
    const e = db.prepare(`SELECT e.* FROM evidence e JOIN orders o ON o.id=e.order_id WHERE e.id=? AND e.visible=1 AND o.tracking_token=?
      AND (e.purpose='WORK' OR EXISTS(SELECT 1 FROM order_items i WHERE i.id=e.item_id AND i.order_id=e.order_id AND i.intake_shared_at IS NOT NULL))`).get(paramId(req.params.id), value);
    if (!e) throw new HttpError(404, 'No se encontró la evidencia');
    sendEvidence(res, e);
  });
  app.get('/api/public/invoice/:token', (req, res) => {
    const value = parse(text(64, 30), req.params.token);
    const row = db.prepare("SELECT id FROM orders WHERE tracking_token=? AND status='ENTREGADO'").get(value);
    if (!row) throw new HttpError(404, 'La factura está disponible cuando se entrega el trabajo');
    sendInvoice(res, getOrder(db, row.id), settings());
  });

  app.use('/api/admin', requireAuth, originGuard);
  registerCatalogImport(app, { db, uploadsDir, isoNow });
  registerAdminAppointments(app, { db, isoNow });
  app.get('/api/admin/settings', (_req, res) => res.json({ settings: settings() }));
  app.patch('/api/admin/settings', (req, res) => {
    db.transaction(() => {
      const previous = settings();
      const input = parse(settingsSchema, { ...previous, ...req.body });
      input.blockedDates = [...new Set(input.blockedDates)].sort();
      input.dateOverrides.sort((a, b) => a.date.localeCompare(b.date));
      validateDateOverrides(db, previous, input, isoNow());
      db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(input));
    }).immediate();
    res.json({ settings: settings() });
  });
  app.get('/api/admin/orders', (req, res) => {
    const search = req.query.search ? parse(text(200), req.query.search) : '';
    const status = req.query.status ? parse(z.enum(statusSequence), req.query.status) : '';
    const originalStatus = req.query.originalStatus === undefined ? '' : parse(z.enum(statusSequence),req.query.originalStatus);
    const bookingStatus = req.query.bookingStatus ? parse(z.enum(['PENDIENTE', 'APROBADA', 'RECHAZADA', 'PROPUESTA', 'CANCELADA']), req.query.bookingStatus) : '';
    const sort = req.query.sort === undefined ? 'recent' : parse(z.enum(['recent', 'priority']), req.query.sort);
    const intakeStatus = req.query.intakeStatus === undefined ? '' : parse(z.enum(['PENDIENTE', 'EN_CURSO', 'COMPLETA']), req.query.intakeStatus);
    const clauses = []; const values = [];
    if (search) {
      clauses.push("(o.number LIKE ? ESCAPE '\\' OR c.document LIKE ? ESCAPE '\\' OR (c.first_name || ' ' || c.last_name) LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM order_items i WHERE i.order_id=o.id AND i.code LIKE ? ESCAPE '\\'))");
      values.push(...Array(5).fill(`%${escapeLike(search)}%`));
    }
    if (bookingStatus) { clauses.push('o.booking_status=?'); values.push(bookingStatus); }
    if (originalStatus) { clauses.push('o.status=?'); values.push(originalStatus); }
    // Classify and prioritize before LIMIT so old active work cannot disappear behind recent cancelled requests.
    // Match String.trim() in the client helper, including line breaks and Unicode whitespace.
    const notesPresent = "length(trim(COALESCE(i.intake_notes,''),char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)))>0";
    const shared = "COALESCE(i.intake_shared_at,'')<>''";
    const photoPresent = "EXISTS(SELECT 1 FROM evidence e WHERE e.order_id=o.id AND e.item_id=i.id AND e.purpose='INITIAL_REVIEW')";
    const completeIntake = `EXISTS(SELECT 1 FROM order_items i WHERE i.order_id=o.id) AND NOT EXISTS(SELECT 1 FROM order_items i WHERE i.order_id=o.id AND NOT (${shared} AND ${notesPresent} AND ${photoPresent}))`;
    const startedIntake = `EXISTS(SELECT 1 FROM order_items i WHERE i.order_id=o.id AND (${shared} OR ${notesPresent} OR ${photoPresent}))`;
    const activeWarranty="w.order_id=o.id AND w.workflow_status IN ('SOLICITADA','RECIBIDO','EN PROCESO','FINALIZADO')";
    const warrantyNotes=notesPresent.replaceAll('i.intake_notes','w.intake_notes');
    const warrantyPhoto="EXISTS(SELECT 1 FROM warranty_evidence e WHERE e.warranty_id=w.id AND e.purpose='INITIAL_REVIEW')";
    const warrantyShared="COALESCE(w.intake_shared_at,'')<>''";
    const completeWarranty=`(${warrantyShared} AND ${warrantyNotes} AND ${warrantyPhoto})`;
    const hasActiveWarranty=`o.status='ENTREGADO' AND o.booking_status='APROBADA' AND EXISTS(SELECT 1 FROM warranties w WHERE ${activeWarranty})`;
    const warrantyPriority=`(SELECT MIN(CASE w.workflow_status WHEN 'RECIBIDO' THEN CASE WHEN ${completeWarranty} THEN 1 ELSE 0 END WHEN 'EN PROCESO' THEN 2 WHEN 'FINALIZADO' THEN 3 ELSE 4 END) FROM warranties w WHERE ${activeWarranty})`;
    const effectiveStatus=`CASE WHEN ${hasActiveWarranty} THEN CASE ${warrantyPriority} WHEN 0 THEN 'RECIBIDO' WHEN 1 THEN 'RECIBIDO' WHEN 2 THEN 'EN PROCESO' WHEN 3 THEN 'FINALIZADO' ELSE 'RECIBIDO' END ELSE o.status END`;
    const effectiveComplete=`CASE WHEN ${hasActiveWarranty} THEN NOT EXISTS(SELECT 1 FROM warranties w WHERE ${activeWarranty} AND NOT ${completeWarranty}) ELSE (${completeIntake}) END`;
    const effectiveStarted=`CASE WHEN ${hasActiveWarranty} THEN EXISTS(SELECT 1 FROM warranties w WHERE ${activeWarranty} AND (${warrantyShared} OR ${warrantyNotes} OR ${warrantyPhoto})) ELSE (${startedIntake}) END`;
    if(status){clauses.push(`(${effectiveStatus})=?`);values.push(status);}
    if (intakeStatus === 'COMPLETA') clauses.push(`(${effectiveComplete})`);
    if (intakeStatus === 'EN_CURSO') clauses.push(`(${effectiveStarted}) AND NOT (${effectiveComplete})`);
    if (intakeStatus === 'PENDIENTE') clauses.push(`NOT (${effectiveStarted})`);
    const queueDate=`CASE WHEN ${hasActiveWarranty} THEN COALESCE((SELECT MIN(julianday(COALESCE(NULLIF(w.received_at,''),w.created_at))) FROM warranties w WHERE ${activeWarranty}),julianday(o.appointment_start)) ELSE julianday(o.appointment_start) END`;
    const orderBy = sort === 'priority' ? `CASE
      WHEN o.booking_status='RECHAZADA' THEN 8 WHEN o.booking_status='CANCELADA' THEN 9
      WHEN o.booking_status IN ('PENDIENTE','PROPUESTA') THEN 5
      WHEN ${hasActiveWarranty} THEN ${warrantyPriority}
      WHEN o.booking_status='APROBADA' AND o.status='RECIBIDO' THEN CASE
        WHEN ${completeIntake} THEN 1
        WHEN COALESCE(o.appointment_arrived_at,'')<>'' OR ${startedIntake} THEN 0 ELSE 4 END
      WHEN o.status='EN PROCESO' THEN 2 WHEN o.status='FINALIZADO' THEN 3 WHEN o.status='ENTREGADO' THEN 6 ELSE 7 END,
      ((${queueDate}) IS NULL) ASC,(${queueDate}) ASC,
      (julianday(o.created_at) IS NULL) ASC,julianday(o.created_at) ASC,o.id ASC` : 'o.id DESC';
    const rows = db.prepare(`SELECT o.id FROM orders o JOIN customers c ON c.id=o.customer_id ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY ${orderBy} LIMIT 500`).all(...values);
    res.json({ orders: rows.map(r => getOrder(db, r.id)) });
  });
  app.post('/api/admin/orders', (req, res) => {
    const input = parse(bookingSchema, req.body);
    res.status(201).json({ order: createBooking(db, input, settings(), isoNow(), true) });
  });
  app.get('/api/admin/orders/:id', (req, res) => res.json({ order: getOrder(db, paramId(req.params.id)) }));
  app.post('/api/admin/orders/:id/items', (req, res) => {
    const orderId = paramId(req.params.id);
    const input = parse(z.object({ items: z.array(bookingItemSchema).min(1).max(20), reason: text(2000, 1), priceConfirmed: z.boolean().optional() }), req.body);
    const order = db.transaction(() => {
      const current = getOrder(db, orderId);
      if (current.bookingStatus === 'CANCELADA') throw new HttpError(409, 'Esta cita fue cancelada. El cliente debe reabrirla y solicitar un nuevo horario antes de agregar equipos.');
      if (!['RECIBIDO', 'EN PROCESO'].includes(current.status)) throw new HttpError(409, 'Esta orden ya finalizó. Agenda una nueva solicitud para recibir otros equipos');
      if (current.items.length + input.items.length > 20) throw new HttpError(400, 'Una orden puede tener como máximo 20 equipos');
      const services = getServices(db, input.items.map(item => item.serviceId));
      insertWorkItems(db, current, input.items, services);
      const priceConfirmed = input.priceConfirmed ?? current.priceConfirmed;
      db.prepare('UPDATE orders SET price_confirmed=?,updated_at=? WHERE id=?').run(priceConfirmed ? 1 : 0, isoNow(), orderId);
      const updated = getOrder(db, orderId);
      boundedTotal(updated.total);
      const included = updated.items.slice(current.items.length).map(item => `${item.code}: ${item.device} (${item.serviceName})`).join('; ');
      addHistory(db, orderId, current.status, `Se añadieron equipos a esta orden: ${included}. Motivo: ${input.reason}. Se conserva el mismo bloque de agenda; cada equipo agregado tendrá revisión inicial con notas y fotos antes de trabajarlo.`, isoNow());
      recordPriceChange(db, current, updated, input.reason, isoNow());
      return getOrder(db, orderId);
    }).immediate();
    res.status(201).json({ order });
  });
  app.get('/api/admin/orders/:id/availability', (req, res) => {
    const order = getOrder(db, paramId(req.params.id));
    const day = parse(date, req.query.date);
    const durationMinutes = req.query.durationMinutes === undefined ? order.durationMinutes
      : parse(appointmentDuration, Number(parse(z.string().regex(/^\d{1,4}$/, 'Duración inválida'), req.query.durationMinutes)));
    res.json({ slots: availability(db, settings(), day, durationMinutes, isoNow(), order.id), durationMinutes, blockedRanges: agendaBlockedRanges(db, day) });
  });
  app.patch('/api/admin/orders/:id', (req, res) => {
    const orderId = paramId(req.params.id);
    const input = parse(orderPatchSchema, req.body);
    const result = db.transaction(() => {
      const existing = getOrder(db, orderId);
      if (existing.bookingStatus === 'CANCELADA') throw new HttpError(409, 'Esta cita fue cancelada. El cliente debe reabrirla y solicitar un nuevo horario antes de modificar el trabajo.');
      if (input.paymentChannel && input.paymentChannel !== existing.paymentChannel) {
        if (existing.paid > 0 || existing.status === 'ENTREGADO') throw new HttpError(409, 'El medio de pago no puede cambiarse después de registrar abonos o entregar');
        db.prepare('UPDATE orders SET payment_channel=? WHERE id=?').run(input.paymentChannel, orderId);
      }
      if (input.items) {
        const ids = new Set();
        for (const item of input.items) {
          if (ids.has(item.id)) throw new HttpError(400, 'No repitas equipos en la actualización');
          ids.add(item.id);
          const oldItem = existing.items.find(i => i.id === item.id);
          if (!oldItem) throw new HttpError(400, 'El equipo no pertenece a esta orden');
          if (existing.status === 'ENTREGADO') {
            const unchangedParts = !item.partLines || (item.partLines.length === oldItem.partLines.length && item.partLines.every(p => {
              const old = oldItem.partLines.find(part => part.inventoryId === p.inventoryId);
              return old && old.quantity === p.quantity && old.unitPrice === (p.unitPrice ?? old.unitPrice) && old.unitCost === (p.unitCost ?? old.unitCost) && old.name === (p.name ?? old.name);
            }));
            if (!unchangedParts || (item.laborCost ?? oldItem.laborCost) !== oldItem.laborCost || (item.warrantyDays ?? oldItem.warrantyDays) !== oldItem.warrantyDays || (item.notes ?? oldItem.notes) !== oldItem.notes
              || (item.complexity ?? oldItem.complexity) !== oldItem.complexity || (item.estimatedDays ?? oldItem.estimatedDays) !== oldItem.estimatedDays || (item.timelineNotes ?? oldItem.timelineNotes) !== oldItem.timelineNotes) {
              throw new HttpError(409, 'Los valores, repuestos y garantía de una orden entregada ya están cerrados');
            }
            continue;
          }
          db.prepare('UPDATE order_items SET labor_cost=?,warranty_days=?,notes=?,complexity=?,estimated_days=?,timeline_notes=? WHERE id=?').run(
            item.laborCost ?? oldItem.laborCost, item.warrantyDays ?? oldItem.warrantyDays, item.notes ?? oldItem.notes,
            item.complexity ?? oldItem.complexity, item.estimatedDays ?? oldItem.estimatedDays, item.timelineNotes ?? oldItem.timelineNotes, item.id);
          if (item.partLines) {
            const partIds = new Set();
            const lines = item.partLines.map(part => {
              if (partIds.has(part.inventoryId)) throw new HttpError(400, 'Agrupa la cantidad de cada repuesto en una sola línea');
              partIds.add(part.inventoryId);
              const inv = db.prepare('SELECT * FROM inventory WHERE id=?').get(part.inventoryId);
              if (!inv) throw new HttpError(400, 'No se encontró un repuesto del inventario');
              const frozen = oldItem.partLines.find(p => p.inventoryId === part.inventoryId);
              boundedTotal(part.quantity * (part.unitPrice ?? frozen?.unitPrice ?? inv.price));
              return { ...part, name: frozen?.name || inv.name, unitCost: frozen?.unitCost ?? inv.cost, unitPrice: part.unitPrice ?? frozen?.unitPrice ?? inv.price };
            });
            db.prepare('DELETE FROM order_parts WHERE item_id=?').run(item.id);
            const insert = db.prepare('INSERT INTO order_parts(item_id,inventory_id,name,quantity,unit_cost,unit_price) VALUES(?,?,?,?,?,?)');
            for (const part of lines) insert.run(item.id, part.inventoryId, part.name, part.quantity, part.unitCost, part.unitPrice);
          }
        }
      }
      let current = getOrder(db, orderId);
      boundedTotal(current.total);
      boundedCost(current.items.reduce((sum, item) => sum + item.partLines.reduce((s, p) => s + p.unitCost * p.quantity, 0), 0), 'El costo total de los repuestos es demasiado grande');
      const nextStatus = input.status || current.status;
      if (nextStatus === 'ENTREGADO' && nextStatus !== current.status && current.total > current.paid) {
        throw new HttpError(409, `Registra el pago completo antes de entregar el trabajo. Saldo pendiente: $${(current.total - current.paid).toLocaleString('es-CO')}`);
      }
      if (input.startWithoutDeposit === true && !(current.status === 'RECIBIDO' && nextStatus === 'EN PROCESO')) throw new HttpError(409, 'La autorización sin abono sólo se registra al iniciar el trabajo');
      const nextPriceConfirmed = ['FINALIZADO', 'ENTREGADO'].includes(nextStatus) ? true : input.priceConfirmed ?? current.priceConfirmed;
      if (nextPriceConfirmed && current.total < current.paid && current.total !== existing.total && !input.priceChangeReason) throw new HttpError(409, 'Para reducir el total por debajo de los abonos, indica el motivo del ajuste');
      if (!nextPriceConfirmed && existing.priceConfirmed && current.paid > current.diagnosticPaymentTotal) throw new HttpError(409, 'Esta orden tiene abonos superiores a la revisión. Mantén el precio confirmado.');
      if (['FINALIZADO', 'ENTREGADO'].includes(current.status) && input.priceConfirmed === false) throw new HttpError(409, 'El precio final del trabajo ya está confirmado');
      if (nextStatus !== current.status) {
        if (statusSequence.indexOf(nextStatus) !== statusSequence.indexOf(current.status) + 1) throw new HttpError(409, 'Avanza los estados en orden: recibido, en proceso, finalizado y entregado');
        if (current.bookingStatus !== 'APROBADA') throw new HttpError(409, 'Aprueba la cita antes de empezar el trabajo');
        if (['EN PROCESO', 'FINALIZADO'].includes(nextStatus) && current.items.some(item => item.intake.status !== 'COMPARTIDA' || !item.intake.notes?.trim() || !item.intake.photos?.length)) throw new HttpError(409, 'Completa y comparte la revisión inicial con notas y foto de cada equipo antes de iniciar o finalizar el trabajo');
        if (nextStatus === 'EN PROCESO') {
          if (current.paid < current.diagnosticPaymentTotal) {
            if (input.startWithoutDeposit !== true) throw new HttpError(409, `Registra el abono de revisión de $${current.diagnosticPaymentTotal.toLocaleString('es-CO')} o autoriza expresamente iniciar sin abono`);
            if (!input.startWithoutDepositReason) throw new HttpError(400, 'Indica el motivo de la autorización para iniciar sin abono');
            const timestamp = isoNow();
            db.prepare('UPDATE orders SET start_without_deposit=1,start_without_deposit_reason=?,start_without_deposit_at=? WHERE id=?').run(input.startWithoutDepositReason, timestamp, orderId);
            addHistory(db, orderId, nextStatus, `La tienda autorizó iniciar sin completar el abono de revisión. Motivo: ${input.startWithoutDepositReason}. Esta autorización no registra un pago ni reduce el saldo.`, timestamp);
          }
        }
        if (nextStatus === 'ENTREGADO') {
          const committed = db.prepare('SELECT inventory_committed FROM orders WHERE id=?').get(orderId).inventory_committed;
          if (!committed) consumeOrderStock(db, current);
          db.prepare('UPDATE orders SET inventory_committed=1,delivered_at=? WHERE id=?').run(isoNow(), orderId);
        }
        let statusNote = input.publicNotes || `El trabajo cambió a ${nextStatus.toLowerCase()}.`;
        if (nextStatus === 'FINALIZADO') {
          const timestamp = isoNow(), deadline = new Date(new Date(timestamp).getTime() + 30 * 86400000).toISOString();
          db.prepare('UPDATE orders SET finalized_at=?,pickup_deadline=? WHERE id=?').run(timestamp, deadline, orderId);
          const agendaEnd = effectiveAgendaEnd(current.appointmentStart, current.appointmentEnd, timestamp);
          const reservationNote = agendaEnd <= current.appointmentStart
            ? 'Se liberó todo el bloque reservado'
            : `La reserva termina efectivamente en ${appointmentLabel(agendaEnd)}`;
          statusNote += ` Finalización publicada en el seguimiento. ${reservationNote}; horario previsto original: ${appointmentLabel(current.appointmentStart)} a ${appointmentLabel(current.appointmentEnd)}. Recoge el equipo a más tardar el ${appointmentLabel(deadline)} (30 días desde la finalización).`;
        }
        addHistory(db, orderId, nextStatus, statusNote, isoNow());
      } else if (input.publicNotes !== undefined && input.publicNotes !== current.publicNotes) {
        addHistory(db, orderId, current.status, input.publicNotes || 'La tienda actualizó las notas del trabajo.', isoNow());
      }
      db.prepare('UPDATE orders SET status=?,price_confirmed=?,public_notes=?,internal_notes=?,delivery_notes=?,updated_at=? WHERE id=?').run(
        nextStatus, nextPriceConfirmed ? 1 : 0, input.publicNotes ?? current.publicNotes, input.internalNotes ?? current.internalNotes, input.deliveryNotes ?? current.deliveryNotes, isoNow(), orderId);
      const updated = getOrder(db, orderId);
      recordPriceChange(db, existing, updated, input.priceChangeReason, isoNow(), nextStatus === 'FINALIZADO' ? 'Trabajo finalizado y valor final confirmado por la tienda.' : 'Valor confirmado por la tienda.');
      return getOrder(db, orderId);
    }).immediate();
    res.json({ order: result });
  });
  app.post('/api/admin/orders/:id/booking', (req, res) => {
    const orderId = paramId(req.params.id);
    const input = parse(z.object({ action: z.enum(['approve', 'reject', 'propose']), appointmentStart: instant.optional(), expectedAppointmentEnd: instant.optional(), durationMinutes: appointmentDuration.optional(), note: text(2000).default(''), priceConfirmed: z.boolean().optional(), priceChangeReason: text(2000).optional(), paymentChannel: paymentChannel.optional(), items: z.array(quoteItemSchema).max(20).optional() }), req.body);
    const response = db.transaction(() => {
      const current = getOrder(db, orderId);
      const timestamp = isoNow();
      const firstResponse = !db.prepare('SELECT first_booking_response_at FROM orders WHERE id=?').get(orderId).first_booking_response_at;
      if (input.expectedAppointmentEnd !== undefined && input.expectedAppointmentEnd !== current.appointmentEnd) throw new HttpError(409, 'El horario ya cambió. Actualiza la orden antes de modificar la cita');
      if (current.bookingStatus === 'CANCELADA') throw new HttpError(409, 'Esta cita fue cancelada por inasistencia. El cliente puede reabrir la misma orden desde su seguimiento.');
      const hasReceivedActivity = current.appointment.arrivedAt || current.items.some(item => item.notes.trim() || item.intake.sharedAt || item.intake.notes.trim() || item.intake.photos.length) || current.evidence.length;
      const movesAppointment = input.action !== 'approve' || (input.appointmentStart && input.appointmentStart !== current.appointmentStart) || (input.durationMinutes !== undefined && input.durationMinutes !== current.durationMinutes);
      if (hasReceivedActivity && movesAppointment) throw new HttpError(409, 'Los equipos ya fueron recibidos o revisados. No se puede cambiar ni rechazar su cita.');
      if (current.status !== 'RECIBIDO') throw new HttpError(409, 'La cita de un trabajo iniciado ya está cerrada');
      if (input.paymentChannel && input.paymentChannel !== current.paymentChannel) {
        if (current.paid > 0) throw new HttpError(409, 'El medio de pago no puede cambiarse después de registrar abonos');
        db.prepare('UPDATE orders SET payment_channel=? WHERE id=?').run(input.paymentChannel, orderId);
      }
      const itemIds = new Set();
      for (const item of input.items || []) {
        if (itemIds.has(item.id)) throw new HttpError(400, 'No repitas equipos en la cotización');
        itemIds.add(item.id);
        const old = current.items.find(i => i.id === item.id);
        if (!old) throw new HttpError(400, 'El equipo no pertenece a esta orden');
        db.prepare('UPDATE order_items SET labor_cost=?,complexity=?,estimated_days=?,timeline_notes=? WHERE id=?').run(
          item.laborCost ?? old.laborCost, item.complexity ?? old.complexity, item.estimatedDays ?? old.estimatedDays, item.timelineNotes ?? old.timelineNotes, item.id);
      }
      const updated = getOrder(db, orderId);
      boundedTotal(updated.total);
      const priceConfirmed = input.priceConfirmed ?? current.priceConfirmed;
      if (priceConfirmed && updated.total < updated.paid && updated.total !== current.total && !input.priceChangeReason) throw new HttpError(409, 'Para reducir el total por debajo de los abonos, indica el motivo del ajuste');
      if (!priceConfirmed && current.priceConfirmed && updated.paid > updated.diagnosticPaymentTotal) throw new HttpError(409, 'Esta orden tiene abonos superiores a la revisión. Mantén el precio confirmado.');
      const bookingStatus = { approve: 'APROBADA', reject: 'RECHAZADA', propose: 'PROPUESTA' }[input.action];
      const start = input.action === 'reject' ? current.appointmentStart : input.appointmentStart || current.appointmentStart;
      if (input.action === 'propose' && !input.appointmentStart) throw new HttpError(400, 'Selecciona la fecha que deseas proponer');
      const duration = input.action === 'reject' ? current.durationMinutes : input.durationMinutes ?? current.durationMinutes;
      const end = input.action === 'reject' || (hasReceivedActivity && !movesAppointment) ? current.appointmentEnd : validateAppointment(db, settings(), start, duration, timestamp, orderId);
      const scheduleChanged = start !== current.appointmentStart || end !== current.appointmentEnd;
      const confirmsPickup = current.deliveryRequested && bookingStatus === 'APROBADA';
      const confirmedAt = confirmsPickup ? (!scheduleChanged && current.bookingStatus === 'APROBADA' ? current.appointment.confirmedAt || timestamp : timestamp)
        : scheduleChanged || bookingStatus !== 'APROBADA' ? null : current.appointment.confirmedAt;
      if (start !== current.appointmentStart || bookingStatus !== 'APROBADA' || current.bookingStatus !== 'APROBADA') resetAppointmentNotices(db, orderId);
      db.prepare('UPDATE orders SET booking_status=?,price_confirmed=?,appointment_start=?,appointment_end=?,updated_at=?,first_booking_response_at=COALESCE(first_booking_response_at,?),appointment_confirmed_at=? WHERE id=?').run(bookingStatus, priceConfirmed ? 1 : 0, start, end, timestamp, timestamp, confirmedAt, orderId);
      if (scheduleChanged || bookingStatus !== 'APROBADA') {
        db.prepare('UPDATE orders SET appointment_arrived_at=NULL,appointment_cancelled_at=NULL,appointment_cancellation_reason=NULL WHERE id=?').run(orderId);
      }
      const note = input.note || { approve: 'La tienda aprobó la cita.', reject: 'La tienda rechazó la solicitud. Contacta por WhatsApp para otra disponibilidad.', propose: 'La tienda ofreció un nuevo horario. Confirma si puedes asistir.' }[input.action];
      const durationNote = duration !== current.durationMinutes ? ` El bloque de agenda cambió de ${current.durationMinutes} a ${duration} minutos. Nuevo fin: ${appointmentLabel(end)}.` : '';
      addHistory(db, orderId, current.status, note + durationNote, timestamp);
      const result = getOrder(db, orderId);
      recordPriceChange(db, current, result, input.priceChangeReason, isoNow(), input.note || 'Precio confirmado al gestionar la cita.');
      return {order:getOrder(db, orderId),firstResponse};
    }).immediate();
    res.json(response);
  });
  app.post('/api/admin/orders/:id/extend', (req, res) => {
    const orderId = paramId(req.params.id);
    const input = parse(z.object({ additionalMinutes: appointmentDuration, reason: text(2000, 1), expectedAppointmentEnd: instant }), req.body);
    const order = db.transaction(() => {
      const current = getOrder(db, orderId);
      if (current.bookingStatus !== 'APROBADA' || !['RECIBIDO', 'EN PROCESO'].includes(current.status)) throw new HttpError(409, 'Sólo puedes ampliar trabajos aprobados que estén recibidos o en proceso');
      if (input.expectedAppointmentEnd !== current.appointmentEnd) throw new HttpError(409, 'El horario ya cambió. Actualiza la orden antes de volver a ampliar');
      const duration = current.durationMinutes + input.additionalMinutes;
      if (duration > 1440) throw new HttpError(409, 'La duración total del bloque no puede superar 1440 minutos');
      const timestamp = isoNow();
      const end = validateAppointmentExtension(db, settings(), current, duration, timestamp);
      db.prepare('UPDATE orders SET appointment_end=?,updated_at=? WHERE id=?').run(end, timestamp, orderId);
      addHistory(db, orderId, current.status, `La tienda amplió el bloque de agenda ${input.additionalMinutes} minutos. Fin anterior: ${appointmentLabel(current.appointmentEnd)}. Nuevo fin: ${appointmentLabel(end)}. Motivo: ${input.reason}`, timestamp);
      return getOrder(db, orderId);
    }).immediate();
    res.json({ order });
  });
  app.post('/api/admin/orders/:id/payments', (req, res) => {
    const orderId = paramId(req.params.id);
    const input = parse(z.object({ amount: money.refine(v => v > 0, 'El abono debe ser mayor que cero'), method: text(40, 1), at: instant.optional() }), req.body);
    if (input.at && new Date(input.at).getTime() > new Date(now()).getTime() + 60000) throw new HttpError(400, 'No registres pagos con una fecha futura');
    const order = db.transaction(() => {
      const current = getOrder(db, orderId);
      if (current.bookingStatus !== 'APROBADA') throw new HttpError(409, 'La tienda debe aprobar la solicitud antes de recibir cualquier pago');
      const confirmed = current.priceConfirmed || ['FINALIZADO', 'ENTREGADO'].includes(current.status);
      const paymentLimit = confirmed ? current.total : current.diagnosticPaymentTotal;
      if (current.paid + input.amount > paymentLimit) throw new HttpError(409, confirmed ? 'El pago supera el saldo de la orden' : `Sin precio confirmado, sólo puedes registrar la revisión de $${current.diagnosticPaymentTotal.toLocaleString('es-CO')} en total con el medio de pago elegido. Los abonos adicionales se reciben después de confirmar el precio.`);
      boundedTotal(current.paid + input.amount);
      db.prepare('INSERT INTO payments(order_id,amount,method,at) VALUES(?,?,?,?)').run(orderId, input.amount, input.method, input.at || isoNow());
      db.prepare('UPDATE orders SET updated_at=? WHERE id=?').run(isoNow(), orderId);
      return getOrder(db, orderId);
    }).immediate();
    res.json({ order });
  });

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 8, fields: 2, fieldSize: 3000, parts: 10 } });
  app.post('/api/admin/orders/:id/evidence', (req, _res, next) => {
    if (getOrder(db, paramId(req.params.id)).bookingStatus === 'CANCELADA') throw new HttpError(409, 'Reabre y aprueba la cita antes de agregar evidencias de trabajo.');
    next();
  }, upload.array('photos', 8), (req, res) => {
    const orderId = paramId(req.params.id);
    const caption = parse(text(2000), req.body.caption || '');
    const visible = boolValue(req.body.visible);
    if (!req.files?.length) throw new HttpError(400, 'Adjunta por lo menos una foto');
    const files = req.files.map(file => {
      const b = file.buffer;
      let extension; let mime;
      if (b.length >= 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) { extension = '.jpg'; mime = 'image/jpeg'; }
      else if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && b.subarray(12, 16).toString('ascii') === 'IHDR') { extension = '.png'; mime = 'image/png'; }
      else if (b.length >= 20 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' && ['VP8 ', 'VP8L', 'VP8X'].includes(b.subarray(12, 16).toString('ascii'))) { extension = '.webp'; mime = 'image/webp'; }
      else throw new HttpError(400, 'Sólo se permiten imágenes JPEG, PNG y WebP válidas');
      return { buffer: b, filename: `${crypto.randomUUID()}${extension}`, mime };
    });
    const saved = [];
    try {
      db.transaction(() => {
        for (const file of files) {
          const filePath = path.join(uploadsDir, file.filename);
          fs.writeFileSync(filePath, file.buffer, { flag: 'wx' });
          saved.push(filePath);
          db.prepare('INSERT INTO evidence(order_id,filename,mime_type,caption,visible,created_at) VALUES(?,?,?,?,?,?)').run(orderId, file.filename, file.mime, caption, visible ? 1 : 0, isoNow());
        }
        db.prepare('UPDATE orders SET updated_at=? WHERE id=?').run(isoNow(), orderId);
      }).immediate();
    } catch (error) { for (const filePath of saved) fs.rmSync(filePath, { force: true }); throw error; }
    res.status(201).json({ order: getOrder(db, orderId) });
  });
  function sendEvidence(res, e) {
    const filePath = path.join(uploadsDir, path.basename(e.filename));
    if (!fs.existsSync(filePath)) throw new HttpError(404, 'El archivo de evidencia no está disponible');
    res.type(e.mime_type).set('Content-Disposition', `inline; filename="evidencia-${e.id}${path.extname(e.filename)}"`).sendFile(filePath);
  }
  app.get('/api/admin/evidence/:id', (req, res) => {
    const e = db.prepare('SELECT * FROM evidence WHERE id=?').get(paramId(req.params.id));
    if (!e) throw new HttpError(404, 'No se encontró la evidencia');
    sendEvidence(res, e);
  });
  app.get('/api/admin/orders/:id/invoice', (req, res) => {
    const order = getOrder(db, paramId(req.params.id));
    if (order.status !== 'ENTREGADO') throw new HttpError(409, 'La factura se genera al entregar el trabajo');
    sendInvoice(res, order, settings());
  });

  app.get('/api/admin/customers', (req, res) => {
    const search = req.query.search ? parse(text(200), req.query.search) : '';
    const term = `%${escapeLike(search)}%`;
    const rows = db.prepare("SELECT * FROM customers WHERE document LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR (first_name || ' ' || last_name) LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 1000").all(term, term, term);
    res.json({ customers: rows.map(customerFromRow) });
  });
  app.post('/api/admin/customers', (req, res) => {
    const c = parse(customerSchema, req.body);
    const saved = db.prepare('INSERT INTO customers(first_name,last_name,document,phone,address,created_at) VALUES(?,?,?,?,?,?)').run(c.firstName, c.lastName, c.document, c.phone, c.address, isoNow());
    res.status(201).json({ customer: customerFromRow(db.prepare('SELECT * FROM customers WHERE id=?').get(saved.lastInsertRowid)) });
  });
  app.patch('/api/admin/customers/:id', (req, res) => {
    const customerId = paramId(req.params.id);
    const old = customerFromRow(db.prepare('SELECT * FROM customers WHERE id=?').get(customerId));
    if (!old) throw new HttpError(404, 'No se encontró el cliente');
    const c = parse(customerSchema, { ...old, ...req.body });
    db.prepare('UPDATE customers SET first_name=?,last_name=?,document=?,phone=?,address=? WHERE id=?').run(c.firstName, c.lastName, c.document, c.phone, c.address, customerId);
    res.json({ customer: customerFromRow(db.prepare('SELECT * FROM customers WHERE id=?').get(customerId)) });
  });
  app.get('/api/admin/services', (_req, res) => res.json({ services: db.prepare('SELECT * FROM services ORDER BY category,id').all().map(s => serviceFor(db, s)) }));
  app.post('/api/admin/services', (req, res) => {
    const s = parse(serviceSchema, { ...req.body, warrantyDays: req.body.warrantyDays ?? settings().warrantyDays });
    const service = db.transaction(() => {
      const category = resolveServiceCategory(db, s.categoryId, s.category);
      const saved = db.prepare('INSERT INTO services(name,description,category,category_id,duration_minutes,labor_cost,warranty_days,active) VALUES(?,?,?,?,?,?,?,?)').run(s.name, s.description, category.name, category.id, s.durationMinutes, s.laborCost, s.warrantyDays, s.active ? 1 : 0);
      return serviceFor(db, db.prepare('SELECT * FROM services WHERE id=?').get(saved.lastInsertRowid));
    }).immediate();
    res.status(201).json({ service });
  });
  app.patch('/api/admin/services/:id', (req, res) => {
    const serviceId = paramId(req.params.id);
    const service = db.transaction(() => {
      const old = serviceFromRow(db.prepare('SELECT * FROM services WHERE id=?').get(serviceId));
      if (!old) throw new HttpError(404, 'No se encontró el trabajo');
      // Older clients send only the category name; an explicit ID always takes precedence.
      const legacyCategory = req.body.category !== undefined && req.body.categoryId === undefined;
      const s = parse(serviceSchema, { ...old, ...req.body, ...(legacyCategory ? { categoryId: null } : {}) });
      const category = resolveServiceCategory(db, s.categoryId, s.category, old.categoryId);
      db.prepare('UPDATE services SET name=?,description=?,category=?,category_id=?,duration_minutes=?,labor_cost=?,warranty_days=?,active=? WHERE id=?').run(s.name, s.description, category.name, category.id, s.durationMinutes, s.laborCost, s.warrantyDays, s.active ? 1 : 0, serviceId);
      return serviceFor(db, db.prepare('SELECT * FROM services WHERE id=?').get(serviceId));
    }).immediate();
    res.json({ service });
  });
  app.get('/api/admin/inventory', (_req, res) => res.json({ inventory: db.prepare('SELECT * FROM inventory ORDER BY name,id').all().map(i => inventoryFor(db, i)) }));
  app.post('/api/admin/inventory', (req, res) => {
    const i = parse(inventorySchema, req.body);
    const price = boundedTotal(i.price ?? Math.round(i.cost * (1 + i.markup / 100)));
    const category = resolveCategory(db, i.categoryId, i.category);
    const saved = db.prepare('INSERT INTO inventory(sku,name,category,category_id,description,visible,cost,markup,price,stock,min_stock,stock_managed,manual_available) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(i.sku, i.name, category.name, category.id, i.description, +i.visible, i.cost, i.markup, price, i.stock, i.minStock, +i.stockManaged, +i.hasAvailability);
    res.status(201).json({ item: inventoryFor(db, db.prepare('SELECT * FROM inventory WHERE id=?').get(saved.lastInsertRowid)) });
  });
  app.patch('/api/admin/inventory/:id', (req, res) => {
    const inventoryId = paramId(req.params.id);
    const old = inventoryFromRow(db.prepare('SELECT * FROM inventory WHERE id=?').get(inventoryId));
    if (!old) throw new HttpError(404, 'No se encontró el producto');
    const i = parse(inventorySchema, { ...old, ...req.body });
    const price = boundedTotal(req.body.price ?? (req.body.cost !== undefined || req.body.markup !== undefined ? Math.round(i.cost * (1 + i.markup / 100)) : old.price));
    const category = resolveCategory(db, i.categoryId, i.category);
    db.prepare('UPDATE inventory SET sku=?,name=?,category=?,category_id=?,description=?,visible=?,cost=?,markup=?,price=?,stock=?,min_stock=?,stock_managed=?,manual_available=? WHERE id=?').run(i.sku, i.name, category.name, category.id, i.description, +i.visible, i.cost, i.markup, price, i.stock, i.minStock, +i.stockManaged, +i.hasAvailability, inventoryId);
    res.json({ item: inventoryFor(db, db.prepare('SELECT * FROM inventory WHERE id=?').get(inventoryId)) });
  });

  function expenseFromRow(e) { return { id: e.id, description: e.description, category: e.category, amount: e.amount, date: e.date, createdAt: e.created_at }; }
  function getSales() {
    return db.prepare('SELECT * FROM sales ORDER BY date DESC,id DESC').all().map(s => ({ id: s.id, customerId: s.customer_id,
      customer: s.customer_id ? customerFromRow(db.prepare('SELECT * FROM customers WHERE id=?').get(s.customer_id)) : null,
      method: paymentMethodLabel(s.method), date: s.date, total: s.total, cost: s.cost, createdAt: s.created_at,
      items: db.prepare('SELECT inventory_id AS inventoryId,name,quantity,unit_price AS unitPrice,unit_cost AS unitCost FROM sale_items WHERE sale_id=? ORDER BY id').all(s.id),
    }));
  }
  app.get('/api/admin/expenses', (_req, res) => res.json({ expenses: db.prepare('SELECT * FROM expenses ORDER BY date DESC,id DESC').all().map(expenseFromRow) }));
  app.post('/api/admin/expenses', (req, res) => {
    const e = parse(z.object({ description: text(1000, 1), category: text(80, 1), amount: money.refine(v => v > 0, 'El gasto debe ser mayor que cero'), date }), req.body);
    const saved = db.prepare('INSERT INTO expenses(description,category,amount,date,created_at) VALUES(?,?,?,?,?)').run(e.description, e.category, e.amount, e.date, isoNow());
    res.status(201).json({ expense: expenseFromRow(db.prepare('SELECT * FROM expenses WHERE id=?').get(saved.lastInsertRowid)) });
  });
  app.delete('/api/admin/expenses/:id', (req, res) => {
    const result = db.prepare('DELETE FROM expenses WHERE id=?').run(paramId(req.params.id));
    if (!result.changes) throw new HttpError(404, 'No se encontró el gasto');
    res.json({ deleted: true });
  });
  app.get('/api/admin/sales', (_req, res) => res.json({ sales: getSales() }));
  app.post('/api/admin/sales', (req, res) => {
    const input = parse(z.object({ customerId: id.nullable().optional(), items: z.array(z.object({ inventoryId: id,
      quantity: z.number().int().positive().max(10000), unitPrice: money.refine(value => value > 0, 'Define el precio antes de registrar la venta') })).min(1).max(100), method: text(40, 1), date: date.optional() }), req.body);
    const saleId = db.transaction(() => {
      if (input.customerId && !db.prepare('SELECT id FROM customers WHERE id=?').get(input.customerId)) throw new HttpError(400, 'No se encontró el cliente');
      const ids = new Set();
      const items = input.items.map(i => {
        if (ids.has(i.inventoryId)) throw new HttpError(400, 'Agrupa la cantidad de cada producto en una sola línea');
        ids.add(i.inventoryId);
        const inv = db.prepare('SELECT * FROM inventory WHERE id=?').get(i.inventoryId);
        if (!inv) throw new HttpError(400, 'No se encontró un producto del inventario');
        if (availableForManual(db, i.inventoryId) < i.quantity) throw new HttpError(409, `No hay suficientes unidades libres de ${inv.name}; algunas pueden estar reservadas`);
        return { ...i, name: inv.name, unitCost: inv.cost, stockManaged: inv.stock_managed !== 0 };
      });
      const total = boundedTotal(items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0));
      const cost = boundedCost(items.reduce((sum, i) => sum + i.quantity * i.unitCost, 0));
      const saved = db.prepare('INSERT INTO sales(customer_id,method,date,total,cost,created_at) VALUES(?,?,?,?,?,?)').run(input.customerId || null, input.method, input.date || bogotaDate(isoNow()), total, cost, isoNow());
      const saleId = Number(saved.lastInsertRowid);
      for (const i of items) {
        if (i.stockManaged) {
          const result = db.prepare('UPDATE inventory SET stock=stock-? WHERE id=? AND stock>=?').run(i.quantity, i.inventoryId, i.quantity + reservedStock(db, i.inventoryId));
          if (!result.changes) throw new HttpError(409, 'El inventario cambió. Revisa el stock y vuelve a intentar.');
        }
        db.prepare('INSERT INTO sale_items(sale_id,inventory_id,name,quantity,unit_price,unit_cost) VALUES(?,?,?,?,?,?)').run(saleId, i.inventoryId, i.name, i.quantity, i.unitPrice, i.unitCost);
      }
      return saleId;
    }).immediate();
    res.status(201).json({ sale: getSales().find(s => s.id === saleId) });
  });


  app.get('/api/admin/dashboard', (req, res) => {
    const asOf = isoNow(), today = bogotaDate(asOf);
    const from = parse(date, req.query.from || `${today.slice(0, 7)}-01`);
    const to = parse(date, req.query.to || today);
    if (from > to) throw new HttpError(400, 'La fecha inicial debe ser anterior a la final');
    if (new Date(to).getTime() - new Date(from).getTime() > 3660 * 86400000) throw new HttpError(400, 'Consulta como máximo diez años por rango');
    const inRange = d => d >= from && d <= to;
    const payments = db.prepare(`SELECT p.*,o.number AS order_number,c.first_name,c.last_name FROM payments p
      JOIN orders o ON o.id=p.order_id JOIN customers c ON c.id=o.customer_id ORDER BY p.at DESC,p.id DESC`).all()
      .filter(p => inRange(bogotaDate(p.at))).map(p => ({ id: p.id, orderId: p.order_id, orderNumber: p.order_number, number: p.order_number,
        customerName: `${p.first_name} ${p.last_name}`, amount: p.amount, method: paymentMethodLabel(p.method), at: p.at }));
    const sales = getSales().filter(s => inRange(s.date));
    const expenses = db.prepare('SELECT * FROM expenses ORDER BY date DESC,id DESC').all().filter(e => inRange(e.date)).map(expenseFromRow);
    const shopPayments = db.prepare(`SELECT p.*,o.number AS order_number,c.first_name,c.last_name FROM shop_payments p
      JOIN shop_orders o ON o.id=p.order_id JOIN customers c ON c.id=o.customer_id ORDER BY p.at DESC,p.id DESC`).all()
      .filter(p => inRange(bogotaDate(p.at))).map(p => ({ id: p.id,orderId: p.order_id,orderNumber: p.order_number,customerName: `${p.first_name} ${p.last_name}`,amount: p.amount,method: paymentMethodLabel(p.method),at: p.at }));
    const inventoryPurchases = db.prepare(`SELECT p.id,p.inventory_id AS inventoryId,i.name,p.quantity,p.unit_cost AS unitCost,p.amount,p.note,p.at
      FROM inventory_purchases p JOIN inventory i ON i.id=p.inventory_id ORDER BY p.at DESC,p.id DESC`).all().filter(p => inRange(bogotaDate(p.at)));
    const fulfilledShop = db.prepare('SELECT id,shipped_at FROM shop_orders WHERE inventory_committed=1').all().filter(o => inRange(bogotaDate(o.shipped_at)));
    const shopCosts = fulfilledShop.reduce((sum, o) => sum + getShopOrder(db, o.id).cost, 0);
    const deliveredShop = db.prepare("SELECT delivered_at FROM shop_orders WHERE status='ENTREGADO'").all().filter(o => inRange(bogotaDate(o.delivered_at)));
    const delivered = db.prepare("SELECT id,delivered_at FROM orders WHERE status='ENTREGADO'").all().filter(o => inRange(bogotaDate(o.delivered_at)));
    const repairCosts = delivered.reduce((sum, o) => sum + getOrder(db, o.id).items.reduce((s, i) => s + i.partLines.reduce((n, p) => n + p.unitCost * p.quantity, 0), 0), 0);
    const income = payments.reduce((s, p) => s + p.amount, 0) + sales.reduce((s, i) => s + i.total, 0) + shopPayments.reduce((s, p) => s + p.amount, 0);
    const expenseTotal = expenses.reduce((s, e) => s + e.amount, 0);
    const partCosts = repairCosts + sales.reduce((s, i) => s + i.cost, 0) + shopCosts;
    const purchaseTotal = inventoryPurchases.reduce((sum, p) => sum + p.amount, 0);
    const stats = { income, expenses: expenseTotal, partCosts, profit: income - expenseTotal - partCosts,
      inventoryPurchases: purchaseTotal,cashBalance: income - expenseTotal - purchaseTotal,
      pendingShop: db.prepare("SELECT count(*) AS n FROM shop_orders WHERE status='SOLICITADO'").get().n,
      shopPending: db.prepare("SELECT count(*) AS n FROM shop_orders WHERE status='SOLICITADO'").get().n,
      shopActive: db.prepare("SELECT count(*) AS n FROM shop_orders WHERE status IN ('CONFIRMADO','EN PREPARACION','LISTO','ENVIADO')").get().n,
      shopDelivered: deliveredShop.length,
      unavailableProducts: db.prepare('SELECT id,stock_managed,manual_available FROM inventory').all()
        .filter(item => item.stock_managed === 0 ? !item.manual_available : availableForManual(db, item.id) === 0).length,
      pending: db.prepare("SELECT count(*) AS n FROM orders WHERE booking_status='PENDIENTE'").get().n,
      active: db.prepare("SELECT count(*) AS n FROM orders WHERE booking_status='APROBADA' AND status IN ('RECIBIDO','EN PROCESO','FINALIZADO')").get().n,
      delivered: delivered.length, lowStock: db.prepare('SELECT count(*) AS n FROM inventory WHERE stock_managed=1 AND stock<=min_stock').get().n };
    const months = new Map();
    let month = from.slice(0, 7);
    while (month <= to.slice(0, 7)) {
      months.set(month, { month, income: 0, expenses: 0, inventoryPurchases: 0 });
      const [y, m] = month.split('-').map(Number);
      month = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    }
    for (const p of payments) months.get(bogotaDate(p.at).slice(0, 7)).income += p.amount;
    for (const s of sales) months.get(s.date.slice(0, 7)).income += s.total;
    for (const p of shopPayments) months.get(bogotaDate(p.at).slice(0, 7)).income += p.amount;
    for (const e of expenses) months.get(e.date.slice(0, 7)).expenses += e.amount;
    for (const p of inventoryPurchases) months.get(bogotaDate(p.at).slice(0, 7)).inventoryPurchases += p.amount;
    const recentOrders = db.prepare('SELECT id FROM orders ORDER BY id DESC LIMIT 8').all().map(o => getOrder(db, o.id));
    const repairOrders = db.prepare("SELECT id FROM orders WHERE booking_status='APROBADA' AND status IN ('RECIBIDO','EN PROCESO') ORDER BY id").all().map(o => getOrder(db, o.id, asOf));
    const upcoming = db.prepare(`SELECT id FROM orders WHERE booking_status IN ('APROBADA','PROPUESTA') AND status NOT IN ('FINALIZADO','ENTREGADO') AND (${agendaEndSql()})>=? ORDER BY appointment_start LIMIT 30`).all(isoNow()).map(o => getOrder(db, o.id));
    const recentShopOrders = db.prepare('SELECT id FROM shop_orders ORDER BY id DESC LIMIT 8').all().map(o => getShopOrder(db, o.id));
    res.json({ stats, recentOrders, repairOrders, asOf, recentShopOrders, upcoming, monthly: [...months.values()], payments, shopPayments, inventoryPurchases, sales, expenses, from, to });
  });
  app.get('/api/admin/export', (_req, res) => {
    const tables = ['customers', 'services', 'inventory', 'orders', 'order_items', 'order_parts', 'evidence', 'history', 'payments', 'sales', 'sale_items', 'expenses', 'warranties',
      'categories','catalog_photos','inventory_purchases','shop_orders','shop_order_items','shop_payments','shop_history','reviews','shop_warranties','agenda_blocks','warranty_history','warranty_evidence'];
    const exported = { version: 3, exportedAt: isoNow(), settings: settings(), records: Object.fromEntries(tables.map(t => [t, db.prepare(`SELECT * FROM ${t}`).all()])) };
    res.setHeader('Content-Disposition', `attachment; filename="gamerland-registros-${bogotaDate(isoNow())}.json"`);
    res.json(exported);
  });

  registerCommerce(app, { db,settings,isoNow,uploadsDir,identityLimiter,originGuard });
  registerWorkWarranties(app, { db,isoNow,identityLimiter,originGuard,uploadsDir });
  notifications.register(app);
  registerAdminManagement(app, { db,uploadsDir,isoNow });
  registerIntake(app, { db,uploadsDir,isoNow });
  registerOrderDeletion(app, { db,uploadsDir });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'No se encontró esta ruta' }));
  registerSearchFiles(app, settings);
  const distDir = path.join(rootDir, 'dist');
  if (fs.existsSync(path.join(distDir, 'index.html'))) {
    const htmlTemplate = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
    app.use((req, res, next) => {
      if (Object.keys(req.query).length) res.set('X-Robots-Tag', 'noindex, nofollow');
      let pathname;
      try { pathname = decodeURIComponent(req.path); } catch { return res.status(400).set('X-Robots-Tag', 'noindex').type('text/plain').send('Dirección inválida'); }
      if (['GET', 'HEAD'].includes(req.method) && pathname.toLowerCase() === '/index.html') {
        const queryIndex = req.originalUrl.indexOf('?');
        return res.redirect(301, `/${queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : ''}`);
      }
      next();
    });
    app.use(express.static(distDir, { index: false, maxAge: '1h' }));
    app.get('*', (req, res) => {
      const home = req.path === '/', owner = req.path.startsWith('/admin');
      const notFound = !home && !owner, indexable = home && !Object.keys(req.query).length;
      res.set('Cache-Control', 'no-store');
      if (!indexable) res.set('X-Robots-Tag', 'noindex, nofollow');
      const publicConfig = publicSettings(settings());
      const services = indexable ? db.prepare('SELECT name FROM services WHERE active=1 ORDER BY category,id').all() : [];
      res.status(notFound ? 404 : 200).type('html').send(renderSeoHtml(htmlTemplate, { settings: publicConfig, services, indexable, owner, notFound }));
    });
  } else {
    app.get('*', (_req, res) => res.status(503).type('text/plain').send('Gamerland: ejecuta npm run build o abre el frontend de desarrollo en el puerto 5173.'));
  }
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return res.end();
    if (error instanceof multer.MulterError) return res.status(400).json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'Cada foto debe pesar como máximo 8 MB' : 'Adjunta como máximo 8 fotos JPEG, PNG o WebP y una descripción corta' });
    if (error.code?.startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({ error: 'Este registro ya existe o tiene datos que impiden guardarlo. Revisa documento, SKU y relaciones.' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'La solicitud es demasiado grande' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'El JSON enviado no es válido' });
    const status = error instanceof HttpError ? error.status : 500;
    if (status === 500) console.error('Error del servidor Gamerland:', error.name, error.code || '', error.message);
    res.status(status).json({ error: status === 500 ? 'Ocurrió un error al procesar la solicitud. Vuelve a intentar.' : error.message });
  });
  const close = () => { notifications.close(); db.close(); };
  app.locals.db = db;
  app.locals.notifications = notifications;
  return { app, db, close };
}
