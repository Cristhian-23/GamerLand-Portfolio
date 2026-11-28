import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const password = 'Consulta-cliente-pruebas-2026!';
const customer = { firstName: 'Cliente', lastName: 'Consulta', document: '1012345678', phone: '3001234567', address: 'Dirección privada de prueba' };
const otherCustomer = { ...customer, firstName: 'Otra persona', document: '1098765432', phone: '3119876543' };

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-my-orders-'));
  let clock = new Date('2026-10-12T12:00:00.000Z');
  const runtime = createApp({ dataDir, adminPassword: password, now: () => clock });
  t.after(() => {
    runtime.close();
    const target = resolve(dataDir), child = relative(resolve(tmpdir()), target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-my-orders-'));
    rmSync(target, { recursive: true, force: true });
  });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password })).status, 200);
  const service = (await client.get('/api/public/config')).body.services[0];
  const slots = (await client.get('/api/public/availability').query({ date: '2026-10-13', serviceIds: service.id })).body.slots;
  const work = async who => {
    const result = await client.post('/api/public/bookings').send({
      customer: who,items: [{ serviceId: service.id,device: 'Equipo privado',serial: 'SERIAL-PRIVADO',issue: 'Descripción privada' }],
      appointmentStart: slots[0].start,consent: true,
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body;
  };
  const firstWork = await work(customer);
  clock = new Date('2026-10-12T12:01:00.000Z');
  const item = (await admin.post('/api/admin/inventory').send({
    stockManaged: true,sku: 'CONSULTA-CABLE',name: 'Cable de consola',category: 'Mercancía',cost: 10000,markup: 50,price: 15000,stock: 2,visible: true,
  })).body.item;
  assert.ok(item);
  const shop = await client.post('/api/public/shop-orders').send({
    customer,items: [{ inventoryId: item.id,quantity: 1 }],fulfillment: 'PICKUP',consent: true,paymentChannel: 'KEY',customerNotes: 'Nota privada',
  });
  assert.equal(shop.status, 201, JSON.stringify(shop.body));
  clock = new Date('2026-10-12T12:02:00.000Z');
  const otherWork = await work(otherCustomer);
  return { ...runtime,admin,client,firstWork,shop: shop.body,otherWork,service };
}

test('Documento reúne reparaciones y compras recientes sin revelar datos, precios ni tokens', async t => {
  const f = await fixture(t);
  const response = await f.client.post('/api/public/my-orders').send({ identity: customer.document });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const { orders } = response.body;
  assert.deepEqual(orders.map(o => o.number), [f.shop.order.number, f.firstWork.order.number]);
  assert.equal(orders[0].orderType, 'shop'); assert.equal(orders[0].status, 'SOLICITADO');
  assert.equal(orders[0].summary, 'Cable de consola');
  assert.equal(orders[1].orderType, 'work'); assert.equal(orders[1].bookingStatus, 'PENDIENTE');
  assert.equal(orders[1].summary, f.service.name);
  assert.deepEqual(Object.keys(orders[0]).sort(), ['createdAt','number','orderType','status','summary'].sort());
  assert.deepEqual(Object.keys(orders[1]).sort(), ['bookingStatus','createdAt','number','orderType','status','summary'].sort());
  const payload = JSON.stringify(response.body);
  for (const privateValue of [customer.document, customer.phone, customer.address, f.firstWork.trackingToken, f.shop.trackingToken, 'SERIAL-PRIVADO', 'Descripción privada', 'Nota privada']) {
    assert.equal(payload.includes(privateValue), false, `No debe revelar ${privateValue}`);
  }
  const other = await f.client.post('/api/public/my-orders').send({ identity: otherCustomer.document });
  assert.deepEqual(other.body.orders.map(o => o.number), [f.otherWork.order.number]);
  assert.equal(other.body.orders.some(o => o.number === f.firstWork.order.number || o.number === f.shop.order.number), false);
});

test('Teléfono local, internacional y con separadores consulta la misma lista; cada selección conserva el seguimiento existente', async t => {
  const f = await fixture(t);
  const expected = [f.shop.order.number, f.firstWork.order.number];
  for (const identity of [customer.phone, '573001234567', '+57 (300) 123-4567', ' 1.012.345.678 ']) {
    const result = await f.client.post('/api/public/my-orders').send({ identity });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(result.body.orders.map(o => o.number), expected);
  }
  for (const [url, order] of [['/api/public/track', f.firstWork.order], ['/api/public/shop-track', f.shop.order]]) {
    assert.equal((await f.client.post(url).send({ number: order.number,identity: customer.document })).status, 200);
    assert.equal((await f.client.post(url).send({ number: order.number,identity: otherCustomer.document })).status, 404);
    assert.equal((await f.client.post(url).send({ token: order.trackingToken })).status, 200);
  }
});

test('La consulta valida identidad y no admite búsquedas parciales, comodines ni acceso global', async t => {
  const f = await fixture(t);
  for (const body of [{}, { identity: '' }, { identity: '   ' }, { identity: 1012345678 }, { identity: {} }, { identity: 'x'.repeat(31) }, { identity: '%' }, { identity: "' OR 1=1 --" }]) {
    assert.equal((await f.client.post('/api/public/my-orders').send(body)).status, 400, JSON.stringify(body));
  }
  for (const identity of ['999999999', customer.document.slice(0, -1)]) {
    const result = await f.client.post('/api/public/my-orders').send({ identity });
    assert.equal(result.status, 200); assert.deepEqual(result.body, { orders: [] });
  }
});

test('La lista limita a las 200 órdenes más recientes y mantiene el límite de consultas de identidad', async t => {
  const f = await fixture(t);
  const original = f.db.prepare('SELECT id FROM orders WHERE number=?').get(f.firstWork.order.number);
  const add = f.db.prepare(`INSERT INTO orders(number,customer_id,appointment_start,appointment_end,tracking_token,created_at,updated_at)
    SELECT ?,customer_id,appointment_start,appointment_end,?,?,? FROM orders WHERE id=?`);
  f.db.transaction(() => {
    for (let i = 0; i < 205; i++) {
      const at = new Date(Date.parse('2026-10-12T13:00:00.000Z') + i * 60000).toISOString();
      add.run(`GL-PRUEBA-${i}`, `token-de-fixture-privado-${i}`, at, at, original.id);
    }
  })();
  const result = await f.client.post('/api/public/my-orders').send({ identity: customer.document });
  assert.equal(result.status, 200); assert.equal(result.body.orders.length, 200);
  assert.equal(result.body.orders[0].number, 'GL-PRUEBA-204');
  assert.equal(result.body.orders.at(-1).number, 'GL-PRUEBA-5');
  let throttled = false;
  for (let i = 0; i < 40; i++) {
    const response = await f.client.post('/api/public/my-orders').send({ identity: customer.document });
    if (response.status === 429) { throttled = true; break; }
    assert.equal(response.status, 200);
  }
  assert.ok(throttled, 'Las consultas públicas de identidad deben limitarse');
});
