import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { migrateCommerce } from '../server/commerce-database.js';
import { publishIntakes } from './helpers/intake.js';

const customer = { firstName: 'Sara', lastName: 'Pedido', document: '5522233344', phone: '3145551122', address: 'Dirección de prueba' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGZkAAAAASUVORK5CYII=', 'base64');
const ok = (response, status = 200) => { assert.equal(response.status, status, JSON.stringify(response.body)); return response.body; };
async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-pending-commerce-'));
  const runtime = createApp({ dataDir, adminPassword: 'Catalogo-pendiente-pruebas-2026!', now: () => new Date('2026-10-14T12:00:00Z') });
  t.after(() => { runtime.close(); assert.equal(dirname(resolve(dataDir)), resolve(tmpdir())); assert.ok(dataDir.split(/[\\/]/).at(-1).startsWith('gamerland-pending-commerce-')); rmSync(dataDir, { recursive: true, force: true }); });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  ok(await admin.post('/api/auth/login').send({ password: 'Catalogo-pendiente-pruebas-2026!' }));
  const category = ok(await admin.post('/api/admin/categories').send({ name: 'Artículos de prueba', leadDays: 2, warrantyDays: 90 }), 201).category;
  const product = async (extra = {}) => ok(await admin.post('/api/admin/inventory').send({ stockManaged: true, sku: `SKU-${Math.random().toString(16).slice(2)}`, name: 'Artículo de prueba', categoryId: category.id, category: category.name, cost: 12000, markup: 50, price: 18000, stock: 3, visible: true, minStock: 0, ...extra }), 201).item;
  const book = async (extra = {}) => ok(await client.post('/api/public/shop-orders').send({ customer, fulfillment: 'PICKUP', consent: true, paymentChannel: 'KEY', ...extra }), 201).order;
  const order = async token => ok(await client.post('/api/public/shop-track').send({ token })).order;
  const adminOrder = async token => ok(await admin.get('/api/admin/shop-orders')).orders.find(item => item.trackingToken === token);
  return { ...runtime, admin, client, category, product, book, order, adminOrder };
}

test('Catálogo y comprobación de carrito sólo publican disponibilidad, conservando cantidades y costos en el panel', async t => {
  const f = await fixture(t), item = await f.product();
  const publicItem = ok(await f.client.get('/api/public/catalog')).products.find(product => product.id === item.id);
  assert.equal(publicItem.hasAvailability, true); assert.equal(publicItem.price, 18000); assert.equal(publicItem.pricePending, false);
  for (const field of ['stock', 'availableStock', 'reservedStock', 'minStock', 'cost', 'markup', 'shortage']) assert.equal(publicItem[field], undefined);
  assert.deepEqual(ok(await f.client.post('/api/public/catalog/availability').send({ items: [{ inventoryId: item.id, quantity: 3 }] })), { items: [{ inventoryId: item.id, requiresSourcing: false }] });
  assert.deepEqual(ok(await f.client.post('/api/public/catalog/availability').send({ items: [{ inventoryId: item.id, quantity: 4 }] })), { items: [{ inventoryId: item.id, requiresSourcing: true }] });
  const pedido = await f.book({ items: [{ inventoryId: item.id, quantity: 4 }] });
  assert.equal(pedido.items[0].quantity, 4); assert.equal(pedido.items[0].hasShortage, true); assert.equal(pedido.items[0].shortage, undefined);
  const saved = ok(await f.admin.get('/api/admin/inventory')).inventory.find(product => product.id === item.id);
  assert.equal(saved.stock, 3); assert.equal(saved.cost, 12000);
  assert.equal((await f.client.post('/api/public/catalog/availability').send({ items: [{ inventoryId: item.id, quantity: 0 }] })).status, 400);
});

