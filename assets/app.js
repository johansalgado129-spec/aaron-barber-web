import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {pushPanel,enablePush,disablePush,testPush,diagnosePush,sendBookingConfirmation} from './push.js?v=20261217-2';
import { escapeHtml as h, fmtMoney, fmtServicePrice, fmtDate, fmtHour, dateColombia, plusDays, validPhone, waLink, bookingMessage, calendarMonth } from './helpers.js';

const settings = window.BARBERPRO_CONFIG || {};
const business = settings.businessName || 'Aaron Barber Job';
const adminWhatsApp = settings.whatsappNumber || '573045588371';
const city = settings.city || 'Bogotá, Colombia';
const $ = (selector, root = document) => root.querySelector(selector);
const el = id => document.getElementById(id);
const configured = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(settings.supabaseUrl || '')
  && typeof settings.supabaseAnonKey === 'string' && settings.supabaseAnonKey.length > 20
  && !settings.supabaseAnonKey.includes('PEGAR_');
const supabase = configured ? createClient(settings.supabaseUrl.replace(/\/$/, ''), settings.supabaseAnonKey, {
  auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true }
}) : null;

const state = {
  page: 'home', tab: 'bookings', authMode: 'login', user: null, staff: null,
  barbers: [], services: [], workDays: [], blockedHours: [], bookings: [], invites: [],
  selectedBarber: '', selectedService: '', selectedDay: dateColombia(), selectedSlot: '',
  availableSlots: [], slotsLoading: false, lastBooking: null,
  editingService: '', editingBarber: '', scheduleBarber: '', scheduleDate: dateColombia(),
  busy: false, error: '', info: '', searchDay: '',
  managementAvailable: false, managementCredential: null, managedBooking: null,
  managementLoading: false, managementError: '', managementMode: 'view',
  managementDay: dateColombia(), managementSlots: [], managementSlot: '',
  managementSlotsLoading: false, managementLastAction: '', pushEnabledBooking: '',
};
let toastTimer, slotsRequest = 0, managementSlotsRequest = 0, availabilityRefreshRequest = 0, realtime;
const role = () => state.staff?.role || '';
const currentPushBooking = () => state.page === 'confirmed' && state.lastBooking?.management_token ? {id:state.lastBooking.id,token:state.lastBooking.management_token} : state.page === 'manage' && state.managedBooking?.booking_status === 'confirmed' && state.managementCredential ? {id:state.managementCredential.id,token:state.managementCredential.token} : null;
const barberById = id => state.barbers.find(b => b.id === id);
// Un administrador también puede ser barbero si tiene un perfil en el catálogo.
const hasBarberAccess = () => role() === 'barber' || !!(state.staff && barberById(state.staff.id));
const serviceById = id => state.services.find(s => s.id === id);
const asInitials = value => String(value || 'BP').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const photo = b => (typeof b?.photo_url === 'string' && b.photo_url.startsWith('https://')) ? `<img src="${h(b.photo_url)}" alt="Fotografía de ${h(b.display_name)}" loading="lazy">` : h(asInitials(b?.display_name));
const avatar = b => `<div class="avatar">${photo(b)}</div>`;
const statusClass = status => status === 'cancelled' ? ' cancelled' : status === 'completed' ? ' completed' : '';
const statusText = status => ({ confirmed: 'Confirmada', cancelled: 'Cancelada', completed: 'Atendida' }[status] || status);
const managementPath = () => `${window.location.origin}${window.location.pathname}`;
const privateManagementUrl = (booking, action = '') => `${managementPath()}#gestionar=${booking.id}.${booking.management_token}${action ? '&accion=' + action : ''}`;
const managementHash = hash => {
  const match = /^#gestionar=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{64})(?:&accion=(cancelar|reagendar))?$/i.exec(hash || '');
  return match ? { id: match[1], token: match[2], action: match[3] || '' } : null;
};
const isManagementHash = () => window.location.hash.startsWith('#gestionar');
const fullHourSlots = (slots, schedule) => {
  if (!schedule) return [];
  const toMinutes = time => {
    const [hour, minute] = String(time).split(':').map(Number);
    return hour * 60 + minute;
  };
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const open = toMinutes(schedule.opens_at), close = toMinutes(schedule.closes_at);
  return (slots || []).filter(({ start_at }) => {
    const start = toMinutes(clock.format(new Date(start_at)));
    return start >= open && start + 60 <= close && (start - open) % 60 === 0;
  });
};

function notify(message, bad = false) {
  const node = el('toast'); node.textContent = message; node.className = `toast show${bad ? ' bad' : ''}`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => node.className = 'toast', 5000);
}

function nav(page) {
  if (page === 'admin' && role() !== 'admin') page = 'login';
  if (page === 'barber' && !hasBarberAccess()) page = 'login';
  if (page === 'manage') {
    state.managementCredential = managementHash(window.location.hash);
    if (state.managementCredential) return loadManagedBooking();
    state.managedBooking = null;
    state.managementLastAction = '';
  } else if (isManagementHash()) window.history.replaceState(null, '', managementPath());
  state.page = page; render(); window.scrollTo({ top: 0, behavior: 'smooth' });
  if (page === 'booking') loadSlots();
}

