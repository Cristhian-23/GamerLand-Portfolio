import assert from 'node:assert/strict';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1kAAAAASUVORK5CYII=', 'base64');

export async function publishIntakes(admin, orderId) {
  const response = await admin.get(`/api/admin/orders/${orderId}`);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  for (const item of response.body.order.items) {
    if (item.intake?.status === 'COMPARTIDA') continue;
    const endpoint = `/api/admin/orders/${orderId}/items/${item.id}/intake`;
    const notes = await admin.patch(endpoint).send({ notes: 'Revisión inicial ficticia del equipo, usada sólo en esta prueba.' });
    assert.equal(notes.status, 200, JSON.stringify(notes.body));
    const photo = await admin.post(`${endpoint}/photos`).field('caption', 'Evidencia inicial ficticia').attach('photos', png, 'revision-prueba.png');
    assert.equal(photo.status, 201, JSON.stringify(photo.body));
    const shared = await admin.post(`${endpoint}/share`).send({});
    assert.equal(shared.status, 200, JSON.stringify(shared.body));
  }
}
