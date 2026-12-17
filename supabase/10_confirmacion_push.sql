-- Aaron Barber Job | Enviar una sola confirmacion Web Push por cita y dispositivo.
-- Mantiene el recordatorio existente de dos horas y no elimina reservas.
begin;

alter table public.booking_push_subscriptions
  add column if not exists confirmation_attempted_at timestamptz,
  add column if not exists confirmation_sent_at timestamptz;

-- Solo la Edge Function con service_role puede reclamar el envio.
create or replace function public.claim_booking_push_confirmation(
  p_booking_id uuid,p_management_token text,p_endpoint text
) returns table(
  subscription_id uuid,booking_id uuid,endpoint text,p256dh text,auth text,
  barber_name text,start_at timestamptz
)
language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  return query
  with candidate as (
    select p.id
    from public.booking_push_subscriptions p
    join public.bookings b on b.id=p.booking_id
    where b.id=p_booking_id and p.endpoint=p_endpoint
      and b.status='confirmed' and b.start_at>now()
      and p_management_token ~ '^[0-9a-f]{64}$'
      and b.management_token_hash=sha256(convert_to(p_management_token,'UTF8'))
      and p.status<>'gone'
      and p.confirmation_sent_at is null
      and (p.confirmation_attempted_at is null
           or p.confirmation_attempted_at < now()-interval '5 minutes')
    for update of p skip locked
  )
  update public.booking_push_subscriptions p
     set confirmation_attempted_at=now(),updated_at=now()
    from candidate c, public.bookings b
   where p.id=c.id and b.id=p.booking_id
  returning p.id,b.id,p.endpoint,p.p256dh,p.auth,b.barber_name,b.start_at;
end;
$$;
revoke all on function public.claim_booking_push_confirmation(uuid,text,text)
  from public,anon,authenticated;
grant execute on function public.claim_booking_push_confirmation(uuid,text,text)
  to service_role;

create or replace function public.finish_booking_push_confirmation(p_subscription_id uuid)
returns void language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  update public.booking_push_subscriptions
     set confirmation_sent_at=now(),updated_at=now()
   where id=p_subscription_id and confirmation_sent_at is null
     and confirmation_attempted_at is not null;
end;
$$;
revoke all on function public.finish_booking_push_confirmation(uuid)
  from public,anon,authenticated;
grant execute on function public.finish_booking_push_confirmation(uuid) to service_role;

commit;

-- Verificacion sin exponer endpoints o datos personales.
select
  count(*) as suscripciones_activas,
  count(*) filter (where confirmation_sent_at is not null) as confirmaciones_aceptadas
from public.booking_push_subscriptions;