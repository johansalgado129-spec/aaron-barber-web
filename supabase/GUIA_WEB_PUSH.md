# Recordatorios Web Push — Aaron Barber Job

La página web publicada en GitHub Pages ahora permite al cliente autorizar un recordatorio del dispositivo para **su cita**. No se solicita registro de cliente ni se utiliza WhatsApp o Meta. No hay entrega garantizada en todos los dispositivos: requiere internet, permisos y navegador compatible. En iPhone (iOS 16.4+) la web debe instalarse en pantalla de inicio.

## Instalación en Supabase (por hacer en el proyecto zjdehfeuxsbkbkttdbnj)

La creación de estos archivos en GitHub **no despliega automáticamente** funciones ni ejecuta cambios en la base de datos. Seguir este orden.

### 1. Crear la tabla y las funciones SQL
- En el [SQL Editor](https://supabase.com/dashboard/project/zjdehfeuxsbkbkttdbnj/sql/new), copiar y ejecutar completo el archivo [07_web_push.sql](./07_web_push.sql).
- Este paso requiere que el proyecto haya instalado anteriormente [04_gestion_privada_citas.sql](./04_gestion_privada_citas.sql), que añade el enlace privado para clientes.
- No elimina citas ni cambia horarios.

### 2. Preparar claves VAPID y secreto del programador
- Se generó un **archivo privado** de claves, facilitado al responsable de la instalación fuera de este repositorio; NUNCA publicarlo ni pegarlo en un archivo de GitHub. Contiene:
  - VAPID_PUBLIC_KEY (también declarada públicamente en assets/push.js).
  - VAPID_PRIVATE_KEY (secreto; no publicar).
  - PUSH_CRON_SECRET (secreto; no publicar).
  - VAPID_SUBJECT (cambiar a un correo real, en formato mailto:correo@dominio.com).
- Si se pierde la clave privada y se genera un par nuevo, hay que actualizar la clave pública de assets/push.js y todas las suscripciones actuales deben volver a activarse.

### 3. Crear y desplegar la función de servidor
- Supabase Dashboard → Edge Functions → Deploy a new function → mediante editor o CLI.
- Nombre exacto: booking-web-push
- Código: [functions/booking-web-push/index.ts](./functions/booking-web-push/index.ts).
- **Deshabilitar "Verify JWT"** solo en esta función: usa autenticación propia. Los envíos recurrentes exigen x-cron-secret y las pruebas exigen el enlace privado de la cita; no deshabilitar JWT en otras funciones.
- Alternativa desde una carpeta local que tenga el repositorio y Supabase CLI:
  - npx supabase login
  - npx supabase functions deploy booking-web-push --project-ref zjdehfeuxsbkbkttdbnj --no-verify-jwt
- En Edge Functions → Secrets colocar:
  - VAPID_PUBLIC_KEY
  - VAPID_PRIVATE_KEY
  - VAPID_SUBJECT (correo real)
  - PUSH_CRON_SECRET
- SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY normalmente son suministrados por Supabase; no añadirlos nunca al repositorio.

### 4. Comprobar una notificación de prueba sin esperar dos horas
- Abrir la web: https://johansalgado129-spec.github.io/aaron-barber-web/
- Hacer una reserva de prueba válida, desde un dispositivo compatible.
- En confirmación, pulsar "Activar notificaciones" y aceptar el permiso solicitado.
- Pulsar "Enviar aviso de prueba".
- Si llegan, ya funcionan navegador, suscripción y Edge Function.
- La prueba se limita a una por cinco minutos para la misma cita y dispositivo.
- Si aparece error de función, revisar Supabase → Edge Functions → Logs.
- Si aparece error de RPC, comprobar la ejecución del SQL 07.

### 5. Programar el recordatorio de las dos horas
- Supabase Dashboard → Database → Vault: crear un secreto llamado **aaron_web_push_cron_key** y darle el MISMO valor de PUSH_CRON_SECRET.
- SQL Editor → copiar y ejecutar [08_web_push_cron.sql](./08_web_push_cron.sql).
- Esto instala pg_cron/pg_net si es posible y agenda la función cada minuto.
- La función selecciona citas confirmadas cuya hora de inicio es aproximadamente dentro de dos horas y revalida el estado antes de solicitar envío.
- Si se cancela la cita, no se envía su recordatorio. Si se cambia de hora con suficiente anticipación, el recordatorio se recalcula.
- Para detener la tarea:
  select cron.unschedule('aaron-barber-web-push');

### 6. iPhone / iPad
- Desde Safari abrir la web, Compartir → Agregar a pantalla de inicio.
- Abrir la web desde el icono instalado; desde allí acceder a la cita mediante su enlace privado (puede introducirse en "Gestionar mi cita") y activar las notificaciones.
- Las notificaciones web requieren iOS/iPadOS 16.4 o posterior y permiso explícito.
- Android/Chrome suele permitir suscribirse sin instalar la web.

## Datos y seguridad
- Las suscripciones incluyen endpoint y claves Web Push. Son privadas en Supabase (RLS) y se relacionan con una cita mediante su enlace secreto.
- No se guardan contraseñas ni claves privadas en la web.
- El servidor envía información del barbero y hora en el recordatorio, sin número telefónico ni enlace secreto.
- La entrega depende de conectividad, preferencias del sistema y proveedor Push; el estado 'sent' indica aceptación del servicio Push, no que se haya leído la notificación.
- El programador detecta vencimientos con una ventana de tolerancia de diez minutos.
