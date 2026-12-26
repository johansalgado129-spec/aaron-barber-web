# Web Push retirado — Aaron Barber Job

Desde el 26 de diciembre de 2026 se desactivaron las notificaciones del navegador. No se solicitan permisos ni se envían confirmaciones o recordatorios Web Push.

- El programador `aaron-barber-web-push` permanece inactivo.
- La función `booking-web-push` responde con HTTP 410, sin acceder a datos ni enviar avisos.
- Los clientes antiguos ya no pueden registrar nuevas suscripciones; la web retira su service worker anterior al volver a abrirse.
- La agenda, los servicios, los barberos, la gestión privada de citas y el botón manual de WhatsApp siguen funcionando.
- Los SQL históricos de Web Push y sus datos se conservan como referencia. **No volver a ejecutar los SQL de instalación de Web Push ni activar su programador.**

No se ha conectado ningún servicio de mensajería automática de WhatsApp. Esa integración queda pendiente de autorización.
