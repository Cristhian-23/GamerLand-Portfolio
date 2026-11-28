/* Push only: no offline caching of customer data, owner screens or API responses. */
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('push', event => {
  let message = {};
  try { message = event.data?.json() || {}; } catch {}
  const id = Number.isSafeInteger(message.id) && message.id > 0 ? message.id : null;
  event.waitUntil(self.registration.showNotification(message.title || 'Novedad en GAMERLAND PC', {
    body: message.body || 'Abre tu panel para revisar la novedad.',
    icon: '/assets/demo-logo.svg', tag: id ? `gamerland-${id}` : 'gamerland-update',
    data: { notificationId: id, url: id ? `/admin?notification=${id}` : '/admin' }
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const { url = '/admin', notificationId = null } = event.notification.data || {};
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const panel = windows.find(client => {
      const location = new URL(client.url);
      return location.origin === self.location.origin && location.pathname.startsWith('/admin');
    });
    if (panel) {
      await panel.focus();
      panel.postMessage({ type: 'GAMERLAND_NOTIFICATION', notificationId });
    } else await self.clients.openWindow(new URL(url, self.location.origin).href);
  })());
});
