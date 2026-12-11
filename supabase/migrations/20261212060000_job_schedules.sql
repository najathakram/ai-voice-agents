-- S7 B3 (held part) and P26 owner answer 3: pg_cron plus pg_net call our job routes.
-- Decision: factory/briefs/2026-12-11-s7/decision.md; ADR-005 docs/adr/ADR-005-durable-jobs.md.
--
-- Forward only. Nothing here holds a secret or an address. Each environment is wired by an operator who
-- stores two Vault secrets (see ADR-005 "Wiring"):
--   oiee_job_base_url       the deployed origin, for example https://staging.example.test (no path)
--   oiee_job_runner_secret  the same value as the app's JOB_RUNNER_SECRET
-- With neither secret stored (local, CI, an environment not yet wired) every scheduled call does nothing.
-- With only one, or a base address that is not https (or a local http host), the call raises, so the
-- cron run shows as failed instead of passing quietly.

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- ------------------------------------------------------------ job_invoke
-- Posts to one of our own job routes with Bearer JOB_RUNNER_SECRET. Only the paths listed here can be
-- called; the address and secret come from Vault, never from the caller. Returns the pg_net request id,
-- or null when this environment is not wired.
create or replace function public.job_invoke(p_path text, p_timeout_ms integer default 300000)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_base text;
  v_secret text;
begin
  if p_path is null or p_path not in (
    '/api/jobs/process-inbox',
    '/api/jobs/recordings',
    '/api/jobs/ops',
    '/api/jobs/reconcile',
    '/api/jobs/maintenance',
    '/api/jobs/scheduling'
  ) then
    raise exception 'job_invoke: unknown job path' using errcode = '22023';
  end if;

  if to_regclass('vault.decrypted_secrets') is null then
    return null;
  end if;

  select max(case when s.name = 'oiee_job_base_url' then s.decrypted_secret end),
         max(case when s.name = 'oiee_job_runner_secret' then s.decrypted_secret end)
    into v_base, v_secret
    from vault.decrypted_secrets s
   where s.name in ('oiee_job_base_url', 'oiee_job_runner_secret');

  -- Trim spaces, tabs and line breaks a paste may carry.
  v_base := nullif(regexp_replace(coalesce(v_base, ''), '^\s+|\s+$', '', 'g'), '');
  v_secret := nullif(regexp_replace(coalesce(v_secret, ''), '^\s+|\s+$', '', 'g'), '');

  if v_base is null and v_secret is null then
    return null;
  end if;
  if v_base is null or v_secret is null then
    raise exception 'job_invoke: only one of the two job secrets is stored' using errcode = '22023';
  end if;

  v_base := regexp_replace(v_base, '/$', '');
  if v_base !~* '^https://[a-z0-9.-]+(:[0-9]{1,5})?$'
     and v_base !~* '^http://(localhost|127\.0\.0\.1|host\.docker\.internal)(:[0-9]{1,5})?$' then
    raise exception 'job_invoke: the job base address must be https with no path' using errcode = '22023';
  end if;

  return net.http_post(
    url := v_base || p_path,
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_secret
    ),
    timeout_milliseconds := least(greatest(coalesce(p_timeout_ms, 300000), 1000), 330000)
  );
end;
$$;

revoke all on function public.job_invoke(text, integer) from public, anon, authenticated, service_role;

comment on function public.job_invoke(text, integer) is
  'S7: pg_cron calls this to POST one of our job routes; address and secret from Vault; null when not wired.';

-- ------------------------------------------------------------ schedules
-- cron.schedule with an existing name replaces that job, so this file can run again safely.
select cron.schedule('oiee-process-inbox', '* * * * *',
  $c$select public.job_invoke('/api/jobs/process-inbox', 300000)$c$);
select cron.schedule('oiee-recordings', '* * * * *',
  $c$select public.job_invoke('/api/jobs/recordings', 330000)$c$);
select cron.schedule('oiee-ops', '* * * * *',
  $c$select public.job_invoke('/api/jobs/ops', 300000)$c$);
select cron.schedule('oiee-reconcile', '*/5 * * * *',
  $c$select public.job_invoke('/api/jobs/reconcile', 90000)$c$);
select cron.schedule('oiee-scheduling', '* * * * *',
  $c$select public.job_invoke('/api/jobs/scheduling', 300000)$c$);
select cron.schedule('oiee-maintenance', '17 * * * *',
  $c$select public.job_invoke('/api/jobs/maintenance', 300000)$c$);
-- pg_cron keeps a row per run (about 6,100 a day here) and never purges them; keep 7 days, including runs
-- that never recorded an end time.
select cron.schedule('oiee-cron-history-purge', '41 3 * * *',
  $c$delete from cron.job_run_details where coalesce(end_time, start_time) < now() - interval '7 days'$c$);

-- ------------------------------------------------------------ net tables
-- pg_net grants its schema to PUBLIC, and net.http_request_queue holds the Authorization header until the
-- request is sent. The net schema is not exposed through the Data API (supabase/config.jsonc api.schemas;
-- tests/unit/job-schedules-exposure.test.ts); that is the wall relied on. The revoke below is best effort and
-- may change nothing where the access comes through PUBLIC or another grantor.
do $$
begin
  revoke all on table net.http_request_queue, net._http_response from anon, authenticated;
exception when insufficient_privilege or undefined_table then
  raise notice 'job_schedules: could not revoke net table access from the API roles';
end
$$;
