/* Aaron Barber Job: service worker exclusivo de notificaciones.
   No cachea datos de citas ni conserva nombres o teléfonos. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { /* notificación genérica */ }
  const title = typeof data.title === 'string' ? data.title.slice(0,140) : 'Aaron Barber Job';
  const body = typeof data.body === 'string' ? data.body.slice(0,300) : 'Tienes un recordatorio de tu cita.';
  event.waitUntil(self.registration.showNotification(title, {
    body, icon: './push-icon.svg', badge: './push-icon.svg',
    tag: typeof data.tag === 'string' ? data.tag : 'aaron-reminder',
    data: { url: './' }, requireInteraction: false,
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = new URL('./', self.registration.scope).href;
    const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const tab = tabs.find(client => client.url.startsWith(self.registration.scope));
    if (tab) return tab.focus();
    return self.clients.openWindow(url);
  })());
});
