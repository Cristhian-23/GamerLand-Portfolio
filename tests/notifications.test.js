import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import vm from 'node:vm';
import request from 'supertest';
import { createApp } from '../server/app.js';

const password = 'Notificaciones-ficticias-2026!';
const now = () => new Date('2026-10-12T12:00:00.000Z');
function subscription(suffix = 'test') {
  const curve = crypto.createECDH('prime256v1'); curve.generateKeys();
  return { endpoint: `https://fcm.googleapis.com/fcm/send/gamerland-${suffix}`, expirationTime: null,
    keys: { p256dh: curve.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
}
async function fixture(t, sender = async () => ({})) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-notifications-'));
  let runtime = createApp({ dataDir, adminPassword: password, now, notificationSender: sender });
  t.after(() => {
    runtime.close();
    const target = resolve(dataDir), child = relative(resolve(tmpdir()), target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-notifications-'));
    rmSync(target, { recursive: true, force: true });
  });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password })).status, 200);
  const service = (await client.get('/api/public/config')).body.services[0];
  const book = async (document = '123440000', slot = '2026-10-13T14:00:00.000Z') => {
    const response = await client.post('/api/public/bookings').send({ customer: { firstName: 'Cliente', lastName: 'Ficticio', document, phone: '3004400000' },
      items: [{ serviceId: service.id, device: 'Consola', issue: 'Prueba de aviso' }], appointmentStart: slot, consent: true });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    return response.body.order;
  };
  return { ...runtime, admin, client, book, service,
    restart: (nextPassword = password) => {
      runtime.close(); runtime = createApp({ dataDir, adminPassword: nextPassword, now, notificationSender: sender }); return runtime;
    } };
}

test('Las solicitudes generan avisos privados persistentes; se pueden abrir y marcar leídos sin cambiar las órdenes', async t => {
  const f = await fixture(t);
  assert.equal((await f.client.get('/api/admin/notifications')).status, 401);
  const order = await f.book();
  let list = (await f.admin.get('/api/admin/notifications')).body;
  assert.equal(list.unreadCount, 1);
  assert.equal(list.notifications[0].type, 'request');
  assert.equal(list.notifications[0].entityType, 'work');
  assert.match(list.notifications[0].body, new RegExp(order.number));
  assert.ok(!JSON.stringify(list).includes('123440000'));
  assert.ok(!JSON.stringify(list).includes('3004400000'));
  const id = list.notifications[0].id;
  assert.equal((await f.admin.get(`/api/admin/notifications/${id}`)).body.notification.id, id);
  assert.equal((await f.admin.patch(`/api/admin/notifications/${id}/read`)).status, 200);
  assert.equal((await f.admin.get('/api/admin/notifications')).body.unreadCount, 0);
  const restarted = f.restart();
  const admin = request.agent(restarted.app);
  await admin.post('/api/auth/login').send({ password });
  list = (await admin.get('/api/admin/notifications')).body;
  assert.equal(list.notifications[0].id, id);
  assert.ok(list.notifications[0].readAt);
  assert.equal(restarted.db.prepare('SELECT booking_status FROM orders').get().booking_status, 'PENDIENTE');
});

