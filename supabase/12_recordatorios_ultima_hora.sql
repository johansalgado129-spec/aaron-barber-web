-- Aaron Barber Job. Recordatorios de 2 h y reservas de ultima hora.
-- Corrige las citas cuyo aviso de 2 h ya habia pasado al reservar.
-- Se conserva el envio unico por fecha/hora, la seguridad y los reintentos.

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