const mobileIcon = name => {
  const paths = {
    home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18M8 15h3"/>',
    manage: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4.5V3h6v1.5M8 10h8M8 14h5M8 18h4"/>',
    admin: '<path d="M12 2 4 6v6c0 5.2 3.4 8.4 8 10 4.6-1.6 8-4.8 8-10V6z"/><path d="m9 12 2 2 4-4"/>',
    barber: '<circle cx="6" cy="6" r="2"/><circle cx="6" cy="18" r="2"/><path d="m8 8 11 11M8 16 19 5"/>',
    login: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  };
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.home}</svg>`;
};

function renderHeader() {
  el('year').textContent = new Date().getFullYear();
  const link = (text, page) => `<button class="nav-link${state.page === page ? ' active' : ''}" data-nav="${page}">${text}</button>`;
  const dashboard = (role() === 'admin' ? link('Administración', 'admin') : '')
    + (hasBarberAccess() ? link('Mi agenda', 'barber') : '');
  el('nav').innerHTML = link('Inicio', 'home') + link('Reservar', 'booking')
    + (state.managementAvailable ? link('Gestionar mi cita', 'manage') : '') + dashboard;
  el('header-session').innerHTML = state.staff
    ? `<div class="header-actions"><span class="small-nav-user">${h(state.staff.full_name)}</span><button class="btn btn-ghost btn-sm" data-action="logout">Salir</button></div>`
    : `<div class="header-actions"><button class="btn btn-outline btn-sm" data-nav="login">Acceso personal</button></div>`;
  el('header-session').classList.toggle('has-staff', !!state.staff);
  const mobileLink = (label, page, icon) => `<button type="button" class="mobile-nav-link${state.page === page ? ' active' : ''}" data-nav="${page}"${state.page === page ? ' aria-current="page"' : ''}>${mobileIcon(icon)}<span>${label}</span></button>`;
  el('mobile-nav').innerHTML = mobileLink('Inicio', 'home', 'home')
    + mobileLink('Reservar', 'booking', 'calendar')
    + (state.managementAvailable ? mobileLink('Mis citas', 'manage', 'manage') : '')
    + (role() === 'admin' ? mobileLink('Administrar', 'admin', 'admin') : '')
    + (hasBarberAccess() ? mobileLink('Mi agenda', 'barber', 'barber') : '')
    + (!state.staff ? mobileLink('Personal', 'login', 'login') : '');
}

function render() {
  renderHeader();
  const pages = {
    home: homePage, booking: bookingPage, confirmed: confirmedPage,
    login: authPage, admin: adminPage, barber: barberPage, manage: managePage,
  };
  el('app').innerHTML = (pages[state.page] || homePage)();
  document.title = `${state.page === 'home' ? 'Bienvenido' : state.page === 'booking' ? 'Reserva una cita' : state.page === 'manage' ? 'Gestionar mi cita' : state.page === 'admin' ? 'Administración' : state.page === 'barber' ? 'Agenda' : 'Acceso'} | ${business}`;
}

function homePage() {
  const services = state.services.filter(s => s.active).slice(0, 6);
  const barbers = state.barbers.filter(b => b.active);
  return `
  <section class="hero"><div class="container hero-content">
    <p class="eyebrow">Tradición, precisión y estilo</p>
    <h1>Tu estilo merece<br><em>su propio espacio.</em></h1>
    <p class="hero-lead">Elige a tu barbero, encuentra el servicio ideal y reserva tu turno en unos minutos. Sin crear cuentas, sin complicaciones.</p>
    <div class="hero-actions"><button class="btn" data-nav="booking">Reservar ahora</button><a class="btn btn-outline" href="${h(waLink(adminWhatsApp,'Hola, quisiera más información sobre los servicios de ' + business))}" target="_blank" rel="noopener noreferrer">Hablar por WhatsApp</a></div>
    <div class="hero-note"><div><strong>01</strong> Escoge a tu barbero</div><div><strong>02</strong> Selecciona tu hora</div><div><strong>03</strong> Confirma tu cita</div></div>
  </div></section>
  <section class="section" id="servicios"><div class="container"><div class="section-head"><div><p class="eyebrow">Lo que hacemos</p><h2>Nuestros servicios</h2><p class="section-description">Atención personalizada para que salgas exactamente como lo imaginaste.</p></div><button class="btn btn-outline" data-nav="booking">Ver horarios</button></div>
  ${services.length ? `<div class="service-grid">${services.map(s => `<article class="card service-card"><span class="micro">${h(s.category)}</span><h3>${h(s.name)}</h3><p>${h(s.description || 'Un servicio con atención a cada detalle.')}</p><div class="service-meta"><span class="service-price">${fmtServicePrice(s)}</span><span class="subtle">${s.duration_min} min</span></div></article>`).join('')}</div>` : empty('Los servicios estarán disponibles pronto', 'El propietario está preparando el catálogo de servicios.')}
  </div></section>
  <section class="section dark-section"><div class="container"><div class="section-head"><div><p class="eyebrow">Nuestro equipo</p><h2>Conoce a tus barberos</h2></div></div>
  ${barbers.length ? `<div class="barber-grid">${barbers.map(b => `<article class="card barber-card">${avatar(b)}<h3>${h(b.display_name)}</h3><p>${h(b.specialty || 'Barbería profesional')}</p><button class="btn btn-outline" data-choose-barber="${h(b.id)}">Reservar con ${h(b.display_name.split(' ')[0])}</button></article>`).join('')}</div>` : empty('Pronto conocerás a nuestro equipo', 'Los barberos aparecerán aquí en cuanto el propietario active sus perfiles.')}
  </div></section>
  <section class="section"><div class="container"><div class="section-head"><div><p class="eyebrow">Reservar es muy fácil</p><h2>Tu próxima visita, en tres pasos</h2></div></div><div class="three-steps"><div><span class="step-num">01</span><h3>Escoge tu profesional</h3><p>Consulta los barberos disponibles y selecciona el que prefieres.</p></div><div><span class="step-num">02</span><h3>Selecciona el servicio y la hora</h3><p>Verás únicamente los horarios abiertos que todavía están libres.</p></div><div><span class="step-num">03</span><h3>Confirma por WhatsApp</h3><p>La cita se guarda y puedes enviar los datos al número del establecimiento.</p></div></div></div></section>
  <section class="section dark-section"><div class="container"><div class="cta-panel"><div><p class="eyebrow">Es tu momento</p><h2>Un buen corte empieza con una buena cita.</h2><p class="muted">Agenda hoy tu próxima visita a ${h(business)}.</p></div><button class="btn" data-nav="booking">Apartar mi turno</button></div></div></section>`;
}

function empty(title, description) { return `<div class="empty"><strong>${h(title)}</strong>${h(description)}</div>`; }
function optionBarbers(selected = '') { return state.barbers.filter(b => b.active || role() === 'admin').map(b => `<option value="${h(b.id)}"${selected === b.id ? ' selected' : ''}>${h(b.display_name)}</option>`).join(''); }

function availableHoursMarkup() {
  if (state.slotsLoading) return '<p class="muted">Consultando horarios disponibles…</p>';
  if (!state.availableSlots.length) return empty('Sin horarios para esta fecha', 'El barbero no abrió turnos o las horas ya están ocupadas. Prueba otro día.');
  return `<div class="slot-grid">${state.availableSlots.map(x => `<button class="slot${state.selectedSlot === x.start_at ? ' selected' : ''}" data-choose-slot="${h(x.start_at)}" aria-pressed="${state.selectedSlot === x.start_at}">${h(fmtHour(x.start_at))}</button>`).join('')}</div>`;
}

function bookingPage() {
  const barbers = state.barbers.filter(b => b.active);
  const services = state.services.filter(s => s.active);
  const b = barberById(state.selectedBarber), s = serviceById(state.selectedService);
  const today = dateColombia(), max = plusDays(today, settings.bookingDaysAhead || 60);
  const currentStep = state.selectedSlot ? 4 : b && s ? 3 : b ? 2 : 1;
  return `<div class="page"><div class="container"><div class="page-intro"><p class="eyebrow">Reserva tu experiencia</p><h1 class="page-title">Agenda tu próxima cita</h1><p class="page-subtitle">Selecciona el profesional y el servicio. Cada turno reserva una hora completa, sin importar cuánto tarde el servicio.</p></div>
    <div class="booking-progress" aria-label="Progreso de la reserva">${['Barbero', 'Servicio', 'Horario', 'Datos'].map((label, index) => `<span class="booking-progress-step${currentStep === index + 1 ? ' current' : ''}${currentStep > index + 1 ? ' completed' : ''}"><em>${index + 1}</em><small>${label}</small></span>`).join('')}</div>
    <div class="booking-layout"><div class="booking-panel">
      <h2>01. Selecciona tu barbero</h2>
      ${barbers.length ? `<div class="selection-list">${barbers.map(x => `<button class="select-tile${state.selectedBarber === x.id ? ' selected' : ''}" data-choose-barber="${h(x.id)}" aria-pressed="${state.selectedBarber === x.id}"><strong>${h(x.display_name)}</strong><small>${h(x.specialty)}</small></button>`).join('')}</div>` : empty('No hay barberos activos', 'El propietario debe habilitar los perfiles desde administración.')}
      <div id="booking-step-service" class="booking-stage${b ? '' : ' pending-mobile-step'}"><h3>02. Escoge el servicio</h3>
      ${services.length ? `<div class="selection-list">${services.map(x => `<button class="select-tile${state.selectedService === x.id ? ' selected' : ''}" data-choose-service="${h(x.id)}" aria-pressed="${state.selectedService === x.id}"><strong>${h(x.name)}</strong><small>${fmtServicePrice(x)} · Servicio: ${x.duration_min} minutos</small></button>`).join('')}</div>` : empty('Aún no hay servicios', 'El propietario debe añadir los servicios y precios.')}</div>
      <div id="booking-step-time" class="booking-stage${b && s ? '' : ' pending-mobile-step'}"><div class="slots-title-row"><h3>03. Día y horario</h3><button type="button" class="btn btn-outline btn-sm" data-action="refresh-availability">Actualizar horarios</button></div>
        <div class="field"><label for="booking-day">Fecha de la cita</label><input id="booking-day" type="date" value="${h(state.selectedDay)}" min="${today}" max="${max}"></div>
        <div id="booking-available-hours">${!b || !s ? `<p class="muted small-note">Selecciona primero un barbero y un servicio para consultar los turnos.</p>` : availableHoursMarkup()}</div>
      </div>
      <div id="booking-step-details" class="booking-stage${state.selectedSlot ? '' : ' pending-mobile-step'}"><h3>04. Tus datos para la cita</h3><p class="muted small-note">No necesitas registrarte. Usaremos esta información únicamente para organizar y confirmar tu turno.</p>
      ${state.selectedSlot && b && s ? `<div class="booking-quick-summary"><strong>${h(b.display_name)}</strong><span>${h(s.name)} · ${h(fmtDate(state.selectedSlot))} · ${h(fmtHour(state.selectedSlot))}</span></div>` : ''}
      <form id="booking-form"><div class="form-grid"><div class="field"><label for="customer-name">Nombre completo *</label><input id="customer-name" name="customer_name" minlength="3" maxlength="90" autocomplete="name" placeholder="Tu nombre y apellido" required></div><div class="field"><label for="customer-phone">Número de celular *</label><input id="customer-phone" name="customer_phone" inputmode="tel" autocomplete="tel" placeholder="Ej. 304 555 1212" required></div><div class="field" aria-hidden="true" style="position:absolute;left:-9999px"><label for="website">No completar</label><input id="website" name="website" tabindex="-1" autocomplete="off"></div><div class="field full"><label class="check-row"><input type="checkbox" name="privacy" required> Autorizo el uso de mi nombre y teléfono para gestionar esta cita y recibir información de la barbería sobre ella.</label></div></div>
      <div class="form-actions"><button class="btn btn-block" type="submit" ${!state.selectedSlot || state.busy ? 'disabled' : ''}>${state.busy ? 'Guardando cita…' : 'Confirmar y preparar WhatsApp'}</button></div></form></div>
    </div>
    <aside class="booking-panel booking-summary${state.selectedSlot ? '' : ' pending-mobile-step'}"><p class="eyebrow">Tu reserva</p><h2>Resumen de la cita</h2><div class="summary-line"><span>Barbero</span><strong>${h(b?.display_name || 'Por elegir')}</strong></div><div class="summary-line"><span>Servicio</span><strong>${h(s?.name || 'Por elegir')}</strong></div><div class="summary-line"><span>Duración del turno</span><strong>60 minutos</strong></div><div class="summary-line"><span>Fecha</span><strong>${state.selectedSlot ? h(fmtDate(state.selectedSlot)) : '—'}</strong></div><div class="summary-line"><span>Hora</span><strong>${state.selectedSlot ? h(fmtHour(state.selectedSlot)) : '—'}</strong></div><div class="summary-line"><span>Total estimado</span><strong class="summary-total">${s ? fmtServicePrice(s) : '—'}</strong></div><p class="small-note">El pago del servicio se realiza en el establecimiento. Aquí únicamente apartas el horario.</p></aside>
    </div></div></div>`;
}

function confirmedPage() {
  const b = state.lastBooking;
  if (!b) return `<div class="page"><div class="container">${empty('No hay una confirmación abierta', 'Puedes empezar una nueva reserva desde la página de inicio.')}<p><button class="btn" data-nav="booking">Reservar</button></p></div></div>`;
  const canManage = state.managementAvailable && !!b.management_token;
  const cancelUrl = canManage ? privateManagementUrl(b, 'cancelar') : '';
  const rescheduleUrl = canManage ? privateManagementUrl(b, 'reagendar') : '';
  const message = bookingMessage(b, business) +
    (canManage
      ? '\n\nENLACES PRIVADOS PARA GESTIONAR ESTA RESERVA:' +
        '\nCancelar cita (hasta 2 horas antes):\n' + cancelUrl +
        '\n\nReagendar cita (hasta 2 horas antes):\n' + rescheduleUrl +
        '\n\nConserva este mensaje en nuestra conversación. Los enlaces son personales: no los compartas.'
      : '\n\nSi necesitas modificar la cita, contacta a la barbería.');
  return `<div class="page"><div class="container"><div class="confirmed-shell"><div class="confirmed-panel">
    <p class="eyebrow">Reserva registrada correctamente</p>
    <h2>Tu cita quedó agendada</h2>
    <p class="muted">Ya guardamos tu turno en la agenda de la barbería. Solo falta enviar un mensaje de confirmación por WhatsApp.</p>
    <p class="booking-reference">${h(b.id.slice(0, 8).toUpperCase())}</p>
    <div class="summary-line"><span>Barbero</span><strong>${h(b.barber_name)}</strong></div>
    <div class="summary-line"><span>Servicio</span><strong>${h(b.service_name)}</strong></div>
    <div class="summary-line"><span>Día</span><strong>${h(fmtDate(b.start_at))}</strong></div>
    <div class="summary-line"><span>Hora</span><strong>${h(fmtHour(b.start_at))}</strong></div>
    <div class="summary-line"><span>Valor</span><strong>${fmtServicePrice(b)}</strong></div>
    ${canManage ? pushPanel(true) : ''}
    ${state.pushEnabledBooking === b.id ? '<p class="notice success">Notificaciones activadas para esta cita. Se ha solicitado el envío de la confirmación a tu dispositivo.</p>' : ''}
    <div class="whatsapp-confirmation">
      <p class="eyebrow">Único mensaje de WhatsApp</p>
      <h3>Enviar confirmación a la barbería</h3>
      <p>Este mensaje incluye los datos de tu cita y dos enlaces: <strong>Cancelar</strong> y <strong>Reagendar</strong>. Quedarán en tu conversación con la barbería después de enviarlo; no tienes que escribirte a tu propio número.</p>
      <div class="wa-preview">${h(message)}</div>
      <a class="btn btn-block" href="${h(waLink(adminWhatsApp, message))}" target="_blank" rel="noopener noreferrer">Abrir WhatsApp de la barbería</a>
      <p class="small-note">En WhatsApp, pulsa Enviar. La web no puede comprobar si enviaste el mensaje, pero la reserva ya está guardada en nuestra base de datos.</p>
    </div>
    <p class="small-note">La confirmación push se envía al activar las notificaciones del navegador, no por WhatsApp. El recordatorio se enviará aproximadamente 2 horas antes de tu cita, o unos 5 minutos después de reservar si faltan menos de 2 horas. Requiere que los avisos estén habilitados.</p>
    <div class="form-actions"><button class="btn btn-outline" data-action="new-booking">Hacer otra reserva</button><button class="btn btn-ghost" data-nav="home">Volver al inicio</button></div>
  </div></div></div></div>`;
}
function managePage() {
  const b = state.managedBooking;
  const credentials = state.managementCredential;
  const today = dateColombia(), max = plusDays(today, settings.bookingDaysAhead || 60);
  if (!state.managementAvailable) return `<div class="page"><div class="container"><div class="confirmed-shell"><div class="confirmed-panel">${empty('Gestión de citas pendiente de activación', 'La barbería debe completar la actualización de la base de datos para habilitar esta opción.')}</div></div></div></div>`;
  const intro = `<p class="eyebrow">Tu reserva, bajo tu control</p><h1 class="page-title">Reagendar o cancelar una cita</h1><p class="page-subtitle">Desde el mensaje que enviaste al WhatsApp de la barbería, abre el enlace para cancelar o reagendar tu reserva.</p>`;
  if (!credentials) return `<div class="page"><div class="container"><div class="confirmed-shell">${intro}<div class="booking-panel" style="margin-top:24px"><h2>Abre la conversación con la barbería</h2><p class="muted">Busca en tu conversación con la barbería el mensaje de confirmación que enviaste. Allí encontrarás los enlaces «Cancelar cita» y «Reagendar cita».</p><details class="management-help"><summary>¿Tienes un enlace de gestión anterior?</summary><form id="management-form" style="margin-top:14px"><div class="field"><label for="private-booking-link">Enlace de gestión de la cita</label><input type="text" name="private_link" id="private-booking-link" placeholder="Pega aquí el enlace anterior" autocomplete="off" required></div><div class="form-actions"><button class="btn" type="submit">Abrir mi cita</button></div></form></details><p class="small-note">Si perdiste el mensaje, contacta a la barbería. El número telefónico por sí solo no autoriza una cancelación.</p></div></div></div></div>`;
  if (state.managementLoading) return `<div class="page"><div class="container">${intro}<p class="muted" style="margin-top:25px">Consultando tu reserva…</p></div></div>`;
  if (state.managementError || !b) return `<div class="page"><div class="container"><div class="confirmed-shell">${intro}<p class="notice error" style="margin-top:24px">${h(state.managementError || 'No encontramos esta cita con el enlace suministrado.')}</p><div class="form-actions"><button class="btn btn-outline" data-action="clear-private-link">Introducir otro enlace</button></div></div></div></div>`;
  const active = b.booking_status === 'confirmed';
  const noticeHours = 2 * 60 * 60 * 1000;
  const canManageInTime = active && new Date(b.booked_start).getTime() >= Date.now() + noticeHours;
  const canReschedule = canManageInTime;
  const summary = `<div class="summary-line"><span>Cliente</span><strong>${h(b.customer_name)}</strong></div><div class="summary-line"><span>Barbero</span><strong>${h(b.selected_barber)}</strong></div><div class="summary-line"><span>Servicio</span><strong>${h(b.selected_service)}</strong></div><div class="summary-line"><span>Fecha</span><strong>${h(fmtDate(b.booked_start))}</strong></div><div class="summary-line"><span>Hora</span><strong>${h(fmtHour(b.booked_start))} – ${h(fmtHour(b.booked_end))}</strong></div><div class="summary-line"><span>Estado</span><strong>${h(statusText(b.booking_status))}</strong></div>`;
  return `<div class="page"><div class="container"><div class="confirmed-shell">${intro}<div class="confirmed-panel" style="margin-top:25px"><h2>Tu cita con ${h(b.selected_barber)}</h2><p class="booking-reference">${h(b.booking_id.slice(0, 8).toUpperCase())}</p>${summary}
  ${active && credentials.action === 'cancelar' ? '<p class="notice">Para cancelar esta reserva, pulsa «Cancelar esta cita» y confirma la operación. Esta acción no se realiza automáticamente al abrir el enlace.</p>' : ''}
  ${state.managementLastAction ? `<p class="notice success" style="margin-top:22px">${state.managementLastAction === 'cancelled' ? 'Tu cita fue cancelada y el horario quedó libre.' : 'Tu cita fue reagendada correctamente.'} El cambio ya quedó registrado en la agenda de la barbería; no tienes que enviar otro WhatsApp.</p>` : ''}
  ${active ? `<div class="form-actions"><button class="btn btn-outline" data-action="start-client-reschedule" ${!canReschedule ? 'disabled' : ''}>Cambiar fecha u hora</button><button class="btn btn-danger" data-action="client-cancel-booking" ${!canManageInTime ? 'disabled' : ''}>Cancelar esta cita</button><button class="btn btn-ghost" data-action="copy-management-link">Copiar mi enlace</button></div>
  ${!canReschedule ? '<p class="small-note">Para cancelar o reagendar necesitas hacerlo al menos 2 horas antes del comienzo de la cita. Si ya pasó ese plazo, contacta a la barbería.</p>' : ''}
  ${state.managementMode === 'reschedule' && canReschedule ? `<div class="booking-stage"><h3>Elige otro horario de una hora</h3><p class="small-note">Solo podrás elegir fechas y horas disponibles que comiencen con al menos 2 horas de anticipación.</p><div class="field"><label for="management-day">Nueva fecha</label><input id="management-day" type="date" min="${h(today)}" max="${h(max)}" value="${h(state.managementDay)}"></div>
    ${state.managementSlotsLoading ? '<p class="muted">Consultando horas libres…</p>' : state.managementSlots.length ? `<div class="slot-grid">${state.managementSlots.map(s => `<button class="slot${state.managementSlot === s.start_at ? ' selected' : ''}" data-choose-management-slot="${h(s.start_at)}">${h(fmtHour(s.start_at))}</button>`).join('')}</div>` : empty('No hay turnos disponibles', 'Prueba otro día o consulta con la barbería.')}
    <div class="form-actions"><button class="btn" data-action="save-client-reschedule" ${!state.managementSlot ? 'disabled' : ''}>Confirmar nueva hora</button><button class="btn btn-ghost" data-action="cancel-client-reschedule">Volver</button></div></div>` : ''}` : `<p class="notice" style="margin-top:22px">Esta cita ya está ${b.booking_status === 'cancelled' ? 'cancelada' : 'finalizada'} y no se puede modificar.</p>`}
  ${active ? pushPanel() : ''}
  </div></div></div></div>`;
}

function authPage() {
  if (state.authMode === 'password') return `<div class="page"><div class="container"><div class="auth-shell"><div class="card"><p class="eyebrow">Restablecimiento de acceso</p><h2>Crear nueva contraseña</h2><p class="muted">La nueva contraseña debe tener por lo menos ocho caracteres.</p><form id="password-form" style="margin-top:20px"><div class="field"><label>Nueva contraseña</label><input type="password" name="password" autocomplete="new-password" minlength="8" required></div><div class="form-actions"><button class="btn btn-block" type="submit">Guardar contraseña</button></div></form></div></div></div></div>`;
  if (state.staff) return `<div class="page"><div class="container">${empty('Ya has iniciado sesión', 'Entra a tu panel para revisar la agenda.') }<p><button class="btn" data-nav="${role() === 'admin' ? 'admin' : 'barber'}">Abrir mi panel</button></p></div></div>`;
  const reset = state.authMode === 'reset', register = state.authMode === 'register';
  return `<div class="page"><div class="container"><div class="auth-shell"><div class="card"><p class="eyebrow">Área privada</p><h2>${reset ? 'Recuperar contraseña' : register ? 'Activar cuenta de barbero' : 'Acceso al personal'}</h2><p class="page-subtitle">${reset ? 'Enviaremos un enlace de recuperación al correo de tu cuenta.' : register ? 'Este formulario es exclusivo para barberos autorizados previamente por el propietario.' : 'Solo el propietario y los barberos registrados pueden entrar aquí.'}</p>
    ${state.info ? `<p class="notice success">${h(state.info)}</p>` : ''}
    <form id="auth-form" class="form-grid" style="margin-top:25px"><div class="field full"><label for="auth-email">Correo electrónico</label><input id="auth-email" name="email" type="email" autocomplete="email" placeholder="correo@ejemplo.com" required></div>
    ${!reset ? `<div class="field full"><label for="auth-password">Contraseña</label><input id="auth-password" name="password" type="password" minlength="8" autocomplete="${register ? 'new-password' : 'current-password'}" required></div>` : ''}
    <div class="field full"><button class="btn btn-block" type="submit" ${state.busy ? 'disabled' : ''}>${state.busy ? 'Procesando…' : reset ? 'Enviar recuperación' : register ? 'Activar mi acceso' : 'Ingresar al panel'}</button></div></form>
    <div class="auth-links">${state.authMode !== 'login' ? '<button class="text-btn" data-auth-mode="login">Volver al acceso</button>' : '<button class="text-btn" data-auth-mode="reset">Olvidé mi contraseña</button>'}${!register ? '<button class="text-btn" data-auth-mode="register">Soy barbero invitado</button>' : ''}</div><div class="auth-note">Los clientes no necesitan registrarse. <button class="text-btn" data-nav="booking">Reserva tu turno aquí.</button></div>
  </div></div></div></div>`;
}

// --------- Información, permisos y actualizaciones en tiempo real ---------
async function fetchPublic() {
  if (!supabase) return;
  const [barbers, services] = await Promise.all([
    supabase.from('barbers').select('*').order('display_name'),
    supabase.from('services').select('*').order('name'),
  ]);
  if (barbers.error) throw barbers.error;
  if (services.error) throw services.error;
  state.barbers = barbers.data || []; state.services = services.data || [];
}

async function fetchStaffData() {
  if (!state.staff) { state.bookings = []; state.workDays = []; state.blockedHours = []; state.invites = []; return; }
  const q = [
    supabase.from('bookings').select('*').order('start_at', { ascending: false }).limit(500),
    supabase.from('work_days').select('*').gte('work_date', plusDays(dateColombia(), -14)).order('work_date'),
    supabase.from('blocked_hours').select('*').gte('end_at', new Date().toISOString()).order('start_at'),
  ];
  if (role() === 'admin') q.push(supabase.from('barber_invites').select('*').order('created_at', { ascending: false }));
  const response = await Promise.all(q);
  for (const item of response) if (item.error) throw item.error;
  state.bookings = response[0].data || [];
  state.workDays = response[1].data || [];
  state.blockedHours = response[2].data || [];
  state.invites = response[3]?.data || [];
}

async function loadIdentity() {
  if (!supabase) return;
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error) throw error;
  state.user = session?.user || null;
  if (state.user) {
    const result = await supabase.from('staff').select('*').eq('id', state.user.id).maybeSingle();
    if (result.error) throw result.error;
    state.staff = result.data;
    if (!state.staff) {
      await supabase.auth.signOut();
      state.user = null;
      notify('La cuenta no está autorizada como personal de Aaron Barber Job.', true);
    }
  } else state.staff = null;
  if (state.page === 'admin' && role() !== 'admin') state.page = 'home';
  if (state.page === 'barber' && !hasBarberAccess()) state.page = 'home';
  if (state.staff && state.page === 'login' && state.authMode !== 'password') state.page = role() === 'admin' ? 'admin' : 'barber';
  startRealtime();
}

let refreshInFlight = false;
async function reload(preserveBookingForm = false) {
  if (!supabase || refreshInFlight) return;
  refreshInFlight = true;
  try {
    await fetchPublic(); await fetchStaffData();
    if (!preserveBookingForm || state.page !== 'booking') render();
  }
  catch (error) { console.error(error); notify(error.message || 'No se pudieron actualizar los datos.', true); }
  finally { refreshInFlight = false; }
}

function startRealtime() {
  if (!supabase) return;
  if (realtime) supabase.removeChannel(realtime);
  realtime = supabase.channel('barberpro-live-' + (state.user?.id || 'public'))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'bookings' }, () => { reload(true); refreshAvailability(); })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'work_days' }, () => { reload(true); refreshAvailability(); })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'blocked_hours' }, () => { reload(true); refreshAvailability(); })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'barbers' }, () => reload())
    .subscribe();
}

// Volver a consultar Supabase sin desmontar el formulario que el cliente esta llenando.
// Las citas canceladas ya no ocupan el horario: available_slots solo excluye
// las que siguen en estado 'confirmed'.
async function refreshAvailability() {
  if (state.page !== 'booking' || !state.selectedBarber || !state.selectedService
      || !supabase || state.slotsLoading) return;
  const request = ++availabilityRefreshRequest;
  const selectionRequest = slotsRequest;
  const barberId = state.selectedBarber, serviceId = state.selectedService, day = state.selectedDay;
  try {
    const [slots, schedule] = await Promise.all([
      supabase.rpc('available_slots', { p_barber_id: barberId, p_service_id: serviceId, p_day: day }),
      supabase.from('work_days').select('opens_at,closes_at')
        .eq('barber_id', barberId).eq('work_date', day).eq('is_day_off', false).maybeSingle(),
    ]);
    if (slots.error) throw slots.error;
    if (schedule.error) throw schedule.error;
    if (request !== availabilityRefreshRequest || selectionRequest !== slotsRequest
        || state.page !== 'booking' || state.selectedBarber !== barberId
        || state.selectedService !== serviceId || state.selectedDay !== day) return;
    const freshSlots = fullHourSlots(slots.data, schedule.data);
    state.availableSlots = freshSlots;
    if (state.selectedSlot && !freshSlots.some(x => x.start_at === state.selectedSlot)) {
      state.selectedSlot = '';
      render();
      notify('La hora seleccionada ya no está libre. Elige otro turno.', true);
      return;
    }
    const list = el('booking-available-hours');
    if (list) list.innerHTML = availableHoursMarkup();
  } catch (error) {
    console.error('No se pudo actualizar la disponibilidad:', error);
  }
}

// Realtime puede no entregar todos los cambios a visitantes sin sesion.
// Al volver a la pagina y cada minuto se consulta el estado real de los turnos.
window.addEventListener('focus', () => refreshAvailability());
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAvailability(); });
window.setInterval(() => { if (!document.hidden) refreshAvailability(); }, 60000);

async function loadSlots() {
  const key = ++slotsRequest;
  state.availableSlots = [];
  state.selectedSlot = '';
  if (!state.selectedBarber || !state.selectedService || !supabase) { render(); return; }
  state.slotsLoading = true; render();
  try {
    const [slots, schedule] = await Promise.all([
      supabase.rpc('available_slots', {
        p_barber_id: state.selectedBarber, p_service_id: state.selectedService, p_day: state.selectedDay,
      }),
      supabase.from('work_days').select('opens_at,closes_at')
        .eq('barber_id', state.selectedBarber).eq('work_date', state.selectedDay)
        .eq('is_day_off', false).maybeSingle(),
    ]);
    if (slots.error) throw slots.error;
    if (schedule.error) throw schedule.error;
    if (key !== slotsRequest) return;
    state.availableSlots = fullHourSlots(slots.data, schedule.data);
  } catch (error) { if (key === slotsRequest) notify(error.message || 'No se pudo consultar la agenda.', true); }
  finally { if (key === slotsRequest) { state.slotsLoading = false; render(); } }
}

async function checkCustomerManagement() {
  const { data, error } = await supabase.rpc('customer_management_ready');
  // Si el propietario aun no ha ejecutado la migracion, las reservas actuales
  // siguen funcionando y la opcion de autogestion permanece oculta.
  state.managementAvailable = !error && data === true;
}

async function loadManagedBooking() {
  const credentials = state.managementCredential;
  state.page = 'manage';
  state.managedBooking = null;
  state.managementError = '';
  state.managementMode = 'view';
  if (!credentials || !state.managementAvailable) { render(); return; }
  state.managementLoading = true; render();
  try {
    const { data, error } = await supabase.rpc('customer_booking_info', {
      p_booking_id: credentials.id, p_management_token: credentials.token,
    });
    if (error) throw error;
    if (!data?.length) throw new Error('Enlace privado no válido. Comprueba que hayas copiado el enlace completo.');
    state.managedBooking = data[0];
    state.managementDay = dateColombia(new Date(data[0].booked_start));
    state.managementSlot = '';
  } catch (error) { state.managementError = error.message || 'No pudimos consultar tu cita.'; }
  finally { state.managementLoading = false; render(); }
  if (state.managedBooking && credentials.action === 'reagendar' &&
      state.managedBooking.booking_status === 'confirmed' &&
      new Date(state.managedBooking.booked_start).getTime() >= Date.now() + 2 * 60 * 60 * 1000) {
    state.managementMode = 'reschedule';
    await loadManagedSlots();
  }
}

async function loadManagedSlots() {
  const b = state.managedBooking, key = ++managementSlotsRequest;
  state.managementSlots = []; state.managementSlot = '';
  if (!b || !state.managementCredential || b.booking_status !== 'confirmed') { render(); return; }
  state.managementSlotsLoading = true; render();
  try {
    const [slots, schedule] = await Promise.all([
      supabase.rpc('available_slots', {
        p_barber_id: b.barber_id, p_service_id: b.service_id, p_day: state.managementDay,
      }),
      supabase.from('work_days').select('opens_at,closes_at')
        .eq('barber_id', b.barber_id).eq('work_date', state.managementDay)
        .eq('is_day_off', false).maybeSingle(),
    ]);
    if (slots.error) throw slots.error;
    if (schedule.error) throw schedule.error;
    if (key !== managementSlotsRequest) return;
    state.managementSlots = fullHourSlots(slots.data, schedule.data)
      .filter(s => new Date(s.start_at).getTime() >= Date.now() + 2 * 60 * 60 * 1000);
  } catch (error) { if (key === managementSlotsRequest) notify(error.message || 'No pudimos consultar nuevas horas.', true); }
  finally { if (key === managementSlotsRequest) { state.managementSlotsLoading = false; render(); } }
}

function statsCards(bookings) {
  const today = dateColombia();
  const current = bookings.filter(b => b.status === 'confirmed');
  const todayBookings = current.filter(b => dateColombia(new Date(b.start_at)) === today);
  const futureBookings = current.filter(b => new Date(b.start_at) >= new Date());
  const total = futureBookings.reduce((sum,b) => sum + Number(b.price_cop), 0);
  return `<div class="stat-grid"><div class="stat"><span>Turnos hoy</span><strong>${todayBookings.length}</strong></div><div class="stat"><span>Próximas citas</span><strong>${futureBookings.length}</strong></div><div class="stat"><span>Citas atendidas</span><strong>${bookings.filter(b => b.status === 'completed').length}</strong></div><div class="stat"><span>Valor por cobrar</span><strong style="font-size:20px">${fmtMoney(total)}</strong></div></div>`;
}

function bookingsTable(bookings, canManage) {
  const filtered = bookings.filter(b => !state.searchDay || dateColombia(new Date(b.start_at)) === state.searchDay);
  const ordered = [...filtered].sort((a,b) => new Date(b.start_at) - new Date(a.start_at));
  return `<div class="filter-bar"><label for="filter-bookings">Filtrar por fecha</label><input id="filter-bookings" type="date" value="${h(state.searchDay)}"><button class="btn btn-ghost btn-sm" data-action="all-bookings">Todas las fechas</button><span class="subtle">${ordered.length} citas</span></div>
  ${ordered.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Día y hora</th><th>Cliente / teléfono</th><th>Barbero</th><th>Servicio</th><th>Estado</th>${canManage ? '<th>Administrar</th>' : ''}</tr></thead><tbody>${ordered.map(b => `<tr><td>${h(fmtDate(b.start_at))}<br><strong>${h(fmtHour(b.start_at))}</strong></td><td><strong>${h(b.customer_name)}</strong><br><a href="tel:${h(b.customer_phone.replace(/[^\d+]/g,''))}" class="gold">${h(b.customer_phone)}</a></td><td>${h(b.barber_name)}</td><td>${h(b.service_name)}<br><span class="subtle">${fmtServicePrice(b)}</span></td><td><span class="status${statusClass(b.status)}">${statusText(b.status)}</span></td>${canManage ? `<td><div class="table-actions">${b.status === 'confirmed' ? `<button class="btn btn-sm btn-ghost" data-reschedule-booking="${h(b.id)}">Cambiar hora</button>${new Date(b.end_at)<=new Date() ? `<button class="btn btn-sm btn-ghost" data-complete-booking="${h(b.id)}">Atendida</button>` : ''}<button class="btn btn-sm btn-danger" data-cancel-booking="${h(b.id)}">Cancelar</button>` : '—'}</div></td>` : ''}</tr>`).join('')}</tbody></table></div>` : empty('Sin citas para este filtro', 'Cuando un cliente reserve, la cita aparecerá aquí automáticamente.')}`;
}