test('Publicar borradores con fotos es atómico e idempotente y no modifica precios, stock, categorías o avisos', async t => {
  const f = await fixture(t), one = await f.product({ visible: false, price: 0, stock: 0 }), two = await f.product({ visible: false });
  ok(await f.admin.post(`/api/admin/inventory/${one.id}/photos`).attach('photos', png, 'uno.png'), 201);
  const before = f.db.prepare('SELECT * FROM inventory ORDER BY id').all();
  const category = f.db.prepare('SELECT * FROM categories WHERE id=?').get(f.category.id);
  const noticeCount = f.db.prepare('SELECT COUNT(*) AS n FROM owner_notifications').get().n;
  assert.equal((await f.client.post('/api/admin/inventory/publish').send({ skus: [one.sku] })).status, 401);
  assert.equal((await f.admin.post('/api/admin/inventory/publish').set('Origin', 'https://otro.example').send({ skus: [one.sku] })).status, 403);
  assert.equal((await f.admin.post('/api/admin/inventory/publish').send({ skus: [one.sku, two.sku] })).status, 409);
  assert.deepEqual(f.db.prepare('SELECT * FROM inventory ORDER BY id').all(), before);
  assert.deepEqual(ok(await f.admin.post('/api/admin/inventory/publish').send({ skus: [one.sku] })), { published: 1, skipped: 0 });
  assert.deepEqual(ok(await f.admin.post('/api/admin/inventory/publish').send({ skus: [one.sku] })), { published: 0, skipped: 1 });
  const after = f.db.prepare('SELECT * FROM inventory WHERE id=?').get(one.id);
  assert.deepEqual({ ...after, visible: 0, stock_managed: before.find(item => item.id === one.id).stock_managed }, before.find(item => item.id === one.id));
  assert.deepEqual(f.db.prepare('SELECT * FROM categories WHERE id=?').get(category.id), category);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM owner_notifications').get().n, noticeCount);
  const publicItem = ok(await f.client.get('/api/public/catalog')).products.find(item => item.id === one.id);
  assert.equal(publicItem.price, null); assert.equal(publicItem.pricePending, true); assert.equal(publicItem.hasAvailability, true);
  ok(await f.admin.patch(`/api/admin/inventory/${one.id}`).send({ hasAvailability: false }));
  assert.deepEqual(ok(await f.admin.post('/api/admin/inventory/publish').send({ skus: [one.sku] })), { published: 0, skipped: 1 });
  assert.equal(f.db.prepare('SELECT manual_available FROM inventory WHERE id=?').get(one.id).manual_available, 0, 'Una publicación repetida conserva la disponibilidad editada');
  ok(await f.admin.patch(`/api/admin/categories/${category.id}`).send({ active: false }));
  assert.equal((await f.admin.post('/api/admin/inventory/publish').send({ skus: [one.sku] })).status, 409);
});

test('Producto sin precio admite solicitud pero no inventa total, diagnóstico, pago ni entrega hasta cotizar', async t => {
  const f = await fixture(t), item = await f.product({ price: 0 });
  const pedido = await f.book({ items: [{ inventoryId: item.id, quantity: 2 }], paymentChannel: 'LINK', fulfillment: 'LOCAL_DELIVERY', deliveryNeighborhood: 'Centro' });
  assert.equal(pedido.quotePending, true); assert.equal(pedido.priceVisible, false); assert.equal(pedido.priceConfirmed, false); assert.equal(pedido.items[0].unitPrice, null);
  for (const field of ['total', 'baseTotal', 'paymentFee', 'balance']) assert.equal(pedido[field], null);
  assert.equal(pedido.diagnosticFee, undefined); assert.equal(pedido.paid, 0); assert.equal(pedido.deliveryFee, 10000);
  const saved = await f.adminOrder(pedido.trackingToken);
  ok(await f.admin.patch(`/api/admin/shop-orders/${saved.id}`).send({ status: 'CONFIRMADO' }));
  assert.equal((await f.admin.post(`/api/admin/shop-orders/${saved.id}/payments`).send({ amount: 20000, method: 'LINK' })).status, 409);
  assert.equal((await f.admin.patch(`/api/admin/shop-orders/${saved.id}`).send({ status: 'ENTREGADO' })).status, 409);
  assert.equal((await f.admin.patch(`/api/admin/shop-orders/${saved.id}`).send({ priceConfirmed: true })).status, 409);
  const quoted = ok(await f.admin.patch(`/api/admin/shop-orders/${saved.id}`).send({ priceConfirmed: true, items: [{ id: saved.items[0].id, unitPrice: 30000 }] })).order;
  assert.equal(quoted.quotePending, false); assert.equal(quoted.baseTotal, 70000); assert.equal(quoted.paymentFee, 3500); assert.equal(quoted.total, 73500);
  assert.equal(ok(await f.admin.get('/api/admin/inventory')).inventory.find(product => product.id === item.id).price, 0, 'Cotizar no cambia precio del catálogo');
  ok(await f.admin.post(`/api/admin/shop-orders/${saved.id}/payments`).send({ amount: 73500, method: 'LINK' }));
  assert.equal((await f.admin.patch(`/api/admin/shop-orders/${saved.id}`).send({ priceConfirmed: false })).status, 409);
  ok(await f.admin.patch(`/api/admin/shop-orders/${saved.id}`).send({ status: 'ENTREGADO' }));
  assert.equal(ok(await f.admin.get('/api/admin/inventory')).inventory.find(product => product.id === item.id).stock, 1);
  assert.equal((await f.client.get(`/api/public/shop-invoice/${pedido.trackingToken}`)).status, 200);
});

