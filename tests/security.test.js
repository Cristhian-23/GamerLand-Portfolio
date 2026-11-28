import { publishIntakes } from './helpers/intake.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const password = 'Seguridad-local-2026!';
const baseline = new Date('2026-10-12T12:00:00.000Z');
const clientData = { firstName: 'Laura', lastName: 'Ramírez', document: '9876543210', phone: '3022222222', address: 'Villa Ejemplo' };
async function fixture(t, configured = true) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-security-'));
  let clock = new Date(baseline);
  let runtime = createApp({ dataDir, adminPassword: configured ? password : '', now: () => clock });
  t.after(() => {
    runtime.close();
    const cleanupPath = resolve(dataDir);
    const child = relative(resolve(tmpdir()), cleanupPath);
    if (!child || child.startsWith('..') || isAbsolute(child) || !basename(cleanupPath).startsWith('gamerland-security-')) throw new Error('Ruta temporal de prueba no segura para limpiar');
    rmSync(cleanupPath, { recursive: true, force: true });
  });
  const admin = request.agent(runtime.app);
  let login;
  if (configured) { login = await admin.post('/api/auth/login').send({ password }); assert.equal(login.status, 200); }
  const service = (await request(runtime.app).get('/api/public/config')).body.services[0];
  const booking = async overrides => {
    const slots = await request(runtime.app).get('/api/public/availability').query({ date: '2026-10-13', serviceIds: service.id });
    const body = { customer: clientData, items: [{ serviceId: service.id, device: 'PS5', issue: 'No enciende' }],
      appointmentStart: slots.body.slots[0].start, deliveryRequested: false, consent: true, ...overrides };
    const response = await request(runtime.app).post('/api/public/bookings').send(body);
    return { response, body };
  };
  return { ...runtime, admin, service, login, booking, client: request(runtime.app), dataDir,
    advance: d => { clock = new Date(d); },
    restart: newPassword => { runtime.close(); runtime = createApp({ dataDir, adminPassword: newPassword, now: () => clock }); return runtime; },
  };
}

test('Sin contraseña configurada no existe una clave de acceso predeterminada', async t => {
  const f = await fixture(t, false);
  assert.deepEqual((await f.client.get('/api/auth/session')).body, { authenticated: false, configured: false });
  assert.equal((await f.client.post('/api/auth/login').send({ password: 'admin' })).status, 503);
  assert.equal((await f.client.get('/api/admin/settings')).status, 401);
  assert.equal((await f.client.get('/api/public/config')).body.services[0].laborCost, undefined);
});

test('Las sesiones persisten con la misma clave y se revocan al cambiarla; los respaldos no incluyen credenciales', async t => {
  const f = await fixture(t);
  const cookie = f.login.headers['set-cookie'][0].split(';')[0];
  assert.match(f.login.headers['set-cookie'][0], /HttpOnly/);
  assert.match(f.login.headers['set-cookie'][0], /SameSite=Strict/);
  assert.ok(!JSON.stringify(f.db.prepare('SELECT * FROM sessions').all()).includes(cookie.split('=')[1]));
  const backup = await f.admin.get('/api/admin/export');
  assert.equal(backup.status, 200);
  assert.ok(!JSON.stringify(backup.body).includes('sessions'));
  assert.ok(!JSON.stringify(backup.body).includes('password_hash'));
  const same = f.restart(password);
  assert.equal((await request(same.app).get('/api/admin/settings').set('Cookie', cookie)).status, 200);
  const changed = f.restart('Otra-clave-segura-2026!');
  assert.equal((await request(changed.app).get('/api/admin/settings').set('Cookie', cookie)).status, 401);
});