function adminPage() {
  if (role() !== 'admin') return authPage();
  const future = state.bookings.filter(b => b.status === 'confirmed' && new Date(b.start_at)>new Date());
  return `<div class="page"><div class="container"><div class="dashboard-head"><div><p class="eyebrow">Panel administrativo</p><h1 class="page-title">Administración general</h1><p>Hola, ${h(state.staff.full_name)}. Desde aquí controlas el equipo, las tarifas y las reservas.</p></div><button class="btn btn-outline" data-nav="booking">Ver página de reservas</button></div>
  ${statsCards(state.bookings)}<div class="tabs"><button class="tab${state.tab === 'bookings' ? ' selected' : ''}" data-tab="bookings">Todas las citas</button><button class="tab${state.tab === 'services' ? ' selected' : ''}" data-tab="services">Servicios y precios</button><button class="tab${state.tab === 'barbers' ? ' selected' : ''}" data-tab="barbers">Barberos</button><button class="tab${state.tab === 'schedule' ? ' selected' : ''}" data-tab="schedule">Horarios</button></div>
  ${state.tab === 'services' ? servicesAdmin() : state.tab === 'barbers' ? barbersAdmin() : state.tab === 'schedule' ? schedulesPage(true) : `<div class="section-head"><div><h2>Reservas registradas</h2><p class="subtle">${future.length} próximas citas pendientes. Solo el propietario puede cancelar citas.</p></div></div>${bookingsTable(state.bookings, true)}`}
  </div></div>`;
}