test('Publicación conserva control por unidades de productos con stock o compras anteriores y disponibilidad manual editada', async t => {
  const f = await fixture(t);
  const stocked = await f.product({ visible: false, stock: 3, stockManaged: true });
  const historical = await f.product({ visible: false, stock: 0, stockManaged: true });
  const manual = await f.product({ visible: false, stock: 0, stockManaged: false, hasAvailability: false });
  ok(await f.admin.post(`/api/admin/inventory/${historical.id}/stock`).send({ quantity: 1, unitCost: 9000 }), 201);
  ok(await f.admin.patch(`/api/admin/inventory/${historical.id}`).send({ stock: 0 }));
  for (const item of [stocked, historical, manual]) ok(await f.admin.post(`/api/admin/inventory/${item.id}/photos`).attach('photos', png, 'foto.png'), 201);
  const before = f.db.prepare('SELECT * FROM inventory ORDER BY id').all();
  assert.deepEqual(ok(await f.admin.post('/api/admin/inventory/publish').send({ skus: [stocked.sku, historical.sku, manual.sku] })), { published: 3, skipped: 0 });
  const after = f.db.prepare('SELECT * FROM inventory ORDER BY id').all();
  assert.deepEqual(after.map(row => ({ ...row, visible: 0 })), before);
  assert.deepEqual(ok(await f.admin.post('/api/admin/inventory/publish').send({ skus: [stocked.sku, historical.sku, manual.sku] })), { published: 0, skipped: 3 });
  assert.equal(f.db.prepare('SELECT manual_available FROM inventory WHERE id=?').get(manual.id).manual_available, 0);
});

test('Solicitud libre reutiliza cliente, crea inventario privado sin existencias y genera seguimiento y aviso de tienda', async t => {
  const f = await fixture(t);
  ok(await f.client.post('/api/public/customer-confirmation').send({ customer, confirmed: true }));
  const pedido = await f.book({ customer: { ...customer, firstName: 'Sara actualizada' }, requestedItems: [{ name: 'Control especial solicitado', description: 'Color violeta; referencia por confirmar', quantity: 2 }] });
  assert.equal(pedido.quotePending, true); assert.equal(pedido.items.length, 1); assert.equal(pedido.items[0].requested, true); assert.equal(pedido.items[0].description, 'Color violeta; referencia por confirmar');
  const saved = await f.adminOrder(pedido.trackingToken);
  const inventory = ok(await f.admin.get('/api/admin/inventory')).inventory.find(item => item.id === saved.items[0].inventoryId);
  assert.match(inventory.sku, /^GL-SOL-/); assert.equal(inventory.visible, false); assert.equal(inventory.stock, 0); assert.equal(inventory.cost, 0); assert.equal(inventory.price, 0);
  assert.equal(ok(await f.client.get('/api/public/catalog')).products.some(item => item.id === inventory.id), false);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM customers WHERE document=?').get(customer.document).n, 1);
  assert.equal(f.db.prepare('SELECT first_name FROM customers WHERE document=?').get(customer.document).first_name, 'Sara actualizada');
  const notices = ok(await f.admin.get('/api/admin/notifications')).notifications;
  const notice = notices.find(notice => notice.entityType === 'shop' && notice.entityId === saved.id);
  assert.equal(notice.type, 'request'); assert.match(notice.title, /por encargo/);
  const track = await f.order(pedido.trackingToken);
  assert.equal(track.number, pedido.number); assert.equal(track.items[0].name, 'Control especial solicitado');
  assert.match(track.history[0].note, /fuera del catálogo/);
  const myOrders = ok(await f.client.post('/api/public/my-orders').send({ identity: customer.document }));
  assert.ok(myOrders.orders.some(order => order.number === pedido.number));
});