test('Los avisos siguen la transacción: un cambio revertido no avisa, pedidos/pagos/garantías/calificaciones sí', async t => {
  const f = await fixture(t);
  const order = await f.book();
  const orderId = f.db.prepare('SELECT id FROM orders WHERE number=?').get(order.number).id;
  assert.throws(() => f.db.transaction(() => {
    f.db.prepare('INSERT INTO history(order_id,status,note,at) VALUES(?,?,?,?)').run(orderId, 'EN PROCESO', 'Revertido', now().toISOString());
    throw new Error('rollback');
  })());
  assert.equal((await f.admin.get('/api/admin/notifications')).body.notifications.length, 1);
  const product = (await f.admin.post('/api/admin/inventory').send({ stockManaged: true, sku: 'TEST-NOTIF', name: 'Producto ficticio', category: 'Mercancía', cost: 10000, markup: 50, stock: 2, visible: true })).body.item;
  const shop = await f.client.post('/api/public/shop-orders').send({ customer: { firstName: 'Cliente', lastName: 'Ficticio', document: '123440000', phone: '3004400000' },
    items: [{ inventoryId: product.id, quantity: 1 }], fulfillment: 'PICKUP', consent: true });
  assert.equal(shop.status, 201, JSON.stringify(shop.body));
  f.db.prepare('INSERT INTO payments(order_id,amount,method,at) VALUES(?,?,?,?)').run(orderId, 20000, 'Prueba', now().toISOString());
  const item = f.db.prepare('SELECT id FROM order_items WHERE order_id=?').get(orderId);
  f.db.prepare('INSERT INTO warranties(id,order_id,item_id,description,related,created_at,updated_at) VALUES(99,?,?,?,1,?,?)')
    .run(orderId, item.id, 'Dato privado que no debe salir en el aviso', now().toISOString(), now().toISOString());
  f.db.prepare('INSERT INTO reviews(order_kind,order_id,rating,comment,created_at,updated_at) VALUES(?,?,?,?,?,?)')
    .run('work', orderId, 5, 'Comentario privado de prueba', now().toISOString(), now().toISOString());
  const list = (await f.admin.get('/api/admin/notifications')).body;
  assert.deepEqual(new Set(list.notifications.map(n => n.entityType)), new Set(['work', 'shop', 'workWarranty', 'review']));
  assert.ok(list.notifications.some(n => n.type === 'payment'));
  assert.equal(list.notifications.find(n => n.entityType === 'workWarranty').entityId, 99, 'El destino identifica la garantía, no su orden');
  assert.ok(!JSON.stringify(list).includes('Dato privado'));
  assert.ok(!JSON.stringify(list).includes('Comentario privado'));
  assert.equal((await f.admin.post('/api/admin/notifications/read-all')).body.unreadCount, 0);
  assert.equal((await f.admin.get('/api/admin/notifications')).body.unreadCount, 0);
});

test('Push envía sólo eventos nuevos una vez por dispositivo, conserva las claves al reiniciar y las oculta en respaldo', async t => {
  const sent = [];
  const f = await fixture(t, async (device, payload, options) => { sent.push({ device, message: JSON.parse(payload), options }); return {}; });
  await f.book();
  const config = (await f.admin.get('/api/admin/notifications/push-config')).body;
  assert.equal(Buffer.from(config.publicKey, 'base64url').length, 65);
  assert.deepEqual(Object.keys(config), ['publicKey']);
  assert.equal((await f.client.get('/api/admin/notifications/push-config')).status, 401);
  assert.equal((await f.admin.post('/api/admin/notifications/subscriptions').send({ subscription: subscription() })).status, 200);
  await f.app.locals.notifications.flush();
  assert.equal(sent.length, 0, 'No repite novedades anteriores a la activación');
  await f.book('123440001');
  await f.app.locals.notifications.flush();
  assert.equal(sent.length, 1);
  assert.match(sent[0].message.url, /^\/admin\?notification=\d+$/);
  assert.ok(!JSON.stringify(sent[0].message).includes('123440001'));
  assert.ok(!JSON.stringify(sent[0].message).includes('privateKey'));
  await f.app.locals.notifications.flush();
  assert.equal(sent.length, 1);
  const backup = await f.admin.get('/api/admin/export');
  assert.equal(backup.status, 200);
  assert.ok(!JSON.stringify(backup.body).includes('owner_push_config'));
  assert.ok(!JSON.stringify(backup.body).includes('owner_push_subscriptions'));
  const restarted = f.restart();
  const admin = request.agent(restarted.app); await admin.post('/api/auth/login').send({ password });
  assert.equal((await admin.get('/api/admin/notifications/push-config')).body.publicKey, config.publicKey);
  await restarted.app.locals.notifications.flush();
  assert.equal(sent.length, 1);
  assert.equal(restarted.db.prepare('SELECT COUNT(*) AS n FROM owner_push_subscriptions').get().n, 1);
  const rotated = f.restart('Notificaciones-clave-nueva-2026!');
  assert.equal(rotated.db.prepare('SELECT COUNT(*) AS n FROM owner_push_subscriptions').get().n, 0);
});

