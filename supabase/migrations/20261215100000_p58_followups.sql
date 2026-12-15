-- P58 follow-ups.
--  (a) public.visits_booked: the one count of "visits the receptionist booked" for a period (a visit made by the receptionist that
--      was ever confirmed; the audit row is the proof, not the status it has now). The Calls "Last 7 days" strip reads it. The weekly
--      pilot review keeps the same predicate inline (pilot_review, 20261213060100); keep the two equal.
--  (d) One approved price per service and start date, enforced by the database. Approving already retires the other approved rule
--      in the same transaction; this makes a race or a hand-made row fail instead of leaving two.
--  (g) A dead row in the reconcile lane (our own polling) raises the same one-per-day platform alert as a dead live event.

-- ---------------------------------------------------------------- (a)
create or replace function public.visits_booked(p_tenant_id uuid, p_from timestamptz, p_to timestamptz)
returns bigint
language sql
stable
security invoker
set search_path = ''
as $$
  select count(*) from public.appointments a
  where a.tenant_id = p_tenant_id and a.created_by_kind = 'receptionist' and a.created_at >= p_from and a.created_at < p_to
    and exists (select 1 from public.audit_log al where al.tenant_id = p_tenant_id and al.action = 'appointment.confirmed'
                  and al.resource_id = a.id::text);
$$;
revoke all on function public.visits_booked(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.visits_booked(uuid, timestamptz, timestamptz) to authenticated, service_role;

-- ---------------------------------------------------------------- (d)
-- Rules approved twice before approve retired the older one: keep the newest approved, retire the rest (the one move the guard allows).
update public.pricing_rules r set status = 'retired'
where r.status = 'approved' and exists (
  select 1 from public.pricing_rules n
  where n.tenant_id = r.tenant_id and n.service_key = r.service_key and n.valid_from = r.valid_from and n.status = 'approved'
    and (n.approved_at, n.id) > (r.approved_at, r.id));
create unique index pricing_rules_one_approved_uidx on public.pricing_rules (tenant_id, service_key, valid_from)
  where status = 'approved';

-- ---------------------------------------------------------------- (g)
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

  -- A dead row that never got a business (in the live lane or the reconcile lane: an unmapped agent, a payload that does not parse, a conversation the call row never
  -- followed, a text for a number nobody owns) delays no tenant, so the platform admin is told instead, through
  -- the platform alert the billing jobs already email (kind billing_attention). One alert per provider, code and day (the dedupe
  -- key), not per row, so stray posts to the webhook cannot flood the mail and delay the real Stripe alerts. Stripe rows have
  -- their own alert (stripe_inbox_dead). A code word only: never the payload (it is scrubbed when dead).
  insert into public.billing_alerts (kind, tenant_id, dedupe_key, result)
  select distinct 'billing_attention', null::uuid,
         'inbox_dead:' || w.provider || ':' || x.code || ':' || to_char(w.received_at at time zone 'UTC', 'YYYY-MM-DD'), x.code
  from public.webhook_inbox w
  cross join lateral (select case when w.last_error ~ '^[a-z0-9_]{1,60}$' then w.last_error else 'dead' end as code) x
  where w.lane in ('event', 'reconcile') and w.state = 'dead' and w.tenant_id is null and w.provider <> 'stripe'
    and w.received_at >= now() - interval '24 hours'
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
