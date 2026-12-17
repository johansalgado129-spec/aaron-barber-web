-- Aaron Barber Job | Programar avisos Web Push cada minuto.
-- PASO PREVIO:
-- 1. Ejecuta 07_web_push.sql.
-- 2. Despliega booking-web-push en Supabase sin Verify JWT.
-- 3. En Supabase -> Database -> Vault crea secreto con nombre:
--      aaron_web_push_cron_key
--    y valor exactamente igual al PUSH_CRON_SECRET de Edge Functions.
--    NO pegues la clave privada ni la clave service_role en este SQL.
-- Este archivo se puede reejecutar: sustituye una programacion previa con el mismo nombre.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

do $check$
begin
  if not exists (select 1 from vault.decrypted_secrets
                 where name = 'aaron_web_push_cron_key'
                   and length(coalesce(decrypted_secret,'')) >= 32) then
    raise exception 'Antes crea el secreto aaron_web_push_cron_key en Database > Vault';
  end if;
end;
$check$;

-- Supabase Cron usa pg_net para llamar la Edge Function que revisa citas.
-- Una invocacion sin recordatorios pendientes no envia ni cobra mensajes.
select cron.schedule(
  'aaron-barber-web-push',
  '* * * * *',
  $job$
    select net.http_post(
      url := 'https://zjdehfeuxsbkbkttdbnj.supabase.co/functions/v1/booking-web-push',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-cron-secret', (
          select decrypted_secret from vault.decrypted_secrets
          where name='aaron_web_push_cron_key' limit 1
        )
      ),
      body := '{"action":"dispatch"}'::jsonb,
      timeout_milliseconds := 20000
    );
  $job$
);

-- Comprobar la programacion.
select jobname, schedule, active from cron.job
where jobname = 'aaron-barber-web-push';

-- Para detener los recordatorios sin eliminar suscripciones:
-- select cron.unschedule('aaron-barber-web-push');
