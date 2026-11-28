import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const password = 'Resenas-locales-ficticias-2026!';
async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-public-reviews-'));
  let clock = new Date('2026-10-12T12:00:00.000Z');
  let runtime = createApp({ dataDir, adminPassword: password, now: () => clock });
  t.after(() => {
    runtime.close();
    const target = resolve(dataDir), child = relative(resolve(tmpdir()), target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-public-reviews-'));
    rmSync(target, { recursive: true, force: true });
  });
  const client = request(runtime.app), admin = request.agent(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password })).status, 200);
  const customerId = runtime.db.prepare('INSERT INTO customers(first_name,last_name,document,phone,address,created_at) VALUES(?,?,?,?,?,?)')
    .run('NombrePrivado', 'ApellidoPrivado', '900111222', '3009997777', 'DireccionPrivada', clock.toISOString()).lastInsertRowid;
  let serial = 0;
  const delivered = (kind = 'work', status = 'ENTREGADO') => {
    const token = randomBytes(24).toString('base64url'), number = `GL-PRIVADO-${++serial}`, timestamp = clock.toISOString();
    const saved = kind === 'work'
      ? runtime.db.prepare('INSERT INTO orders(number,customer_id,status,appointment_start,appointment_end,tracking_token,created_at,updated_at,delivered_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(number, customerId, status, '2026-10-13T14:00:00.000Z', '2026-10-13T16:00:00.000Z', token, timestamp, timestamp, status === 'ENTREGADO' ? timestamp : null)
      : runtime.db.prepare('INSERT INTO shop_orders(number,customer_id,status,fulfillment,tracking_token,created_at,updated_at,delivered_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(number, customerId, status, 'PICKUP', token, timestamp, timestamp, status === 'ENTREGADO' ? timestamp : null);
    return { id: Number(saved.lastInsertRowid), kind, token, number };
  };
  const review = (order, rating, publicationConsent = true, comment = `Experiencia ${rating}`) =>
    client.post('/api/public/reviews').send({ token: order.token, kind: order.kind, rating, comment, publicationConsent });
  return { ...runtime, client, admin, delivered, review, advance: () => { clock = new Date(clock.getTime() + 60000); },
    restart: () => { runtime.close(); runtime = createApp({ dataDir, adminPassword: password, now: () => clock }); return runtime; } };
}

test('Las reseñas públicas exigen consentimiento explícito, entrega y no revelan datos del cliente ni de su orden', async t => {
  const f = await fixture(t), work = f.delivered('work'), shop = f.delivered('shop');
  const first = await f.client.post('/api/public/reviews').send({ token: work.token, kind: 'work', rating: 5, comment: 'Comentario privado' });
  assert.equal(first.status, 200); assert.equal(first.body.review.publicationConsent, false);
  assert.equal((await f.review(shop, 1, true, 'Pueden mejorar el tiempo de respuesta.')).status, 200);
  const list = await f.client.get('/api/public/reviews');
  assert.equal(list.status, 200); assert.equal(list.headers['cache-control'], 'no-store');
  assert.match(list.headers['x-robots-tag'], /noindex/);
  assert.deepEqual(list.body.summary, { count: 1, average: 1 });
  assert.equal(list.body.reviews[0].rating, 1, 'También publica calificaciones bajas consentidas');
  assert.equal(list.body.reviews[0].author, 'Cliente verificado');
  assert.equal(list.body.reviews[0].kind, 'shop');
  assert.deepEqual(Object.keys(list.body.reviews[0]).sort(), ['author', 'comment', 'createdAt', 'id', 'kind', 'rating', 'updatedAt']);
  for (const privateValue of [work.token, shop.token, work.number, shop.number, 'NombrePrivado', 'ApellidoPrivado', '900111222', '3009997777', 'DireccionPrivada', 'Comentario privado']) {
    assert.ok(!JSON.stringify(list.body).includes(privateValue), `No expone ${privateValue}`);
  }
  const stored = (await f.admin.get('/api/admin/reviews')).body.reviews;
  assert.equal(stored.length, 2); assert.equal(stored.find(r => r.kind === 'work').publicationConsent, false);
  assert.equal(stored.find(r => r.kind === 'shop').publicationConsent, true);
});

test('El cliente puede recuperar, editar y retirar su reseña con su enlace, manteniendo una por entrega', async t => {
  const f = await fixture(t), work = f.delivered(), other = f.delivered('shop');
  const empty = await f.client.get(`/api/public/reviews/${work.token}`).query({ kind: 'work' });
  assert.equal(empty.status, 200); assert.deepEqual(empty.body, { review: null });
  assert.match(empty.headers['x-robots-tag'], /noindex/);
  const first = await f.review(work, 5, true, 'Buen mantenimiento');
  assert.equal(first.status, 200); assert.equal(first.body.review.publicationConsent, true);
  const created = first.body.review;
  f.advance();
  const updated = await f.review(work, 2, true, 'Actualizo mi experiencia');
  assert.equal(updated.status, 200); assert.equal(updated.body.review.id, created.id);
  assert.equal(updated.body.review.createdAt, created.createdAt); assert.notEqual(updated.body.review.updatedAt, created.updatedAt);
  assert.equal((await f.client.get('/api/public/reviews')).body.summary.average, 2);
  const own = await f.client.get(`/api/public/reviews/${work.token}`).query({ kind: 'work' });
  assert.deepEqual(own.body.review, updated.body.review);
  assert.deepEqual((await f.client.get(`/api/public/reviews/${other.token}`).query({ kind: 'shop' })).body, { review: null });
  assert.ok((await f.client.get(`/api/public/reviews/${work.token}`).query({ kind: 'shop' })).status >= 400);
  const before = f.db.prepare("SELECT COUNT(*) AS count FROM owner_notifications WHERE type='review'").get().count;
  const withdrawn = await f.review(work, 2, false, 'Actualizo mi experiencia');
  assert.equal(withdrawn.status, 200); assert.equal(withdrawn.body.review.publicationConsent, false);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM reviews').get().count, 1);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM owner_notifications WHERE type='review'").get().count, before + 1, 'El cambio de consentimiento también avisa al dueño');
  assert.deepEqual((await f.client.get('/api/public/reviews')).body.summary, { count: 0, average: null });
  assert.equal((await f.client.get(`/api/public/reviews/${work.token}`).query({ kind: 'work' })).body.review.comment, 'Actualizo mi experiencia');
  assert.equal((await f.admin.get('/api/admin/reviews')).body.reviews[0].publicationConsent, false);
});

test('El resumen usa todas las reseñas publicadas; paginación estable y validación no admiten tamaños arbitrarios', async t => {
  const f = await fixture(t);
  for (let index = 0; index < 14; index++) {
    f.advance();
    const saved = await f.review(f.delivered(index % 2 ? 'shop' : 'work'), index === 0 ? 1 : 5, true);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
  }
  await f.review(f.delivered(), 1, false, 'No debe influir en el promedio público');
  const first = (await f.client.get('/api/public/reviews')).body;
  assert.equal(first.page, 1); assert.equal(first.pageSize, 6); assert.equal(first.totalPages, 3);
  assert.equal(first.reviews.length, 6); assert.deepEqual(first.summary, { count: 14, average: 4.7 });
  const second = (await f.client.get('/api/public/reviews').query({ page: 2 })).body;
  const last = (await f.client.get('/api/public/reviews').query({ page: 3 })).body;
  assert.equal(second.reviews.length, 6); assert.equal(last.reviews.length, 2);
  assert.equal(new Set([...first.reviews, ...second.reviews, ...last.reviews].map(r => r.id)).size, 14);
  assert.equal(last.reviews.at(-1).rating, 1); assert.deepEqual(last.summary, first.summary);
  const oversized = (await f.client.get('/api/public/reviews').query({ page: 999, pageSize: 24 })).body;
  assert.equal(oversized.page, 1); assert.equal(oversized.totalPages, 1); assert.equal(oversized.reviews.length, 14);
  for (const query of [{ page: '0' }, { page: '-1' }, { page: '1.1' }, { page: '1e2' }, { page: '1000001' }, { pageSize: '0' }, { pageSize: '25' }, { page: ['1', '2'] }]) {
    assert.equal((await f.client.get('/api/public/reviews').query(query)).status, 400, JSON.stringify(query));
  }
});

test('Los tokens y tipos se validan y únicamente se leen o reseñan entregas vigentes', async t => {
  const f = await fixture(t);
  for (const kind of ['work', 'shop']) {
    const pending = f.delivered(kind, kind === 'work' ? 'FINALIZADO' : 'LISTO');
    assert.equal((await f.review(pending, 5, true)).status, 409);
    assert.equal((await f.client.get(`/api/public/reviews/${pending.token}`).query({ kind })).status, 409);
    const delivered = f.delivered(kind);
    await f.review(delivered, 4, true);
    f.db.prepare(`UPDATE ${kind === 'work' ? 'orders' : 'shop_orders'} SET status=? WHERE id=?`).run(kind === 'work' ? 'FINALIZADO' : 'LISTO', delivered.id);
    assert.equal((await f.client.get(`/api/public/reviews/${delivered.token}`).query({ kind })).status, 409);
  }
  const saved = f.delivered();
  for (const bad of [{ rating: 0 }, { rating: 6 }, { rating: 1.5 }, { publicationConsent: 'true' }, { publicationConsent: 1 }, { kind: 'orders' }, { token: 'corto' }]) {
    const response = await f.client.post('/api/public/reviews').send({ token: saved.token, kind: 'work', rating: 5, publicationConsent: true, ...bad });
    assert.equal(response.status, 400, JSON.stringify(bad));
  }
  assert.equal((await f.client.get(`/api/public/reviews/${randomBytes(24).toString('base64url')}`).query({ kind: 'work' })).status, 409);
  assert.equal((await f.client.get(`/api/public/reviews/${saved.token}`)).status, 400);
  assert.equal((await f.client.get('/api/public/reviews')).body.summary.count, 0, 'No publica reseñas si la orden deja de estar entregada');
});

test('Migrar desde v6 conserva las reseñas antiguas privadas y permite publicarlas sólo por su cliente', async t => {
  const f = await fixture(t), work = f.delivered();
  const saved = (await f.review(work, 4, false, 'Opinión guardada antes de las reseñas públicas')).body.review;
  f.db.exec('DROP TRIGGER IF EXISTS notify_review_update; DROP INDEX IF EXISTS reviews_publication; ALTER TABLE reviews DROP COLUMN publication_consent; PRAGMA user_version=6;');
  const restarted = f.restart(), client = request(restarted.app);
  const legacy = restarted.db.prepare('SELECT * FROM reviews').get();
  assert.equal(legacy.id, saved.id); assert.equal(legacy.comment, saved.comment); assert.equal(legacy.created_at, saved.createdAt);
  assert.equal(legacy.publication_consent, 0); assert.ok(restarted.db.pragma('user_version', { simple: true }) >= 7);
  assert.deepEqual(restarted.db.pragma('foreign_key_check'), []);
  assert.deepEqual((await client.get('/api/public/reviews')).body.summary, { count: 0, average: null });
  const own = await client.get(`/api/public/reviews/${work.token}`).query({ kind: 'work' });
  assert.equal(own.status, 200); assert.equal(own.body.review.publicationConsent, false); assert.equal(own.body.review.id, saved.id);
  const optedIn = await client.post('/api/public/reviews').send({ token: work.token, kind: 'work', rating: 4, comment: saved.comment, publicationConsent: true });
  assert.equal(optedIn.status, 200); assert.equal(optedIn.body.review.id, saved.id);
  assert.deepEqual((await client.get('/api/public/reviews')).body.summary, { count: 1, average: 4 });
  restarted.db.prepare("UPDATE reviews SET publication_consent=0 WHERE id=?").run(saved.id);
  assert.equal(restarted.db.prepare("SELECT COUNT(*) AS count FROM owner_notifications WHERE type='review'").get().count, 3, 'El trigger se actualiza también durante la migración');
});
