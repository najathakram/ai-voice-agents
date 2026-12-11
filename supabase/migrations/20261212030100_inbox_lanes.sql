-- S7 B1 | Durable jobs: lanes on the one queue, a fence token on every claim, insert-if-absent, reconcile cursor.
--
-- Decision: factory/briefs/2026-12-11-s7/decision.md (ADR-005). webhook_inbox stays the only queue.
--  * lane: `event` (live webhooks), `reconcile` (rows our own polling wrote), `job` (copy and recheck jobs).
--    The two-argument claim returns lane `event` only, so a job row can never reach the webhook parser.
--  * claim_token: set on every claim; complete and fail must present it. A worker whose lease ran out
--    cannot settle a row another worker now owns.
--  * inbox_enqueue_if_absent: insert, never update. Nothing automatic revives a dead row.
--  * Forward only. Old complete/fail/enqueue signatures are replaced (their callers pass the token).

-- ---------------------------------------------------------------- columns and indexes
alter table public.webhook_inbox
  add column lane text not null default 'event' check (lane in ('event', 'reconcile', 'job')),
  add column claim_token uuid;

create index webhook_inbox_lane_ready_idx on public.webhook_inbox (lane, next_attempt_at)
  where state in ('pending', 'failed');
create index webhook_inbox_processed_idx on public.webhook_inbox (processed_at)
  where state = 'processed';

-- Reconcile cursor: the start of the slice being read and the page cursor inside it.
alter table public.provider_sync_state
  add column slice_start timestamptz,
  add column page_cursor text,
  add column last_unmapped integer,
  add column slice_matched boolean not null default false;

-- ---------------------------------------------------------------- claim
-- Three-argument form: one lane, optionally one event type (a route that owns one job type claims only that).
create or replace function public.inbox_claim(
  p_batch integer, p_lease_seconds integer, p_lane text, p_event_type text default null)
returns setof public.webhook_inbox
language sql
security invoker
set search_path = ''
as $$
  -- A row whose lease expired after its last allowed attempt crashed or timed out the worker
  -- every time: dead-letter it (scrubbed) instead of reclaiming it forever.
  update public.webhook_inbox
  set state = 'dead', locked_until = null, claim_token = null, last_error = 'lease_expired_max_attempts',
      payload = jsonb_build_object('event_type', event_type, 'dedupe_key', dedupe_key, 'scrubbed', true)
  where lane = p_lane and state = 'processing' and locked_until < now() and attempts >= max_attempts;

  update public.webhook_inbox w
  set state = 'processing',
      attempts = w.attempts + 1,
      locked_until = now() + make_interval(secs => greatest(p_lease_seconds, 5)),
      claim_token = gen_random_uuid()
  where w.id in (
    select i.id from public.webhook_inbox i
    where i.lane = p_lane
      and (p_event_type is null or i.event_type = p_event_type)
      and ((i.state in ('pending', 'failed') and i.next_attempt_at <= now())
           or (i.state = 'processing' and i.locked_until < now()))
    order by i.next_attempt_at, i.id
    limit least(greatest(p_batch, 1), 100)
    for update skip locked
  )
  returning w.*;
$$;

-- Two-argument form: lane `event` only (the live webhook parser).
create or replace function public.inbox_claim(p_batch integer, p_lease_seconds integer)
returns setof public.webhook_inbox
language sql
security invoker
set search_path = ''
as $$
  select * from public.inbox_claim(p_batch, p_lease_seconds, 'event'::text, null::text);
$$;

-- ---------------------------------------------------------------- complete and fail (fenced)
drop function public.inbox_complete(bigint, uuid);
drop function public.inbox_fail(bigint, text, boolean);

