// Compatibilidad para una versión antigua que todavía importe este archivo.
// No solicita permisos, no registra dispositivos ni envía mensajes.
const retired = () => { throw new Error('Las notificaciones del navegador ya no están disponibles.'); };
export const pushPanel = () => '';
export const diagnosePush = () => 'Las notificaciones del navegador ya no están disponibles.';
export const enablePush = retired;
export const disablePush = retired;
export const testPush = retired;
export const sendBookingConfirmation = async () => false;
