-- Aaron Barber Job | Web Push: consentimientos por cita y cola de recordatorios.
-- EJECUTAR DESPUES DE supabase/04_gestion_privada_citas.sql.
-- No modifica ni elimina las citas existentes. Una cita cancelada nunca dispara avisos.
begin;

create table if not exists public.booking_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  endpoint text not null check (length(endpoint) between 25 and 1200),
  p256dh text not null check (length(p256dh) between 50 and 200),
  auth text not null check (length(auth) between 15 and 100),
  status text not null default 'pending'
    check (status in ('pending','sending','sent','failed','gone')),
  delivery_for timestamptz,
  claimed_at timestamptz,
  sent_at timestamptz,
  attempt_count integer not null default 0,
  last_test_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(booking_id,endpoint)
);

create index if not exists idx_booking_push_booking
  on public.booking_push_subscriptions (booking_id, status);
create index if not exists idx_booking_push_delivery
  on public.bookings (status, start_at);

alter table public.booking_push_subscriptions enable row level security;
revoke all on public.booking_push_subscriptions from public, anon, authenticated;
grant all on public.booking_push_subscriptions to service_role;

-- El navegador necesita el token privado de SU cita para registrar el dispositivo.
-- Los endpoints y claves del dispositivo nunca se exponen a otros visitantes.
create or replace function public.register_booking_push(
  p_booking_id uuid, p_management_token text,
  p_endpoint text, p_p256dh text, p_auth text
) returns void language plpgsql security definer
set search_path = public, pg_temp as $$
declare v_booking public.bookings%rowtype;
begin
  select * into v_booking from public.bookings b
  where b.id=p_booking_id and b.status='confirmed' and b.start_at>now()
    and p_management_token ~ '^[0-9a-f]{64}$'
    and b.management_token_hash=sha256(convert_to(p_management_token,'UTF8'));
  if not found then
    raise exception 'Enlace privado invalido o cita no confirmada';
  end if;
  if p_endpoint is null or length(p_endpoint) not between 25 and 1200
    or p_endpoint !~ '^https://[^[:space:]]+$'
    or p_p256dh !~ '^[A-Za-z0-9_-]{50,200}$'
    or p_auth !~ '^[A-Za-z0-9_-]{15,100}$' then
    raise exception 'Suscripcion del navegador invalida';
  end if;
  insert into public.booking_push_subscriptions
    (booking_id,endpoint,p256dh,auth,status)
  values (p_booking_id,p_endpoint,p_p256dh,p_auth,'pending')
  on conflict (booking_id,endpoint) do update
    set p256dh=excluded.p256dh,
        auth=excluded.auth,
        status=case
          when booking_push_subscriptions.status='gone' then 'pending'
          else booking_push_subscriptions.status end,
        updated_at=now();
end;
$$;
revoke all on function public.register_booking_push(uuid,text,text,text,text) from public;
grant execute on function public.register_booking_push(uuid,text,text,text,text)
  to anon,authenticated;

-- Se usa para desactivar voluntariamente una suscripcion de una cita.
create or replace function public.remove_booking_push(
  p_booking_id uuid, p_management_token text, p_endpoint text
) returns void language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if not exists (
    select 1 from public.bookings b where b.id=p_booking_id
      and p_management_token ~ '^[0-9a-f]{64}$'
      and b.management_token_hash=sha256(convert_to(p_management_token,'UTF8'))
  ) then raise exception 'Enlace privado invalido'; end if;
  delete from public.booking_push_subscriptions
   where booking_id=p_booking_id and endpoint=p_endpoint;
end;
$$;
revoke all on function public.remove_booking_push(uuid,text,text) from public;
grant execute on function public.remove_booking_push(uuid,text,text)
  to anon,authenticated;

