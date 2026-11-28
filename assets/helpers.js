export const TIME_ZONE = 'America/Bogota';
export const fmtMoney = n => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Number(n || 0));
export const fmtServicePrice = service => Number(service?.price_max_cop) > Number(service?.price_cop)
  ? `${fmtMoney(service.price_cop)} a ${fmtMoney(service.price_max_cop)}` : fmtMoney(service?.price_cop);
export const fmtDate = iso => new Intl.DateTimeFormat('es-CO', { timeZone: TIME_ZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));
export const fmtHour = iso => new Intl.DateTimeFormat('es-CO', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(iso));
export const dateColombia = (date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
export const plusDays = (isoDay, days) => { const d = new Date(isoDay + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const waLink = (number, message) => `https://wa.me/${String(number).replace(/\D/g, '')}?text=${encodeURIComponent(message)}`;
export function bookingMessage(booking, businessName = 'BarberPro', kind = 'new') {
  const heading = kind === 'cancelled' ? 'AVISO DE CANCELACIÓN' : kind === 'rescheduled' ? 'AVISO DE REPROGRAMACIÓN' : 'NUEVA RESERVA';
  return [heading, businessName, '', `Cliente: ${booking.customer_name}`, `Teléfono: ${booking.customer_phone}`, `Barbero: ${booking.barber_name}`, `Servicio: ${booking.service_name}`, `Fecha: ${fmtDate(booking.start_at)}`, `Hora: ${fmtHour(booking.start_at)}`, `Valor estimado: ${fmtServicePrice(booking)}`, `Código de cita: ${booking.id.slice(0, 8).toUpperCase()}`].join('\n');
}
export const cleanPhone = v => String(v ?? '').replace(/[^\d+]/g, '');
export const validPhone = v => /^\+?\d{10,15}$/.test(cleanPhone(v));
export const calendarMonth = day => { const d = new Date(day + 'T12:00:00Z'); return new Intl.DateTimeFormat('es-CO', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d); };
