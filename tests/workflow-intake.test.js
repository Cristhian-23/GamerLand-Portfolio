import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { occupied } from '../server/domain.js';

const password = 'Flujo-revision-trabajos-2026!';
const day = '2026-10-13';
const utc = hour => new Date(`${day}T${hour}:00-05:00`).toISOString();
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGZkAAAAASUVORK5CYII=', 'base64');
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body.order; };
async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-workflow-'));
  let clock = new Date('2026-10-12T12:00:00Z'), runtime = createApp({ dataDir, adminPassword: password, now: () => clock });
  t.after(() => {
    runtime.close();
    const target = resolve(dataDir), child = relative(resolve(tmpdir()), target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-workflow-'));
    rmSync(target, { recursive: true, force: true });
  });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  const login = await admin.post('/api/auth/login').send({ password }); assert.equal(login.status, 200);
  const service = (await admin.post('/api/admin/services').send({ name: 'Reparación con revisión inicial', category: 'Pruebas', durationMinutes: 120, laborCost: 60000 })).body.service;
  let next = 0;
  const book = async ({ count = 1, publicBooking = false, ...extra } = {}) => {
    next++;
    const body = { customer: { firstName: 'Cliente', lastName: `Revisión ${next}`, document: `7100000${next}`, phone: `300710${String(next).padStart(4, '0')}` },
      items: Array.from({ length: count }, (_, i) => ({ serviceId: service.id, device: `Equipo ${i + 1}`, issue: 'No enciende' })),
      appointmentStart: utc('09:00'), paymentChannel: 'KEY', consent: true, ...extra };
    if (!publicBooking) return ok(await admin.post('/api/admin/orders').send(body), 201);
    const created = ok(await client.post('/api/public/bookings').send(body), 201);
    return (await admin.get('/api/admin/orders').query({ search: created.number })).body.orders[0];
  };
  const get = async id => ok(await admin.get(`/api/admin/orders/${id}`));
  const endpoint = (o, item) => `/api/admin/orders/${o.id}/items/${item.id}/intake`;
  const photo = async (o, item) => ok(await admin.post(`${endpoint(o, item)}/photos`).field('caption', 'Estado recibido').attach('photos', png, 'revision.png'), 201);
  const publish = async (o, item = o.items[0]) => {
    ok(await admin.patch(endpoint(o, item)).send({ notes: `Revisión inicial documentada de ${item.code}. Conector dañado y carcasa recibida.` }));
    await photo(o, item);
    return ok(await admin.post(`${endpoint(o, item)}/share`).send({}));
  };
  const pay = async (o, amount = o.diagnosticPaymentTotal) => ok(await admin.post(`/api/admin/orders/${o.id}/payments`).send({ amount, method: 'Efectivo verificado' }));
  const track = async o => ok(await client.post('/api/public/track').send({ token: o.trackingToken }));
  const slots = async () => (await client.get('/api/public/availability').query({ date: day, serviceIds: service.id })).body.slots;
  return { ...runtime, admin, client, service, dataDir, book, get, endpoint, photo, publish, pay, track, slots,
    advance: value => { clock = new Date(value); },
    restart: () => { runtime.close(); runtime = createApp({ dataDir, adminPassword: password, now: () => clock }); return { ...runtime, cookie: login.headers['set-cookie'][0].split(';')[0] }; },
  };
}

