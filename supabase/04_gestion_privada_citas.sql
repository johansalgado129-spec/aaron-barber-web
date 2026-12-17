-- Aaron Barber Job: autogestion de citas con enlace privado por reserva.
-- Es una actualizacion independiente: tambien incluye las reglas de una hora.
-- Ejecutar UNA vez en Supabase SQL Editor, rol postgres. No elimina citas.
begin;

-- Cada cita nueva tiene un secreto aleatorio; en la base solo guardamos su hash.
-- Las citas antiguas conservan NULL y se gestionan con la barberia.
alter table public.bookings
  add column if not exists management_token_hash bytea;
create unique index if not exists idx_bookings_management_token_hash
  on public.bookings (management_token_hash)
  where management_token_hash is not null;

-- Volver a aplicar los turnos de 60 minutos para instalaciones que aun
-- no ejecutaron la migracion 03.
create or replace function public.available_slots(p_barber_id uuid, p_service_id uuid, p_day date)
returns table(start_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_day public.work_days%rowtype;
        v_open timestamptz; v_close timestamptz;
begin
  if p_day < (now() at time zone 'America/Bogota')::date
    or p_day > (now() at time zone 'America/Bogota')::date + 60 then return; end if;
  if not exists (select 1 from public.services s where s.id=p_service_id and s.active)
    or not exists(select 1 from public.barbers b where b.id=p_barber_id and b.active) then return; end if;
  select * into v_day from public.work_days d
    where d.barber_id=p_barber_id and d.work_date=p_day and not d.is_day_off;
  if not found then return; end if;
  v_open := (p_day + v_day.opens_at) at time zone 'America/Bogota';
  v_close := (p_day + v_day.closes_at) at time zone 'America/Bogota';
  if v_close - v_open < interval '1 hour' then return; end if;
  return query
    select slot.start_at
    from generate_series(v_open, v_close - interval '1 hour', interval '1 hour') as slot(start_at)
    where slot.start_at >= now() + interval '10 minutes'
      and not exists (
        select 1 from public.bookings b
        where b.barber_id=p_barber_id and b.status='confirmed'
          and tstzrange(b.start_at,b.end_at,'[)') &&
              tstzrange(slot.start_at,slot.start_at+interval '1 hour','[)')
      ) and not exists (
        select 1 from public.blocked_hours x where x.barber_id=p_barber_id
          and tstzrange(x.start_at,x.end_at,'[)') &&
              tstzrange(slot.start_at,slot.start_at+interval '1 hour','[)')
      ) order by slot.start_at;
end;
$$;

create or replace function public.create_public_booking(
  p_barber_id uuid,p_service_id uuid,p_start_at timestamptz,
  p_customer_name text,p_customer_phone text)
returns table(booking_id uuid,booked_start timestamptz,booked_end timestamptz,
              selected_service text,selected_barber text,final_price_cop integer)
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_service public.services%rowtype; v_barber public.barbers%rowtype;
        v_day public.work_days%rowtype; v_local timestamp; v_end timestamp;
        v_phone text; v_name text; v_id uuid;
begin
  v_name := trim(coalesce(p_customer_name,''));
  v_phone := regexp_replace(coalesce(p_customer_phone,''),'[^0-9+]','','g');
  if length(v_name) < 3 or length(v_name)>90
      or v_name ~ '[<>]' or v_phone !~ '^\+?[0-9]{10,15}$' then
    raise exception 'Revisa nombre y telefono antes de confirmar la cita';
  end if;
  if p_start_at is null or p_start_at < now()+interval '10 minutes' then
    raise exception 'Esta hora ya no se encuentra disponible';
  end if;
  v_local := p_start_at at time zone 'America/Bogota';
  if v_local::date > (now() at time zone 'America/Bogota')::date + 60
     or v_local::date < (now() at time zone 'America/Bogota')::date then
    raise exception 'Solo se permiten reservas para los proximos 60 dias';
  end if;
  select * into v_service from public.services where id=p_service_id and active;
  if not found then raise exception 'El servicio ya no esta disponible'; end if;
  select * into v_barber from public.barbers where id=p_barber_id and active;
  if not found then raise exception 'El barbero ya no esta disponible'; end if;
  select * into v_day from public.work_days
    where barber_id=p_barber_id and work_date=v_local::date and not is_day_off;
  if not found then raise exception 'El barbero no abrio turnos para este dia'; end if;
  v_end := (p_start_at + interval '1 hour') at time zone 'America/Bogota';
  if v_local::time < v_day.opens_at or v_end::date <> v_local::date
      or v_end::time > v_day.closes_at
      or mod((extract(epoch from (v_local::time-v_day.opens_at))/60)::integer,60) <> 0 then
    raise exception 'El horario solicitado no pertenece a una jornada abierta';
  end if;
  if exists(select 1 from public.blocked_hours x where x.barber_id=p_barber_id
    and tstzrange(x.start_at,x.end_at,'[)') &&
        tstzrange(p_start_at,p_start_at+interval '1 hour','[)')) then
    raise exception 'Este horario fue bloqueado por el barbero';
  end if;
  if exists(select 1 from public.bookings where customer_phone=v_phone
       and created_at>now()-interval '60 seconds') then
    raise exception 'Espera un minuto antes de registrar otra cita';
  end if;
  if (select count(*) from public.bookings where customer_phone=v_phone
      and status='confirmed' and start_at>now()) >= 4 then
    raise exception 'Este numero ya tiene cuatro reservas pendientes; contacta a la barberia';
  end if;
  insert into public.bookings(barber_id,service_id,start_at,end_at,customer_name,customer_phone,
       service_name,barber_name,price_cop)
    values(p_barber_id,p_service_id,p_start_at,p_start_at+interval '1 hour',
      v_name,v_phone,v_service.name,v_barber.display_name,v_service.price_cop)
    returning id into v_id;
  return query select v_id,p_start_at,p_start_at+interval '1 hour',
    v_service.name,v_barber.display_name,v_service.price_cop;
exception when exclusion_violation then
  raise exception 'Este horario acaba de ser reservado. Escoge otro.';
end;
$$;

create or replace function public.admin_reschedule_booking(p_booking_id uuid,p_new_start timestamptz)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare current_booking public.bookings%rowtype;
begin
  if not public.is_admin() then raise exception 'Solo el propietario puede reagendar citas'; end if;
  select * into current_booking from public.bookings where id=p_booking_id for update;
  if not found or current_booking.status <> 'confirmed' then
    raise exception 'Solo puedes reagendar citas confirmadas';
  end if;
  if not exists (
    select 1 from public.available_slots(current_booking.barber_id,current_booking.service_id,
        (p_new_start at time zone 'America/Bogota')::date) a where a.start_at = p_new_start
  ) then
    raise exception 'El nuevo horario no esta disponible';
  end if;
  update public.bookings set start_at=p_new_start,
      end_at=p_new_start+interval '1 hour',updated_at=now()
    where id=p_booking_id;
exception when exclusion_violation then
  raise exception 'El nuevo horario acaba de quedar ocupado';
end;
$$;

-- Saber si la nueva funcionalidad esta instalada sin afectar el sistema actual.
create or replace function public.customer_management_ready()
returns boolean language sql stable set search_path = public, pg_temp as $$
  select true
$$;

-- Registra una cita y entrega el enlace secreto SOLO en la respuesta privada
-- al navegador del cliente. Nunca se incluye en el WhatsApp de la barberia.
create or replace function public.create_public_booking_secure(
  p_barber_id uuid,p_service_id uuid,p_start_at timestamptz,
  p_customer_name text,p_customer_phone text)
returns table(booking_id uuid,booked_start timestamptz,booked_end timestamptz,
              selected_service text,selected_barber text,final_price_cop integer,
              management_token text)
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_booking record; v_token text;
begin
  select * into strict v_booking from public.create_public_booking(
    p_barber_id,p_service_id,p_start_at,p_customer_name,p_customer_phone
  );
  v_token := replace(gen_random_uuid()::text,'-','') ||
             replace(gen_random_uuid()::text,'-','');
  update public.bookings b set management_token_hash=sha256(convert_to(v_token,'UTF8'))
    where b.id=v_booking.booking_id;
  return query select v_booking.booking_id,v_booking.booked_start,v_booking.booked_end,
    v_booking.selected_service,v_booking.selected_barber,
    v_booking.final_price_cop,v_token;
end;
$$;

-- Consulta unicamente la cita asociada a un secreto aleatorio no adivinable.
create or replace function public.customer_booking_info(p_booking_id uuid,p_management_token text)
returns table(booking_id uuid,barber_id uuid,service_id uuid,booked_start timestamptz,
              booked_end timestamptz,booking_status text,selected_barber text,
              selected_service text,final_price_cop integer,customer_name text,
              customer_phone text)
language sql stable security definer set search_path = public, pg_temp as $$
  select b.id,b.barber_id,b.service_id,b.start_at,b.end_at,b.status,
         b.barber_name,b.service_name,b.price_cop,b.customer_name,b.customer_phone
    from public.bookings b
   where b.id=p_booking_id
     and p_management_token ~ '^[0-9a-f]{64}$'
     and b.management_token_hash=sha256(convert_to(p_management_token,'UTF8'))
$$;

-- Cancelacion directa y atomica de esa cita; no toca las de otros clientes.
create or replace function public.customer_cancel_booking(p_booking_id uuid,p_management_token text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.bookings b
     set status='cancelled',cancelled_reason='Cancelada por el cliente',
         cancelled_by=null,updated_at=now()
   where b.id=p_booking_id and b.status='confirmed' and b.start_at>=now()+interval '2 hours'
     and p_management_token ~ '^[0-9a-f]{64}$'
     and b.management_token_hash=sha256(convert_to(p_management_token,'UTF8'));
  if not found then
    raise exception 'Solo puedes cancelar con al menos 2 horas de anticipacion, si el enlace es valido y la cita esta confirmada';
  end if;
end;
$$;

-- Reagendar: al menos 2 horas de aviso ANTES de la cita actual y
-- el nuevo turno tambien debe comenzar con al menos 2 horas de anticipacion.
create or replace function public.customer_reschedule_booking(
  p_booking_id uuid,p_management_token text,p_new_start timestamptz)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_booking public.bookings%rowtype;
begin
  select * into v_booking from public.bookings b
   where b.id=p_booking_id
     and p_management_token ~ '^[0-9a-f]{64}$'
     and b.management_token_hash=sha256(convert_to(p_management_token,'UTF8'))
   for update;
  if not found or v_booking.status <> 'confirmed' then
    raise exception 'No se puede reagendar: enlace incorrecto o cita no vigente';
  end if;
  if v_booking.start_at < now() + interval '2 hours' then
    raise exception 'Debes reagendar con al menos 2 horas antes de tu cita actual';
  end if;
  if p_new_start is null or p_new_start < now() + interval '2 hours' then
    raise exception 'Escoge una nueva hora con al menos 2 horas de anticipacion';
  end if;
  if p_new_start = v_booking.start_at then
    raise exception 'Escoge una hora distinta a la cita actual';
  end if;
  if not exists (
    select 1 from public.available_slots(v_booking.barber_id,v_booking.service_id,
      (p_new_start at time zone 'America/Bogota')::date) a
     where a.start_at = p_new_start
  ) then
    raise exception 'El nuevo horario no esta disponible';
  end if;
  update public.bookings b set start_at=p_new_start,
    end_at=p_new_start+interval '1 hour',updated_at=now()
    where b.id=p_booking_id;
exception when exclusion_violation then
  raise exception 'El nuevo horario acaba de quedar ocupado; escoge otro';
end;
$$;

-- RPC expuestas a visitantes: las escrituras exigen el secreto por reserva.
revoke all on function public.customer_management_ready() from public;
grant execute on function public.customer_management_ready() to anon,authenticated;
revoke all on function public.create_public_booking_secure(uuid,uuid,timestamptz,text,text) from public;
grant execute on function public.create_public_booking_secure(uuid,uuid,timestamptz,text,text) to anon,authenticated;
revoke all on function public.customer_booking_info(uuid,text) from public;
grant execute on function public.customer_booking_info(uuid,text) to anon,authenticated;
revoke all on function public.customer_cancel_booking(uuid,text) from public;
grant execute on function public.customer_cancel_booking(uuid,text) to anon,authenticated;
revoke all on function public.customer_reschedule_booking(uuid,text,timestamptz) from public;
grant execute on function public.customer_reschedule_booking(uuid,text,timestamptz) to anon,authenticated;

commit;
