-- B01 | Voice agents, calls, transcript turns, durable webhook inbox, provider sync cursor.
-- Requirements: SRS-09, SRS-16, SRS-17. Contracts: docs/contracts/provider-contracts.md section 1.
--
-- Invariants:
--  * Tenant for a provider event = agents.provider_agent_id mapping (verified webhook), never a
--    caller-supplied value.
--  * One call row per (provider, provider_conversation_id); events upsert idempotently.
--  * Child rows reference (tenant_id, id) so cross-tenant references are impossible.
--  * Webhook inbox: persist-before-ACK, unique dedupe key, leased claims, retry with backoff,
--    dead-letter after max attempts. No client access at all (service role only).

-- ---------------------------------------------------------------- agents
create type public.agent_status as enum ('draft', 'active', 'disabled');

create table public.agents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  provider text not null default 'phonic' check (provider in ('phonic')),
  provider_project_id text not null check (char_length(provider_project_id) between 1 and 200),
  provider_agent_id text not null check (char_length(provider_agent_id) between 1 and 200),
  name text not null check (char_length(name) between 1 and 200),
  published_version integer check (published_version is null or published_version > 0),
  status public.agent_status not null default 'draft',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (provider, provider_agent_id)
);
create trigger agents_updated_at before update on public.agents
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- calls
create table public.calls (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  agent_id uuid,
  provider text not null default 'phonic' check (provider in ('phonic')),
  provider_conversation_id text not null check (char_length(provider_conversation_id) between 1 and 200),
  caller_e164 text check (caller_e164 is null or caller_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  caller_withheld boolean not null default false,
  dialed_e164 text check (dialed_e164 is null or dialed_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  started_at timestamptz,
  ended_at timestamptz,
  duration_seconds integer check (duration_seconds is null or duration_seconds >= 0),
  ended_by text,
  summary text,
  status text not null default 'in_progress' check (status in ('in_progress', 'completed', 'failed')),
  disposition text not null default 'unknown' check (disposition in (
    'unknown', 'lead_captured', 'booked', 'callback_requested', 'transferred', 'info_only', 'spam', 'abandoned')),
  follow_up_status text not null default 'none' check (follow_up_status in ('none', 'needs_action', 'done')),
  transferred_to_e164 text check (transferred_to_e164 is null or transferred_to_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  consent_state text not null default 'unknown' check (consent_state in ('unknown', 'granted', 'refused')),
  recording_state text not null default 'none' check (recording_state in ('none', 'pending', 'available', 'failed', 'deleted', 'withheld')),
  audio_object_key text,
  has_full_snapshot boolean not null default false,
  last_event_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Stable list ordering even before a partial event knows the start time.
  sort_at timestamptz generated always as (coalesce(started_at, created_at)) stored,
  unique (tenant_id, id),
  unique (provider, provider_conversation_id),
  foreign key (tenant_id, agent_id) references public.agents (tenant_id, id),
  check (audio_object_key is null or audio_object_key like tenant_id::text || '/%'),
  check (ended_at is null or started_at is null or ended_at >= started_at)
);
create index calls_tenant_sort_idx on public.calls (tenant_id, sort_at desc, id desc);
create index calls_tenant_followup_idx on public.calls (tenant_id, follow_up_status) where follow_up_status = 'needs_action';
create trigger calls_updated_at before update on public.calls
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- transcript turns
create table public.transcript_turns (
  tenant_id uuid not null,
  call_id uuid not null,
  seq integer not null check (seq >= 0),
  speaker text not null check (speaker in ('caller', 'assistant')),
  started_at timestamptz,
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  text text not null,
  primary key (call_id, seq),
  foreign key (tenant_id, call_id) references public.calls (tenant_id, id) on delete cascade
);
create index transcript_turns_tenant_idx on public.transcript_turns (tenant_id, call_id);

-- ---------------------------------------------------------------- webhook inbox
create type public.inbox_state as enum ('pending', 'processing', 'processed', 'failed', 'dead');

create table public.webhook_inbox (
  id bigint generated always as identity primary key,
  provider text not null check (provider in ('phonic', 'stripe', 'twilio', 'google')),
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 300),
  delivery_id text,
  event_type text not null,
  tenant_id uuid references public.tenants (id) on delete cascade,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  state public.inbox_state not null default 'pending',
  attempts integer not null default 0,
  max_attempts integer not null default 8 check (max_attempts between 1 and 50),
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  last_error text,
  processed_at timestamptz,
  unique (provider, dedupe_key)
);
create index webhook_inbox_ready_idx on public.webhook_inbox (next_attempt_at)
  where state in ('pending', 'failed');

-- ---------------------------------------------------------------- reconciliation cursor
create table public.provider_sync_state (
  provider text not null,
  scope text not null,
  cursor_at timestamptz,
  last_run_at timestamptz,
  last_result text,
  primary key (provider, scope)
);

-- ---------------------------------------------------------------- RLS
alter table public.agents enable row level security;
alter table public.calls enable row level security;
alter table public.transcript_turns enable row level security;
alter table public.webhook_inbox enable row level security;
alter table public.provider_sync_state enable row level security;

revoke all on public.agents, public.calls, public.transcript_turns, public.webhook_inbox,
  public.provider_sync_state from anon;
revoke insert, update, delete on public.agents, public.calls, public.transcript_turns from authenticated;
revoke all on public.webhook_inbox, public.provider_sync_state from authenticated;

create policy agents_select on public.agents for select to authenticated
  using ((select private.is_member(tenant_id)));

create policy calls_select on public.calls for select to authenticated
  using ((select private.is_member(tenant_id)));

-- Members may change only the follow-up status of their own tenant's calls.
grant update (follow_up_status) on public.calls to authenticated;
create policy calls_update_follow_up on public.calls for update to authenticated
  using ((select private.is_member(tenant_id)))
  with check ((select private.is_member(tenant_id)));

create policy transcript_turns_select on public.transcript_turns for select to authenticated
  using ((select private.is_member(tenant_id)));
-- webhook_inbox and provider_sync_state: no client policies (service role only).

-- ---------------------------------------------------------------- inbox queue functions
-- In public (the Data API only exposes public) but executable by service_role only.

create or replace function public.inbox_claim(p_batch integer, p_lease_seconds integer)
returns setof public.webhook_inbox
language sql
security invoker
set search_path = ''
as $$
  update public.webhook_inbox w
  set state = 'processing',
      attempts = w.attempts + 1,
      locked_until = now() + make_interval(secs => greatest(p_lease_seconds, 5))
  where w.id in (
    select i.id from public.webhook_inbox i
    where (i.state in ('pending', 'failed') and i.next_attempt_at <= now())
       or (i.state = 'processing' and i.locked_until < now())
    order by i.next_attempt_at, i.id
    limit least(greatest(p_batch, 1), 100)
    for update skip locked
  )
  returning w.*;
$$;

create or replace function public.inbox_complete(p_id bigint, p_tenant_id uuid)
returns void
language sql
security invoker
set search_path = ''
as $$
  -- Scrub the raw payload (transcript PII) once its content lives in calls/transcript_turns.
  -- Replays come from provider reconciliation, not from a second copy kept here.
  update public.webhook_inbox
  set state = 'processed', processed_at = now(), locked_until = null, last_error = null,
      tenant_id = coalesce(p_tenant_id, tenant_id),
      payload = jsonb_build_object('event_type', event_type, 'scrubbed', true)
  where id = p_id and state = 'processing';
$$;

-- Transient failure: exponential backoff with jitter; dead-letter after max_attempts.
-- Permanent failure (p_permanent): dead-letter immediately.
create or replace function public.inbox_fail(p_id bigint, p_error text, p_permanent boolean)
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
      next_attempt_at = now() + make_interval(secs => least(3600, (2 ^ least(attempts, 12))::int * 5)
                                              + floor(random() * 5)::int)
  where id = p_id and state = 'processing'
  returning state into v_state;
  return v_state;
end;
$$;

-- Atomic, idempotent call snapshot apply. p_call keys mirror columns; p_turns is an array of
-- {seq, speaker, started_at, duration_ms, text}. Turns are replaced only by a full snapshot.
create or replace function public.apply_call_snapshot(
  p_tenant_id uuid,
  p_agent_id uuid,
  p_provider_conversation_id text,
  p_call jsonb,
  p_turns jsonb,
  p_full boolean,
  p_event_at timestamptz
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_call_id uuid;
  v_existing_tenant uuid;
begin
  select tenant_id into v_existing_tenant from public.calls
  where provider = 'phonic' and provider_conversation_id = p_provider_conversation_id;
  if v_existing_tenant is not null and v_existing_tenant <> p_tenant_id then
    raise exception 'tenant mismatch for conversation' using errcode = 'P0002';
  end if;

  insert into public.calls as c (
    tenant_id, agent_id, provider, provider_conversation_id, caller_e164, caller_withheld,
    dialed_e164, started_at, ended_at, duration_seconds, ended_by, summary, status,
    transferred_to_e164, recording_state, has_full_snapshot, last_event_at, disposition)
  values (
    p_tenant_id, p_agent_id, 'phonic', p_provider_conversation_id,
    p_call ->> 'caller_e164', coalesce((p_call ->> 'caller_withheld')::boolean, false),
    p_call ->> 'dialed_e164', (p_call ->> 'started_at')::timestamptz, (p_call ->> 'ended_at')::timestamptz,
    (p_call ->> 'duration_seconds')::integer, p_call ->> 'ended_by', p_call ->> 'summary',
    coalesce(p_call ->> 'status', 'in_progress'), p_call ->> 'transferred_to_e164',
    coalesce(p_call ->> 'recording_state', 'none'), p_full, p_event_at,
    case when p_call ->> 'transferred_to_e164' is not null then 'transferred' else 'unknown' end)
  on conflict (provider, provider_conversation_id) do update set
    agent_id = coalesce(excluded.agent_id, c.agent_id),
    caller_e164 = coalesce(excluded.caller_e164, c.caller_e164),
    caller_withheld = c.caller_withheld or excluded.caller_withheld,
    dialed_e164 = coalesce(excluded.dialed_e164, c.dialed_e164),
    started_at = coalesce(excluded.started_at, c.started_at),
    ended_at = coalesce(excluded.ended_at, c.ended_at),
    duration_seconds = coalesce(excluded.duration_seconds, c.duration_seconds),
    ended_by = coalesce(excluded.ended_by, c.ended_by),
    summary = coalesce(excluded.summary, c.summary),
    -- completed/failed never regress to in_progress
    status = case when c.status in ('completed', 'failed') and excluded.status = 'in_progress'
                  then c.status else excluded.status end,
    transferred_to_e164 = coalesce(excluded.transferred_to_e164, c.transferred_to_e164),
    disposition = case when c.disposition = 'unknown' and excluded.transferred_to_e164 is not null
                       then 'transferred' else c.disposition end,
    -- recording state only advances from none/pending; available/deleted are set by storage jobs
    recording_state = case when c.recording_state in ('none', 'pending')
                           then excluded.recording_state else c.recording_state end,
    has_full_snapshot = c.has_full_snapshot or excluded.has_full_snapshot,
    last_event_at = greatest(c.last_event_at, excluded.last_event_at)
  returning id into v_call_id;

  if p_full then
    delete from public.transcript_turns where call_id = v_call_id;
    insert into public.transcript_turns (tenant_id, call_id, seq, speaker, started_at, duration_ms, text)
    select p_tenant_id, v_call_id, (t ->> 'seq')::integer, t ->> 'speaker',
           (t ->> 'started_at')::timestamptz, (t ->> 'duration_ms')::integer, t ->> 'text'
    from jsonb_array_elements(coalesce(p_turns, '[]'::jsonb)) as t
    where coalesce(t ->> 'text', '') <> '';
  end if;

  return v_call_id;
end;
$$;

revoke all on function public.inbox_claim(integer, integer) from public, anon, authenticated;
revoke all on function public.inbox_complete(bigint, uuid) from public, anon, authenticated;
revoke all on function public.inbox_fail(bigint, text, boolean) from public, anon, authenticated;
revoke all on function public.apply_call_snapshot(uuid, uuid, text, jsonb, jsonb, boolean, timestamptz)
  from public, anon, authenticated;
grant execute on function public.inbox_claim(integer, integer) to service_role;
grant execute on function public.inbox_complete(bigint, uuid) to service_role;
grant execute on function public.inbox_fail(bigint, text, boolean) to service_role;
grant execute on function public.apply_call_snapshot(uuid, uuid, text, jsonb, jsonb, boolean, timestamptz)
  to service_role;
