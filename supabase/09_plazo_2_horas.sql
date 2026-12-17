-- Aaron Barber Job | Permitir cancelacion y reprogramacion con un minimo de 2 horas.
-- Ejecucion segura en Supabase SQL Editor, una sola consulta.
-- Solo actualiza dos funciones existentes, no borra datos ni altera reservas.
-- Las operaciones de administracion conservan sus permisos actuales.
begin;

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

revoke all on function public.customer_cancel_booking(uuid,text) from public;
grant execute on function public.customer_cancel_booking(uuid,text) to anon,authenticated;
revoke all on function public.customer_reschedule_booking(uuid,text,timestamptz) from public;
grant execute on function public.customer_reschedule_booking(uuid,text,timestamptz) to anon,authenticated;

commit;

-- Confirmacion: dos funciones instaladas con el margen de 2 horas.
select p.proname as funcion,
  position('2 hours' in pg_get_functiondef(p.oid)) > 0 as usa_dos_horas
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public'
  and p.proname in ('customer_cancel_booking','customer_reschedule_booking')
order by p.proname;
