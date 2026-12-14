-- Run after deploying the Strategic Partner application and migrations 56–58.
-- In Supabase Vault, save the existing production CRON_SECRET as hirenest_cron_secret.
begin;

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

do $$
begin
  if not exists (
    select 1 from vault.decrypted_secrets
    where name = 'hirenest_cron_secret' and nullif(btrim(decrypted_secret), '') is not null
  ) then
    raise exception 'Add the production CRON_SECRET to Supabase Vault as hirenest_cron_secret before scheduling reminders.';
  end if;
end;
$$;

select cron.schedule(
  'hirenest-vendor-sla-reminders',
  '*/5 * * * *',
  $job$
  select net.http_get(
    url := 'https://os.hirenestworkforce.com/api/alerts/run?job=vendor_sla',
    headers := jsonb_build_object('Authorization', 'Bearer ' || btrim(decrypted_secret)),
    timeout_milliseconds := 60000
  )
  from vault.decrypted_secrets
  where name = 'hirenest_cron_secret' and nullif(btrim(decrypted_secret), '') is not null
  limit 1;
  $job$
) as job_id;

commit;
