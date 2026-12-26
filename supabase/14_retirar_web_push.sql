-- Retiro de Web Push. No modifica citas, horarios, personal ni servicios.
select cron.alter_job(job_id := jobid, active := false)
from cron.job where jobname = 'aaron-barber-web-push';

revoke execute on function public.register_booking_push(uuid,text,text,text,text) from public, anon, authenticated;