test('Las suscripciones sólo aceptan proveedores reales y claves válidas; fallos temporales se reintentan y expiradas se retiran', async t => {
  let mode = 'temporary', delivered = 0;
  const f = await fixture(t, async () => {
    if (mode === 'temporary') throw Object.assign(new Error('temporary'), { statusCode: 503 });
    if (mode === 'expired') throw Object.assign(new Error('expired'), { statusCode: 410 });
    delivered += 1;
  });
  for (const endpoint of ['http://localhost:3001', 'https://127.0.0.1/private', 'https://example.com/send', 'https://fcm.googleapis.com:444/send']) {
    assert.equal((await f.admin.post('/api/admin/notifications/subscriptions').send({ subscription: { ...subscription(), endpoint } })).status, 400);
  }
  assert.equal((await f.admin.post('/api/admin/notifications/subscriptions').send({ subscription: { ...subscription(), keys: { p256dh: 'x', auth: 'x' } } })).status, 400);
  const device = subscription();
  assert.equal((await f.admin.post('/api/admin/notifications/subscriptions').send({ subscription: device })).status, 200);
  await f.book(); await f.app.locals.notifications.flush();
  assert.equal(delivered, 0);
  assert.equal(f.db.prepare('SELECT last_notification_id FROM owner_push_subscriptions').get().last_notification_id, 0);
  mode = 'success'; await f.app.locals.notifications.flush();
  assert.equal(delivered, 1);
  mode = 'expired'; await f.book('123440001'); await f.app.locals.notifications.flush();
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM owner_push_subscriptions').get().n, 0);
});

test('El service worker muestra el aviso y abre el panel privado, sin cachear datos ni llevar al cliente al módulo de dueño', async () => {
  const handlers = {}, displays = [], messages = [];
  const panel = { url: 'https://example.com/admin', focus: async () => {}, postMessage: message => messages.push(message) };
  const self = { location: { origin: 'https://example.com' }, addEventListener: (name, fn) => { handlers[name] = fn; },
    registration: { showNotification: async (title, options) => displays.push({ title, options }) },
    clients: { matchAll: async () => [panel], openWindow: async () => { throw new Error('No debe duplicar el panel abierto'); } } };
  vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), { self, URL, Number });
  assert.ok(!handlers.fetch, 'No intercepta ni cachea solicitudes privadas');
  let pending;
  handlers.push({ data: { json: () => ({ id: 7, title: 'Nueva solicitud', body: 'GL-2026-00001', url: 'https://external.example' }) }, waitUntil: p => { pending = p; } });
  await pending;
  assert.equal(displays[0].title, 'Nueva solicitud');
  assert.equal(displays[0].options.data.url, '/admin?notification=7');
  handlers.notificationclick({ notification: { data: displays[0].options.data, close() {} }, waitUntil: p => { pending = p; } });
  await pending;
  assert.equal(messages[0].type, 'GAMERLAND_NOTIFICATION');
  assert.equal(messages[0].notificationId, 7);
});

test('Desactivar un dispositivo durante un envío detiene los avisos restantes del lote', async t => {
  let release, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const f = await fixture(t, async () => { calls += 1; if (calls === 1) { started(); await gate; } });
  const device = subscription('revocation');
  await f.admin.post('/api/admin/notifications/subscriptions').send({ subscription: device });
  await f.book(); await waiting;
  await f.book('123440001');
  assert.equal((await f.admin.delete('/api/admin/notifications/subscriptions').send({ endpoint: device.endpoint })).status, 200);
  release(); await f.app.locals.notifications.flush();
  assert.equal(calls, 1, 'Sólo termina el mensaje que ya estaba en vuelo');
});

test('Un aviso eliminado mientras otro se envía no sale del lote pendiente', async t => {
  let release, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const sent = [];
  const f = await fixture(t, async (_device, payload) => {
    sent.push(JSON.parse(payload).id);
    if (sent.length === 1) { started(); await gate; }
  });
  await f.admin.post('/api/admin/notifications/subscriptions').send({ subscription: subscription('deleted-notice') });
  const insert = f.db.prepare('INSERT INTO owner_notifications(type,entity_type,entity_id,title,body,created_at) VALUES(?,?,?,?,?,?)');
  const ids = [1, 2, 3].map(id => Number(insert.run('update', 'work', id, 'Prueba', 'Orden ficticia', now().toISOString()).lastInsertRowid));
  const pending = f.app.locals.notifications.flush();
  await waiting;
  f.db.prepare('DELETE FROM owner_notifications WHERE id=?').run(ids[1]);
  release(); await pending;
  assert.deepEqual(sent, [ids[0], ids[2]]);
  assert.equal(f.db.prepare('SELECT last_notification_id FROM owner_push_subscriptions').get().last_notification_id, ids[2]);
});