test('Efectivo se elige al solicitar o crear, no lleva recargo y aprobar no publica un precio desconocido', async t => {
  const f = await fixture(t), order = await f.book({ publicBooking: true, paymentChannel: 'CASH' });
  assert.equal(order.paymentChannel, 'CASH'); assert.equal(order.paymentFee, 0); assert.equal(order.diagnosticPaymentTotal, 20000);
  assert.equal((await f.track(order)).total, undefined);
  const intakeUrl = f.endpoint(order, order.items[0]);
  ok(await f.admin.patch(intakeUrl).send({ notes: 'Recepción privada antes de aprobar la cita.' }));
  await f.photo(order, order.items[0]);
  assert.equal((await f.admin.post(`${intakeUrl}/share`).send({})).status, 409);
  assert.equal((await f.get(order.id)).items[0].intake.status, 'PENDIENTE');
  let approved = ok(await f.admin.post(`/api/admin/orders/${order.id}/booking`).send({ action: 'approve', paymentChannel: 'CASH' }));
  assert.equal(approved.priceConfirmed, false); assert.equal(approved.startWithoutDeposit, false);
  assert.equal((await f.track(approved)).total, undefined, 'La aprobación no confirma por sí misma el precio');
  approved = ok(await f.admin.post(`/api/admin/orders/${order.id}/booking`).send({ action: 'approve', priceConfirmed: true, items: [{ id: order.items[0].id, laborCost: 45000 }] }));
  const quoted = await f.track(approved); assert.equal(quoted.total, 45000); assert.equal(quoted.paymentFee, 0);
  assert.equal(quoted.startWithoutDeposit, false, 'Confirmar un precio no autoriza iniciar sin abono');
  const changed = ok(await f.client.post(`/api/public/orders/${approved.trackingToken}/payment-channel`).send({ paymentChannel: 'LINK' }));
  assert.equal(changed.total, 47250);
  const cash = ok(await f.client.post(`/api/public/orders/${approved.trackingToken}/payment-channel`).send({ paymentChannel: 'CASH' }));
  assert.equal(cash.total, 45000); assert.equal(cash.paymentFee, 0);
  await f.pay(approved);
  assert.equal((await f.client.post(`/api/public/orders/${approved.trackingToken}/payment-channel`).send({ paymentChannel: 'LINK' })).status, 409);
  const manual = await f.book({ appointmentStart: utc('13:00'), paymentChannel: 'CASH' });
  assert.equal(manual.paymentChannel, 'CASH'); assert.equal(manual.paymentFee, 0);
  const category = (await f.admin.get('/api/admin/categories')).body.categories.find(c => c.name === 'Pruebas');
  const product = (await f.admin.post('/api/admin/inventory').send({ stockManaged: true, sku: 'CASH-TEST', name: 'Producto efectivo', categoryId: category.id, stock: 2, cost: 10000, markup: 50, price: 15000, visible: true })).body.item;
  const shop = await f.client.post('/api/public/shop-orders').send({ customer: order.customer, items: [{ inventoryId: product.id, quantity: 1 }], fulfillment: 'PICKUP', consent: true, paymentChannel: 'CASH' });
  assert.equal(shop.status, 201, JSON.stringify(shop.body)); assert.equal(shop.body.order.total, 15000); assert.equal(shop.body.order.paymentFee, 0);
  const sale = await f.admin.post('/api/admin/sales').send({ items: [{ inventoryId: product.id, quantity: 1, unitPrice: 15000 }], method: 'Efectivo', date: '2026-10-12' });
  assert.equal(sale.status, 201); assert.equal(sale.body.sale.total, 15000, 'Una venta en efectivo no agrega recargo de enlace');
});

test('La revisión se guarda privada por equipo y sólo notas más foto permiten compartirla', async t => {
  const f = await fixture(t), order = await f.book({ count: 2 }), item = order.items[0], base = f.endpoint(order, item);
  assert.equal((await f.admin.post(`${base}/share`).send({})).status, 400);
  ok(await f.admin.patch(base).send({ notes: 'Conector desgastado, equipo recibido sin tornillo.' }));
  assert.equal((await f.admin.post(`${base}/share`).send({})).status, 400);
  let draft = await f.photo(order, item), image = draft.items[0].intake.photos[0];
  assert.equal(draft.items[0].intake.photos.length, 1); assert.equal(draft.items[1].intake.photos.length, 0);
  assert.equal(draft.evidence.length, 0, 'La foto de recepción no se duplica en evidencias de avance');
  const publicDraft = await f.track(order);
  assert.deepEqual(publicDraft.items[0].intake, { status: 'PENDIENTE', sharedAt: null, notes: '', photos: [] });
  assert.equal((await f.client.get(`/api/public/evidence/${image.id}`).query({ token: order.trackingToken })).status, 404);
  assert.equal((await f.admin.get(image.url)).status, 200);
  assert.equal((await f.admin.patch(`/api/admin/evidence/${image.id}`).send({ visible: true })).status, 409, 'No puede publicar una foto suelta para evitar la revisión atómica');
  f.db.prepare('UPDATE evidence SET visible=1 WHERE id=?').run(image.id);
  assert.equal((await f.client.get(`/api/public/evidence/${image.id}`).query({ token: order.trackingToken })).status, 404, 'Visibilidad sola no comparte una revisión');
  f.db.prepare('UPDATE evidence SET visible=0 WHERE id=?').run(image.id);
  assert.equal((await f.admin.delete(`/api/admin/evidence/${image.id}`)).status, 200);
  assert.equal(readdirSync(join(f.dataDir, 'uploads')).length, 0);
  draft = await f.photo(order, item); image = draft.items[0].intake.photos[0];
  const shared = ok(await f.admin.post(`${base}/share`).send({}));
  assert.equal(shared.items[0].intake.status, 'COMPARTIDA'); assert.ok(shared.items[0].intake.sharedAt);
  const published = await f.track(order);
  assert.match(published.items[0].intake.notes, /Conector desgastado/);
  assert.equal(published.items[0].intake.photos.length, 1); assert.equal(published.items[1].intake.status, 'PENDIENTE');
  assert.equal((await f.client.get(published.items[0].intake.photos[0].url)).status, 200);
  assert.equal((await f.client.get(`/api/public/evidence/${image.id}`).query({ token: 'a'.repeat(43) })).status, 404);
  for (const r of [await f.admin.patch(base).send({ notes: 'Cambiar lo recibido' }), await f.admin.patch(`/api/admin/evidence/${image.id}`).send({ caption: 'Cambiar foto' })]) assert.equal(r.status, 409, JSON.stringify(r.body));
  const retry = ok(await f.admin.post(`${base}/share`).send({}));
  assert.equal(retry.items[0].intake.sharedAt, shared.items[0].intake.sharedAt);
  assert.equal(retry.history.length, shared.history.length, 'Reintentar no inventa un nuevo envío ni publicación');
});

