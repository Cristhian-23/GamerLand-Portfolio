import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { seoPublicUrl, renderSeoHtml } from '../server/seo.js';

const publicUrl = 'https://gamerland.example/';
const privateMarker = 'DATO-PRIVADO-NO-PUBLICAR-440123';
const minimalTemplate = '<!doctype html><html><head><title>Anterior</title><meta name="description" content="Anterior"/></head><body><div id="root"></div><script src="/assets/app.js"></script></body></html>';
const structuredData = html => {
  const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(match, 'La página pública incluye datos estructurados legibles');
  return JSON.parse(match[1]);
};

function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gamerland-seo-'));
  const runtime = createApp({ dataDir, now: () => new Date('2026-10-12T12:00:00.000Z') });
  t.after(() => {
    runtime.close();
    const cleanupPath = resolve(dataDir);
    const child = relative(resolve(tmpdir()), cleanupPath);
    if (!child || child.startsWith('..') || isAbsolute(child) || !basename(cleanupPath).startsWith('gamerland-seo-')) throw new Error('Ruta temporal de prueba no segura para limpiar');
    rmSync(cleanupPath, { recursive: true, force: true });
  });
  const settings = JSON.parse(runtime.db.prepare('SELECT value FROM settings WHERE id=1').get().value);
  runtime.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({ ...settings, ownerName: privateMarker, taxId: privateMarker, workshopAddress: privateMarker }));
  runtime.db.prepare('INSERT INTO customers(first_name,last_name,document,phone,address,created_at) VALUES(?,?,?,?,?,?)')
    .run(privateMarker, 'Prueba', '440123000', '573004401230', privateMarker, '2026-10-12T12:00:00.000Z');
  runtime.db.prepare('UPDATE services SET name=?,labor_cost=? WHERE id=(SELECT MIN(id) FROM services)').run('Servicio público de prueba', 73456789);
  runtime.db.prepare('INSERT INTO services(name,category,duration_minutes,labor_cost,warranty_days,active) VALUES(?,?,?,?,?,?)')
    .run('Servicio inactivo privado de prueba', 'Consolas', 60, 23456789, 30, 0);
  return { ...runtime, client: request(runtime.app), settings };
}

test('La portada entrega contenido local indexable, metadatos y organización sin registros privados', async t => {
  const f = fixture(t);
  const response = await f.client.get('/').set('Host', 'host-ajeno.example');
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /text\/html/);
  assert.match(response.text, /<title>GAMERLAND PC Villa Ejemplo \| Reparación de consolas<\/title>/);
  assert.match(response.text, /<meta name="description" content="[^\"]*Villa Ejemplo/);
  assert.match(response.text, /<meta name="robots" content="index, follow, max-image-preview:large"/);
  assert.ok(response.text.includes(`<link rel="canonical" href="${publicUrl}"`));
  assert.ok(response.text.includes('<h1>GAMERLAND PC en Villa Ejemplo</h1>'));
  assert.ok(response.text.includes('Servicio público de prueba'));
  assert.ok(!response.text.includes('Servicio inactivo privado de prueba'));
  assert.ok(!response.text.includes(privateMarker));
  assert.ok(!response.text.includes('73456789'));
  assert.ok(!response.text.includes('host-ajeno.example'));
  const data = structuredData(response.text);
  assert.equal(data['@context'], 'https://schema.org');
  const organization = data['@graph'].find(entry => entry['@type'] === 'Organization');
  assert.equal(organization.name, 'GAMERLAND PC');
  assert.equal(organization.url, publicUrl);
  assert.equal(organization.areaServed.name, 'Villa Ejemplo');
  assert.equal(organization.telephone, '+570000000000');
  assert.equal(organization.address, undefined, 'No se revela la dirección del domicilio del taller');
  assert.equal(data['@graph'].find(entry => entry['@type'] === 'WebSite').inLanguage, 'es-CO');
  assert.equal(response.headers['x-robots-tag'], undefined);
});