function servicesAdmin() {
  const edit = state.services.find(s => s.id === state.editingService);
  return `<div class="grid-2"><section class="card"><h2>${edit ? 'Editar servicio' : 'Añadir servicio'}</h2><p class="small-note">El catálogo y los precios solo pueden modificarse desde esta cuenta.</p><form id="service-form"><div class="form-grid"><div class="field"><label>Nombre del servicio</label><input name="name" value="${h(edit?.name || '')}" maxlength="90" required placeholder="Ej. Corte clásico"></div><div class="field"><label>Categoría</label><input name="category" value="${h(edit?.category || '')}" placeholder="Ej. Cortes" required></div><div class="field"><label>Precio (COP)</label><input name="price_cop" type="number" min="0" step="100" value="${h(edit?.price_cop ?? '')}" required></div><div class="field"><label>Duración (minutos)</label><select name="duration_min" required>${[5,10,15,20,25,30,45,60,75,90,105,120,150,180,240].map(n => `<option value="${n}"${(edit?.duration_min || 45) === n ? ' selected' : ''}>${n} min</option>`).join('')}</select></div><div class="field full"><label>Descripción</label><textarea name="description" rows="3" maxlength="500" placeholder="Descripción del servicio">${h(edit?.description || '')}</textarea></div></div><div class="form-actions"><button type="submit" class="btn">${edit ? 'Guardar cambios' : 'Crear servicio'}</button>${edit ? '<button type="button" class="btn btn-ghost" data-action="cancel-service-edit">Descartar</button>' : ''}</div></form></section>
  <section><h2>Catálogo actual</h2>${state.services.length ? `<div class="table-wrap"><table class="table" style="min-width:490px"><thead><tr><th>Servicio</th><th>Precio</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>${state.services.map(s => `<tr><td><strong>${h(s.name)}</strong><br><span class="subtle">${s.duration_min} min</span></td><td>${fmtServicePrice(s)}</td><td><span class="status${s.active ? '' : ' cancelled'}">${s.active ? 'Activo' : 'Oculto'}</span></td><td><div class="table-actions"><button class="btn btn-sm btn-ghost" data-edit-service="${h(s.id)}">Editar</button><button class="btn btn-sm btn-outline" data-toggle-service="${h(s.id)}">${s.active ? 'Ocultar' : 'Activar'}</button></div></td></tr>`).join('')}</tbody></table></div>` : empty('Catálogo vacío', 'Crea el primer servicio para empezar a recibir reservas.')}</section></div>`;
}