test('El documento recupera todos los datos y las correcciones de una solicitud actualizan el mismo cliente', async t => {
  const f = await fixture(t);
  const first = (await f.booking()).response;
  assert.equal(first.status, 201);
  const original = (await f.client.post('/api/public/customer-lookup').send({ document: '9.876.543.210' })).body.customer;
  const originalRow = f.db.prepare('SELECT * FROM customers WHERE document=?').get(clientData.document);
  assert.deepEqual(Object.keys(original).sort(), ['address', 'document', 'firstName', 'lastName', 'phone']);
  assert.equal(original.phone, `57${clientData.phone}`);
  assert.equal(original.address, clientData.address);
  const corrected = { ...clientData, firstName: 'Laura María', lastName: 'Ramírez Gómez', phone: '3011111111', address: 'Nueva dirección urbana' };
  const revised = await f.booking({ customer: corrected });
  assert.equal(revised.response.status, 201, JSON.stringify(revised.response.body));
  const lookup = await f.client.post('/api/public/customer-lookup').send({ document: clientData.document });
  const correctedRow = f.db.prepare('SELECT * FROM customers WHERE document=?').get(clientData.document);
  assert.equal(correctedRow.id, originalRow.id);
  assert.equal(correctedRow.created_at, originalRow.created_at);
  for (const field of ['firstName', 'lastName', 'address']) assert.equal(lookup.body.customer[field], corrected[field]);
  assert.equal(lookup.body.customer.phone, '573011111111');
  assert.equal((await f.booking({ customer: corrected })).response.status, 201, 'Confirmar los mismos datos permite otra solicitud');
  const customers = await f.admin.get('/api/admin/customers');
  assert.equal(customers.body.customers.length, 1);
  const orders = (await f.admin.get('/api/admin/orders')).body.orders;
  assert.equal(orders.length, 3);
  assert.ok(orders.every(o => o.customer.id === originalRow.id));
  const invalidAppointment = await f.booking({ customer: { ...corrected, firstName: 'No debe guardarse' }, appointmentStart: '2026-10-11T14:00:00.000Z' });
  assert.equal(invalidAppointment.response.status, 400);
  assert.equal((await f.client.post('/api/public/customer-lookup').send({ document: clientData.document })).body.customer.firstName, corrected.firstName);
});