test('Iniciar exige las revisiones publicadas de todos los equipos y el abono validado', async t => {
  const f = await fixture(t), original = await f.book({ count: 2 }), url = `/api/admin/orders/${original.id}`;
  await f.pay(original);
  assert.equal((await f.admin.patch(url).send({ status: 'EN PROCESO' })).status, 409);
  const first = await f.publish(original, original.items[0]);
  assert.equal((await f.admin.patch(url).send({ status: 'EN PROCESO' })).status, 409, 'La revisión de un equipo no reemplaza las otras');
  const complete = await f.publish(first, first.items[1]);
  const started = ok(await f.admin.patch(url).send({ status: 'EN PROCESO' }));
  assert.equal(started.status, 'EN PROCESO'); assert.equal(started.startWithoutDeposit, false);
  assert.equal(started.paid, 20000); assert.equal(started.balance, complete.balance);
  assert.equal((await f.track(started)).total, undefined, 'La revisión publicada y el inicio no confirman un precio desconocido');
});

test('La autorización explícita sin abono tiene motivo público, no inventa pagos y no omite revisiones', async t => {
  const f = await fixture(t), original = await f.book({ priceConfirmed: true }), url = `/api/admin/orders/${original.id}`;
  const reason = 'El dueño autoriza empezar y recibir la revisión al coordinar la entrega.';
  assert.equal((await f.admin.patch(url).send({ status: 'EN PROCESO', startWithoutDeposit: true, startWithoutDepositReason: reason })).status, 409, 'La excepción de pago no omite la revisión');
  const reviewed = await f.publish(original);
  assert.equal((await f.admin.patch(url).send({ status: 'EN PROCESO' })).status, 409, 'Un precio conocido no autoriza el inicio');
  const invalid = await f.admin.patch(url).send({ status: 'EN PROCESO', startWithoutDeposit: true, startWithoutDepositReason: '  ', items: [{ id: original.items[0].id, laborCost: 10000 }] });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await f.get(original.id), reviewed, 'Una autorización inválida revierte también cotización y estado');
  assert.equal((await f.admin.patch(url).send({ startWithoutDeposit: true, startWithoutDepositReason: reason })).status, 409);
  const started = ok(await f.admin.patch(url).send({ status: 'EN PROCESO', startWithoutDeposit: true, startWithoutDepositReason: reason }));
  assert.equal(started.startWithoutDeposit, true); assert.equal(started.startWithoutDepositReason, reason); assert.ok(started.startWithoutDepositAt);
  assert.equal(started.paid, 0); assert.equal(started.balance, reviewed.total); assert.deepEqual(started.payments, []);
  const publicStarted = await f.track(started);
  assert.equal(publicStarted.startWithoutDepositReason, reason); assert.equal(publicStarted.startWithoutDepositAt, started.startWithoutDepositAt);
  assert.match(started.history.map(h => h.note).join(' '), /no registra un pago ni reduce el saldo/);
  const paid = await f.pay(started);
  assert.equal(paid.paid, 20000); assert.equal(paid.balance, reviewed.total - 20000); assert.equal(paid.startWithoutDeposit, true, 'El abono posterior conserva la trazabilidad de la autorización inicial');
});