-- La funcion de prueba SOLO puede usarla el servidor, con el token privado
-- y el endpoint de ese mismo dispositivo. Limite: una prueba cada 5 minutos.
create or replace function public.claim_booking_push_test(
  p_booking_id uuid,p_management_token text,p_endpoint text
) returns table(subscription_id uuid, booking_id uuid, endpoint text, p256dh text, auth text,
                barber_name text,start_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
 return query
 with candidate as (
   select p.id from public.booking_push_subscriptions p
   join public.bookings b on b.id=p.booking_id
   where b.id=p_booking_id and p.endpoint=p_endpoint
     and b.status='confirmed' and b.start_at>now()
     and p_management_token ~ '^[0-9a-f]{64}$'
     and b.management_token_hash=sha256(convert_to(p_management_token,'UTF8'))
     and (p.last_test_at is null or p.last_test_at<now()-interval '5 minutes')
     and p.status<>'gone'
   for update of p skip locked
 )
 update public.booking_push_subscriptions p
    set last_test_at=now(),updated_at=now()
 from candidate c, public.bookings b
 where p.id=c.id and b.id=p.booking_id
 returning p.id,b.id,p.endpoint,p.p256dh,p.auth,b.barber_name,b.start_at;
end;
$$;
revoke all on function public.claim_booking_push_test(uuid,text,text) from public,anon,authenticated;
grant execute on function public.claim_booking_push_test(uuid,text,text) to service_role;

-- Reclama atomicamente recordatorios, protegiendolos de duplicados entre cron jobs.
-- Reintentos cortos ante fallos transitorios. Si la cita cambia de fecha,
-- se crea automaticamente un recordatorio nuevo para la nueva hora.
create or replace function public.claim_due_booking_push(p_limit integer default 25)
returns table(subscription_id uuid, booking_id uuid, endpoint text, p256dh text, auth text,
                barber_name text,start_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
 return query
 with candidate as (
   select p.id,b.start_at
   from public.booking_push_subscriptions p
   join public.bookings b on b.id=p.booking_id
   where b.status='confirmed'
     and b.start_at>now()
     -- Con mas de 2 h: recordatorio 2 h antes; con menos: 5 min tras reservar.
     -- Si se activa push tarde, programar el recordatorio en cuanto sea posible.
     -- Reservas a menos de 5 min: adelantar el aviso a 1 min antes del inicio.
     and least(b.start_at-interval '1 minute',
           greatest(b.start_at-interval '2 hours',
                    b.created_at+interval '5 minutes',p.created_at))<=now()
     and least(b.start_at-interval '1 minute',
           greatest(b.start_at-interval '2 hours',
                    b.created_at+interval '5 minutes',p.created_at))>now()-interval '10 minutes'
     and p.status<>'gone'
     and (
       p.delivery_for is distinct from b.start_at
       or (p.status in ('pending','failed') and p.attempt_count<3)
       or (p.status='sending' and p.claimed_at<now()-interval '3 minutes'
           and p.attempt_count<3)
     )
   order by b.start_at,p.created_at
   for update of p skip locked
   limit least(greatest(coalesce(p_limit,25),1),50)
 )
 update public.booking_push_subscriptions p
 set status='sending',claimed_at=now(),updated_at=now(),
     attempt_count=case when p.delivery_for is distinct from c.start_at
                        then 1 else p.attempt_count+1 end,
     delivery_for=c.start_at,last_error=null
 from candidate c,public.bookings b
 where p.id=c.id and b.id=p.booking_id
 returning p.id,b.id,p.endpoint,p.p256dh,p.auth,b.barber_name,b.start_at;
end;
$$;
revoke all on function public.claim_due_booking_push(integer) from public,anon,authenticated;
grant execute on function public.claim_due_booking_push(integer) to service_role;

create or replace function public.finish_booking_push(
  p_subscription_id uuid,p_start_at timestamptz,
  p_status text,p_error text default null
) returns void language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if p_status not in ('sent','failed','gone') then
    raise exception 'Estado no valido';
  end if;
  update public.booking_push_subscriptions p
  set status=p_status,
      sent_at=case when p_status='sent' then now() else p.sent_at end,
      claimed_at=null,last_error=left(p_error,450),updated_at=now()
  where p.id=p_subscription_id and p.status='sending'
    and p.delivery_for=p_start_at;
end;
$$;
revoke all on function public.finish_booking_push(uuid,timestamptz,text,text)
  from public,anon,authenticated;
grant execute on function public.finish_booking_push(uuid,timestamptz,text,text)
  to service_role;

commit;

-- Comprobar que la tabla se ha creado.
select count(*) as suscripciones_actuales from public.booking_push_subscriptions;
