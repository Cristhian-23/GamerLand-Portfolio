import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';

const password = 'Categorias-servicios-pruebas-2026!';
const clock = new Date('2026-10-12T12:00:00.000Z');
const values = { name: 'Revisión especializada', description: 'Trabajo de prueba', durationMinutes: 75, laborCost: 45000, warrantyDays: 17, active: true };

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-service-categories-'));
  let runtime = createApp({ dataDir, adminPassword: password, now: () => clock });
  t.after(() => {
    runtime.close();
    const target = resolve(dataDir), child = relative(resolve(tmpdir()), target);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child) && basename(target).startsWith('gamerland-service-categories-'));
    rmSync(target, { recursive: true, force: true });
  });
  const admin = request.agent(runtime.app), client = request(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password })).status, 200);
  const createCategory = async (name, active = true) => {
    const result = await admin.post('/api/admin/categories').send({ name, active });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.category;
  };
  const category = await createCategory('Dispositivos de prueba');
  const createService = async (extra = {}) => {
    const result = await admin.post('/api/admin/services').send({ ...values, categoryId: category.id, ...extra });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.service;
  };
  const getService = async serviceId => {
    const response = await admin.get('/api/admin/services');
    assert.equal(response.status, 200);
    return response.body.services.find(s => s.id === serviceId);
  };
  const book = async serviceId => {
    const result = await client.post('/api/public/bookings').send({
      customer: { firstName: 'Cliente', lastName: 'Categorías', document: '888123456', phone: '3001234567' },
      items: [{ serviceId, device: 'Consola', issue: 'No enciende' }], appointmentStart: '2026-10-13T14:00:00.000Z', consent: true,
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return (await admin.get('/api/admin/orders').query({ search: result.body.order.number })).body.orders[0];
  };
  return { ...runtime, admin, client, category, createCategory, createService, getService, book,
    restart: () => { runtime.close(); runtime = createApp({ dataDir, adminPassword: password, now: () => clock }); return runtime; },
  };
}

test('El servicio acepta una categoría por ID, usa su nombre real y mantiene la privacidad del catálogo', async t => {
  const f = await fixture(t);
  const service = await f.createService({ category: 'Nombre falso enviado por el cliente' });
  assert.equal(service.categoryId, f.category.id);
  assert.equal(service.category, f.category.name);
  assert.equal(service.categoryActive, true);
  assert.equal(service.warrantyDays, 17, 'La garantía del servicio conserva su propia configuración');
  assert.equal(f.db.prepare('SELECT category,category_id FROM services WHERE id=?').get(service.id).category_id, f.category.id);
  for (const path of ['/api/public/config', '/api/public/catalog']) {
    const response = await f.client.get(path);
    assert.equal(response.status, 200);
    const published = response.body.services.find(s => s.id === service.id);
    assert.equal(published.categoryId, f.category.id);
    assert.equal(published.category, f.category.name);
    assert.equal(published.categoryActive, true);
    assert.equal(published.laborCost, undefined, 'La relación con categorías no publica precios internos');
  }
  const onlyId = await f.createService({ name: 'Servicio con ID únicamente' });
  assert.equal(onlyId.category, f.category.name);
});

test('No asigna categorías inexistentes o inactivas y revierte la edición completa ante una selección inválida', async t => {
  const f = await fixture(t), inactive = await f.createCategory('Categoría inactiva', false);
  const before = (await f.admin.get('/api/admin/services')).body.services;
  for (const categoryId of [999999, 0, -1, '1', 1.5]) {
    const result = await f.admin.post('/api/admin/services').send({ ...values, categoryId, category: 'No crear por ID inválido' });
    assert.equal(result.status, 400, JSON.stringify(result.body));
  }
  assert.equal((await f.admin.post('/api/admin/services').send({ ...values, categoryId: inactive.id })).status, 409);
  assert.equal((await f.admin.post('/api/admin/services').send({ ...values, category: inactive.name })).status, 409, 'La API legacy tampoco asigna una categoría inactiva nueva');
  assert.equal((await f.admin.post('/api/admin/services').send(values)).status, 400, 'Debe indicar una categoría');
  assert.deepEqual((await f.admin.get('/api/admin/services')).body.services, before);
  assert.ok(!(await f.admin.get('/api/admin/categories')).body.categories.some(c => c.name === 'No crear por ID inválido'));
  const service = await f.createService();
  for (const [categoryId, status] of [[999999, 400], [inactive.id, 409]]) {
    const result = await f.admin.patch(`/api/admin/services/${service.id}`).send({ categoryId, name: 'No guardar', durationMinutes: 180, laborCost: 99999 });
    assert.equal(result.status, status);
    assert.deepEqual(await f.getService(service.id), service, 'No cambia otros datos del servicio si la categoría no es válida');
  }
});

test('Permite mantener la categoría actual inactiva, pero no reasignarla después de escoger otra', async t => {
  const f = await fixture(t), original = await f.createService();
  assert.equal((await f.admin.patch(`/api/admin/categories/${f.category.id}`).send({ active: false })).status, 200);
  const update = await f.admin.patch(`/api/admin/services/${original.id}`).send({ categoryId: f.category.id, category: 'Etiqueta antigua', description: 'Descripción corregida' });
  assert.equal(update.status, 200, JSON.stringify(update.body));
  assert.equal(update.body.service.categoryId, f.category.id);
  assert.equal(update.body.service.category, f.category.name);
  assert.equal(update.body.service.categoryActive, false);
  assert.equal(update.body.service.description, 'Descripción corregida');
  const legacy = await f.admin.patch(`/api/admin/services/${original.id}`).send({ category: f.category.name, laborCost: 50000 });
  assert.equal(legacy.status, 200, JSON.stringify(legacy.body));
  assert.equal(legacy.body.service.categoryId, f.category.id);
  const publicCatalog = (await f.client.get('/api/public/catalog')).body;
  assert.ok(publicCatalog.services.some(s => s.id === original.id), 'service.active conserva el comportamiento público anterior');
  assert.ok(!publicCatalog.categories.some(c => c.id === f.category.id), 'La categoría sigue inactiva para nuevas selecciones');
  const other = await f.createCategory('Otra categoría activa');
  const reassigned = await f.admin.patch(`/api/admin/services/${original.id}`).send({ categoryId: other.id });
  assert.equal(reassigned.status, 200);
  assert.equal(reassigned.body.service.category, other.name);
  assert.equal((await f.admin.patch(`/api/admin/services/${original.id}`).send({ categoryId: f.category.id })).status, 409);
  assert.deepEqual(await f.getService(original.id), reassigned.body.service);
});

test('Renombrar una categoría conserva el vínculo de servicios y productos sin alterar órdenes previas', async t => {
  const f = await fixture(t), service = await f.createService();
  const product = await f.admin.post('/api/admin/inventory').send({ stockManaged: true, sku: 'CAT-RENAME', name: 'Accesorio de prueba', categoryId: f.category.id, cost: 10000, markup: 30, stock: 1, visible: true });
  assert.equal(product.status, 201);
  const originalOrder = await f.book(service.id);
  const rename = await f.admin.patch(`/api/admin/categories/${f.category.id}`).send({ name: 'Dispositivos y accesorios nuevos' });
  assert.equal(rename.status, 200);
  const current = await f.getService(service.id);
  assert.equal(current.categoryId, f.category.id);
  assert.equal(current.category, rename.body.category.name);
  assert.equal(f.db.prepare('SELECT category FROM services WHERE id=?').get(service.id).category, rename.body.category.name);
  const updatedProduct = (await f.admin.get('/api/admin/inventory')).body.inventory.find(i => i.id === product.body.item.id);
  assert.equal(updatedProduct.categoryId, f.category.id);
  assert.equal(updatedProduct.category, rename.body.category.name);
  const staleLabel = await f.admin.patch(`/api/admin/services/${service.id}`).send({ categoryId: f.category.id, category: service.category, name: 'Nombre actual del servicio' });
  assert.equal(staleLabel.status, 200);
  assert.equal(staleLabel.body.service.category, rename.body.category.name, 'El nombre antiguo del formulario no deshace el renombrado');
  const actualOrder = (await f.admin.get(`/api/admin/orders/${originalOrder.id}`)).body.order;
  assert.deepEqual(actualOrder, originalOrder, 'Nombre del trabajo, costos, duración y garantía siguen congelados en la orden');
});

test('La API legacy por nombre sigue funcionando y cambiar sólo el nombre de categoría reasigna el vínculo', async t => {
  const f = await fixture(t);
  const created = await f.admin.post('/api/admin/services').send({ ...values, category: 'Categoría de versión anterior' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const service = created.body.service;
  assert.ok(service.categoryId);
  assert.equal(service.category, 'Categoría de versión anterior');
  const changed = await f.admin.patch(`/api/admin/services/${service.id}`).send({ category: 'Otra categoría legacy' });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.body.service.categoryId, service.categoryId);
  assert.equal(changed.body.service.category, 'Otra categoría legacy');
  const retained = await f.admin.patch(`/api/admin/services/${service.id}`).send({ description: 'Edición sin categoría' });
  assert.equal(retained.status, 200);
  assert.equal(retained.body.service.categoryId, changed.body.service.categoryId);
  const restored = await f.admin.patch(`/api/admin/services/${service.id}`).send({ categoryId: null, category: service.category });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.service.categoryId, service.categoryId);
});

test('La migración vincula servicios anteriores por nombre y conserva sus datos y órdenes', async t => {
  const f = await fixture(t);
  const added = f.db.prepare('INSERT INTO services(name,description,category,duration_minutes,labor_cost,warranty_days,active) VALUES(?,?,?,?,?,?,?)').run(values.name, values.description, 'Categoría heredada que aún no existe', values.durationMinutes, values.laborCost, values.warrantyDays, 1);
  const serviceId = Number(added.lastInsertRowid);
  const originalOrder = await f.book(serviceId);
  const legacyService = f.db.prepare('SELECT id,name,description,category,duration_minutes,labor_cost,warranty_days,active FROM services WHERE id=?').get(serviceId);
  f.db.exec('DROP INDEX services_category');
  f.db.exec('ALTER TABLE services DROP COLUMN category_id');
  f.db.pragma('user_version=3');
  const runtime = f.restart(), admin = request.agent(runtime.app);
  assert.equal((await admin.post('/api/auth/login').send({ password })).status, 200);
  const migrated = (await admin.get('/api/admin/services')).body.services.find(s => s.id === serviceId);
  assert.equal(migrated.category, legacyService.category);
  assert.ok(migrated.categoryId);
  assert.equal(migrated.categoryActive, true);
  assert.deepEqual(runtime.db.prepare('SELECT id,name,description,category,duration_minutes,labor_cost,warranty_days,active FROM services WHERE id=?').get(serviceId), legacyService);
  const category = (await admin.get('/api/admin/categories')).body.categories.find(c => c.id === migrated.categoryId);
  assert.equal(category.name, legacyService.category);
  assert.deepEqual((await admin.get(`/api/admin/orders/${originalOrder.id}`)).body.order, originalOrder);
  assert.equal(runtime.db.prepare('SELECT COUNT(*) AS count FROM services WHERE category_id IS NULL').get().count, 0);
  assert.ok(runtime.db.pragma('user_version', { simple: true }) >= 4);
  assert.deepEqual(runtime.db.pragma('foreign_key_check'), []);
});