test('Encargo no se entrega hasta recibir existencias reales; la cotización confirma el costo y la garantía del producto', async t => {
  const f = await fixture(t), pedido = await f.book({ requestedItems: [{ name: 'Accesorio por encargo', quantity: 1 }] });
  const saved = await f.adminOrder(pedido.trackingToken), url = `/api/admin/shop-orders/${saved.id}`;
  const quoted = ok(await f.admin.patch(url).send({ status: 'CONFIRMADO', priceConfirmed: true, items: [{ id: saved.items[0].id, unitPrice: 50000, warrantyDays: 30, leadDays: 5 }] })).order;
  assert.equal(quoted.total, 50000);
  ok(await f.admin.post(`${url}/payments`).send({ amount: 50000, method: 'Nequi' }));
  assert.equal((await f.admin.patch(url).send({ status: 'LISTO' })).status, 409);
  assert.equal((await f.admin.patch(url).send({ status: 'ENTREGADO' })).status, 409);
  ok(await f.admin.patch(`/api/admin/inventory/${saved.items[0].inventoryId}`).send({ stockManaged: true }));
  ok(await f.admin.post(`/api/admin/inventory/${saved.items[0].inventoryId}/stock`).send({ quantity: 1, unitCost: 30000 }), 201);
  ok(await f.admin.patch(url).send({ status: 'LISTO' }));
  const delivered = ok(await f.admin.patch(url).send({ status: 'ENTREGADO' })).order;
  assert.equal(delivered.cost, 30000); assert.ok(delivered.items[0].warrantyUntil);
  assert.equal(ok(await f.admin.get('/api/admin/inventory')).inventory.find(item => item.id === saved.items[0].inventoryId).stock, 0);
  ok(await f.admin.patch(url).send({ status: 'ENTREGADO' }));
  assert.equal(ok(await f.admin.get('/api/admin/inventory')).inventory.find(item => item.id === saved.items[0].inventoryId).stock, 0);
});

test('Validación y rollback de encargos conservan cliente, inventario y avisos ante solicitudes incompletas', async t => {
  const f = await fixture(t);
  const valid = { customer, requestedItems: [{ name: 'Artículo solicitado', quantity: 1 }], fulfillment: 'PICKUP', consent: true };
  const invalid = [
    { ...valid, requestedItems: [] },
    { ...valid, requestedItems: [{ name: '', quantity: 1 }] },
    { ...valid, requestedItems: [{ name: 'Artículo', quantity: 0 }] },
    { ...valid, requestedItems: Array.from({ length: 21 }, () => ({ name: 'Artículo', quantity: 1 })) },
    { ...valid, fulfillment: 'SHIPPING', shippingCostAccepted: false },
    { ...valid, items: [{ inventoryId: 999999, quantity: 1 }] },
  ];
  for (const input of invalid) assert.equal((await f.client.post('/api/public/shop-orders').send(input)).status, 400);
  assert.equal((await f.client.post('/api/public/shop-orders').set('Origin', 'https://ajeno.example').send(valid)).status, 403);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM inventory').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM shop_orders').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM owner_notifications WHERE entity_type='shop'").get().n, 0);
  const shipping = { firstName: 'Ana', lastName: 'Recibe', phone: '3142228899', document: '1002999', address: 'Dirección envío', city: 'Bogotá', department: 'Región Ejemplo' };
  const shippedRequest = await f.book({ requestedItems: valid.requestedItems, fulfillment: 'SHIPPING', shippingCostAccepted: true, shipping });
  const saved = await f.adminOrder(shippedRequest.trackingToken);
  assert.equal(saved.shipping.city, 'Bogotá'); assert.equal(saved.shipping.document, '1002999'); assert.equal(saved.customer.document, customer.document);
});

