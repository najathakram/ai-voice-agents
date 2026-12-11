-- S7 B3 | Ops status: one calm snapshot of "are new calls arriving late", staff metrics, inbox purge.
--
-- Decision: factory/briefs/2026-12-11-s7/decision.md ("Status"). Rules mirrored in src/modules/ops/thresholds.ts
-- (change one, change the other):
--  * bad evaluation: oldest due lane `event` row older than 300 s, OR lag P95 (processed_at - received_at, lane
--    event, last 30 minutes) above 180 s with at least 5 samples.
--  * Delayed after 2 consecutive bad evaluations, cleared after 2 consecutive good ones (hysteresis counters live
--    in the snapshot, so a page view never computes a percentile).
--  * A tenant is also bad while it has a lane `event` dead row received in the last 24 hours. A dead row with no
--    tenant delays no tenant.
--  * Tenants see delayed and since only. Staff metrics are aggregates and need the platform admin check.
--  * Processed inbox rows older than 30 days are purged (Svix retries end after about 27 hours).
-- Forward only. Every function sets search_path = '' and is revoked from public, anon and authenticated except
-- the two named below.

-- ---------------------------------------------------------------- snapshot
create table public.ops_status (
  scope text primary key check (scope = 'global' or scope like 'tenant:%'),
  tenant_id uuid references public.tenants (id) on delete cascade,
  delayed boolean not null default false,
  bad_streak integer not null default 0 check (bad_streak >= 0),
  good_streak integer not null default 0 check (good_streak >= 0),
  since timestamptz,
  oldest_due_seconds integer,
  lag_p95_seconds integer,
  lag_samples integer,
  evaluated_at timestamptz not null default now(),
  check ((scope = 'global') = (tenant_id is null)),
  check (tenant_id is null or scope = 'tenant:' || tenant_id::text)
);
alter table public.ops_status enable row level security;
revoke all on public.ops_status from anon, authenticated;
-- No policies: only the service role (and the definer functions below) read or write the snapshot.

-- Calls that never got a full snapshot, read by sort_at (staff metrics and the reconcile repair pass).
create index calls_no_full_snapshot_idx on public.calls (sort_at) where not has_full_snapshot;