test('Finalizar a mitad del bloque libera agenda desde la hora real y conserva plazo fijo de recogida', async t => {
  const f = await fixture(t), original = await f.book();
  await f.publish(original); await f.pay(original);
  f.advance(utc('09:10'));
  assert.ok(!(await f.slots()).some(s => s.start === utc('10:00')));
  ok(await f.admin.patch(`/api/admin/orders/${original.id}`).send({ status: 'EN PROCESO' }));
  assert.ok(!(await f.slots()).some(s => s.start === utc('10:00')), 'El trabajo activo conserva su reserva completa');
  f.advance(utc('09:40'));
  const finalized = ok(await f.admin.patch(`/api/admin/orders/${original.id}`).send({ status: 'FINALIZADO' }));
  assert.equal(finalized.finalizedAt, utc('09:40')); assert.equal(finalized.agendaEnd, utc('09:40'));
  assert.equal(finalized.appointmentEnd, original.appointmentEnd); assert.equal(finalized.durationMinutes, original.durationMinutes);
  assert.equal(finalized.pickupDeadline, new Date(new Date(finalized.finalizedAt).getTime() + 30 * 86400000).toISOString());
  assert.ok((await f.slots()).some(s => s.start === utc('10:00')), 'El siguiente inicio permitido queda libre sin esperar al fin planeado');
  assert.ok(occupied(f.db, utc('09:30'), utc('10:30')), 'Conserva el intervalo real que utilizó el trabajo');
  assert.equal(occupied(f.db, utc('09:40'), utc('10:40')), undefined, 'El extremo de finalización ya no ocupa tiempo');
  const completionNote = finalized.history.find(entry => entry.note.includes('30 días desde la finalización'))?.note;
  assert.match(completionNote, /30 días desde la finalización/);
  assert.match(completionNote, /La reserva termina efectivamente en/);
  assert.equal((await f.admin.get('/api/admin/dashboard')).body.upcoming.some(o => o.id === original.id), false);
  const tracked = await f.track(finalized); assert.equal(tracked.finalizedAt, finalized.finalizedAt); assert.equal(tracked.pickupDeadline, finalized.pickupDeadline); assert.equal(tracked.total, finalized.total);
  const next = await f.book({ appointmentStart: utc('10:00') }); assert.equal(next.appointmentStart, utc('10:00'));
  f.advance(utc('10:10'));
  const unchanged = ok(await f.admin.patch(`/api/admin/orders/${original.id}`).send({ publicNotes: 'Coordinar recogida por WhatsApp.' }));
  assert.equal(unchanged.finalizedAt, finalized.finalizedAt); assert.equal(unchanged.pickupDeadline, finalized.pickupDeadline, 'Cambiar notas no reinicia los 30 días');
  await f.pay(finalized, finalized.balance);
  const delivered = ok(await f.admin.patch(`/api/admin/orders/${original.id}`).send({ status: 'ENTREGADO' }));
  assert.equal(delivered.finalizedAt, finalized.finalizedAt); assert.equal(delivered.pickupDeadline, finalized.pickupDeadline);
});

test('Finalizar antes del inicio previsto libera todo el bloque sin fin negativo ni solapamiento ficticio', async t => {
  const f = await fixture(t), original = await f.book();
  await f.publish(original); await f.pay(original);
  ok(await f.admin.patch(`/api/admin/orders/${original.id}`).send({ status: 'EN PROCESO' }));
  const finalized = ok(await f.admin.patch(`/api/admin/orders/${original.id}`).send({ status: 'FINALIZADO' }));
  assert.ok(finalized.finalizedAt < original.appointmentStart);
  const completionNote = finalized.history.find(entry => entry.note.includes('30 días desde la finalización'))?.note;
  assert.match(completionNote, /Se liberó todo el bloque reservado; horario previsto original:/);
  assert.match(completionNote, /30 días desde la finalización/);
  assert.equal(finalized.agendaEnd, original.appointmentStart);
  assert.equal(occupied(f.db, utc('08:30'), utc('09:30')), undefined, 'Un intervalo efectivo de longitud cero no bloquea citas que crucen el antiguo inicio');
  assert.ok((await f.slots()).some(s => s.start === original.appointmentStart));
  const replacement = await f.book(); assert.equal(replacement.appointmentStart, original.appointmentStart);
  assert.equal(finalized.appointmentEnd, original.appointmentEnd); assert.equal(finalized.status, 'FINALIZADO', 'Liberar agenda no marca recogida ni entrega');
});

