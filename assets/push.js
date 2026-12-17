// Aaron Barber Job — recordatorios Web Push optativos, sin inicio de sesion.
const PUBLIC_KEY = 'BBNCB6YXVKxA7oKLqZy0gH2njxRDUJCihCPMP2Hk5pkTNR2_Uuy9ekKDsEyu62no8VrTmIp3NrFz8C127dyLYnE';
const ios = () => /iPad|iPhone|iPod/i.test(navigator.userAgent);
const installed = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const available = () => (window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window);
export function diagnosePush() {
  const checks = {
    https: Boolean(window.isSecureContext),
    sw: 'serviceWorker' in navigator,
    push: 'PushManager' in window,
    notifications: 'Notification' in window,
    iosInstall: !ios() || installed(),
    permitted: !('Notification' in window) ? 'sin API' : Notification.permission
  };
  let tip;
  if (!checks.https) tip = 'Abre la dirección https://johansalgado129-spec.github.io/aaron-barber-web/ directamente. Las notificaciones requieren HTTPS.';
  else if (!checks.iosInstall) tip = 'En iPhone o iPad debes instalar esta página en la pantalla de inicio y abrirla desde el icono. Desde la pestaña de Chrome o Safari no se pueden activar los avisos.';
  else if (!checks.sw || !checks.push || !checks.notifications) tip = 'La página no dispone de todas las funciones necesarias en este entorno. Abre el enlace directamente desde Chrome actualizado (no desde la vista integrada de WhatsApp o Facebook), sin modo incógnito. Si es iPhone, utiliza la web instalada en pantalla de inicio.';
  else if (checks.permitted === 'denied') tip = 'Las notificaciones están bloqueadas para esta página. En Chrome revisa Configuración del sitio > Notificaciones y los permisos de notificación del teléfono.';
  else if (checks.permitted === 'granted') tip = 'Este navegador reúne los requisitos y ya permite las notificaciones. Prueba Activar notificaciones para registrar tu cita.';
  else tip = 'Este navegador reúne los requisitos. Pulsa Activar notificaciones y acepta el permiso cuando Chrome lo solicite.';
  return tip + ' [HTTPS: ' + (checks.https?'sí':'no') + '; Service Worker: ' + (checks.sw?'sí':'no') + '; Push API: ' + (checks.push?'sí':'no') + '; Notification API: ' + (checks.notifications?'sí':'no') + '; permiso: ' + checks.permitted + ']';
}
const urlKey = text => Uint8Array.from(atob(text.replace(/-/g,'+').replace(/_/g,'/') + '='.repeat((4-text.length%4)%4)), c => c.charCodeAt(0));

export function pushPanel(onboarding = false) {
  const notice = ios() && !installed()
    ? '<p class="notice">En iPhone: añade la página a la pantalla de inicio y ábrela desde ese icono antes de activar las notificaciones.</p>' : '';
  return '<section class="push-panel" aria-label="Notificaciones de la cita">' +
    (onboarding ? '<p class="eyebrow">Antes de ir a WhatsApp · Opcional</p>' : '<p class="eyebrow">Avisos de tu cita</p>') +
    '<h3>Activa las notificaciones en tu celular</h3>' +
    '<p class="small-note">Son notificaciones del navegador, no mensajes de WhatsApp. Al activar, recibirás una confirmación de tu reserva. El recordatorio llegará aproximadamente 2 horas antes de la cita, o unos 5 minutos después de reservar si faltan menos de 2 horas. Requieren internet y permiso del teléfono.</p>' +
    notice +
    '<div class="push-actions"><button type="button" class="btn btn-outline" data-action="enable-push">Activar notificaciones</button>' +
    (!onboarding ? '<button type="button" class="btn btn-ghost" data-action="test-push">Enviar aviso de prueba</button>' : '') +
    '<button type="button" class="btn btn-ghost" data-action="diagnose-push">Comprobar compatibilidad</button>' +
    '<button type="button" class="btn btn-ghost" data-action="disable-push">Desactivar avisos de esta cita</button></div>' +
    '<p id="push-diagnosis" class="push-diagnosis small-note" role="status" aria-live="polite"></p>' +
    '<p class="small-note">Si tu celular no permite estas notificaciones, podrás continuar a WhatsApp igualmente. Las reservas canceladas no generan recordatorios.</p></section>';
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
  if (!available()) throw new Error(diagnosePush());
  if (ios() && !installed()) throw new Error(diagnosePush());
  // Debe solicitarse como respuesta inmediata al clic, sin esperar otras llamadas.
  const permissionPromise = Notification.permission === 'default'
    ? Notification.requestPermission() : Promise.resolve(Notification.permission);
  const permission = await permissionPromise;
  if (permission !== 'granted') throw new Error(diagnosePush());
  const reg = await registration();
  const sub = await reg.pushManager.getSubscription()
    || await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlKey(PUBLIC_KEY)});
  const value = sub.toJSON();
  const { error } = await supabase.rpc('register_booking_push', {
    p_booking_id:booking.id,p_management_token:booking.token,
    p_endpoint:value.endpoint,p_p256dh:value.keys?.p256dh,p_auth:value.keys?.auth
  });
  if (error) throw new Error('No se pudo activar. Ejecuta primero el SQL 07_web_push.sql en Supabase.');
  notify('Avisos activados para esta cita.');
  return sub.endpoint;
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
// La confirmación inicial solo se emite después de registrar la suscripción.
export async function sendBookingConfirmation(booking, supabaseUrl, endpoint) {
  requireBooking(booking);
  if (!endpoint) throw new Error('Activa primero las notificaciones de esta cita.');
  const res = await fetch(supabaseUrl.replace(/\/$/, '')+'/functions/v1/booking-web-push', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
      action:'confirmation',
      booking_id:booking.id,
      management_token:booking.token,
      endpoint
    })
  });
  const result = await res.json().catch(()=>({}));
  if (!res.ok) throw new Error(result.error || 'No se pudo enviar la confirmación inicial.');
  return result.sent === true;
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
