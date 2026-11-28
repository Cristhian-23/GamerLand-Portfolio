import test from 'node:test';
import assert from 'node:assert/strict';
import {deliveryMapLinks} from '../src/lib/deliveryLocation.js';

test('El domicilio ubica la dirección de la orden en Villa Ejemplo y conserva números y complementos', () => {
  const address = 'Carrera 5 # 12-34, apto 302 & torre B';
  const links = deliveryMapLinks(address);
  assert.equal(links.query, `${address}, Villa Ejemplo, Región Ejemplo, Colombia`);
  for (const [key, parameter] of [['embed', 'q'], ['search', 'query'], ['directions', 'destination']]) {
    const url = new URL(links[key]);
    assert.equal(url.origin, 'https://www.google.com');
    assert.equal(url.searchParams.get(parameter), links.query);
    assert.equal(url.hash, '');
    assert.equal(url.searchParams.has('key'), false);
  }
  assert.equal(new URL(links.embed).searchParams.get('output'), 'embed');
  assert.equal(new URL(links.search).searchParams.get('api'), '1');
  assert.equal(new URL(links.directions).searchParams.get('api'), '1');
  assert.equal(new URL(links.directions).searchParams.has('origin'), false, 'La ruta permite al usuario elegir su origen sin compartir la ubicación del taller');
});

test('La ubicación completa no duplica ciudad, departamento ni país; un envío conserva su municipio', () => {
  const links = deliveryMapLinks('Calle 1 # 2-3, VILLA EJEMPLO, Región Ejemplo, Colombia');
  assert.equal(links.query, 'Calle 1 # 2-3, VILLA EJEMPLO, Región Ejemplo, Colombia');
  const shipping = deliveryMapLinks('Calle 20 # 30-40', {city: 'Medellín', department: 'Antioquia'});
  assert.equal(shipping.query, 'Calle 20 # 30-40, Medellín, Antioquia, Colombia');
  assert.doesNotMatch(shipping.query, /Villa Ejemplo|Región Ejemplo/);
});

test('Una orden sin dirección no muestra un mapa del centro de la ciudad ni usa datos ajenos', () => {
  for (const address of ['', '   ', undefined, null]) assert.equal(deliveryMapLinks(address), null);
});

test('El barrio orienta la búsqueda y no se repite si ya está escrito en la dirección', () => {
  const links = deliveryMapLinks('Carrera 5 # 12-34', {neighborhood:'Santa Rita'});
  assert.equal(links.query, 'Carrera 5 # 12-34, Santa Rita, Villa Ejemplo, Región Ejemplo, Colombia');
  assert.equal(new URL(links.directions).searchParams.get('destination'), links.query);
  assert.equal(deliveryMapLinks('Carrera 5 # 12-34, SANTA RITA', {neighborhood:'Santa Rita'}).query,
    'Carrera 5 # 12-34, SANTA RITA, Villa Ejemplo, Región Ejemplo, Colombia');
  assert.equal(deliveryMapLinks('Carrera 5 # 12-34', {neighborhood:'  '}).query,
    deliveryMapLinks('Carrera 5 # 12-34').query);
  assert.equal(deliveryMapLinks('', {neighborhood:'Santa Rita'}), null);
});
