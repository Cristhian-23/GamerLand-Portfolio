import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const initialTime = '2026-10-12T12:00:00.000Z';
const contact = { firstName: 'Laura', lastName: 'Ramírez', document: '9876543210', phone: '3142222222', address: 'Villa Ejemplo urbana' };

function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-confirmation-'));
  let clock = new Date(initialTime);
  const runtime = createApp({ dataDir, now: () => clock });
  t.after(() => {
    runtime.close();
    const cleanupPath = resolve(dataDir);
    const child = relative(resolve(tmpdir()), cleanupPath);
    if (!child || child.startsWith('..') || isAbsolute(child) || !basename(cleanupPath).startsWith('gamerland-confirmation-')) throw new Error('Ruta temporal de prueba no segura para limpiar');
    rmSync(cleanupPath, { recursive: true, force: true });
  });
  return { ...runtime, client: request(runtime.app), advance: value => { clock = new Date(value); } };
}

const confirmation = (f, customer = contact) => f.client.post('/api/public/customer-confirmation').send({ customer, confirmed: true });
const orderCounts = db => ({
  work: db.prepare('SELECT COUNT(*) AS total FROM orders').get().total,
  shop: db.prepare('SELECT COUNT(*) AS total FROM shop_orders').get().total,
});

test('Confirmar un perfil nuevo lo guarda antes de enviar cualquier trabajo o pedido', async t => {
  const f = fixture(t);
  const response = await confirmation(f, { ...contact, document: '9.876.543.210' });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body, { customer: { ...contact, phone: '573142222222' } });
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(Object.keys(response.body.customer).sort(), ['address', 'document', 'firstName', 'lastName', 'phone']);
  const stored = f.db.prepare('SELECT * FROM customers WHERE document=?').get(contact.document);
  assert.equal(stored.created_at, initialTime);
  assert.equal(stored.phone, '573142222222');
  assert.deepEqual(orderCounts(f.db), { work: 0, shop: 0 });
  const lookup = await f.client.post('/api/public/customer-lookup').send({ document: contact.document });
  assert.deepEqual(lookup.body, response.body);
});

test('Las correcciones confirmadas actualizan inmediatamente el mismo cliente y conservan sus órdenes', async t => {
  const f = fixture(t);
  const service = (await f.client.get('/api/public/config')).body.services[0];
  const slots = await f.client.get('/api/public/availability').query({ date: '2026-10-13', serviceIds: service.id });
  const booking = await f.client.post('/api/public/bookings').send({ customer: contact,
    items: [{ serviceId: service.id, device: 'PS5', issue: 'No enciende' }],
    appointmentStart: slots.body.slots[0].start, deliveryRequested: false, consent: true });
  assert.equal(booking.status, 201, JSON.stringify(booking.body));
  const original = f.db.prepare('SELECT * FROM customers WHERE document=?').get(contact.document);
  const originalOrder = f.db.prepare('SELECT * FROM orders WHERE customer_id=?').get(original.id);
  f.advance('2026-10-12T13:00:00.000Z');
  const corrected = { ...contact, firstName: 'Laura María', lastName: 'Ramírez Gómez', phone: '3143333333', address: 'Nueva dirección urbana' };
  const response = await confirmation(f, corrected);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const current = f.db.prepare('SELECT * FROM customers WHERE document=?').get(contact.document);
  assert.equal(current.id, original.id);
  assert.equal(current.created_at, original.created_at);
  assert.equal(current.phone, '573143333333');
  assert.equal(current.first_name, corrected.firstName);
  assert.equal(current.last_name, corrected.lastName);
  assert.equal(current.address, corrected.address);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS total FROM customers WHERE document=?').get(contact.document).total, 1);
  assert.deepEqual(f.db.prepare('SELECT * FROM orders WHERE id=?').get(originalOrder.id), originalOrder);
  assert.deepEqual(orderCounts(f.db), { work: 1, shop: 0 });
  const lookup = await f.client.post('/api/public/customer-lookup').send({ document: contact.document });
  assert.deepEqual(lookup.body.customer, { ...corrected, phone: '573143333333' });
  assert.equal((await confirmation(f, corrected)).status, 200, 'Volver a confirmar el mismo perfil no duplica al cliente');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS total FROM customers').get().total, 1);
});

test('La confirmación obligatoria y los datos inválidos impiden cambiar cualquier perfil', async t => {
  const f = fixture(t);
  assert.equal((await confirmation(f)).status, 200);
  const original = f.db.prepare('SELECT * FROM customers WHERE document=?').get(contact.document);
  const changed = { ...contact, firstName: 'Cambio rechazado' };
  for (const body of [
    {}, { customer: changed }, { customer: changed, confirmed: false }, { customer: changed, confirmed: 'true' },
    { customer: { ...changed, phone: 'mal teléfono' }, confirmed: true },
    { customer: { ...changed, firstName: ' ' }, confirmed: true },
    { customer: { ...changed, document: '---' }, confirmed: true },
    { customer: { ...changed, document: '9999999999', phone: '' }, confirmed: true },
  ]) {
    const response = await f.client.post('/api/public/customer-confirmation').send(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.deepEqual(f.db.prepare('SELECT * FROM customers WHERE document=?').get(contact.document), original);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS total FROM customers').get().total, 1);
  }
  assert.deepEqual(orderCounts(f.db), { work: 0, shop: 0 });
});

test('El guardado de datos bloquea otros orígenes y cuerpos que no sean JSON', async t => {
  const f = fixture(t);
  assert.equal((await confirmation(f)).status, 200);
  const original = f.db.prepare('SELECT * FROM customers WHERE document=?').get(contact.document);
  const changed = { ...contact, firstName: 'Cambio rechazado' };
  for (const origin of ['https://ajeno.example', 'null']) {
    const response = await f.client.post('/api/public/customer-confirmation').set('Origin', origin).send({ customer: changed, confirmed: true });
    assert.equal(response.status, 403);
    assert.equal(response.headers['cache-control'], 'no-store');
  }
  assert.equal((await f.client.post('/api/public/customer-confirmation').type('form').send({ confirmed: 'true' })).status, 415);
  assert.deepEqual(f.db.prepare('SELECT * FROM customers WHERE document=?').get(contact.document), original);
});

test('La confirmación comparte el límite de consultas de identidad y no escribe cuando se agota', async t => {
  const f = fixture(t);
  assert.equal((await confirmation(f)).status, 200);
  const original = f.db.prepare('SELECT * FROM customers WHERE document=?').get(contact.document);
  for (let attempt = 1; attempt < 35; attempt++) {
    assert.equal((await f.client.post('/api/public/customer-lookup').send({ document: contact.document })).status, 200);
  }
  const blocked = await confirmation(f, { ...contact, firstName: 'Cambio rechazado' });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers['cache-control'], 'no-store');
  assert.deepEqual(f.db.prepare('SELECT * FROM customers WHERE document=?').get(contact.document), original);
});
