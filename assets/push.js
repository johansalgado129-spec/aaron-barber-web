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

export function pushPanel() {
  const notice = ios() && !installed()
    ? '<p class="notice">En iPhone: abre la página en Safari, pulsa Compartir → Agregar a pantalla de inicio y abre Aaron Barber desde ese icono. Después, abre tu enlace privado de cita en esa aplicación para activar el aviso.</p>' : '';
  return '<section class="push-panel" aria-label="Recordatorio en el dispositivo">' +
    '<p class="eyebrow">Recordatorio gratuito</p><h3>Recibe un aviso en este dispositivo</h3>' +
    '<p class="small-note">Podemos avisarte aproximadamente 2 horas antes de tu cita. Es opcional, requiere tu autorización y puedes desactivarlo cuando quieras. Tu celular necesita conexión a internet y notificaciones habilitadas.</p>' +
    notice +
    '<div class="push-actions"><button type="button" class="btn btn-outline" data-action="enable-push">Activar notificaciones</button>' +
    '<button type="button" class="btn btn-ghost" data-action="test-push">Enviar aviso de prueba</button>' +
    '<button type="button" class="btn btn-ghost" data-action="disable-push">Desactivar en esta cita</button>' +
    '<button type="button" class="btn btn-ghost" data-action="diagnose-push">Comprobar compatibilidad</button></div>' +
    '<p id="push-diagnosis" class="push-diagnosis small-note" role="status" aria-live="polite"></p>' +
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