test('Migración conserva precios, pagos y condiciones de los pedidos anteriores', async t => {
  const f = await fixture(t), item = await f.product(), pedido = await f.book({ items: [{ inventoryId: item.id, quantity: 1 }] });
  const saved = await f.adminOrder(pedido.trackingToken);
  ok(await f.admin.patch(`/api/admin/shop-orders/${saved.id}`).send({ status: 'CONFIRMADO' }));
  ok(await f.admin.post(`/api/admin/shop-orders/${saved.id}/payments`).send({ amount: 18000, method: 'Efectivo' }));
  const before = await f.adminOrder(pedido.trackingToken);
  f.db.exec('DROP TRIGGER notify_shop_history; ALTER TABLE shop_orders DROP COLUMN price_confirmed; ALTER TABLE shop_order_items DROP COLUMN requested; ALTER TABLE shop_order_items DROP COLUMN description');
  migrateCommerce(f.db);
  const after = await f.adminOrder(pedido.trackingToken);
  assert.equal(after.priceVisible, before.priceVisible); assert.equal(after.quotePending, false); assert.equal(after.total, before.total); assert.equal(after.paid, before.paid); assert.equal(after.balance, before.balance);
  assert.deepEqual(after.payments, before.payments); assert.deepEqual(after.history, before.history); assert.equal(after.items[0].warrantyDays, before.items[0].warrantyDays);
});

test('Disponibilidad manual permite pedidos y ventas sin contar unidades y congela el costo real sin inventar stock', async t => {
  const f = await fixture(t), item = await f.product({ stockManaged: false, hasAvailability: true, stock: 0, cost: 10000, price: 18000 });
  assert.equal(item.stockManaged, false); assert.equal(item.hasAvailability, true); assert.equal(item.stock, 0);
  const unpricedSale = await f.admin.post('/api/admin/sales').send({ items: [{ inventoryId: item.id, quantity: 1, unitPrice: 0 }], method: 'Efectivo' });
  assert.equal(unpricedSale.status, 400); assert.match(unpricedSale.body.error, /Define el precio antes de registrar la venta/);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM sales').get().n, 0);
  assert.equal(f.db.prepare('SELECT stock FROM inventory WHERE id=?').get(item.id).stock, 0);
  const pedido = await f.book({ items: [{ inventoryId: item.id, quantity: 4 }] });
  assert.equal(pedido.items[0].hasShortage, false);
  const saved = await f.adminOrder(pedido.trackingToken), url = `/api/admin/shop-orders/${saved.id}`;
  ok(await f.admin.patch(url).send({ status: 'CONFIRMADO' }));
  ok(await f.admin.post(`${url}/payments`).send({ amount: 72000, method: 'Nequi' }));
  ok(await f.admin.patch(url).send({ status: 'LISTO' }));
  const delivered = ok(await f.admin.patch(url).send({ status: 'ENTREGADO' })).order;
  assert.equal(delivered.cost, 40000); assert.equal(delivered.items[0].unitCost, 10000);
  assert.equal(f.db.prepare('SELECT stock FROM inventory WHERE id=?').get(item.id).stock, 0);
  assert.equal(f.db.prepare('SELECT stock_deducted FROM shop_order_items WHERE order_id=?').get(saved.id).stock_deducted, 0);
  const sale = ok(await f.admin.post('/api/admin/sales').send({ items: [{ inventoryId: item.id, quantity: 2, unitPrice: 18000 }], method: 'Efectivo' }), 201).sale;
  assert.equal(sale.total, 36000); assert.equal(sale.cost, 20000); assert.equal(f.db.prepare('SELECT stock FROM inventory WHERE id=?').get(item.id).stock, 0);
  assert.deepEqual(ok(await f.admin.delete(url).send({ restoreStock: true })), { deleted: true, stockRestored: false });
  assert.equal(f.db.prepare('SELECT stock FROM inventory WHERE id=?').get(item.id).stock, 0);
  ok(await f.admin.patch(`/api/admin/inventory/${item.id}`).send({ hasAvailability: false, price: 19000, cost: 11000 }));
  const without = ok(await f.client.get('/api/public/catalog')).products.find(product => product.id === item.id);
  assert.equal(without.hasAvailability, false); assert.equal(without.stock, undefined);
  assert.equal((await f.admin.post(`/api/admin/inventory/${item.id}/stock`).send({ quantity: 1, unitCost: 5000 })).status, 409, 'Las compras por unidades requieren activar el modo gestionado');
});