-- Returns false when the row is not this caller's any more (lease lost, already settled): a no-op.
create function public.inbox_complete(p_id bigint, p_tenant_id uuid, p_claim_token uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- Scrub the raw payload (transcript PII) once its content lives in calls/transcript_turns.
  update public.webhook_inbox
  set state = 'processed', processed_at = now(), locked_until = null, claim_token = null, last_error = null,
      tenant_id = coalesce(p_tenant_id, tenant_id),
      payload = jsonb_build_object('event_type', event_type, 'scrubbed', true)
  where id = p_id and state = 'processing' and claim_token = p_claim_token;
  return found;
end;
$$;

-- Transient failure: exponential backoff with jitter; dead-letter after max_attempts.
-- Permanent failure (p_permanent): dead-letter immediately. A stale token changes nothing and returns null.
create function public.inbox_fail(
  p_id bigint, p_error text, p_permanent boolean, p_claim_token uuid, p_tenant_id uuid default null)
returns public.inbox_state
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_state public.inbox_state;
begin
  update public.webhook_inbox
  set state = case when p_permanent or attempts >= max_attempts then 'dead'::public.inbox_state
                   else 'failed'::public.inbox_state end,
      last_error = left(p_error, 500),
      locked_until = null,
      claim_token = null,
      -- The tenant the event resolved to (if it got that far): a dead row then counts against that tenant's status.
      tenant_id = coalesce(p_tenant_id, tenant_id),
      next_attempt_at = now() + make_interval(secs => least(3600, (2 ^ least(attempts, 12))::int * 5)
                                              + floor(random() * 5)::int),
      -- A dead row will never be processed again: keep only routing metadata, drop caller data.
      payload = case when p_permanent or attempts >= max_attempts
                     then jsonb_build_object('event_type', event_type, 'dedupe_key', dedupe_key, 'scrubbed', true) else payload end
  where id = p_id and state = 'processing' and claim_token = p_claim_token
  returning state into v_state;
  return v_state;
end;
$$;

-- ---------------------------------------------------------------- enqueue
-- Live webhooks. A redelivery of a DEAD event replaces the scrubbed payload and requeues it, in the lane the row
-- already has (a requeue never moves a row to another lane). Returns inserted | requeued | duplicate.
drop function public.inbox_enqueue(text, text, text, text, jsonb);

create function public.inbox_enqueue(
  p_provider text, p_dedupe_key text, p_delivery_id text, p_event_type text, p_payload jsonb,
  p_lane text default 'event')
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_inserted boolean;
begin
  insert into public.webhook_inbox as w (provider, dedupe_key, delivery_id, event_type, payload, lane)
  values (p_provider, p_dedupe_key, p_delivery_id, p_event_type, p_payload, p_lane)
  on conflict (provider, dedupe_key) do update
    set payload = excluded.payload, delivery_id = excluded.delivery_id, state = 'pending',
        attempts = 0, next_attempt_at = now(), locked_until = null, claim_token = null, last_error = null
    where w.state = 'dead'
  returning (xmax = 0) into v_inserted;
  if v_inserted is null then
    return 'duplicate';
  end if;
  return case when v_inserted then 'inserted' else 'requeued' end;
end;
$$;

-- Our own polling and job rows: insert or do nothing. A dead, failed or processed row is never touched.
-- p_delay_seconds holds the first attempt back (a recheck that must wait out the settle window).
-- Returns inserted | exists.
create function public.inbox_enqueue_if_absent(
  p_provider text, p_dedupe_key text, p_delivery_id text, p_event_type text, p_payload jsonb,
  p_lane text, p_delay_seconds integer default 0)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id bigint;
begin
  insert into public.webhook_inbox (provider, dedupe_key, delivery_id, event_type, payload, lane, next_attempt_at)
  values (p_provider, p_dedupe_key, p_delivery_id, p_event_type, p_payload, p_lane,
          now() + make_interval(secs => greatest(coalesce(p_delay_seconds, 0), 0)))
  on conflict (provider, dedupe_key) do nothing
  returning id into v_id;
  return case when v_id is null then 'exists' else 'inserted' end;
end;
$$;

-- ---------------------------------------------------------------- repair candidates
-- Calls that never got a full snapshot, 1 hour to 7 days old, that no repair row exists for. Newest first.
create function public.reconcile_repair_candidates_service(p_limit integer)
returns table (provider_conversation_id text)
language sql
security invoker
set search_path = ''
as $$
  select c.provider_conversation_id
  from public.calls c
  where c.provider = 'phonic'
    and c.has_full_snapshot = false
    and c.sort_at <= now() - interval '1 hour'
    and c.sort_at >= now() - interval '7 days'
    and not exists (
      select 1 from public.webhook_inbox i
      where i.provider = 'phonic' and i.dedupe_key = 'reconcile.repair:' || c.provider_conversation_id)
  order by c.sort_at desc
  limit least(greatest(p_limit, 1), 100);
$$;

-- ---------------------------------------------------------------- grants
revoke all on function public.inbox_claim(integer, integer, text, text) from public, anon, authenticated;
revoke all on function public.inbox_claim(integer, integer) from public, anon, authenticated;
revoke all on function public.inbox_complete(bigint, uuid, uuid) from public, anon, authenticated;
revoke all on function public.inbox_fail(bigint, text, boolean, uuid, uuid) from public, anon, authenticated;
revoke all on function public.inbox_enqueue(text, text, text, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.inbox_enqueue_if_absent(text, text, text, text, jsonb, text, integer) from public, anon, authenticated;
revoke all on function public.reconcile_repair_candidates_service(integer) from public, anon, authenticated;
grant execute on function public.inbox_claim(integer, integer, text, text) to service_role;
grant execute on function public.inbox_claim(integer, integer) to service_role;
grant execute on function public.inbox_complete(bigint, uuid, uuid) to service_role;
grant execute on function public.inbox_fail(bigint, text, boolean, uuid, uuid) to service_role;
grant execute on function public.inbox_enqueue(text, text, text, text, jsonb, text) to service_role;
grant execute on function public.inbox_enqueue_if_absent(text, text, text, text, jsonb, text, integer) to service_role;
grant execute on function public.reconcile_repair_candidates_service(integer) to service_role;
