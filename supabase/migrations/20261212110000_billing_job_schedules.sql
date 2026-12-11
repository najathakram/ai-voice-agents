-- S5-F2: schedule the two billing job routes through pg_cron, the way 20261212060000_job_schedules.sql schedules the rest.
-- Decision: factory/briefs/2026-12-11-s5/decision.md (heartbeats, "Reconcile and heartbeat"); wiring: ADR-005 "Wiring".
--
-- Forward only (20261212060000 is immutable, so job_invoke is replaced here with its two new paths and nothing else
-- changed). Nothing here holds a secret or an address: with neither Vault secret stored (local, CI, an environment not
-- yet wired) every scheduled call does nothing, exactly as for the S7 jobs. Scheduling moves no money by itself: the
-- billing routes act only on plan config (overage_mode 'off' and refund_mode 'approve' by default) and need Stripe
-- test keys, and a refund still needs a platform admin's approval.

-- ------------------------------------------------------------ job_invoke
-- The same function as in 20261212060000_job_schedules.sql with '/api/jobs/billing' and '/api/jobs/billing-reconcile'
-- added to the list of callable paths. The address and secret still come from Vault, never from the caller.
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
    '/api/jobs/scheduling',
    '/api/jobs/billing',
    '/api/jobs/billing-reconcile'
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
  'S7, S5-F2: pg_cron calls this to POST one of our job routes; address and secret from Vault; null when not wired.';

-- ------------------------------------------------------------ schedules
-- cron.schedule with an existing name replaces that job, so this file can run again safely.
-- The billing job (usage booking, usage alerts, overage close, D4 refund steps, lapse alerts) runs every 15 minutes: that
-- is BILLING_JOB_INTERVAL_MINUTES in src/modules/billing/reconcile.ts, and the reconcile job calls it stale after twice that.
select cron.schedule('oiee-billing', '*/15 * * * *',
  $c$select public.job_invoke('/api/jobs/billing', 300000)$c$);
-- The Stripe reconcile sweep and its heartbeat run hourly (BILLING_RECONCILE_INTERVAL_MINUTES = 60), at :37 so it does
-- not start with the hourly maintenance job (:17) or the every-15-minutes billing job (:00, :15, :30, :45).
select cron.schedule('oiee-billing-reconcile', '37 * * * *',
  $c$select public.job_invoke('/api/jobs/billing-reconcile', 300000)$c$);
