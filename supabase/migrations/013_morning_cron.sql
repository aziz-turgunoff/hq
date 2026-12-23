-- HQ360 morning summary schedule: pg_cron calls the Edge Function morning-summary at 09:00 Asia/Tashkent
-- (04:00 UTC) and once more at 09:30 for anyone whose send failed (the function skips who already got one).
-- Needs the pg_cron and pg_net extensions and the vault secret hq_morning_cron_secret, which
-- `node tools/morning.mjs secret` creates together with the function secret MORNING_CRON_SECRET (same
-- value, never printed, never committed). Re-runnable: cron.schedule replaces a job of the same name.
-- On a plain Postgres without pg_cron (the local test container) only the function is created.
--
-- Rollback (comment only):
--   select cron.unschedule('hq-morning-summary'); select cron.unschedule('hq-morning-summary-retry');
--   drop function if exists public.hq_morning_kick();

-- Starts one run. Definer so cron (running as postgres) reads the secret from vault; nobody else may call it.
create or replace function public.hq_morning_kick() returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_secret text;
begin
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'hq_morning_cron_secret';
  if v_secret is null then
    raise exception 'hq_morning_kick: vault secret hq_morning_cron_secret is missing (node tools/morning.mjs secret)';
  end if;
  return net.http_post(
    url := 'https://svqldsxelocvsslgifpn.supabase.co/functions/v1/morning-summary',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-hq-cron', v_secret),
    timeout_milliseconds := 120000);
end;
$$;

revoke all on function public.hq_morning_kick() from public, anon, authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    raise notice '013: pg_cron is not available here; schedule skipped';
    return;
  end if;
  create extension if not exists pg_cron with schema pg_catalog;
  create extension if not exists pg_net with schema extensions;
  perform cron.schedule('hq-morning-summary', '0 4 * * *', 'select public.hq_morning_kick()');
  perform cron.schedule('hq-morning-summary-retry', '30 4 * * *', 'select public.hq_morning_kick()');
end
$$;
