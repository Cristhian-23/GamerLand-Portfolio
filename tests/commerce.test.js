import { publishIntakes } from './helpers/intake.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const customer = { firstName: 'Sara', lastName: 'Ejemplo', document: '440000000', phone: '3004400000', address: 'Dirección de prueba' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGZkAAAAASUVORK5CYII=', 'base64');
async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-commerce-'));
  const runtime = createApp({ dataDir, adminPassword: 'Comercio-local-pruebas-2026!', now: () => new Date('2026-10-12T12:00:00Z') });
  t.after(() => { runtime.close(); assert.equal(dirname(resolve(dataDir)), resolve(tmpdir())); assert.ok(dataDir.split(/[\\/]/).at(-1).startsWith('gamerland-commerce-')); rmSync(dataDir, { recursive: true, force: true }); });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password: 'Comercio-local-pruebas-2026!' })).status, 200);
  const created = await admin.post('/api/admin/categories').send({ name: 'Accesorios de prueba', description: '', leadDays: 2, warrantyDays: 90, madeToOrder: false, active: true });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return { ...runtime, admin, client, category: created.body.category };
}
async function product(f, extra = {}) {
  const r = await f.admin.post('/api/admin/inventory').send({ stockManaged: true, sku: `SKU-${Math.random().toString(16).slice(2)}`, name: 'Cable para consola', description: '', category: 'Accesorios de prueba', categoryId: f.category.id, cost: 10000, markup: 50, price: 18000, stock: 2, minStock: 0, visible: true, ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.item;
}
async function order(f, item, extra = {}) {
  const r = await f.client.post('/api/public/shop-orders').send({ customer, items: [{ inventoryId: item.id, quantity: 1 }], fulfillment: 'PICKUP', customerNotes: '', consent: true, shippingCostAccepted: false, paymentChannel: 'KEY', ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const publicOrder = r.body.order;
  const saved = (await f.admin.get('/api/admin/shop-orders')).body.orders.find(o => o.number === publicOrder.number);
  assert.ok(saved, 'La solicitud aparece en el panel de dueño'); return saved;
}
async function transition(f, o, status, extra = {}) {
  const r = await f.admin.patch(`/api/admin/shop-orders/${o.id}`).send({ status, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.order;
}
async function complete(f, o) {
  o = await transition(f, o, 'CONFIRMADO');
  const p = await f.admin.post(`/api/admin/shop-orders/${o.id}/payments`).send({ amount: o.total, method: 'Nequi Negocios' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  await transition(f, o, 'EN PREPARACION'); await transition(f, o, 'LISTO');
  return transition(f, o, 'ENTREGADO');
}

test('Catálogo conserva privacidad y fotos publicadas; los lotes recalculan costo promedio y precio explícito', async t => {
  const f = await fixture(t), item = await product(f);
  const intake = await f.admin.post(`/api/admin/inventory/${item.id}/stock`).send({ quantity: 1, unitCost: 15000, salePrice: 20000, note: 'Compra de prueba' });
  assert.equal(intake.status, 201, JSON.stringify(intake.body));
  const updated = intake.body.item;
  assert.equal(updated.stock, 3); assert.ok(Math.abs(updated.cost - 35000 / 3) < 0.001); assert.equal(updated.price, 20000);
  const photo = await f.admin.post(`/api/admin/inventory/${item.id}/photos`).attach('photos', png, 'producto.png');
  assert.ok([200, 201].includes(photo.status), JSON.stringify(photo.body));
  const catalog = (await f.client.get('/api/public/catalog')).body;
  const visible = catalog.products.find(p => p.id === item.id);
  assert.equal(visible.price, 20000); assert.equal(visible.cost, undefined); assert.equal(visible.markup, undefined); assert.equal(visible.profit, undefined);
  assert.ok(visible.photos.length); assert.equal((await f.client.get(visible.photos[0].url)).status, 200);
  await f.admin.patch(`/api/admin/inventory/${item.id}`).send({ visible: false });
  assert.equal((await f.client.get('/api/public/catalog')).body.products.some(p => p.id === item.id), false);
  assert.equal((await f.client.get(visible.photos[0].url)).status, 404);
  for (const path of ['/api/admin/categories', '/api/admin/shop-orders', '/api/admin/reviews']) assert.equal((await f.client.get(path)).status, 401);
});

test('Carrito admite faltantes y calcula precios en servidor; identidad, consentimiento y pago previo se validan', async t => {
  const f = await fixture(t), item = await product(f, { stock: 1 });
  const o = await order(f, item, { items: [{ inventoryId: item.id, quantity: 3, unitPrice: 1 }], paymentChannel: 'LINK', fulfillment: 'LOCAL_DELIVERY', deliveryNeighborhood: 'Centro' });
  assert.equal(o.baseTotal, 3 * 18000 + 10000); assert.equal(o.paymentFee, 3200); assert.equal(o.total, 67200);
  assert.equal(o.status, 'SOLICITADO');
  assert.ok((await f.admin.post(`/api/admin/shop-orders/${o.id}/payments`).send({ amount: o.total, method: 'LINK' })).status >= 400);
  assert.equal((await f.client.post('/api/public/shop-track').send({ number: o.number, identity: 'wrong' })).status, 404);
  const publicTrack = (await f.client.post('/api/public/shop-track').send({ number: o.number, identity: customer.document })).body.order;
  assert.equal(publicTrack.total, o.total); assert.equal(publicTrack.items[0].unitCost, undefined); assert.equal(publicTrack.internalNotes, undefined);
  const corrected = await f.client.post('/api/public/shop-orders').send({ customer: { ...customer, phone: '3001111111' }, items: [{ inventoryId: item.id, quantity: 1 }], fulfillment: 'PICKUP', consent: true, paymentChannel: 'KEY' });
  assert.equal(corrected.status, 201);
  assert.equal((await f.client.post('/api/public/customer-lookup').send({ document: customer.document })).body.customer.phone, '573001111111');
  const noConsent = await f.client.post('/api/public/shop-orders').send({ customer, items: [{ inventoryId: item.id, quantity: 1 }], fulfillment: 'PICKUP', consent: false });
  assert.ok(noConsent.status >= 400);
});

test('El pedido actualiza el mismo cliente, conserva el destinatario separado y revierte cambios si falla', async t => {
  const f = await fixture(t), item = await product(f);
  const first = await order(f, item);
  const revisedCustomer = { ...customer, firstName: 'Sara María', lastName: 'Ejemplo Pérez', phone: '3114400000', address: 'Dirección actualizada' };
  const recipient = { firstName: 'Luis', lastName: 'Destinatario', document: '772233445', phone: '3129998888', address: 'Dirección del destinatario', city: 'Bogotá', department: 'Región Ejemplo' };
  const revised = await order(f, item, { customer: revisedCustomer, fulfillment: 'SHIPPING', shipping: recipient, shippingCostAccepted: true });
  assert.equal(revised.customer.id, first.customer.id);
  assert.equal(revised.customer.createdAt, first.customer.createdAt);
  assert.equal(revised.customer.firstName, revisedCustomer.firstName);
  assert.equal(revised.customer.phone, '573114400000');
  assert.equal(revised.customer.address, revisedCustomer.address);
  assert.equal(revised.shipping.firstName, recipient.firstName);
  assert.equal(revised.shipping.document, recipient.document);
  assert.equal(revised.shipping.phone, '573129998888');
  assert.equal((await f.admin.get('/api/admin/customers')).body.customers.length, 1);
  const lookup = (await f.client.post('/api/public/customer-lookup').send({ document: customer.document })).body.customer;
  assert.equal(lookup.phone, revised.customer.phone);
  const rejected = await f.client.post('/api/public/shop-orders').send({ customer: { ...revisedCustomer, firstName: 'No debe guardarse', phone: '3001230000' },
    items: [{ inventoryId: item.id, quantity: 1 }, { inventoryId: item.id, quantity: 1 }], fulfillment: 'PICKUP', consent: true, paymentChannel: 'KEY' });
  assert.equal(rejected.status, 400);
  assert.deepEqual((await f.client.post('/api/public/customer-lookup').send({ document: customer.document })).body.customer, lookup);
  const invalidNew = await f.client.post('/api/public/shop-orders').send({ customer: { ...customer, document: '998811223' },
    items: [{ inventoryId: 999999, quantity: 1 }], fulfillment: 'PICKUP', consent: true, paymentChannel: 'KEY' });
  assert.equal(invalidNew.status, 400);
  assert.equal((await f.client.post('/api/public/customer-lookup').send({ document: '998811223' })).body.customer, null);
  assert.equal((await f.admin.get('/api/admin/shop-orders')).body.orders.length, 2);
});

test('Reservas impiden vender stock comprometido; entrega congela costo y contabilidad cuenta cada pago una vez', async t => {
  const f = await fixture(t), item = await product(f, { stock: 2 });
  let o = await order(f, item, { items: [{ inventoryId: item.id, quantity: 2 }] });
  o = await transition(f, o, 'CONFIRMADO');
  const competing = await f.admin.post('/api/admin/sales').send({ items: [{ inventoryId: item.id, quantity: 1, unitPrice: 18000 }], method: 'Nequi Negocios', date: '2026-10-12' });
  assert.ok(competing.status >= 400, 'La venta manual respeta reserva del pedido');
  assert.ok((await f.admin.patch(`/api/admin/shop-orders/${o.id}`).send({ status: 'ENTREGADO' })).status >= 400, 'No entrega pedido sin pago');
  const pay = await f.admin.post(`/api/admin/shop-orders/${o.id}/payments`).send({ amount: o.total, method: 'Nequi Negocios' }); assert.equal(pay.status, 200);
  assert.ok((await f.admin.post(`/api/admin/shop-orders/${o.id}/payments`).send({ amount: 1, method: 'Nequi Negocios' })).status >= 400);
  await transition(f, o, 'EN PREPARACION'); await transition(f, o, 'LISTO'); await transition(f, o, 'ENTREGADO'); await transition(f, o, 'ENTREGADO');
  const refreshed = (await f.admin.get('/api/admin/inventory')).body.inventory.find(p => p.id === item.id); assert.equal(refreshed.stock, 0);
  await f.admin.post(`/api/admin/inventory/${item.id}/stock`).send({ quantity: 1, unitCost: 30000 });
  const dashboard = (await f.admin.get('/api/admin/dashboard').query({ from: '2026-10-12', to: '2026-10-12' })).body;
  assert.equal(dashboard.stats.income, 36000); assert.equal(dashboard.stats.partCosts, 20000); assert.equal(dashboard.stats.profit, 16000);
  assert.equal((await f.client.get(`/api/public/shop-invoice/${o.trackingToken}`)).status, 200);
});

test('Pedido sin stock espera reposición; cancelación libera reservas y el costo se toma del lote realmente vendido', async t => {
  const f = await fixture(t), item = await product(f, { stock: 0 });
  let o = await order(f, item, { items: [{ inventoryId: item.id, quantity: 2 }] });
  o = await transition(f, o, 'CONFIRMADO', { estimatedDays: 7 });
  await f.admin.post(`/api/admin/shop-orders/${o.id}/payments`).send({ amount: o.total, method: 'Nequi Negocios' });
  await transition(f, o, 'EN PREPARACION');
  assert.ok((await f.admin.patch(`/api/admin/shop-orders/${o.id}`).send({ status: 'LISTO' })).status >= 400);
  assert.equal((await f.admin.post(`/api/admin/inventory/${item.id}/stock`).send({ quantity: 2, unitCost: 14000 })).status, 201);
  await transition(f, o, 'LISTO'); await transition(f, o, 'ENTREGADO');
  const saved = (await f.admin.get(`/api/admin/shop-orders/${o.id}`)).body.order;
  assert.equal(saved.items[0].unitCost, 14000);
  const item2 = await product(f, { stock: 1 }); const cancelled = await order(f, item2);
  await transition(f, cancelled, 'CONFIRMADO'); await transition(f, cancelled, 'CANCELADO');
  assert.equal((await f.client.get('/api/public/catalog')).body.products.find(p => p.id === item2.id).hasAvailability, true);
});

test('Enlace para trabajo cobra recargo una sola vez, revisión21000 y saldo final sin revelar cotización interna', async t => {
  const f = await fixture(t), config = (await f.client.get('/api/public/config')).body;
  assert.equal(config.settings.paymentKey, 'DEMO-NO-PAGAR');
  const service = config.services[0], slots = (await f.client.get('/api/public/availability').query({ date: '2026-10-13', serviceIds: service.id })).body.slots;
  const result = await f.client.post('/api/public/bookings').send({ customer, items: [{ serviceId: service.id, device: 'Consola', issue: 'Revisión' }], appointmentStart: slots[0].start, consent: true });
  assert.equal(result.status, 201);
  let o = (await f.admin.get('/api/admin/orders')).body.orders[0];
  await f.admin.post(`/api/admin/orders/${o.id}/booking`).send({ action: 'approve' });
  const channel = await f.client.post(`/api/public/orders/${o.trackingToken}/payment-channel`).send({ paymentChannel: 'LINK' }); assert.equal(channel.status, 200, JSON.stringify(channel.body));
  await f.admin.patch(`/api/admin/orders/${o.id}`).send({ items: [{ id: o.items[0].id, laborCost: 100000 }] });
  const track = (await f.client.post('/api/public/track').send({ token: o.trackingToken })).body.order;
  assert.equal(track.total, undefined); assert.equal(track.paymentFee, undefined); assert.equal(track.diagnosticPaymentTotal, 21000);
  assert.ok((await f.admin.post(`/api/admin/orders/${o.id}/payments`).send({ amount: 21001, method: 'LINK' })).status >= 400);
  assert.equal((await f.admin.post(`/api/admin/orders/${o.id}/payments`).send({ amount: 21000, method: 'LINK' })).status, 200);
  assert.ok((await f.client.post(`/api/public/orders/${o.trackingToken}/payment-channel`).send({ paymentChannel: 'KEY' })).status >= 400);
  await publishIntakes(f.admin, o.id);
  await f.admin.patch(`/api/admin/orders/${o.id}`).send({ status: 'EN PROCESO' });
  const final = await f.admin.patch(`/api/admin/orders/${o.id}`).send({ status: 'FINALIZADO' }); assert.equal(final.status, 200, JSON.stringify(final.body));
  assert.equal(final.body.order.baseTotal, 100000); assert.equal(final.body.order.paymentFee, 5000); assert.equal(final.body.order.total, 105000); assert.equal(final.body.order.balance, 84000);
});

test('Envío exige destinatario, dirección y aceptación de flete; políticas de categoría se conservan en el pedido', async t => {
  const f = await fixture(t), item = await product(f);
  const incomplete = await f.client.post('/api/public/shop-orders').send({ customer, items: [{ inventoryId: item.id, quantity: 1 }], fulfillment: 'SHIPPING', consent: true }); assert.ok(incomplete.status >= 400);
  const shipping = { ...customer, city: 'Bogotá', department: 'Región Ejemplo' };
  const o = await order(f, item, { fulfillment: 'SHIPPING', shipping, shippingCostAccepted: true });
  assert.equal(o.baseTotal, 18000, 'Flete externo no se inventa ni cobra como domicilio'); assert.equal(o.shipping.city, 'Bogotá');
  assert.equal(o.items[0].leadDays, 2); assert.equal(o.items[0].warrantyDays, 90);
  await f.admin.patch(`/api/admin/categories/${f.category.id}`).send({ leadDays: 10, warrantyDays: 30 });
  const refreshed = (await f.admin.get(`/api/admin/shop-orders/${o.id}`)).body.order;
  assert.equal(refreshed.items[0].leadDays, 2); assert.equal(refreshed.items[0].warrantyDays, 90);
});

test('Reseñas requieren una entrega y token de su orden; Facebook se ofrece también ante una calificación baja', async t => {
  const f = await fixture(t), item = await product(f); let o = await order(f, item);
  assert.ok((await f.client.post('/api/public/reviews').send({ token: o.trackingToken, kind: 'shop', rating: 5, comment: '' })).status >= 400);
  o = await complete(f, o);
  assert.ok((await f.client.post('/api/public/reviews').send({ token: 'otro-token', kind: 'shop', rating: 5 })).status >= 400);
  const review = await f.client.post('/api/public/reviews').send({ token: o.trackingToken, kind: 'shop', rating: 1, comment: 'Hay aspectos que mejorar.' }); assert.ok([200, 201].includes(review.status), JSON.stringify(review.body));
  const url = 'https://gamerland.example/social-demo/reviews';
  assert.equal((await f.admin.patch('/api/admin/settings').send({ facebookReviewUrl: url })).status, 200);
  assert.equal((await f.client.get('/api/public/config')).body.settings.facebookReviewUrl, url);
  const reviews = (await f.admin.get('/api/admin/reviews')).body.reviews; assert.equal(reviews.length, 1); assert.equal(reviews[0].rating, 1);
  const published = await f.client.get('/api/public/reviews');
  assert.equal(published.status, 200); assert.deepEqual(published.body.reviews, [], 'No publica comentarios privados sin consentimiento de publicación');
  assert.deepEqual(published.body.summary, { count: 0, average: null });
});

test('Plazos desconocidos no se prometen como un día y el dueño puede confirmar garantía y plazo del pedido', async t => {
  const f = await fixture(t);
  await f.admin.patch(`/api/admin/categories/${f.category.id}`).send({ leadDays: 0, warrantyDays: 0, madeToOrder: true });
  const item = await product(f, { stock: 2 });
  let o = await order(f, item, { fulfillment: 'SHIPPING', shipping: { ...customer, city: 'Bogotá', department: 'Región Ejemplo' }, shippingCostAccepted: true });
  assert.equal(o.estimatedDays, 0); assert.equal(o.items[0].warrantyDays, 0);
  o = await transition(f, o, 'CONFIRMADO', { estimatedDays: 7, items: [{ id: o.items[0].id, leadDays: 7, warrantyDays: 30 }] });
  assert.equal(o.items[0].leadDays, 7); assert.equal(o.items[0].warrantyDays, 30);
  const alien = await f.admin.patch(`/api/admin/shop-orders/${o.id}`).send({ items: [{ id: o.items[0].id + 100, warrantyDays: 99 }] }); assert.ok(alien.status >= 400);
  await f.admin.post(`/api/admin/shop-orders/${o.id}/payments`).send({ amount: o.total, method: 'Nequi Negocios' });
  await transition(f, o, 'ENVIADO'); o = await transition(f, o, 'ENTREGADO');
  assert.ok(o.items[0].warrantyUntil);
  const warranty = await f.admin.post('/api/admin/shop-warranties').send({ orderId: o.id, itemId: o.items[0].id, description: 'Falla del producto entregado', related: true }); assert.equal(warranty.status, 201, JSON.stringify(warranty.body));
  assert.equal(warranty.body.warranty.itemName, o.items[0].name);
  assert.equal(warranty.body.warranty.warrantyUntil, o.items[0].warrantyUntil);
  await f.admin.patch(`/api/admin/inventory/${item.id}`).send({ name: 'Nombre nuevo en el catálogo' });
  await f.admin.patch(`/api/admin/categories/${f.category.id}`).send({ warrantyDays: 365 });
  const warranties = await f.admin.get('/api/admin/shop-warranties');
  assert.equal(warranties.status, 200);
  const recorded = warranties.body.warranties.find(w => w.id === warranty.body.warranty.id);
  assert.equal(recorded.itemName, o.items[0].name, 'El nombre corresponde al producto vendido, aunque cambie el catálogo');
  assert.equal(recorded.warrantyUntil, o.items[0].warrantyUntil, 'La vigencia conserva la garantía confirmada desde la entrega');
  assert.ok((await f.admin.patch(`/api/admin/shop-orders/${o.id}`).send({ items: [{ id: o.items[0].id, warrantyDays: 1 }] })).status >= 400, 'No cambia garantía de mercancía ya entregada');
});

test('Búsqueda y filtros de pedidos se aplican en el servidor', async t => {
  const f = await fixture(t), item = await product(f); const first = await order(f, item), second = await order(f, item);
  await transition(f, first, 'CONFIRMADO');
  const byStatus = await f.admin.get('/api/admin/shop-orders').query({ status: 'SOLICITADO' }); assert.deepEqual(byStatus.body.orders.map(o => o.number), [second.number]);
  const byNumber = await f.admin.get('/api/admin/shop-orders').query({ search: first.number }); assert.deepEqual(byNumber.body.orders.map(o => o.number), [first.number]);
  const unknown = await f.admin.get('/api/admin/shop-orders').query({ search: 'no-existe-cliente' }); assert.equal(unknown.body.orders.length, 0);
});
