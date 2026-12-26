-- Web Push retirado el 26-12-2026. No volver a programar el envío.
select cron.alter_job(job_id := jobid, active := false)
from cron.job where jobname = 'aaron-barber-web-push';