test('El mapa sólo publica la portada y robots permite leer JavaScript y las directivas privadas', async t => {
  const f = fixture(t);
  const sitemap = await f.client.get('/sitemap.xml').set('Host', 'host-ajeno.example');
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers['content-type'], /application\/xml/);
  assert.deepEqual([...sitemap.text.matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1]), [publicUrl]);
  assert.ok(!sitemap.text.includes('host-ajeno'));
  assert.ok(!sitemap.text.includes('admin'));
  assert.ok(!sitemap.text.includes('seguimiento'));
  const robots = await f.client.get('/robots.txt');
  assert.equal(robots.status, 200);
  assert.match(robots.headers['content-type'], /text\/plain/);
  assert.match(robots.text, /^User-agent: \*$/m);
  assert.match(robots.text, /^Allow: \/$/m);
  assert.ok(robots.text.includes(`Sitemap: ${publicUrl}sitemap.xml`));
  assert.ok(!/^Disallow:/m.test(robots.text), 'No se impide al buscador leer noindex ni los recursos de la aplicación');
  const page = await f.client.get('/');
  const asset = page.text.match(/<script[^>]*src="([^\"]+\.js)"/);
  assert.ok(asset, 'La aplicación compilada mantiene su JavaScript');
  assert.equal((await f.client.get(asset[1])).status, 200);
});

test('Taller, consultas privadas y API responden noindex sin canonizar ni publicar tokens', async t => {
  const f = fixture(t);
  const service = (await f.client.get('/api/public/config')).body.services[0];
  const slots = (await f.client.get('/api/public/availability').query({ date: '2026-10-13', serviceIds: service.id })).body.slots;
  assert.ok(slots.length);
  const created = await f.client.post('/api/public/bookings').send({
    customer: { firstName: 'Cliente', lastName: 'Prueba', document: '440123001', phone: '3004401231', address: privateMarker },
    items: [{ serviceId: service.id, device: 'Equipo ficticio', issue: 'Prueba' }], appointmentStart: slots[0].start,
    deliveryRequested: false, paymentChannel: 'CASH', consent: true,
  });
  assert.equal(created.status, 201);
  const token = created.body.trackingToken;
  assert.ok(token);
  for (const route of ['/admin', '/admin/garantias', '/?seguimiento=', `/?seguimiento=${token}`, `/?pedido=${token}`, `/?resena=${token}`, '/?utm_source=prueba']) {
    const response = await f.client.get(route);
    assert.equal(response.status, 200, route);
    assert.equal(response.headers['x-robots-tag'], 'noindex, nofollow', route);
    assert.match(response.text, /<meta name="robots" content="noindex, nofollow"/);
    assert.ok(!response.text.includes('application/ld+json'), route);
    assert.ok(!response.text.includes('rel="canonical"'), route);
    assert.ok(!response.text.includes(token), route);
    assert.ok(!response.text.includes(privateMarker), route);
  }
  const unauthorized = await f.client.get('/api/admin/orders');
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers['x-robots-tag'], 'noindex, nofollow');
  assert.match(unauthorized.headers['cache-control'], /no-store/);
  const api = await f.client.get('/api/public/config');
  assert.equal(api.headers['x-robots-tag'], 'noindex, nofollow');
});

test('index.html redirige a portada conservando consultas; rutas inexistentes no son páginas indexables', async t => {
  const f = fixture(t);
  const response = await f.client.get('/index.html?seguimiento=token-de-prueba&paso=2');
  assert.equal(response.status, 301);
  assert.equal(response.headers.location, '/?seguimiento=token-de-prueba&paso=2');
  const missing = await f.client.get('/pagina-que-no-existe');
  assert.equal(missing.status, 404);
  assert.equal(missing.headers['x-robots-tag'], 'noindex, nofollow');
  assert.match(missing.text, /Página no encontrada/);
  assert.ok(!missing.text.includes('application/ld+json'));
  assert.ok(!missing.text.includes('rel="canonical"'));
});

