-- Aaron Barber Job | Verificar recordatorios sin SELECT directo sobre bookings.
-- Solo service_role puede pedir esta comprobacion.
-- La funcion no expone datos de clientes: devuelve únicamente true/false.
create or replace function public.booking_push_claim_is_current(
  p_booking_id uuid,
  p_start_at timestamptz
) returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.bookings b
    where b.id=p_booking_id
      and b.status='confirmed'
      and b.start_at=p_start_at
      and b.start_at>now()
  );
$$;
revoke all on function public.booking_push_claim_is_current(uuid,timestamptz)
  from public,anon,authenticated;
grant execute on function public.booking_push_claim_is_current(uuid,timestamptz)
  to service_role;
