-- Aaron Barber Job: turnos de reserva de 60 minutos, independientemente
-- de la duracion real del servicio. No altera precios ni citas existentes.
-- Ejecutar en el SQL Editor de Supabase con rol postgres.
begin;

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
    raise exception 'Revisa nombre y teléfono antes de confirmar la cita';
  end if;
  if p_start_at is null or p_start_at < now()+interval '10 minutes' then
    raise exception 'Esta hora ya no se encuentra disponible';
  end if;
  v_local := p_start_at at time zone 'America/Bogota';
  if v_local::date > (now() at time zone 'America/Bogota')::date + 60
     or v_local::date < (now() at time zone 'America/Bogota')::date then
    raise exception 'Solo se permiten reservas para los próximos 60 días';
  end if;
  select * into v_service from public.services where id=p_service_id and active;
  if not found then raise exception 'El servicio ya no está disponible'; end if;
  select * into v_barber from public.barbers where id=p_barber_id and active;
  if not found then raise exception 'El barbero ya no está disponible'; end if;
  select * into v_day from public.work_days
    where barber_id=p_barber_id and work_date=v_local::date and not is_day_off;
  if not found then raise exception 'El barbero no abrió turnos para este día'; end if;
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
    raise exception 'Este número ya tiene cuatro reservas pendientes; contacta a la barbería';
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
    raise exception 'El nuevo horario no está disponible';
  end if;
  update public.bookings set start_at=p_new_start,
      end_at=p_new_start+interval '1 hour',updated_at=now()
    where id=p_booking_id;
exception when exclusion_violation then
  raise exception 'El nuevo horario acaba de quedar ocupado';
end;
$$;

commit;
