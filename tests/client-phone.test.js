import test from 'node:test';
import assert from 'node:assert/strict';
import { phoneDisplay, whatsapp } from '../src/lib/api.js';

test('El teléfono colombiano se lee sin 57 y conserva el destino internacional de WhatsApp', () => {
  for (const value of ['573141234567', '+57 314 123 4567', '3141234567']) {
    assert.equal(phoneDisplay(value), '3141234567');
    assert.equal(whatsapp(phoneDisplay(value), 'Hola'), 'https://gamerland.example/contact-demo/573141234567?text=Hola');
  }
  assert.equal(phoneDisplay('+1 212 555 1234'), '+1 212 555 1234');
  assert.equal(whatsapp(phoneDisplay('+1 212 555 1234')), 'https://gamerland.example/contact-demo/12125551234?text=');
  assert.equal(phoneDisplay('57314'), '57314');
  assert.equal(phoneDisplay(''), '');
});