test('La búsqueda de cliente exige un documento completo, no lista registros y conserva el límite de consultas', async t => {
  const f = await fixture(t);
  for (const body of [{}, { document: '' }, { document: '---' }, { document: '12' }, { document: '%' }, { document: ['9876543210'] }, { document: '9876543210 OR 1=1' }]) {
    assert.equal((await f.client.post('/api/public/customer-lookup').send(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await f.client.post('/api/public/customer-lookup').set('Origin', 'https://ajeno.example').send({ document: clientData.document })).status, 403);
  for (let attempt = 8; attempt < 35; attempt++) {
    const response = await f.client.post('/api/public/customer-lookup').send({ document: '000000000' });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { customer: null });
    assert.equal(response.headers['cache-control'], 'no-store');
  }
  assert.equal((await f.client.post('/api/public/customer-lookup').send({ document: '000000000' })).status, 429);
});

test('Cerrar sesión y borrar gastos admiten cuerpo vacío, y mantienen la protección de origen', async t => {
  const f = await fixture(t);
  const expense = await f.admin.post('/api/admin/expenses').send({ description: 'Compra de insumos', category: 'Insumos', amount: 1000, date: '2026-10-12' });
  assert.equal((await f.admin.delete(`/api/admin/expenses/${expense.body.expense.id}`).set('Origin', 'https://ajeno.example')).status, 403);
  assert.equal((await f.admin.delete(`/api/admin/expenses/${expense.body.expense.id}`)).status, 200);
  assert.equal((await f.admin.post('/api/auth/logout').set('Origin', 'null')).status, 403);
  assert.equal((await f.admin.post('/api/auth/logout')).status, 200);
  assert.equal((await f.admin.get('/api/admin/orders')).status, 401);
});

test('El token de otra orden no permite ver evidencias, aunque la foto sea visible para su cliente', async t => {
  const f = await fixture(t);
  const first = (await f.booking()).response.body;
  const second = (await f.booking({ customer: { ...clientData, document: '4567890123', phone: '3112222222' } })).response.body;
  const order = (await f.admin.get('/api/admin/orders').query({ search: first.order.number })).body.orders[0];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0ioAAAAASUVORK5CYII=', 'base64');
  const uploaded = await f.admin.post(`/api/admin/orders/${order.id}/evidence`).field('visible', 'true').attach('photos', png, 'foto.png');
  const evidence = uploaded.body.order.evidence[0];
  assert.equal((await f.client.get(`/api/public/evidence/${evidence.id}`).query({ token: second.trackingToken })).status, 404);
  const authorized = await f.client.get(`/api/public/evidence/${evidence.id}`).query({ token: first.trackingToken });
  assert.equal(authorized.status, 200);
  assert.match(authorized.headers['cache-control'], /no-store/);
  assert.equal(authorized.headers['referrer-policy'], 'no-referrer');
  assert.equal((await f.client.get(`/api/public/invoice/${first.trackingToken}`)).status, 404);
});

test('Tarifas y costos quedan congelados, entrega fallida revierte el stock y la garantía vence a los 30 días', async t => {
  const f = await fixture(t);
  const created = (await f.booking({ deliveryRequested: true, deliveryAddress: 'Villa Ejemplo urbana', deliveryNeighborhood: 'Centro' })).response.body;
  let order = (await f.admin.get('/api/admin/orders').query({ search: created.order.number })).body.orders[0];
  await f.admin.patch('/api/admin/settings').send({ diagnosticFee: 30000, deliveryFee: 15000 });
  assert.equal((await f.admin.get(`/api/admin/orders/${order.id}`)).body.order.total, 30000);
  await f.admin.post(`/api/admin/orders/${order.id}/booking`).send({ action: 'approve' });
  await f.admin.post(`/api/admin/orders/${order.id}/payments`).send({ amount: 20000, method: 'EFECTIVO' });
  await publishIntakes(f.admin, order.id);
  assert.equal((await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'EN PROCESO' })).status, 200);
  const p1 = (await f.admin.post('/api/admin/inventory').send({ stockManaged: true, sku: 'R1', name: 'Repuesto primero', category: 'Repuestos', cost: 1000, markup: 50, stock: 1, minStock: 0 })).body.item;
  const p2 = (await f.admin.post('/api/admin/inventory').send({ stockManaged: true, sku: 'R2', name: 'Repuesto segundo', category: 'Repuestos', cost: 2000, markup: 50, stock: 0, minStock: 0 })).body.item;
  await f.admin.patch(`/api/admin/orders/${order.id}`).send({ items: [{ id: order.items[0].id, laborCost: 30000,
    partLines: [{ inventoryId: p1.id, quantity: 1, unitPrice: 1500, unitCost: 1 }, { inventoryId: p2.id, quantity: 1, unitPrice: 3000 }] }] });
  await f.admin.patch(`/api/admin/inventory/${p1.id}`).send({ cost: 9000 });
  await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'FINALIZADO' });
  const finalized = (await f.admin.get(`/api/admin/orders/${order.id}`)).body.order;
  assert.equal((await f.admin.post(`/api/admin/orders/${order.id}/payments`).send({ amount: finalized.balance, method: 'Efectivo' })).status, 200);
  assert.equal((await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'ENTREGADO' })).status, 409);
  const stock = (await f.admin.get('/api/admin/inventory')).body.inventory;
  assert.equal(stock.find(i => i.id === p1.id).stock, 1);
  assert.equal((await f.admin.get(`/api/admin/orders/${order.id}`)).body.order.status, 'FINALIZADO');
  await f.admin.patch(`/api/admin/inventory/${p2.id}`).send({ stock: 1 });
  order = (await f.admin.patch(`/api/admin/orders/${order.id}`).send({ status: 'ENTREGADO' })).body.order;
  assert.equal(order.items[0].partLines[0].unitCost, 1000);
  assert.equal((await f.admin.patch(`/api/admin/orders/${order.id}`).send({ items: order.items, publicNotes: 'Entrega completada' })).status, 200);
  assert.equal((await f.admin.patch(`/api/admin/orders/${order.id}`).send({ items: [{ id: order.items[0].id, laborCost: 1 }] })).status, 409);
  f.advance('2026-11-13T12:00:00.000Z');
  assert.equal((await f.admin.post('/api/admin/warranties').send({ orderId: order.id, itemId: order.items[0].id, description: 'Misma falla', related: true })).status, 401, 'La sesión también expira');
  await f.admin.post('/api/auth/login').send({ password });
  assert.equal((await f.admin.post('/api/admin/warranties').send({ orderId: order.id, itemId: order.items[0].id, description: 'Misma falla', related: true })).status, 409);
});