test('La recepción valida pertenencia, autenticación e imágenes y eliminar la orden retira fotos compartidas', async t => {
  const f = await fixture(t), first = await f.book(), other = await f.book({ appointmentStart: utc('13:00') }), item = first.items[0], base = f.endpoint(first, item);
  assert.equal((await f.client.patch(base).send({ notes: 'Acceso público' })).status, 401);
  assert.equal((await f.admin.patch(base).set('Origin', 'https://otro.example').send({ notes: 'No guardar' })).status, 403);
  const wrong = f.endpoint(first, other.items[0]);
  assert.equal((await f.admin.patch(wrong).send({ notes: 'Otro equipo' })).status, 400);
  assert.equal((await f.admin.post(`${wrong}/photos`).attach('photos', png, 'otro.png')).status, 400);
  assert.equal((await f.admin.post(`${wrong}/share`).send({})).status, 400);
  assert.equal((await f.admin.patch(base).send({ notes: 'x'.repeat(3001) })).status, 400);
  assert.equal((await f.admin.post(`${base}/photos`).attach('photos', Buffer.from('archivo que no es una imagen'), 'falso.jpg')).status, 400);
  assert.equal(readdirSync(join(f.dataDir, 'uploads')).length, 0);
  const shared = await f.publish(first), publicOrder = await f.track(shared), url = publicOrder.items[0].intake.photos[0].url;
  assert.equal((await f.client.get(url)).status, 200);
  const removed = await f.admin.delete(`/api/admin/orders/${first.id}`);
  assert.equal(removed.status, 200); assert.deepEqual(removed.body, { deleted: true, stockRestored: false });
  assert.equal((await f.client.get(url)).status, 404);
  assert.equal(readdirSync(join(f.dataDir, 'uploads')).length, 0);
  assert.deepEqual(f.db.pragma('foreign_key_check'), []);
  assert.equal((await f.get(other.id)).items[0].intake.status, 'PENDIENTE');
});

test('Abrir una base anterior conserva órdenes y fotos sin inventar revisión o excepción, y recupera finalización real', async t => {
  const f = await fixture(t), received = await f.book(), active = await f.book({ appointmentStart: utc('13:00') });
  await f.publish(active); await f.pay(active);
  const inProgress = ok(await f.admin.patch(`/api/admin/orders/${active.id}`).send({ status: 'EN PROCESO' }));
  const finished = ok(await f.admin.patch(`/api/admin/orders/${active.id}`).send({ status: 'FINALIZADO' }));
  const files = readdirSync(join(f.dataDir, 'uploads'));
  f.db.exec('DROP INDEX evidence_item');
  for (const column of ['item_id', 'purpose']) f.db.exec(`ALTER TABLE evidence DROP COLUMN ${column}`);
  for (const column of ['intake_notes', 'intake_shared_at']) f.db.exec(`ALTER TABLE order_items DROP COLUMN ${column}`);
  for (const column of ['finalized_at', 'pickup_deadline', 'start_without_deposit', 'start_without_deposit_reason', 'start_without_deposit_at']) f.db.exec(`ALTER TABLE orders DROP COLUMN ${column}`);
  f.db.pragma('user_version=5');
  const restarted = f.restart();
  const get = async id => ok(await request(restarted.app).get(`/api/admin/orders/${id}`).set('Cookie', restarted.cookie));
  const restoredReceived = await get(received.id), restoredFinished = await get(active.id);
  assert.equal(restoredReceived.number, received.number); assert.equal(restoredReceived.status, 'RECIBIDO'); assert.equal(restoredReceived.finalizedAt, null);
  assert.equal(restoredReceived.items[0].intake.status, 'PENDIENTE'); assert.equal(restoredReceived.items[0].intake.notes, '');
  assert.equal(restoredFinished.status, 'FINALIZADO'); assert.equal(restoredFinished.paid, inProgress.paid);
  assert.equal(restoredFinished.finalizedAt, finished.finalizedAt); assert.equal(restoredFinished.pickupDeadline, finished.pickupDeadline);
  assert.equal(restoredFinished.startWithoutDeposit, false); assert.equal(restoredFinished.startWithoutDepositAt, null);
  assert.equal(restoredFinished.items[0].intake.status, 'PENDIENTE', 'La migración no declara una publicación que no existía en ese esquema');
  assert.equal(restoredFinished.evidence.length, 1, 'Las fotos antiguas conservan sus vínculos a la orden');
  assert.deepEqual(readdirSync(join(f.dataDir, 'uploads')), files);
  assert.deepEqual(restarted.db.pragma('foreign_key_check'), []); assert.ok(restarted.db.pragma('user_version', { simple: true }) >= 6);
});