-- ---------------------------------------------------------------- one hysteresis step
-- Reads the scope's row (creating it on the first bad evaluation), applies one evaluation and writes it back.
-- A tenant row that is back to normal is deleted so the table holds only tenants that need a look.
create or replace function private.ops_apply_evaluation(
  p_scope text, p_tenant_id uuid, p_bad boolean,
  p_oldest integer, p_p95 integer, p_samples integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.ops_status;
  v_bad integer;
  v_good integer;
  v_delayed boolean;
  v_since timestamptz;
begin
  select * into v from public.ops_status where scope = p_scope for update;
  if not found then
    if not p_bad and p_tenant_id is not null then
      return;
    end if;
    v.delayed := false; v.bad_streak := 0; v.good_streak := 0; v.since := null;
  end if;

  if p_bad then
    v_bad := v.bad_streak + 1;
    v_good := 0;
    v_delayed := v.delayed or v_bad >= 2;
  else
    v_bad := 0;
    v_good := v.good_streak + 1;
    v_delayed := v.delayed and v_good < 2;
  end if;
  v_since := case when v_delayed and not v.delayed then now()
                  when v_delayed then v.since
                  else null end;

  if p_tenant_id is not null and not v_delayed and v_bad = 0 and v_good >= 2 then
    delete from public.ops_status where scope = p_scope;
    return;
  end if;

  insert into public.ops_status as o
    (scope, tenant_id, delayed, bad_streak, good_streak, since, oldest_due_seconds, lag_p95_seconds, lag_samples, evaluated_at)
  values (p_scope, p_tenant_id, v_delayed, v_bad, v_good, v_since, p_oldest, p_p95, p_samples, now())
  on conflict (scope) do update
    set delayed = excluded.delayed, bad_streak = excluded.bad_streak, good_streak = excluded.good_streak,
        since = excluded.since, oldest_due_seconds = excluded.oldest_due_seconds,
        lag_p95_seconds = excluded.lag_p95_seconds, lag_samples = excluded.lag_samples,
        evaluated_at = excluded.evaluated_at;
end;
$$;

-- ---------------------------------------------------------------- refresh (the ops job, every minute)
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

-- ---------------------------------------------------------------- tenant read
-- A member reads whether new calls are late for their own business, nothing else. Another tenant's id, an unknown
-- id and a non-member all get the same error.
create or replace function public.ops_tenant_status(p_tenant_id uuid)
returns table (delayed boolean, since timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_tenant_id is null or not private.is_member(p_tenant_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
  select coalesce(bool_or(s.delayed), false), min(s.since) filter (where s.delayed)
  from public.ops_status s
  where s.scope = 'global' or s.scope = 'tenant:' || p_tenant_id::text;
end;
$$;

-- ---------------------------------------------------------------- staff metrics (aggregates only)
create or replace function private.ops_metrics()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'generated_at', now(),
    'delayed', coalesce((select delayed from public.ops_status where scope = 'global'), false),
    'delayed_tenants', (select count(*) from public.ops_status where tenant_id is not null and delayed),
    'evaluated_at', (select evaluated_at from public.ops_status where scope = 'global'),
    'lag', (
      select jsonb_build_object(
        'samples', count(*),
        'p50_seconds', round(percentile_cont(0.5) within group (order by extract(epoch from processed_at - received_at))::numeric, 1),
        'p95_seconds', round(percentile_cont(0.95) within group (order by extract(epoch from processed_at - received_at))::numeric, 1))
      from public.webhook_inbox
      where lane = 'event' and state = 'processed' and processed_at >= now() - interval '30 minutes'),
    'lanes', coalesce((
      select jsonb_object_agg(l.lane, jsonb_build_object(
        'failed', l.failed, 'dead', l.dead, 'pending', l.pending,
        'oldest_due_seconds', l.oldest_due))
      from (
        select lane,
               count(*) filter (where state = 'failed') as failed,
               count(*) filter (where state = 'dead') as dead,
               count(*) filter (where state = 'pending') as pending,
               floor(extract(epoch from now() - min(next_attempt_at)
                 filter (where state in ('pending', 'failed') and next_attempt_at <= now())))::integer as oldest_due
        from public.webhook_inbox
        where state <> 'processed'
        group by lane) l), '{}'::jsonb),
    'calls_without_full_snapshot_1h', (
      select count(*) from public.calls where not has_full_snapshot and sort_at <= now() - interval '1 hour'),
    'reconcile', jsonb_build_object(
      'never_ran', not exists (select 1 from public.provider_sync_state where provider = 'phonic' and last_run_at is not null),
      'projects', coalesce((
        select jsonb_agg(jsonb_build_object(
          'scope', s.scope,
          'cursor_age_seconds', floor(extract(epoch from now() - s.cursor_at))::integer,
          'last_run_age_seconds', floor(extract(epoch from now() - s.last_run_at))::integer,
          -- Short outcome word written by the reconcile run.
          'last_result', s.last_result,
          -- Conversations the last reconcile run skipped because their agent is not mapped to a business.
          'unmapped', s.last_unmapped)
          order by s.scope)
        from public.provider_sync_state s
        where s.provider = 'phonic' and s.scope like 'conversations:%'), '[]'::jsonb),
      'rows_waiting', (select count(*) from public.webhook_inbox
                       where lane = 'reconcile' and state in ('pending', 'failed'))),
    'recording_jobs', jsonb_build_object(
      'pending', (select count(*) from public.webhook_inbox
                  where lane = 'job' and event_type = 'recording.copy' and state in ('pending', 'failed', 'processing')),
      'dead', (select count(*) from public.webhook_inbox
               where lane = 'job' and event_type = 'recording.copy' and state = 'dead'),
      -- The provider link lasts one day: staff are warned after one hour of waiting.
      'oldest_seconds', (select floor(extract(epoch from now() - min(received_at)))::integer from public.webhook_inbox
                         where lane = 'job' and event_type = 'recording.copy' and state in ('pending', 'failed', 'processing')),
      'warn', coalesce((select min(received_at) <= now() - interval '1 hour' from public.webhook_inbox
                        where lane = 'job' and event_type = 'recording.copy' and state in ('pending', 'failed', 'processing')), false)),
    -- Not measured until a tool call table exists: null means "Not measured yet", never zero.
    'tool_call_p95_seconds', null
  );
$$;

create or replace function public.ops_metrics_admin()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return private.ops_metrics();
end;
$$;

-- For the outside monitor route (service role, no signed-in user).
create or replace function public.ops_metrics_service()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select private.ops_metrics();
$$;

-- ---------------------------------------------------------------- purge
-- Deletes processed inbox rows older than p_days (default 30). Dead and failed rows are never touched.
create or replace function public.ops_purge_inbox_service(p_days integer default 30)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.webhook_inbox
  where state = 'processed' and processed_at < now() - make_interval(days => greatest(p_days, 1));
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------- grants
revoke all on function private.ops_apply_evaluation(text, uuid, boolean, integer, integer, integer) from public, anon, authenticated;
revoke all on function private.ops_metrics() from public, anon, authenticated;
revoke all on function public.ops_status_refresh_service() from public, anon, authenticated;
revoke all on function public.ops_tenant_status(uuid) from public, anon, authenticated;
revoke all on function public.ops_metrics_admin() from public, anon, authenticated;
revoke all on function public.ops_metrics_service() from public, anon, authenticated;
revoke all on function public.ops_purge_inbox_service(integer) from public, anon, authenticated;
grant execute on function public.ops_status_refresh_service() to service_role;
grant execute on function public.ops_metrics_service() to service_role;
grant execute on function public.ops_purge_inbox_service(integer) to service_role;
grant execute on function public.ops_tenant_status(uuid) to authenticated;
grant execute on function public.ops_metrics_admin() to authenticated;
