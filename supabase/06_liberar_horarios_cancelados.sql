-- Aaron Barber Job | Reparacion de horas que siguen ocupadas despues de cancelar.
-- Ejecutar en Supabase SQL Editor como propietario de la base de datos.
-- NO borra citas, clientes, personal, bloqueos ni jornadas.
-- Puede ejecutarse nuevamente si es necesario.

begin;

-- Unicamente las citas CONFIRMADAS deben impedir reservas simultaneas.
-- Algunas instalaciones antiguas conservan una restriccion sin este filtro.
create extension if not exists btree_gist;

do $$
declare
  v_definition text;
begin
  select pg_get_constraintdef(c.oid)
    into v_definition
    from pg_constraint c
   where c.conrelid = 'public.bookings'::regclass
     and c.conname = 'bookings_no_overlap';

  if v_definition is null
     or v_definition not ilike '%WHERE%'
     or v_definition not ilike '%status%'
     or v_definition not ilike '%confirmed%' then
    if v_definition is not null then
      alter table public.bookings drop constraint bookings_no_overlap;
    end if;

    alter table public.bookings add constraint bookings_no_overlap
      exclude using gist (
        barber_id with =,
        tstzrange(start_at, end_at, '[)') with &&
      ) where (status = 'confirmed');
  end if;
end;
$$;

-- Se vuelve a instalar la consulta de horas libres, para corregir proyectos
-- que tengan una version antigua aun contando citas canceladas como ocupadas.
create or replace function public.available_slots(
  p_barber_id uuid, p_service_id uuid, p_day date
)
returns table(start_at timestamptz)
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_day public.work_days%rowtype;
  v_open timestamptz;
  v_close timestamptz;
begin
  if p_day < (now() at time zone 'America/Bogota')::date
     or p_day > (now() at time zone 'America/Bogota')::date + 60 then
    return;
  end if;

  if not exists (select 1 from public.services s where s.id = p_service_id and s.active)
     or not exists (select 1 from public.barbers br where br.id = p_barber_id and br.active) then
    return;
  end if;

  select * into v_day
    from public.work_days d
   where d.barber_id = p_barber_id
     and d.work_date = p_day
     and not d.is_day_off;

  if not found then return; end if;

  v_open := (p_day + v_day.opens_at) at time zone 'America/Bogota';
  v_close := (p_day + v_day.closes_at) at time zone 'America/Bogota';
  if v_close - v_open < interval '1 hour' then return; end if;

  return query
  select slot.start_at
    from generate_series(v_open, v_close - interval '1 hour', interval '1 hour')
      as slot(start_at)
   where slot.start_at >= now() + interval '10 minutes'
     and not exists (
       select 1
         from public.bookings b
        where b.barber_id = p_barber_id
          and b.status = 'confirmed'
          and tstzrange(b.start_at, b.end_at, '[)') &&
              tstzrange(slot.start_at, slot.start_at + interval '1 hour', '[)')
     )
     and not exists (
       select 1
         from public.blocked_hours x
        where x.barber_id = p_barber_id
          and tstzrange(x.start_at, x.end_at, '[)') &&
              tstzrange(slot.start_at, slot.start_at + interval '1 hour', '[)')
     )
   order by slot.start_at;
end;
$$;

-- Sin privilegios de escritura sobre reservas para los visitantes.
revoke all on function public.available_slots(uuid, uuid, date) from public;
grant execute on function public.available_slots(uuid, uuid, date) to anon, authenticated;

commit;

-- DIAGNOSTICO NO DESTRUCTIVO: el filtro debe decir WHERE (status = 'confirmed').
select pg_get_constraintdef(c.oid) as restriccion_vigente
  from pg_constraint c
 where c.conrelid = 'public.bookings'::regclass
   and c.conname = 'bookings_no_overlap';

-- Las citas canceladas se conservan como historial pero no ocupan horas.
select status, count(*) as cantidad
  from public.bookings
 group by status
 order by status;

-- Para las ultimas citas futuras canceladas, indica por que una hora
-- podria seguir sin aparecer (sin exponer telefonos ni nombres de clientes).
select b.barber_name as barbero,
       (b.start_at at time zone 'America/Bogota') as hora_local,
       exists (
         select 1 from public.bookings c
          where c.id <> b.id and c.barber_id = b.barber_id
            and c.status = 'confirmed'
            and tstzrange(c.start_at, c.end_at, '[)') &&
                tstzrange(b.start_at, b.end_at, '[)')
       ) as ocupada_por_otra_cita,
       exists (
         select 1 from public.blocked_hours h
          where h.barber_id = b.barber_id
            and tstzrange(h.start_at, h.end_at, '[)') &&
                tstzrange(b.start_at, b.end_at, '[)')
       ) as bloqueada_manualmente,
       exists (
         select 1 from public.work_days d
          where d.barber_id = b.barber_id
            and d.work_date = (b.start_at at time zone 'America/Bogota')::date
            and not d.is_day_off
            and (b.start_at at time zone 'America/Bogota')::time >= d.opens_at
            and (b.end_at at time zone 'America/Bogota')::time <= d.closes_at
       ) as jornada_abierta,
       exists (
         select 1 from public.available_slots(
           b.barber_id, b.service_id,
           (b.start_at at time zone 'America/Bogota')::date
         ) slot where slot.start_at = b.start_at
       ) as turno_reservable_ahora
  from public.bookings b
 where b.status = 'cancelled' and b.start_at > now()
 order by b.updated_at desc
 limit 15;
