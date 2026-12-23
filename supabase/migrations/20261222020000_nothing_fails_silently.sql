-- An email or push whose worker died goes again; staff are told of calls or texts that could not be saved, per business,
-- and of an alert trigger that failed.

-- Copied whole from 20261218150000_claim_urgent_first.sql lines 2-62; only the first update is new.
create or replace function public.notification_deliveries_claim_service(p_limit integer, p_channels text[] default array['email', 'sms'])
returns setof public.notification_deliveries
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- A lease that ran out: the worker died. Email (the row id is the provider's key) and push (same topic) go again while tries are left; a text never does.
  update public.notification_deliveries
  set status = case when channel in ('email', 'push') and private.delivery_retry_delay(channel, attempts) is not null then 'waiting' else 'unknown' end,
      locked_at = null, verify_code = null
  where status = 'sending' and locked_at < now() - interval '5 minutes';
  update public.notification_deliveries set status = 'skipped', skip_reason = 'too_late', locked_at = null
  where status = 'waiting' and kind = 'alert' and channel = 'sms' and created_at < now() - interval '6 hours';
  update public.notification_deliveries set status = 'skipped', skip_reason = 'expired', verify_code = null, locked_at = null
  where status = 'waiting' and kind = 'verify_code' and created_at < now() - interval '10 minutes';
  -- Texts first (a skipped urgent text queues a fallback email), then email and push.
  update public.notification_deliveries d set status = 'skipped', skip_reason = 'not_a_member', verify_code = null, locked_at = null
  where d.status = 'waiting' and d.channel = 'sms'
    and not exists (select 1 from public.memberships m
                    where m.tenant_id = d.tenant_id and m.user_id = d.user_id and m.active);
  update public.notification_deliveries d set status = 'skipped', skip_reason = 'not_a_member', locked_at = null
  where d.status = 'waiting' and d.channel in ('email', 'push')
    and not exists (select 1 from public.memberships m
                    where m.tenant_id = d.tenant_id and m.user_id = d.user_id and m.active
                      and (d.channel <> 'push' or m.role in ('owner', 'manager')));
  update public.notification_deliveries d set status = 'skipped', skip_reason = 'too_late', locked_at = null
  from public.notifications n
  where d.status = 'waiting' and d.kind = 'alert' and d.channel = 'email'
    and n.tenant_id = d.tenant_id and n.id = d.notification_id and n.created_at < now() - interval '24 hours';
  update public.notification_deliveries d set status = 'skipped', skip_reason = 'too_late', locked_at = null
  from public.notifications n
  where d.status = 'waiting' and d.kind = 'alert' and d.channel = 'push'
    and n.tenant_id = d.tenant_id and n.id = d.notification_id and n.created_at < now() - interval '1 hour';

  return query
    with picked as (
      select d.id
      from public.notification_deliveries d
      where d.status = 'waiting' and d.next_attempt_at <= now()
        and d.channel = any (p_channels)
        and exists (select 1 from public.memberships m
                    where m.tenant_id = d.tenant_id and m.user_id = d.user_id and m.active
                      and (d.channel <> 'push' or m.role in ('owner', 'manager')))
        and (d.notification_id is null
             or exists (select 1 from public.notifications n
                        where n.tenant_id = d.tenant_id and n.id = d.notification_id
                          and n.created_at > now() - interval '24 hours'))
      order by (d.channel = 'sms') desc, d.next_attempt_at, d.id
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

revoke all on function public.notification_deliveries_claim_service(integer, text[]) from public, anon, authenticated;
grant execute on function public.notification_deliveries_claim_service(integer, text[]) to service_role;

-- Copied whole from 20261215100000_p58_followups.sql lines 36-103; only the alert inserts (and their comment) are new.
create or replace function public.ops_status_refresh_service()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_oldest integer;
  v_p95 integer;
  v_samples integer;
  v_bad boolean;
  v_tenant uuid;
  v_dead uuid[];
  v_delayed_tenants integer;
begin
  -- Oldest lane event row that is due now and still waiting (pending or failed with its retry time passed).
  select floor(extract(epoch from now() - min(next_attempt_at)))::integer into v_oldest
  from public.webhook_inbox
  where lane = 'event' and state in ('pending', 'failed') and next_attempt_at <= now();

  select count(*)::integer,
         round(percentile_cont(0.95) within group (order by extract(epoch from processed_at - received_at)))::integer
    into v_samples, v_p95
  from public.webhook_inbox
  where lane = 'event' and state = 'processed' and processed_at >= now() - interval '30 minutes';

  v_bad := coalesce(v_oldest, 0) > 300 or (v_samples >= 5 and coalesce(v_p95, 0) > 180);
  perform private.ops_apply_evaluation('global', null, v_bad, v_oldest, v_p95, v_samples);

  -- Tenants with a dead lane event row in the last 24 hours (a requeued row is pending again, so it drops out).
  select coalesce(array_agg(distinct tenant_id), '{}') into v_dead
  from public.webhook_inbox
  where lane = 'event' and state = 'dead' and tenant_id is not null and received_at >= now() - interval '24 hours';

  -- A dead row delays only its own business's snapshot (below), and a row with no business delays nobody, so the platform
  -- admin is told here, through the platform alert the billing jobs already email (kind billing_attention): one alert per
  -- business, provider, code and day. From the 6th business of one provider, code and day on, one ":many" alert instead, so
  -- the mail is not flooded. Stripe rows have their own alert (stripe_inbox_dead). A code word only: never the payload.
  insert into public.billing_alerts (kind, tenant_id, dedupe_key, result)
  select distinct 'billing_attention', case when d.n <= 5 then d.tenant_id end,
         'inbox_dead:' || d.provider || ':' || d.code || ':' || d.day
           || case when d.tenant_id is null then '' when d.n <= 5 then ':' || d.tenant_id::text else ':many' end, d.code
  from (select g.*, count(g.tenant_id) over (partition by g.provider, g.code, g.day) as n
        from (select distinct w.provider, w.tenant_id, x.code, to_char(w.received_at at time zone 'UTC', 'YYYY-MM-DD') as day
              from public.webhook_inbox w
              cross join lateral (select case when w.last_error ~ '^[a-z0-9_]{1,60}$' then w.last_error else 'dead' end as code) x
              where w.lane in ('event', 'reconcile') and w.state = 'dead' and w.provider <> 'stripe'
                -- Whole UTC days: with a sliding window the count would fall as rows age, and late mails would follow.
                and w.received_at >= (date_trunc('day', now() at time zone 'UTC') - interval '1 day') at time zone 'UTC') g) d
  on conflict (dedupe_key) do nothing;

  -- An alert trigger that failed let the save through and left only this audit line.
  insert into public.billing_alerts (kind, tenant_id, dedupe_key, result)
  select distinct 'billing_attention', null::uuid,
         'trigger_failed:' || coalesce(a.metadata ->> 'name', 'unknown') || ':' || coalesce(a.metadata ->> 'sqlstate', 'unknown') || ':'
           || to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD'), 'trigger_failed'
  from public.audit_log a
  where a.tenant_id is null and a.action = 'trigger.failed' and a.created_at >= now() - interval '24 hours'
  on conflict (dedupe_key) do nothing;

  foreach v_tenant in array v_dead loop
    perform private.ops_apply_evaluation('tenant:' || v_tenant::text, v_tenant, true, null, null, null);
  end loop;
  -- Tenants already on the snapshot that have no dead row now: a good evaluation.
  for v_tenant in
    select s.tenant_id from public.ops_status s
    where s.tenant_id is not null and not (s.tenant_id = any (v_dead))
  loop
    perform private.ops_apply_evaluation('tenant:' || v_tenant::text, v_tenant, false, null, null, null);
  end loop;

  select count(*)::integer into v_delayed_tenants from public.ops_status where tenant_id is not null and delayed;
  return jsonb_build_object(
    'global_delayed', coalesce((select delayed from public.ops_status where scope = 'global'), false),
    'bad', v_bad,
    'delayed_tenants', v_delayed_tenants);
end;
$$;
revoke all on function public.ops_status_refresh_service() from public, anon, authenticated;
grant execute on function public.ops_status_refresh_service() to service_role;

create index webhook_inbox_dead_idx on public.webhook_inbox (received_at) where state = 'dead';