test('Encargo manual recibe cotización y disponibilidad de la tienda sin compra obligatoria ni disminución de stock', async t => {
  const f = await fixture(t), pedido = await f.book({ requestedItems: [{ name: 'Producto especial', quantity: 2 }] });
  const saved = await f.adminOrder(pedido.trackingToken), url = `/api/admin/shop-orders/${saved.id}`;
  assert.equal(ok(await f.admin.get('/api/admin/inventory')).inventory.find(item => item.id === saved.items[0].inventoryId).stockManaged, false);
  ok(await f.admin.patch(url).send({ status: 'CONFIRMADO', publicNotes: 'Buscaremos el producto', items: [{ id: saved.items[0].id, unitPrice: 0 }] }));
  ok(await f.admin.patch(url).send({ priceConfirmed: true, items: [{ id: saved.items[0].id, unitPrice: 40000 }] }));
  ok(await f.admin.post(`${url}/payments`).send({ amount: 80000, method: 'Nequi' }));
  assert.equal((await f.admin.patch(url).send({ status: 'ENTREGADO' })).status, 409);
  ok(await f.admin.patch(`/api/admin/inventory/${saved.items[0].inventoryId}`).send({ hasAvailability: true, cost: 25000, price: 40000 }));
  const done = ok(await f.admin.patch(url).send({ status: 'ENTREGADO' })).order;
  assert.equal(done.cost, 50000); assert.equal(done.total, 80000);
  assert.equal(f.db.prepare('SELECT stock FROM inventory WHERE id=?').get(saved.items[0].inventoryId).stock, 0);
});

test('Repuestos manuales conservan cantidad y costo en reparación sin decrementos ni devoluciones ficticias', async t => {
  const f = await fixture(t), part = await f.product({ stockManaged: false, hasAvailability: true, stock: 0, cost: 6000, price: 10000 });
  const config = ok(await f.client.get('/api/public/config'));
  const service = config.services[0];
  const slots = ok(await f.client.get('/api/public/availability').query({ date: '2026-10-15', serviceIds: service.id })).slots;
  assert.ok(slots.length);
  let work = ok(await f.admin.post('/api/admin/orders').send({ customer, items: [{ serviceId: service.id, device: 'Control', issue: 'Cambiar repuestos', laborCost: 40000 }], appointmentStart: slots[0].start, priceConfirmed: true }), 201).order;
  const url = `/api/admin/orders/${work.id}`;
  await publishIntakes(f.admin, work.id);
  ok(await f.admin.post(`${url}/payments`).send({ amount: 20000, method: 'Efectivo' }));
  ok(await f.admin.patch(url).send({ status: 'EN PROCESO' }));
  work = ok(await f.admin.patch(url).send({ priceChangeReason: 'Se incluyen dos repuestos adicionales acordados con el cliente', items: [{ id: work.items[0].id, partLines: [{ inventoryId: part.id, quantity: 2, unitPrice: 10000, unitCost: 6000 }] }] })).order;
  work = ok(await f.admin.patch(url).send({ status: 'FINALIZADO' })).order;
  ok(await f.admin.post(`${url}/payments`).send({ amount: work.balance, method: 'Nequi' }));
  work = ok(await f.admin.patch(url).send({ status: 'ENTREGADO' })).order;
  assert.equal(work.items[0].partLines[0].quantity, 2); assert.equal(work.items[0].partLines[0].unitCost, 6000);
  assert.equal(f.db.prepare('SELECT stock FROM inventory WHERE id=?').get(part.id).stock, 0);
  assert.equal(f.db.prepare('SELECT stock_deducted FROM order_parts WHERE inventory_id=?').get(part.id).stock_deducted, 0);
  assert.deepEqual(ok(await f.admin.delete(url).send({ restoreStock: true })), { deleted: true, stockRestored: false });
  assert.equal(f.db.prepare('SELECT stock FROM inventory WHERE id=?').get(part.id).stock, 0);
});