test('Una agenda existente puede reprogramarse usando su duración original aunque el servicio se desactive', async t => {
  const f = await fixture(t);
  const publicCreated = (await f.booking()).response.body;
  const order = (await f.admin.get('/api/admin/orders').query({ search: publicCreated.order.number })).body.orders[0];
  await f.admin.post(`/api/admin/orders/${order.id}/booking`).send({ action: 'approve' });
  await f.admin.patch(`/api/admin/services/${f.service.id}`).send({ active: false, durationMinutes: 30 });
  const available = await f.admin.get(`/api/admin/orders/${order.id}/availability`).query({ date: '2026-10-13' });
  assert.equal(available.status, 200);
  assert.equal(available.body.durationMinutes, f.service.durationMinutes);
  assert.ok(available.body.slots.some(slot => slot.start === order.appointmentStart), 'Puede conservar su propio bloque reservado');
  const alternative = available.body.slots.find(slot => slot.start !== order.appointmentStart);
  const proposed = await f.admin.post(`/api/admin/orders/${order.id}/booking`).send({ action: 'propose', appointmentStart: alternative.start });
  assert.equal(proposed.status, 200);
  assert.equal((new Date(proposed.body.order.appointmentEnd) - new Date(proposed.body.order.appointmentStart)) / 60000, f.service.durationMinutes);
});

test('La migración de una base anterior conserva sus órdenes y agrega cotización y estimación sin recrear registros', async t => {
  const f = await fixture(t);
  const created = (await f.booking()).response.body;
  const order = (await f.admin.get('/api/admin/orders').query({ search: created.order.number })).body.orders[0];
  // Simulate the exact v1 shape; these columns did not exist in the initial application.
  f.db.exec('ALTER TABLE orders DROP COLUMN price_confirmed');
  f.db.exec('ALTER TABLE order_items DROP COLUMN complexity');
  f.db.exec('ALTER TABLE order_items DROP COLUMN estimated_days');
  f.db.exec('ALTER TABLE order_items DROP COLUMN timeline_notes');
  f.db.pragma('user_version=1');
  const runtime = f.restart(password);
  const cookie = f.login.headers['set-cookie'][0].split(';')[0];
  const migrated = await request(runtime.app).get(`/api/admin/orders/${order.id}`).set('Cookie', cookie);
  assert.equal(migrated.status, 200);
  assert.equal(migrated.body.order.number, order.number);
  assert.equal(migrated.body.order.customer.document, clientData.document);
  assert.equal(migrated.body.order.priceConfirmed, false);
  assert.equal(migrated.body.order.items[0].complexity, 'BASICA');
  assert.equal(migrated.body.order.items[0].estimatedDays, 0);
  assert.equal(migrated.body.order.items[0].timelineNotes, '');
  assert.ok(runtime.db.pragma('user_version', { simple: true }) >= 3);
});
