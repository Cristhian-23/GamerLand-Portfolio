import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewUrl, reviewInvitation } from '../src/lib/api.js';

test('Los links de reseña identifican la orden y su tipo antes de dirigir a las estrellas', () => {
  const settings = { publicUrl: 'https://gamerland.example/' };
  for (const orderType of ['work', 'shop']) {
    const order = { orderType, trackingToken: 'privado/orden?valor=4&otro#dato', number: 'NO-PUBLICAR-NUMERO' };
    const url = new URL(reviewUrl(order, settings));
    assert.equal(url.origin, 'https://gamerland.example');
    assert.equal(url.pathname, '/');
    assert.equal(url.searchParams.get('resena'), order.trackingToken);
    assert.equal(url.searchParams.get('tipo'), orderType);
    assert.equal(url.hash, '#resena-calificacion');
    assert.equal([...url.searchParams.keys()].length, 2);
    assert.ok(!url.href.includes(order.number));
  }
});

test('La invitación enviada al cliente conserva un único link de reseña enfocado y Facebook opcional', () => {
  const order = { trackingToken: 'privado-de-prueba' };
  const settings = { publicUrl: 'https://gamerland.example', facebookReviewUrl: 'https://facebook.example/gamerland' };
  const message = reviewInvitation(order, settings);
  const expected = reviewUrl(order, settings);
  assert.equal(message.split(expected).length - 1, 1);
  assert.equal(new URL(expected).searchParams.get('tipo'), 'work');
  assert.match(message, /Todas las calificaciones son bienvenidas/);
  assert.ok(message.includes(`Facebook (opcional): ${settings.facebookReviewUrl}`));
});
