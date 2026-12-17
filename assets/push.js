// Aaron Barber Job — recordatorios Web Push optativos, sin inicio de sesion.
const PUBLIC_KEY = 'BBNCB6YXVKxA7oKLqZy0gH2njxRDUJCihCPMP2Hk5pkTNR2_Uuy9ekKDsEyu62no8VrTmIp3NrFz8C127dyLYnE';
const ios = () => /iPad|iPhone|iPod/i.test(navigator.userAgent);
const installed = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const available = () => ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window);
const urlKey = text => Uint8Array.from(atob(text.replace(/-/g,'+').replace(/_/g,'/') + '='.repeat((4-text.length%4)%4)), c => c.charCodeAt(0));

export function pushPanel() {
  const notice = ios() && !installed()
    ? '<p class="notice">En iPhone: abre la página en Safari, pulsa Compartir → Agregar a pantalla de inicio y abre Aaron Barber desde ese icono. Después, abre tu enlace privado de cita en esa aplicación para activar el aviso.</p>' : '';
  return '<section class="push-panel" aria-label="Recordatorio en el dispositivo">' +
    '<p class="eyebrow">Recordatorio gratuito</p><h3>Recibe un aviso en este dispositivo</h3>' +
    '<p class="small-note">Podemos avisarte aproximadamente 2 horas antes de tu cita. Es opcional, requiere tu autorización y puedes desactivarlo cuando quieras. Tu celular necesita conexión a internet y notificaciones habilitadas.</p>' +
    notice +
    '<div class="push-actions"><button type="button" class="btn btn-outline" data-action="enable-push">Activar notificaciones</button>' +
    '<button type="button" class="btn btn-ghost" data-action="test-push">Enviar aviso de prueba</button>' +
    '<button type="button" class="btn btn-ghost" data-action="disable-push">Desactivar en esta cita</button></div>' +
    '<p class="small-note">Al activar, autorizas que este dispositivo reciba un recordatorio de esta cita. Las reservas canceladas no generan avisos.</p></section>';
}

async function registration() {
  const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
  await navigator.serviceWorker.ready;
  return reg;
}
function requireBooking(booking) {
  if (!booking?.id || !booking?.token) throw new Error('Abre tu enlace privado de la cita para activar avisos.');
}
export async function enablePush(supabase, booking, notify) {
  requireBooking(booking);
  if (!available()) throw new Error('Tu navegador no admite notificaciones web.');
  if (ios() && !installed()) throw new Error('En iPhone agrega esta web a la pantalla de inicio y ábrela desde el icono.');
  // Debe solicitarse como respuesta inmediata al clic, sin esperar otras llamadas.
  const permissionPromise = Notification.permission === 'default'
    ? Notification.requestPermission() : Promise.resolve(Notification.permission);
  const permission = await permissionPromise;
  if (permission !== 'granted') throw new Error('El navegador no tiene permiso para mostrar avisos.');
  const reg = await registration();
  const sub = await reg.pushManager.getSubscription()
    || await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlKey(PUBLIC_KEY)});
  const value = sub.toJSON();
  const { error } = await supabase.rpc('register_booking_push', {
    p_booking_id:booking.id,p_management_token:booking.token,
    p_endpoint:value.endpoint,p_p256dh:value.keys?.p256dh,p_auth:value.keys?.auth
  });
  if (error) throw new Error('No se pudo activar. Ejecuta primero el SQL 07_web_push.sql en Supabase.');
  notify('Avisos activados en este dispositivo para la cita.');
}
export async function disablePush(supabase, booking, notify) {
  requireBooking(booking);
  if (!available()) throw new Error('Este navegador no permite gestionar avisos.');
  const reg = await navigator.serviceWorker.getRegistration('./');
  const sub = reg && await reg.pushManager.getSubscription();
  if (!sub) { notify('No hay avisos activados en este navegador.'); return; }
  const { error } = await supabase.rpc('remove_booking_push', {
    p_booking_id:booking.id,p_management_token:booking.token,p_endpoint:sub.endpoint
  });
  if (error) throw error;
  notify('Recordatorio desactivado para esta cita.');
}
export async function testPush(booking, supabaseUrl, notify) {
  requireBooking(booking);
  if (!available() || Notification.permission !== 'granted')
    throw new Error('Primero activa las notificaciones.');
  const reg = await navigator.serviceWorker.getRegistration('./');
  const sub = reg && await reg.pushManager.getSubscription();
  if (!sub) throw new Error('Primero activa las notificaciones.');
  const res = await fetch(supabaseUrl.replace(/\/$/,'')+'/functions/v1/booking-web-push', {
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'test',booking_id:booking.id,management_token:booking.token,endpoint:sub.endpoint})
  });
  const result = await res.json().catch(()=>({}));
  if (!res.ok) throw new Error(result.error || 'La prueba falló. Comprueba que la función está desplegada.');
  notify('Prueba enviada. Revisa las notificaciones del celular.');
}