test('La URL canónica valida origen explícito y descarta credenciales, rutas, consultas y protocolos inválidos', () => {
  assert.equal(seoPublicUrl('https://tienda.example'), 'https://tienda.example/');
  assert.equal(seoPublicUrl('https://tienda.example/'), 'https://tienda.example/');
  for (const invalid of ['', 'tienda.example', 'javascript:alert(1)', 'ftp://tienda.example/', 'https://user:password@tienda.example/', 'https://tienda.example/taller', 'https://tienda.example/?seguimiento=privado', 'https://tienda.example/#privado']) {
    assert.equal(seoPublicUrl(invalid), publicUrl, invalid);
    const rendered = renderSeoHtml(minimalTemplate, { settings: { businessName: 'Prueba', publicUrl: invalid }, indexable: true });
    assert.ok(rendered.includes(`<link rel="canonical" href="${publicUrl}"`));
    assert.equal(structuredData(rendered)['@graph'][0].url, publicUrl);
  }
});

test('Las variantes codificadas de index.html redirigen GET y HEAD conservando la consulta privada', async t => {
  const f = fixture(t);
  const variants = [
    ['/index%2ehtml?seguimiento=ficticio', '/?seguimiento=ficticio'],
    ['/%69ndex.html?pedido=ficticio&paso=2', '/?pedido=ficticio&paso=2'],
  ];
  for (const method of ['get', 'head']) {
    for (const [route, destination] of variants) {
      const response = await f.client[method](route);
      assert.equal(response.status, 301, `${method} ${route}`);
      assert.equal(response.headers.location, destination, `${method} ${route}`);
      assert.equal(response.headers['x-robots-tag'], 'noindex, nofollow', `${method} ${route}`);
      assert.ok(!String(response.text || '').includes('application/ld+json'));
    }
  }
});

test('Los signos de sustitución en un nombre se conservan literalmente sin duplicar el documento', async t => {
  const f = fixture(t);
  const literalName = "Prueba $& $` $' $$";
  f.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({ ...f.settings, businessName: literalName }));
  const response = await f.client.get('/');
  assert.equal(response.status, 200);
  assert.equal(structuredData(response.text)['@graph'][0].name, literalName);
  const html = renderSeoHtml(minimalTemplate, { settings: { businessName: literalName }, indexable: true });
  assert.equal(structuredData(html)['@graph'][0].name, literalName);
  assert.ok(html.includes('<title>Prueba $&amp; $` $&#39; $$ Villa Ejemplo | Reparación de consolas</title>'));
  assert.ok(html.includes('<h1>Prueba $&amp; $` $&#39; $$ en Villa Ejemplo</h1>'));
  for (const tag of ['html', 'head', 'body', 'title']) assert.equal([...html.matchAll(new RegExp(`<${tag}\\b`, 'g'))].length, 1, `Un solo elemento ${tag}`);
  assert.equal([...html.matchAll(/<div id="root">/g)].length, 1);
  assert.equal([...html.matchAll(/<script\b/g)].length, 2);
});

test('Nombres guardados se escapan en HTML y JSON-LD sin crear scripts o elementos ejecutables', async t => {
  const f = fixture(t);
  const maliciousName = 'GAMERLAND </script><script id="inyeccion">alert(1)</script> & PC';
  const maliciousService = 'Servicio <img src=x onerror="alert(2)"> & prueba';
  f.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({ ...f.settings, businessName: maliciousName }));
  f.db.prepare('UPDATE services SET name=? WHERE id=(SELECT MIN(id) FROM services)').run(maliciousService);
  const response = await f.client.get('/');
  assert.equal(response.status, 200);
  assert.ok(!response.text.includes('<script id="inyeccion">'));
  assert.ok(!response.text.includes('<img src=x'));
  assert.ok(response.text.includes('Servicio &lt;img src=x onerror=&quot;alert(2)&quot;&gt; &amp; prueba'));
  const baseline = renderSeoHtml(minimalTemplate, { settings: { businessName: 'Prueba' }, indexable: true });
  const escaped = renderSeoHtml(minimalTemplate, { settings: { businessName: maliciousName }, services: [{ name: maliciousService }], indexable: true });
  assert.equal([...escaped.matchAll(/<script\b/g)].length, [...baseline.matchAll(/<script\b/g)].length);
  assert.ok(escaped.includes('\\u003c/script>'));
  assert.equal(structuredData(response.text)['@graph'][0].name, maliciousName);
});
