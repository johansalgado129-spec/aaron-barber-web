/* Retiro del antiguo service worker de Aaron Barber Job. */
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  try {
    const subscription = await self.registration.pushManager?.getSubscription();
    if (subscription) await subscription.unsubscribe();
  } catch { /* Se retira el worker incluso si la suscripción ya no existe. */ }
  try {
    const notifications = await self.registration.getNotifications();
    notifications.forEach(notification => notification.close());
  } catch { /* No hay avisos que cerrar. */ }
  await self.registration.unregister();
})()));
