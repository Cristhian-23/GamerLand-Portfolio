import webpush from 'web-push';
import { z } from 'zod';
import { HttpError, parse, paramId } from './validation.js';
import { createAppointmentNotices } from './appointment-notifications.js';

const notification = row => ({ id: row.id, type: row.type, entityType: row.entity_type, entityId: row.entity_id,
  title: row.title, body: row.body, createdAt: row.created_at, readAt: row.read_at, url: `/admin?notification=${row.id}` });
const latestId = db => Number(db.prepare('SELECT MAX(id) AS id FROM owner_notifications').get().id || 0);
const endpointSchema = z.string().max(2500).url().refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') &&
    (['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'].includes(url.hostname) ||
      /^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname));
}, 'El navegador debe proporcionar una suscripción válida de su servicio de notificaciones');
const keySchema = length => z.string().max(120).regex(/^[A-Za-z0-9_-]+={0,2}$/).refine(value => Buffer.from(value, 'base64url').length === length, 'Clave de notificación inválida');
const subscriptionSchema = z.object({ endpoint: endpointSchema, expirationTime: z.number().nullable().optional(),
  keys: z.object({ p256dh: keySchema(65), auth: keySchema(16) }) });

export function createNotifications({ db, isoNow, ownerKey, publicUrl = '', sendNotification = webpush.sendNotification.bind(webpush) }) {
  db.transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS owner_notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL,
      title TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT
    );
    CREATE INDEX IF NOT EXISTS owner_notifications_unread ON owner_notifications(read_at,id);
    CREATE TABLE IF NOT EXISTS owner_push_config (id INTEGER PRIMARY KEY CHECK(id=1), public_key TEXT NOT NULL, private_key TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS owner_push_subscriptions (
      endpoint TEXT PRIMARY KEY, subscription TEXT NOT NULL, owner_key TEXT NOT NULL,
      last_notification_id INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    );
    DROP TRIGGER IF EXISTS notify_work_history;
    CREATE TRIGGER notify_work_history AFTER INSERT ON history WHEN NEW.note NOT LIKE 'Seguimiento de garantía%' BEGIN
      INSERT INTO owner_notifications(type,entity_type,entity_id,title,body,created_at)
      SELECT CASE WHEN NEW.note LIKE 'El cliente confirmó que llegará%' THEN 'appointment_confirmed'
        WHEN NEW.note LIKE 'El cliente solicitó reagendar%' OR NEW.note LIKE 'El cliente reabrió la cita%' THEN 'appointment_rescheduled'
        WHEN (SELECT COUNT(*) FROM history WHERE order_id=NEW.order_id)=1 THEN 'request' ELSE 'update' END,
        'work',o.id,CASE WHEN NEW.note LIKE 'El cliente confirmó que llegará%' THEN 'El cliente confirmó su asistencia'
        WHEN NEW.note LIKE 'El cliente solicitó reagendar%' OR NEW.note LIKE 'El cliente reabrió la cita%' THEN 'Nueva fecha de cita solicitada'
        WHEN (SELECT COUNT(*) FROM history WHERE order_id=NEW.order_id)=1 THEN 'Nueva solicitud de reparación' ELSE 'Novedad de reparación' END,
        o.number || ' · ' || CASE WHEN NEW.note LIKE 'El cliente confirmó que llegará%' THEN 'Asistencia confirmada'
        WHEN NEW.note LIKE 'El cliente solicitó reagendar%' OR NEW.note LIKE 'El cliente reabrió la cita%' THEN 'Pendiente de aprobar la nueva cita' ELSE NEW.status END,
        NEW.at FROM orders o WHERE o.id=NEW.order_id;
    END;
    DROP TRIGGER IF EXISTS notify_shop_history;
    CREATE TRIGGER notify_shop_history AFTER INSERT ON shop_history BEGIN
      INSERT INTO owner_notifications(type,entity_type,entity_id,title,body,created_at)
      SELECT CASE WHEN (SELECT COUNT(*) FROM shop_history WHERE order_id=NEW.order_id)=1 THEN 'request' ELSE 'update' END,
        'shop',o.id,CASE WHEN (SELECT COUNT(*) FROM shop_history WHERE order_id=NEW.order_id)=1
          THEN CASE WHEN EXISTS(SELECT id FROM shop_order_items WHERE order_id=NEW.order_id AND requested=1) THEN 'Nueva solicitud de artículos por encargo' ELSE 'Nuevo pedido de tienda' END
          ELSE 'Novedad de pedido' END,
        o.number || ' · ' || NEW.status,NEW.at FROM shop_orders o WHERE o.id=NEW.order_id;
    END;
    CREATE TRIGGER IF NOT EXISTS notify_work_payment AFTER INSERT ON payments BEGIN
      INSERT INTO owner_notifications(type,entity_type,entity_id,title,body,created_at)
      SELECT 'payment','work',o.id,'Pago registrado en reparación',o.number || ' · Pago registrado',NEW.at FROM orders o WHERE o.id=NEW.order_id;
    END;
    CREATE TRIGGER IF NOT EXISTS notify_shop_payment AFTER INSERT ON shop_payments BEGIN
      INSERT INTO owner_notifications(type,entity_type,entity_id,title,body,created_at)
      SELECT 'payment','shop',o.id,'Pago registrado en pedido',o.number || ' · Pago registrado',NEW.at FROM shop_orders o WHERE o.id=NEW.order_id;
    END;
    DROP TRIGGER IF EXISTS notify_work_warranty;
    CREATE TRIGGER notify_work_warranty AFTER INSERT ON warranties BEGIN
      INSERT INTO owner_notifications(type,entity_type,entity_id,title,body,created_at)
      SELECT 'warranty','workWarranty',NEW.id,'Nueva garantía de reparación',o.number || ' · Garantía abierta',NEW.created_at FROM orders o WHERE o.id=NEW.order_id;
    END;
    DROP TRIGGER IF EXISTS notify_shop_warranty;
    CREATE TRIGGER notify_shop_warranty AFTER INSERT ON shop_warranties BEGIN
      INSERT INTO owner_notifications(type,entity_type,entity_id,title,body,created_at)
      SELECT 'warranty','shopWarranty',NEW.id,'Nueva garantía de producto',o.number || ' · Garantía abierta',NEW.created_at FROM shop_orders o WHERE o.id=NEW.order_id;
    END;
    DROP TRIGGER IF EXISTS notify_work_warranty_update;
    CREATE TRIGGER notify_work_warranty_update AFTER UPDATE ON warranties
      WHEN NEW.workflow_status = OLD.workflow_status AND NEW.status != OLD.status BEGIN
      INSERT INTO owner_notifications(type,entity_type,entity_id,title,body,created_at)
      SELECT 'warranty','workWarranty',NEW.id,'Novedad de garantía',o.number || ' · ' || NEW.status,NEW.updated_at FROM orders o WHERE o.id=NEW.order_id;
    END;
    DROP TRIGGER IF EXISTS notify_work_warranty_history;
    CREATE TRIGGER notify_work_warranty_history AFTER INSERT ON warranty_history WHEN NEW.event NOT IN ('CREATED','MIGRATED') BEGIN
      INSERT INTO owner_notifications(type,entity_type,entity_id,title,body,created_at)
      SELECT 'warranty','workWarranty',w.id,'Novedad de garantía',o.number || ' · Garantía · ' || NEW.stage,NEW.at
      FROM warranties w JOIN orders o ON o.id=w.order_id WHERE w.id=NEW.warranty_id;
    END;
    DROP TRIGGER IF EXISTS notify_shop_warranty_update;
    CREATE TRIGGER notify_shop_warranty_update AFTER UPDATE ON shop_warranties
      WHEN NEW.status != OLD.status OR NEW.resolution != OLD.resolution BEGIN
      INSERT INTO owner_notifications(type,entity_type,entity_id,title,body,created_at)
      SELECT 'warranty','shopWarranty',NEW.id,'Novedad de garantía',o.number || ' · ' || NEW.status,NEW.updated_at FROM shop_orders o WHERE o.id=NEW.order_id;
    END;
    CREATE TRIGGER IF NOT EXISTS notify_review AFTER INSERT ON reviews BEGIN
      INSERT INTO owner_notifications(type,entity_type,entity_id,title,body,created_at)
      VALUES('review','review',NEW.id,'Nueva calificación recibida','Un cliente calificó su experiencia en GAMERLAND PC',NEW.created_at);
    END;
    DROP TRIGGER IF EXISTS notify_review_update;
    CREATE TRIGGER notify_review_update AFTER UPDATE ON reviews
      WHEN NEW.rating != OLD.rating OR NEW.comment != OLD.comment OR NEW.publication_consent != OLD.publication_consent BEGIN
      INSERT INTO owner_notifications(type,entity_type,entity_id,title,body,created_at)
      VALUES('review','review',NEW.id,'Calificación actualizada','Un cliente actualizó su experiencia en GAMERLAND PC',NEW.updated_at);
    END;
  `))();
  const appointmentNotices = createAppointmentNotices({ db, isoNow });
  // A password change revokes all devices registered by the previous owner session.
  db.prepare('DELETE FROM owner_push_subscriptions WHERE owner_key != ?').run(ownerKey || '');
  if (!ownerKey) db.prepare('DELETE FROM owner_push_subscriptions').run();
  let closed = false, running = null, requested = false;
  const getKeys = () => {
    let keys = db.prepare('SELECT * FROM owner_push_config WHERE id=1').get();
    if (!keys) {
      const generated = webpush.generateVAPIDKeys();
      db.prepare('INSERT INTO owner_push_config(id,public_key,private_key) VALUES(1,?,?)').run(generated.publicKey, generated.privateKey);
      keys = db.prepare('SELECT * FROM owner_push_config WHERE id=1').get();
    }
    return keys;
  };
  const subject = () => {
    try { const url = new URL(publicUrl); if (url.protocol === 'https:') return url.origin; } catch {}
    return 'https://gamerland.example';
  };
  const flush = () => {
    if (closed) return Promise.resolve();
    if (running) { requested = true; return running; }
    running = (async () => {
      do {
        requested = false;
        appointmentNotices.collect();
        const subscriptions = db.prepare('SELECT * FROM owner_push_subscriptions').all();
        for (const device of subscriptions) {
          if (closed) return;
          const events = db.prepare('SELECT * FROM owner_notifications WHERE id>? ORDER BY id LIMIT 100').all(device.last_notification_id);
          const keys = events.length ? getKeys() : null;
          let delivered = 0;
          for (const event of events) {
            if (closed) return;
            if (!db.prepare('SELECT endpoint FROM owner_push_subscriptions WHERE endpoint=? AND owner_key=?').get(device.endpoint, device.owner_key)) break;
            // A deleted order can remove notices that were already loaded into this batch.
            if (!db.prepare('SELECT id FROM owner_notifications WHERE id=?').get(event.id)) continue;
            const deliveryOptions = appointmentNotices.deliveryOptions(event);
            if (!deliveryOptions) continue;
            try {
              await sendNotification(JSON.parse(device.subscription), JSON.stringify({ id: event.id, title: event.title, body: event.body, url: `/admin?notification=${event.id}` }),
                { ...deliveryOptions, urgency: ['request', 'appointment_reminder', 'attendance_due'].includes(event.type) ? 'high' : 'normal', timeout: 8000,
                  vapidDetails: { subject: subject(), publicKey: keys.public_key, privateKey: keys.private_key } });
              if (closed) return;
              db.prepare('UPDATE owner_push_subscriptions SET last_notification_id=MAX(last_notification_id,?) WHERE endpoint=? AND owner_key=?')
                .run(event.id, device.endpoint, device.owner_key);
              delivered += 1;
            } catch (error) {
              if (closed) return;
              if ([404, 410].includes(error.statusCode)) db.prepare('DELETE FROM owner_push_subscriptions WHERE endpoint=? AND owner_key=?').run(device.endpoint, device.owner_key);
              // Other delivery failures leave the event queued for a later request/retry. No endpoint or key enters logs.
              break;
            }
          }
          if (delivered === 100) requested = true;
        }
      } while (requested && !closed);
    })().finally(() => { running = null; });
    return running;
  };
  const retryTimer = setInterval(() => { if (!closed) void flush().catch(() => {}); }, 30000);
  retryTimer.unref();
  const middleware = (req, res, next) => {
    if (req.path.startsWith('/api/')) res.once('finish', () => { if (!closed) void flush().catch(() => {}); });
    next();
  };
  const register = app => {
    app.get('/api/admin/notifications', (req, res) => {
      appointmentNotices.collect();
      const after = req.query.after === undefined ? null : parse(z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER), req.query.after);
      const rows = after === null ? db.prepare('SELECT * FROM owner_notifications ORDER BY id DESC LIMIT 100').all()
        : db.prepare('SELECT * FROM owner_notifications WHERE id>? ORDER BY id LIMIT 100').all(after);
      res.json({ notifications: rows.map(notification), unreadCount: db.prepare('SELECT COUNT(*) AS n FROM owner_notifications WHERE read_at IS NULL').get().n, latestId: latestId(db) });
    });
    app.get('/api/admin/notifications/push-config', (_req, res) => res.json({ publicKey: getKeys().public_key }));
    app.post('/api/admin/notifications/subscriptions', (req, res) => {
      const { subscription } = parse(z.object({ subscription: subscriptionSchema }), req.body);
      const old = db.prepare('SELECT endpoint FROM owner_push_subscriptions WHERE endpoint=?').get(subscription.endpoint);
      if (!old && db.prepare('SELECT COUNT(*) AS n FROM owner_push_subscriptions').get().n >= 20) throw new HttpError(409, 'Hay 20 dispositivos registrados. Desactiva los avisos en alguno antes de añadir otro.');
      db.prepare(`INSERT INTO owner_push_subscriptions(endpoint,subscription,owner_key,last_notification_id,created_at) VALUES(?,?,?,?,?)
        ON CONFLICT(endpoint) DO UPDATE SET subscription=excluded.subscription,owner_key=excluded.owner_key`)
        .run(subscription.endpoint, JSON.stringify(subscription), ownerKey, latestId(db), isoNow());
      res.json({ subscribed: true });
    });
    app.delete('/api/admin/notifications/subscriptions', (req, res) => {
      const { endpoint } = parse(z.object({ endpoint: endpointSchema }), req.body);
      db.prepare('DELETE FROM owner_push_subscriptions WHERE endpoint=? AND owner_key=?').run(endpoint, ownerKey);
      res.json({ subscribed: false });
    });
    app.post('/api/admin/notifications/read-all', (_req, res) => {
      db.prepare('UPDATE owner_notifications SET read_at=? WHERE read_at IS NULL').run(isoNow());
      res.json({ unreadCount: 0 });
    });
    app.get('/api/admin/notifications/:id', (req, res) => {
      const row = db.prepare('SELECT * FROM owner_notifications WHERE id=?').get(paramId(req.params.id));
      if (!row) throw new HttpError(404, 'No se encontró el aviso');
      res.json({ notification: notification(row) });
    });
    app.patch('/api/admin/notifications/:id/read', (req, res) => {
      const id = paramId(req.params.id);
      if (!db.prepare('SELECT id FROM owner_notifications WHERE id=?').get(id)) throw new HttpError(404, 'No se encontró el aviso');
      db.prepare('UPDATE owner_notifications SET read_at=COALESCE(read_at,?) WHERE id=?').run(isoNow(), id);
      res.json({ notification: notification(db.prepare('SELECT * FROM owner_notifications WHERE id=?').get(id)) });
    });
  };
  return { middleware, register, flush, close: () => { closed = true; clearInterval(retryTimer); } };
}
