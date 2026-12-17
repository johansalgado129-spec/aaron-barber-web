-- Aaron Barber Job | Horarios continuos de 10:00 a 20:00 (Colombia)
-- Este script NO elimina citas ni modifica jornadas personalizadas existentes.
-- La limpieza de reservas de prueba fue una operacion puntual y no se automatiza.
--
-- El cliente puede reservar dentro de los 60 dias siguientes.
-- La tarea diaria crea los dias nuevos y respeta los cambios de cada barbero.
-- Es importante que "Cerrar turnos" marque is_day_off=true,
-- en lugar de borrar la fila (implementado en assets/app.js).

alter table public.work_days
  alter column opens_at set default '10:00'::time,
  alter column closes_at set default '20:00'::time;

-- Crear solo los dias que no existen. Los personalizados permanecen intactos.
insert into public.work_days
  (barber_id,work_date,is_day_off,opens_at,closes_at)
select b.id,
       (now() at time zone 'America/Bogota')::date + n.day_offset,
       false, '10:00'::time, '20:00'::time
from public.barbers b
cross join generate_series(0,60) as n(day_offset)
where b.active
on conflict (barber_id,work_date) do nothing;

create extension if not exists pg_cron with schema pg_catalog;

-- 05:05 UTC = 00:05 America/Bogota, fecha colombiana sin horario de verano.
-- Se crea un dia nuevo cada noche sin sobrescribir cierres o cambios propios.
select cron.schedule(
  'aaron-barber-reponer-horarios',
  '5 5 * * *',
  $job$
    insert into public.work_days
      (barber_id,work_date,is_day_off,opens_at,closes_at)
    select b.id,
           (now() at time zone 'America/Bogota')::date + n.day_offset,
           false, '10:00'::time, '20:00'::time
    from public.barbers b
    cross join generate_series(0,60) as n(day_offset)
    where b.active
    on conflict (barber_id,work_date) do nothing;
  $job$
);

select jobname,schedule,active from cron.job
where jobname='aaron-barber-reponer-horarios';