function barbersAdmin() {
  const edit = state.barbers.find(b => b.id === state.editingBarber);
  return `<div class="grid-2"><section><div class="card"><h2>Autorizar nuevo barbero</h2><p class="small-note">Invita el correo del profesional. Luego él podrá activar su acceso con ese mismo correo y una contraseña privada.</p><form id="invite-form"><div class="form-grid"><div class="field full"><label>Nombre del barbero</label><input name="full_name" maxlength="90" placeholder="Nombre completo" required></div><div class="field full"><label>Correo de acceso</label><input name="email" type="email" placeholder="barbero@correo.com" required></div><div class="field full"><label>Especialidad</label><input name="specialty" maxlength="100" placeholder="Ej. Corte clásico y degradados" required></div></div><div class="form-actions"><button class="btn" type="submit">Autorizar barbero</button></div></form></div>
  <div class="card" style="margin-top:17px"><h2>Invitaciones</h2>${state.invites.length ? `<div class="table-wrap"><table class="table" style="min-width:390px"><thead><tr><th>Correo</th><th>Estado</th><th></th></tr></thead><tbody>${state.invites.map(i => `<tr><td>${h(i.email)}</td><td>${i.accepted_at ? 'Activada' : 'Pendiente'}</td><td>${!i.accepted_at ? `<button class="btn btn-sm btn-danger" data-revoke-invite="${h(i.email)}">Revocar</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted small-note">Aún no hay invitaciones registradas.</p>'}</div></section>
  <section><h2>Equipo de trabajo</h2>${state.barbers.length ? `<div class="card">${state.barbers.map(b => `<div class="profile-row" style="padding:17px 0;border-bottom:1px solid var(--line)"><div class="avatar" style="width:62px;height:62px;font-size:20px">${photo(b)}</div><div style="flex:1"><strong>${h(b.display_name)}</strong><br><span class="subtle">${h(b.specialty)}</span><br><span class="status${b.active ? '' : ' cancelled'}">${b.active ? 'Activo' : 'Inactivo'}</span></div><div class="table-actions"><button class="btn btn-sm btn-ghost" data-edit-barber="${h(b.id)}">Editar</button><button class="btn btn-sm ${b.active ? 'btn-danger' : 'btn-outline'}" data-toggle-barber="${h(b.id)}">${b.active ? 'Desactivar' : 'Activar'}</button></div></div>`).join('')}</div>` : empty('Todavía no hay barberos', 'El primer barbero aparecerá cuando acepte una invitación y active su cuenta.')}
  ${edit ? `<div class="card" style="margin-top:18px"><h3>Editar perfil de ${h(edit.display_name)}</h3><form id="barber-edit-form"><div class="form-grid"><div class="field full"><label>Nombre</label><input name="display_name" value="${h(edit.display_name)}" required></div><div class="field full"><label>Especialidad</label><input name="specialty" value="${h(edit.specialty)}" required></div></div><div class="form-actions"><button class="btn" type="submit">Guardar perfil</button><button class="btn btn-ghost" type="button" data-action="cancel-barber-edit">Cancelar</button></div></form></div>` : ''}</section></div>`;
}

function schedulesPage(isAdmin) {
  const id = isAdmin ? (state.scheduleBarber || state.barbers[0]?.id || '') : state.staff.id;
  const selected = state.workDays.find(d => d.barber_id === id && d.work_date === state.scheduleDate);
  const future = state.workDays.filter(d => d.barber_id === id && d.work_date >= dateColombia()).sort((a,b) => a.work_date.localeCompare(b.work_date)).slice(0, 30);
  const blocked = state.blockedHours.filter(d => d.barber_id === id);
  return `<div class="grid-2"><section class="card"><h2>Turnos disponibles</h2><p class="small-note">Abre horas de atención o marca un día de descanso. Si un día no tiene horario abierto, los clientes no podrán reservarlo.</p>
  ${isAdmin ? `<div class="field" style="margin:16px 0"><label>Barbero</label><select id="schedule-barber"><option value="">Selecciona un barbero</option>${optionBarbers(id)}</select></div>` : ''}
  ${id ? `<form id="schedule-form"><div class="form-grid"><div class="field full"><label>Fecha</label><input type="date" id="schedule-date" name="work_date" value="${h(state.scheduleDate)}" min="${dateColombia()}" max="${plusDays(dateColombia(), 60)}" required></div><div class="field"><label>Hora de apertura</label><input type="time" name="opens_at" step="900" value="${h((selected?.opens_at || '10:00').slice(0,5))}" required></div><div class="field"><label>Hora de cierre</label><input type="time" name="closes_at" step="900" value="${h((selected?.closes_at || '20:00').slice(0,5))}" required></div><div class="field full"><label class="check-row"><input type="checkbox" name="is_day_off" ${selected?.is_day_off ? 'checked' : ''}> Marcar este día como descanso / cerrado</label></div></div><div class="form-actions"><button class="btn" type="submit">Guardar horario</button>${selected && !selected.is_day_off ? '<button class="btn btn-danger" type="button" data-action="remove-schedule">Cerrar turnos</button>' : ''}</div></form>` : empty('Sin barbero seleccionado', 'Primero registra al menos un barbero.')}
  </section><section><h2>Jornadas próximas</h2>${future.length ? `<div class="table-wrap"><table class="table" style="min-width:430px"><thead><tr><th>Fecha</th><th>Horario</th><th>Estado</th></tr></thead><tbody>${future.map(d => `<tr><td>${h(d.work_date)}</td><td>${d.is_day_off ? '—' : `${h(d.opens_at.slice(0,5))} - ${h(d.closes_at.slice(0,5))}`}</td><td><span class="status${d.is_day_off ? ' cancelled' : ''}">${d.is_day_off ? 'Descanso' : 'Abierto'}</span></td></tr>`).join('')}</tbody></table></div>` : empty('No has abierto jornadas', 'Selecciona un día y define el horario de atención.')}
  <div class="card" style="margin-top:20px"><h3>Bloqueos y descansos parciales</h3><p class="small-note">Puedes apartar horas de almuerzo o cerrar intervalos específicos. No podrás bloquear horas con citas confirmadas.</p>${id ? `<form id="block-form"><div class="form-grid"><div class="field full"><label>Día</label><input name="block_date" type="date" value="${h(state.scheduleDate)}" min="${dateColombia()}" max="${plusDays(dateColombia(),60)}" required></div><div class="field"><label>Desde</label><input name="block_start" type="time" value="12:00" required></div><div class="field"><label>Hasta</label><input name="block_end" type="time" value="13:00" required></div><div class="field full"><label>Motivo</label><input name="block_reason" value="Descanso" maxlength="120" required></div></div><div class="form-actions"><button class="btn btn-outline" type="submit">Bloquear intervalo</button></div></form>` : ''}
  ${blocked.length ? `<div class="table-wrap" style="margin-top:16px"><table class="table" style="min-width:390px"><thead><tr><th>Inicio</th><th>Fin</th><th></th></tr></thead><tbody>${blocked.map(x => `<tr><td>${h(fmtDate(x.start_at))}<br>${h(fmtHour(x.start_at))}</td><td>${h(fmtHour(x.end_at))}</td><td><button class="btn btn-sm btn-danger" data-remove-block="${h(x.id)}">Quitar</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="small-note">Sin bloqueos próximos.</p>'}</div></section></div>`;
}

function barberPage() {
  if (!hasBarberAccess()) return authPage();
  const current = state.barbers.find(b => b.id === state.staff.id);
  const mine = state.bookings.filter(b => b.barber_id === state.staff.id);
  return `<div class="page"><div class="container"><div class="dashboard-head"><div><p class="eyebrow">Panel del barbero</p><h1 class="page-title">Hola, ${h(state.staff.full_name)}</h1><p>Consulta las citas que te han reservado y organiza tus horarios.</p></div><span class="pill">Agenda en tiempo real</span></div>
  ${current ? `<section class="profile-photo-shortcut">${avatar(current)}<div class="profile-photo-shortcut-text"><p class="eyebrow">Tu perfil público</p><h2>Tu fotografía de barbero</h2><p>${current.photo_url ? 'Tu foto ya aparece en la página de reservas. Puedes cambiarla cuando quieras.' : 'Agrega una foto para que tus clientes te reconozcan al momento de reservar.'}</p></div><button class="btn btn-outline" data-tab="profile">${current.photo_url ? 'Cambiar mi foto' : 'Subir foto de perfil'}</button></section>` : ''}
  ${statsCards(mine)}<div class="tabs"><button class="tab${state.tab === 'bookings' ? ' selected' : ''}" data-tab="bookings">Mis reservas</button><button class="tab${state.tab === 'schedule' ? ' selected' : ''}" data-tab="schedule">Mis horarios</button><button class="tab${state.tab === 'profile' ? ' selected' : ''}" data-tab="profile">Mi perfil</button></div>
  ${state.tab === 'schedule' ? schedulesPage(false) : state.tab === 'profile' ? barberProfile(current) : `<div class="section-head"><div><h2>Mi agenda de citas</h2><p class="subtle">Verás el nombre y celular de cada cliente que agende contigo.</p></div></div>${bookingsTable(mine, false)}`}
  </div></div>`;
}

function barberProfile(b) {
  if (!b) return empty('Perfil no disponible', 'Contacta con el propietario.');
  return `<div class="card settings-card"><h2>Mi fotografía y presentación</h2><p class="muted">Esta fotografía será visible para los clientes cuando elijan con quién reservar.</p><div class="profile-row profile-photo-editor"><div id="profile-photo-preview">${avatar(b)}</div><div><h3>${h(b.display_name)}</h3><p class="muted">${h(b.specialty)}</p><span class="status${b.active ? '' : ' cancelled'}">${b.active ? 'Perfil activo' : 'Perfil inactivo'}</span><p class="small-note" id="profile-photo-caption">${b.photo_url ? 'Esta es tu foto actual.' : 'Todavía no has agregado una foto.'}</p></div></div><form id="profile-form"><div class="form-grid"><div class="field full photo-upload-field"><label for="profile-photo">${b.photo_url ? 'Cambiar foto de perfil' : 'Subir foto de perfil'}</label><input id="profile-photo" type="file" name="photo" accept="image/jpeg,image/png,image/webp" aria-describedby="profile-photo-help"><p class="small-note" id="profile-photo-help">Elige un archivo JPG, PNG o WebP de hasta 2 MB. Verás una vista previa antes de guardarlo.</p></div><div class="field full"><label for="profile-bio">Acerca de mí</label><textarea id="profile-bio" name="bio" rows="4" maxlength="500" placeholder="Cuéntales a tus clientes tu experiencia">${h(b.bio || '')}</textarea></div></div><div class="form-actions"><button class="btn" type="submit">Guardar foto y perfil</button></div></form><p class="small-note">Solo tú puedes editar tu foto y presentación. La administración controla el nombre, la especialidad y el estado del perfil.</p></div>`;
}

// --------- Acciones ---------
function advanceBookingTo(id) {
  if (!window.matchMedia('(max-width:700px)').matches) return;
  window.requestAnimationFrame(() => {
    const step = el(id);
    if (step && !step.classList.contains('pending-mobile-step')) {
      step.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
}

document.addEventListener('click', async event => {
  const target = event.target.closest('[data-nav],[data-choose-barber],[data-choose-service],[data-choose-slot],[data-choose-management-slot],[data-tab],[data-auth-mode],[data-action],[data-edit-service],[data-toggle-service],[data-edit-barber],[data-toggle-barber],[data-revoke-invite],[data-cancel-booking],[data-reschedule-booking],[data-complete-booking],[data-remove-block]');
  if (!target) return;
  if (target.dataset.nav) { nav(target.dataset.nav); return; }
  if (target.dataset.chooseBarber) {
    const wasBooking = state.page === 'booking';
    state.selectedBarber = target.dataset.chooseBarber;
    state.page = 'booking'; loadSlots();
    if (wasBooking) advanceBookingTo('booking-step-service');
    else window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  if (target.dataset.chooseService) { state.selectedService = target.dataset.chooseService; loadSlots(); advanceBookingTo('booking-step-time'); return; }
  if (target.dataset.chooseSlot) { state.selectedSlot = target.dataset.chooseSlot; render(); advanceBookingTo('booking-step-details'); return; }
  if (target.dataset.chooseManagementSlot) { state.managementSlot = target.dataset.chooseManagementSlot; render(); return; }
  if (target.dataset.tab) { state.tab = target.dataset.tab; state.searchDay = ''; render(); return; }
  if (target.dataset.authMode) { state.authMode = target.dataset.authMode; state.info = ''; render(); return; }
  if (target.dataset.editService) { state.editingService = target.dataset.editService; render(); return; }
  if (target.dataset.editBarber) { state.editingBarber = target.dataset.editBarber; render(); return; }
  if (target.dataset.toggleService) return action(() => toggleService(target.dataset.toggleService));
  if (target.dataset.toggleBarber) return action(() => toggleBarber(target.dataset.toggleBarber));
  if (target.dataset.revokeInvite) return action(() => revokeInvite(target.dataset.revokeInvite));
  if (target.dataset.cancelBooking) return action(() => cancelBooking(target.dataset.cancelBooking));
  if (target.dataset.rescheduleBooking) return action(() => rescheduleBooking(target.dataset.rescheduleBooking));
  if (target.dataset.completeBooking) return action(() => completeBooking(target.dataset.completeBooking));
  if (target.dataset.removeBlock) return action(() => removeBlock(target.dataset.removeBlock));
  if (target.dataset.action) {
    const actionName = target.dataset.action;
    if (actionName === 'refresh-availability') { refreshAvailability(); return; }
    if (actionName === 'diagnose-push') { const node = el('push-diagnosis'); if (node) node.textContent = diagnosePush(); return; }
    if (actionName === 'enable-push') return action(async () => {
      const booking = currentPushBooking();
      const endpoint = await enablePush(supabase, booking, notify);
      state.pushEnabledBooking = booking?.id || '';
      // Solo una confirmación inicial al dar permiso por primera vez a esta reserva.
      if (state.page === 'confirmed') {
        try {
          const sent = await sendBookingConfirmation(booking, settings.supabaseUrl, endpoint);
          notify(sent ? 'Notificaciones activadas. Confirmación de cita enviada al celular.'
            : 'Notificaciones activadas. Ya se había enviado la confirmación de esta cita.');
        } catch (error) {
          console.error('No se pudo enviar la confirmación inicial:',error);
          notify('Notificaciones activadas. No se pudo enviar la confirmación inicial, pero el recordatorio sigue configurado.',true);
        }
      }
    });
    if (actionName === 'disable-push') return action(() => disablePush(supabase,currentPushBooking(),notify));
    if (actionName === 'test-push') return action(() => testPush(currentPushBooking(),settings.supabaseUrl,notify));
    if (actionName === 'logout') return action(async () => { await supabase.auth.signOut(); state.staff = null; state.user = null; state.page='home'; state.tab='bookings'; await reload(); notify('Sesión cerrada.'); });
    if (actionName === 'all-bookings') { state.searchDay = ''; render(); return; }
    if (actionName === 'cancel-service-edit') { state.editingService = ''; render(); return; }
    if (actionName === 'cancel-barber-edit') { state.editingBarber = ''; render(); return; }
    if (actionName === 'new-booking') {
      if (isManagementHash()) window.history.replaceState(null, '', managementPath());
      state.lastBooking = null; state.pushEnabledBooking = ''; state.selectedSlot = ''; state.page='booking'; loadSlots(); return;
    }
    if (actionName === 'copy-private-link' && state.lastBooking?.management_token) return action(() => copyPrivateLink(privateManagementUrl(state.lastBooking)));
    if (actionName === 'copy-management-link' && state.managementCredential) return action(() => copyPrivateLink(privateManagementUrl({id:state.managementCredential.id,management_token:state.managementCredential.token})));
    if (actionName === 'clear-private-link') {
      state.managementCredential = null; state.managedBooking = null; state.managementError = '';
      state.managementLastAction = ''; window.history.replaceState(null, '', managementPath() + '#gestionar'); render(); return;
    }
    if (actionName === 'start-client-reschedule') {
      state.managementMode = 'reschedule'; state.managementLastAction = ''; loadManagedSlots(); return;
    }
    if (actionName === 'cancel-client-reschedule') { state.managementMode = 'view'; state.managementSlot = ''; render(); return; }
    if (actionName === 'save-client-reschedule') return action(submitCustomerReschedule);
    if (actionName === 'client-cancel-booking') return action(submitCustomerCancellation);
    if (actionName === 'remove-schedule') return action(removeSchedule);
  }
});

document.addEventListener('change', event => {
  if (event.target.id === 'profile-photo') {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      event.target.value = '';
      notify('Elige una foto JPG, PNG o WebP que pese máximo 2 MB.', true);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const preview = $('#profile-photo-preview .avatar');
      if (!preview) return;
      const img = document.createElement('img');
      img.src = String(reader.result);
      img.alt = 'Vista previa de tu nueva fotografía';
      preview.replaceChildren(img);
      const caption = el('profile-photo-caption');
      if (caption) caption.textContent = 'Vista previa. Pulsa Guardar foto y perfil para publicarla.';
    };
    reader.readAsDataURL(file);
    return;
  }
  if (event.target.id === 'booking-day') {
    state.selectedDay = event.target.value;
    if (state.selectedDay) loadSlots(); return;
  }
  if (event.target.id === 'management-day') {
    state.managementDay = event.target.value;
    if (state.managementDay) loadManagedSlots(); return;
  }
  if (event.target.id === 'filter-bookings') { state.searchDay = event.target.value; render(); return; }
  if (event.target.id === 'schedule-date') { state.scheduleDate = event.target.value; render(); return; }
  if (event.target.id === 'schedule-barber') { state.scheduleBarber = event.target.value; render(); return; }
});

document.addEventListener('submit', event => {
  if (!['booking-form','management-form','auth-form','service-form','invite-form','barber-edit-form','schedule-form','block-form','profile-form','password-form'].includes(event.target.id)) return;
  event.preventDefault();
  const form = event.target;
  const routes = {
    'booking-form': submitBooking, 'auth-form': submitAuth, 'service-form': saveService,
    'management-form': submitPrivateLink,
    'invite-form': createInvite, 'barber-edit-form': saveBarber, 'schedule-form': saveSchedule,
    'block-form': saveBlock, 'profile-form': saveProfile, 'password-form': updatePassword,
  };
  action(() => routes[form.id](form));
});

window.addEventListener('hashchange', async () => {
  if (!isManagementHash()) return;
  state.managementCredential = managementHash(window.location.hash);
  state.managementLastAction = '';
  state.managementError = '';
  state.managedBooking = null;
  if (state.managementCredential) await loadManagedBooking();
  else { state.page = 'manage'; render(); }
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

async function action(fn) {
  if (state.busy) return;
  state.busy = true;
  try { await fn(); }
  catch (error) {
    console.error(error);
    const reason = String(error?.message || 'No se pudo completar la acción.');
    notify(reason.includes('violates') || reason.includes('permission') ? 'No tienes permiso para realizar esa operación.' : reason, true);
  } finally { state.busy = false; render(); }
}

async function submitBooking(form) {
  if (!state.selectedBarber || !state.selectedService || !state.selectedSlot) throw new Error('Escoge un barbero, servicio y horario libre.');
  const fields = new FormData(form);
  if (String(fields.get('website') || '')) return;
  const name = String(fields.get('customer_name') || '').trim();
  const phone = String(fields.get('customer_phone') || '').trim();
  if (name.length < 3 || name.length > 90 || !validPhone(phone) || fields.get('privacy') !== 'on') {
    throw new Error('Revisa tu nombre, celular y autorización de tratamiento de datos.');
  }
  const { data, error } = await supabase.rpc(state.managementAvailable ? 'create_public_booking_secure' : 'create_public_booking', {
    p_barber_id: state.selectedBarber, p_service_id: state.selectedService,
    p_start_at: state.selectedSlot, p_customer_name: name, p_customer_phone: phone,
  });
  if (error) { await loadSlots(); throw error; }
  if (!data?.length) throw new Error('No recibimos la confirmación de la base de datos.');
  const result = data[0];
  state.lastBooking = {
    id: result.booking_id, customer_name: name, customer_phone: phone,
    barber_name: result.selected_barber, service_name: result.selected_service,
    start_at: result.booked_start, price_cop: result.final_price_cop,
    management_token: result.management_token || null,
    price_max_cop: serviceById(state.selectedService)?.price_max_cop ?? null,
  };
  state.page = 'confirmed';
  state.selectedSlot = '';
  await reload();
  // Guardar temporalmente el enlace privado en la barra de direcciones permite
  // al cliente recuperar su reserva tras actualizar la pagina.
  if (state.lastBooking.management_token) {
    window.history.replaceState(null, '', privateManagementUrl(state.lastBooking));
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
  notify('La reserva se guardó. El turno ya está ocupado.');
}

async function copyPrivateLink(url) {
  try {
    await navigator.clipboard.writeText(url);
    notify('Enlace privado copiado. Guárdalo para gestionar esta cita.');
  } catch (_error) {
    window.prompt('Copia tu enlace privado y guárdalo:', url);
  }
}

async function submitPrivateLink(form) {
  const value = String(new FormData(form).get('private_link') || '').trim();
  const hash = value.includes('#') ? '#' + value.split('#').pop() : '#gestionar=' + value;
  const credentials = managementHash(hash);
  if (!credentials) throw new Error('Pega el enlace privado completo que recibiste al confirmar tu cita.');
  state.managementCredential = credentials;
  state.managementLastAction = '';
  if (window.location.hash !== hash) window.location.hash = hash;
  else await loadManagedBooking();
}

async function submitCustomerCancellation() {
  const credentials = state.managementCredential;
  if (!credentials || !state.managedBooking) throw new Error('Abre primero tu enlace privado.');
  if (new Date(state.managedBooking.booked_start).getTime() < Date.now() + 2 * 60 * 60 * 1000) throw new Error('Solo puedes cancelar tu cita con al menos 2 horas de anticipación.');
  if (!window.confirm('¿Seguro que quieres cancelar esta cita? El horario quedará disponible para otra persona.')) return;
  const { error } = await supabase.rpc('customer_cancel_booking', {
    p_booking_id: credentials.id, p_management_token: credentials.token,
  });
  if (error) throw error;
  state.managementLastAction = 'cancelled';
  state.managementCredential.action = '';
  window.history.replaceState(null, '', privateManagementUrl({id:credentials.id,management_token:credentials.token}));
  await loadManagedBooking();
  notify('La cita quedó cancelada.');
}

async function submitCustomerReschedule() {
  const credentials = state.managementCredential;
  if (!credentials || !state.managementSlot) throw new Error('Selecciona un nuevo horario libre.');
  if (!state.managedBooking || new Date(state.managedBooking.booked_start).getTime() < Date.now() + 2 * 60 * 60 * 1000) throw new Error('Solo puedes reagendar con al menos 2 horas de anticipación.');
  const { error } = await supabase.rpc('customer_reschedule_booking', {
    p_booking_id: credentials.id, p_management_token: credentials.token,
    p_new_start: state.managementSlot,
  });
  if (error) { await loadManagedSlots(); throw error; }
  state.managementLastAction = 'rescheduled';
  state.managementCredential.action = '';
  window.history.replaceState(null, '', privateManagementUrl({id:credentials.id,management_token:credentials.token}));
  await loadManagedBooking();
  notify('Tu cita fue reagendada correctamente.');
}

async function submitAuth(form) {
  const fields = new FormData(form);
  const email = String(fields.get('email') || '').trim().toLowerCase();
  const password = String(fields.get('password') || '');
  state.info = '';
  if (state.authMode === 'register') {
    if (password.length < 8) throw new Error('La contraseña debe tener por lo menos ocho caracteres.');
    const { data, error } = await supabase.auth.signUp({ email, password });
    if (error) throw new Error(error.message.includes('Database error') ? 'Este correo no tiene una invitación activa. Solicítala al propietario.' : error.message);
    state.info = data.session ? 'Cuenta activada. Ya puedes ingresar a tu panel.' : 'Revisa el enlace de confirmación en tu correo. Después podrás iniciar sesión.';
    state.authMode = 'login';
    if (data.session) { await loadIdentity(); await reload(); }
    return;
  }
  if (state.authMode === 'reset') {
    const redirectTo = `${window.location.origin}${window.location.pathname}`;
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
    if (error) throw error;
    state.info = 'Si el correo existe, recibirás las instrucciones para recuperar la contraseña.';
    state.authMode = 'login'; return;
  }
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw new Error('El correo o la contraseña no coinciden, o la cuenta no se ha confirmado.');
  await loadIdentity(); await reload();
  if (state.staff) { state.page = role() === 'admin' ? 'admin' : 'barber'; notify('Bienvenido, ' + state.staff.full_name + '.'); }
}

async function updatePassword(form) {
  const fields = new FormData(form);
  const password = String(fields.get('password') || '');
  if (password.length < 8) throw new Error('Elige una contraseña de por lo menos ocho caracteres.');
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
  state.authMode = 'login'; state.page = 'login';
  await supabase.auth.signOut();
  state.user = null; state.staff = null;
  notify('Contraseña actualizada. Ya puedes iniciar sesión.');
}

async function saveService(form) {
  if (role() !== 'admin') throw new Error('Operación reservada al propietario.');
  const f = new FormData(form);
  const payload = {
    name: String(f.get('name')).trim(), category: String(f.get('category')).trim(),
    description: String(f.get('description') || '').trim(), duration_min: Number(f.get('duration_min')),
    price_cop: Number(f.get('price_cop')),
  };
  if (!payload.name || !payload.category || payload.price_cop < 0 || payload.duration_min < 5
      || payload.duration_min > 240 || payload.duration_min % 5 !== 0) throw new Error('Verifica los datos del servicio.');
  const query = state.editingService
    ? supabase.from('services').update(payload).eq('id', state.editingService)
    : supabase.from('services').insert(payload);
  const { error } = await query;
  if (error) throw error;
  state.editingService = '';
  await reload(); notify('Servicio guardado.');
}

async function toggleService(id) {
  if (role() !== 'admin') throw new Error('Acción no autorizada.');
  const service = serviceById(id);
  if (!service) return;
  const { error } = await supabase.from('services').update({ active: !service.active }).eq('id', id);
  if (error) throw error;
  await reload(); notify('Estado del servicio actualizado.');
}

async function createInvite(form) {
  if (role() !== 'admin') throw new Error('Acción no autorizada.');
  const f = new FormData(form);
  const payload = {
    email: String(f.get('email')).trim().toLowerCase(),
    full_name: String(f.get('full_name')).trim(),
    specialty: String(f.get('specialty')).trim(), invited_by: state.staff.id,
  };
  if (payload.full_name.length < 3 || !payload.email.includes('@')) throw new Error('Indica nombre y correo válido.');
  const { error } = await supabase.from('barber_invites').insert(payload);
  if (error) throw error;
  await reload(); notify('Barbero autorizado. Comparte con él el correo de invitación para activar su acceso.');
}

async function revokeInvite(email) {
  if (role() !== 'admin') throw new Error('Acción no autorizada.');
  if (!window.confirm(`¿Revocar la invitación pendiente de ${email}?`)) return;
  const { error } = await supabase.from('barber_invites').delete().eq('email', email).is('accepted_at', null);
  if (error) throw error;
  await reload(); notify('Invitación revocada.');
}

async function saveBarber(form) {
  if (role() !== 'admin') throw new Error('Acción no autorizada.');
  const f = new FormData(form);
  const payload = { display_name: String(f.get('display_name')).trim(), specialty: String(f.get('specialty')).trim() };
  if (payload.display_name.length < 3 || !payload.specialty) throw new Error('Completa el nombre y la especialidad.');
  const { error } = await supabase.from('barbers').update(payload).eq('id', state.editingBarber);
  if (error) throw error;
  state.editingBarber = ''; await reload(); notify('Perfil del barbero actualizado.');
}

async function toggleBarber(id) {
  if (role() !== 'admin') throw new Error('Acción no autorizada.');
  const barber = barberById(id);
  if (!barber) return;
  if (barber.active && !window.confirm(`¿Desactivar a ${barber.display_name}? No se permitirá si todavía tiene reservas futuras.`)) return;
  const { error } = await supabase.from('barbers').update({ active: !barber.active }).eq('id', id);
  if (error) throw error;
  await reload(); notify('Estado del barbero actualizado.');
}

async function saveSchedule(form) {
  const barber_id = state.page === 'admin' && role() === 'admin'
    ? (state.scheduleBarber || state.barbers[0]?.id) : state.staff?.id;
  if (!barber_id) throw new Error('Selecciona un barbero para gestionar su jornada.');
  const f = new FormData(form);
  const work_date = String(f.get('work_date'));
  const is_day_off = f.get('is_day_off') === 'on';
  const opens_at = String(f.get('opens_at'));
  const closes_at = String(f.get('closes_at'));
  if (work_date < dateColombia() || work_date > plusDays(dateColombia(), 60)) throw new Error('Escoge una fecha dentro de los próximos 60 días.');
  if (!is_day_off && opens_at >= closes_at) throw new Error('La hora de cierre debe ser posterior a la apertura.');
  const { error } = await supabase.from('work_days').upsert({ barber_id, work_date, is_day_off, opens_at, closes_at }, { onConflict: 'barber_id,work_date' });
  if (error) throw error;
  await reload(); notify(is_day_off ? 'Día de descanso guardado.' : 'Horarios abiertos correctamente.');
}

async function removeSchedule() {
  const barber_id = state.page === 'admin' && role() === 'admin'
    ? (state.scheduleBarber || state.barbers[0]?.id) : state.staff?.id;
  if (!barber_id || !window.confirm('¿Cerrar los turnos de este día? La operación fallará si existen citas vigentes.')) return;
  // Conservamos la fecha marcada como descanso para que la apertura automática
  // de nuevas jornadas no vuelva a abrir los días que el barbero decidió cerrar.
  const current = state.workDays.find(d => d.barber_id === barber_id && d.work_date === state.scheduleDate);
  const { error } = await supabase.from('work_days').upsert({
    barber_id, work_date: state.scheduleDate, is_day_off: true,
    opens_at: current?.opens_at || '10:00',
    closes_at: current?.closes_at || '20:00'
  }, { onConflict: 'barber_id,work_date' });
  if (error) throw error;
  await reload(); notify('La jornada ha quedado cerrada y no se reabrirá automáticamente.');
}

async function saveBlock(form) {
  const barber_id = state.page === 'admin' && role() === 'admin'
    ? (state.scheduleBarber || state.barbers[0]?.id) : state.staff?.id;
  if (!barber_id) throw new Error('Selecciona un barbero.');
  const f = new FormData(form);
  const day = String(f.get('block_date'));
  const begin = String(f.get('block_start'));
  const end = String(f.get('block_end'));
  const reason = String(f.get('block_reason') || '').trim();
  if (day < dateColombia() || begin >= end || !reason) throw new Error('Verifica la fecha, intervalo y motivo.');
  const start_at = `${day}T${begin}:00-05:00`;
  const end_at = `${day}T${end}:00-05:00`;
  const { error } = await supabase.from('blocked_hours').insert({ barber_id, start_at, end_at, reason });
  if (error) throw error;
  await reload(); notify('Intervalo bloqueado. No aparecerá como disponible.');
}

async function removeBlock(id) {
  if (!window.confirm('¿Eliminar este bloqueo y volver a ofrecer los horarios?')) return;
  const { error } = await supabase.from('blocked_hours').delete().eq('id', id);
  if (error) throw error;
  await reload(); notify('Intervalo reabierto.');
}

async function saveProfile(form) {
  if (!hasBarberAccess()) throw new Error('Acción no autorizada.');
  const f = new FormData(form);
  const bio = String(f.get('bio') || '').trim();
  const payload = { bio };
  const file = f.get('photo');
  if (file instanceof File && file.size > 0) {
    if (file.size > 2*1024*1024 || !['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('La fotografía debe ser JPG, PNG o WebP y pesar menos de 2 MB.');
    const extension = file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/png' ? 'png' : 'webp';
    const path = `${state.staff.id}/${crypto.randomUUID()}.${extension}`;
    const { error: uploadError } = await supabase.storage.from('barber-photos').upload(path, file, { contentType: file.type, upsert: false });
    if (uploadError) throw uploadError;
    payload.photo_url = supabase.storage.from('barber-photos').getPublicUrl(path).data.publicUrl;
  }
  const { error } = await supabase.from('barbers').update(payload).eq('id', state.staff.id);
  if (error) throw error;
  await reload(); notify('Fotografía y perfil actualizados.');
}

async function cancelBooking(id) {
  if (role() !== 'admin') throw new Error('Solo administración puede cancelar las citas.');
  if (!window.confirm('¿Deseas cancelar esta cita? El horario quedará disponible nuevamente.')) return;
  const reason = window.prompt('Motivo de la cancelación (opcional)', 'Cancelada por administración');
  if (reason === null) return;
  const { error } = await supabase.rpc('admin_cancel_booking', { p_booking_id: id, p_reason: reason.trim() || 'Cancelada por administración' });
  if (error) throw error;
  await reload(); notify('Cita cancelada. El horario volvió a estar disponible.');
}

async function rescheduleBooking(id) {
  if (role() !== 'admin') throw new Error('Solo el propietario puede reagendar una cita.');
  const date = window.prompt('Nueva fecha de la cita (AAAA-MM-DD)', dateColombia());
  if (date === null) return;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Escribe una fecha con formato AAAA-MM-DD.');
  const hour = window.prompt('Nueva hora de inicio (HH:MM, formato 24 horas)', '10:00');
  if (hour === null) return;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hour)) throw new Error('Escribe una hora válida.');
  const newStart = `${date}T${hour}:00-05:00`;
  if (Number.isNaN(Date.parse(newStart))) throw new Error('Fecha u hora no válida.');
  const { error } = await supabase.rpc('admin_reschedule_booking', { p_booking_id: id, p_new_start: newStart });
  if (error) throw error;
  await reload(); notify('La cita se reprogramó. Recuerda avisar al cliente.');
}

async function completeBooking(id) {
  if (role() !== 'admin') throw new Error('Solo administración puede finalizar las citas.');
  if (!window.confirm('¿Marcar esta cita como atendida?')) return;
  const { error } = await supabase.rpc('admin_complete_booking', { p_booking_id: id });
  if (error) throw error;
  await reload(); notify('Cita marcada como atendida.');
}

// --------- Inicio ---------
async function init() {
  const footerLocation = document.querySelector('.footer-inner > span:nth-child(2)');
  if (footerLocation) footerLocation.textContent = `Reservas en línea · ${city}`;
  if (!configured) {
    renderHeader();
    el('app').innerHTML = `<div class="page"><div class="container"><div class="card" style="max-width:750px;margin:35px auto"><p class="eyebrow">Configuración inicial</p><h1 class="page-title">Falta conectar la base de datos.</h1><p class="muted">La URL del proyecto ya está preparada. Solo falta pegar la clave <strong>Publishable key</strong> de Supabase en el archivo <strong>config.js</strong> para conectar esta web con la base de datos.</p><p class="notice">No incluyas contraseñas, claves secretas, service_role ni otros secretos en archivos públicos de GitHub.</p><p class="small-note">Consulta el archivo <strong>LEEME.txt</strong> del paquete de instalación.</p></div></div></div>`;
    return;
  }
  try {
    const { data: { session } } = await supabase.auth.getSession();
    state.user = session?.user || null;
    await loadIdentity();
    await fetchPublic();
    await fetchStaffData();
    await checkCustomerManagement();
    if (isManagementHash()) {
      state.managementCredential = managementHash(window.location.hash);
      if (state.managementCredential) await loadManagedBooking();
      else { state.page = 'manage'; render(); }
    } else render();
    supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        state.page = 'login'; state.authMode = 'password'; state.info = '';
        render(); return;
      }
      if (['SIGNED_IN','SIGNED_OUT','TOKEN_REFRESHED','USER_UPDATED'].includes(event)) {
        setTimeout(async () => {
          try { await loadIdentity(); await fetchStaffData(); render(); }
          catch (error) { console.error(error); }
        }, 0);
      }
    });
  } catch (error) {
    console.error(error);
    el('app').innerHTML = `<div class="page"><div class="container"><div class="card" style="max-width:690px;margin:40px auto"><p class="eyebrow">Conexión no disponible</p><h1 class="page-title">No se pudo cargar la agenda.</h1><p class="muted">Revisa que Supabase esté activo, que hayas ejecutado los archivos SQL y que config.js tenga la URL y clave pública correctas.</p><p class="notice error">${h(error.message || 'Error desconocido')}</p><button class="btn" onclick="window.location.reload()">Reintentar</button></div></div></div>`;
  }
}

init();
