-- Launch blockers Q03 and Q01 (decision: factory/briefs/2026-12-12-launch-blockers/decision.md). Forward only.
-- Q03 first: the claim skips deliveries whose person is no longer an active member, and email alerts get the same age
-- limit as text alerts. Q01 second: the notification and caller-text workers are scheduled, so the worker never runs
-- without Q03. Routing is not scheduled (its adapter is not connected; that step needs the owner).

-- ------------------------------------------------------------ Q03: notification_deliveries_claim_service
-- The same function as in 20261212020100_notifications.sql with two more skip rules before the pick. Grants unchanged.
create or replace function public.notification_deliveries_claim_service(p_limit integer)
returns setof public.notification_deliveries
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- A lease that ran out: we do not know whether it went out. Never sent again by the worker.
  update public.notification_deliveries set status = 'unknown', verify_code = null
  where status = 'sending' and locked_at < now() - interval '5 minutes';
  -- The person is no longer an active member of this business: nothing is sent to them.
  update public.notification_deliveries d set status = 'skipped', skip_reason = 'not_a_member', verify_code = null, locked_at = null
  where d.status = 'waiting'
    and not exists (select 1 from public.memberships m
                    where m.tenant_id = d.tenant_id and m.user_id = d.user_id and m.active);
  -- An alert that waited for hours is no longer news (6 hours for a text, 24 for an email); a verify code lives 10 minutes.
  update public.notification_deliveries set status = 'skipped', skip_reason = 'too_late', locked_at = null
  where status = 'waiting' and kind = 'alert'
    and ((channel = 'sms' and created_at < now() - interval '6 hours')
      or (channel = 'email' and created_at < now() - interval '24 hours'));
  update public.notification_deliveries set status = 'skipped', skip_reason = 'expired', verify_code = null, locked_at = null
  where status = 'waiting' and kind = 'verify_code' and created_at < now() - interval '10 minutes';

  return query
    with picked as (
      select d.id
      from public.notification_deliveries d
      where d.status = 'waiting' and d.next_attempt_at <= now()
      order by d.next_attempt_at, d.id
      limit least(greatest(coalesce(p_limit, 1), 1), 100)
      for update skip locked
    ), claimed as (
      update public.notification_deliveries d
      set status = 'sending', attempts = d.attempts + 1, locked_at = now()
      from picked
      where d.id = picked.id
      returning d.*
    )
    select * from claimed;
end;
$$;

revoke all on function public.notification_deliveries_claim_service(integer) from public, anon, authenticated;
grant execute on function public.notification_deliveries_claim_service(integer) to service_role;

-- ------------------------------------------------------------ Q01: job_invoke
-- The same function as in 20261212110000_billing_job_schedules.sql with '/api/jobs/notifications' and '/api/jobs/texts'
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
    '/api/jobs/billing-reconcile',
    '/api/jobs/notifications',
    '/api/jobs/texts'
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
  'S7, S5-F2, Q01: pg_cron calls this to POST one of our job routes; address and secret from Vault; null when not wired.';

-- ------------------------------------------------------------ schedules
-- cron.schedule with an existing name replaces that job, so this file can run again safely. Claims use skip locked, so
-- an overlapping run is safe. /api/jobs/routing is deliberately not scheduled (see the header).
select cron.schedule('oiee-notifications', '* * * * *',
  $c$select public.job_invoke('/api/jobs/notifications', 300000)$c$);
select cron.schedule('oiee-texts', '* * * * *',
  $c$select public.job_invoke('/api/jobs/texts', 300000)$c$);
