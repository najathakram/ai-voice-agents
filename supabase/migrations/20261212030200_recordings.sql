-- S7 B2 | Recording copy: stored and failed outcomes, sweep candidates, forward-only recording_state.
-- Decision: factory/briefs/2026-12-11-s7/decision.md ("Recording copy"). Requirements: SRS-16, UC10.
--
-- Invariants:
--  * The copy lands under the fixed key "<tenant_id>/<call_id>/audio.wav"; the stored function accepts only keys
--    inside the call's own folder.
--  * A landed copy is never lost: pending or failed -> available. The sweep and the copy job can race, and the
--    copy wins (a late copy moves failed back to available).
--  * Why a copy failed lives in call_recording_outcomes (no client policy, no grant). calls never carries error text.
--  * recording_state only moves none -> pending, never pending -> none (a later analysis or transfer event
--    carries no audio and must not hide a pending recording).
--  * Every write is one SECURITY DEFINER function with an audit row (L-010). Service role only.

-- ---------------------------------------------------------------- failure reasons (service role only)
create table public.call_recording_outcomes (
  tenant_id uuid not null,
  call_id uuid not null,
  reason text not null check (reason in ('too_large', 'provider_deleted', 'provider_error', 'expired', 'no_audio')),
  updated_at timestamptz not null default now(),
  primary key (call_id),
  unique (tenant_id, call_id),
  foreign key (tenant_id, call_id) references public.calls (tenant_id, id) on delete cascade
);
alter table public.call_recording_outcomes enable row level security;
revoke all on public.call_recording_outcomes from anon, authenticated;
-- No policies: members and anonymous users cannot read or write failure reasons. The service role bypasses RLS.

-- ---------------------------------------------------------------- stored
-- Returns 'stored' or 'discard'. 'discard' means the object must not exist (call gone, consent refused, or the
-- recording was deleted or withheld): the caller deletes the object it just wrote.
create or replace function public.call_recording_stored_service(p_tenant_id uuid, p_call_id uuid, p_key text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_call public.calls;
begin
  if p_tenant_id is null or p_call_id is null or p_key is null
     or left(p_key, char_length(p_tenant_id::text) + char_length(p_call_id::text) + 2)
        <> p_tenant_id::text || '/' || p_call_id::text || '/'
     or position('..' in p_key) > 0 or char_length(p_key) > 300 then
    raise exception 'invalid recording key' using errcode = '22023';
  end if;

  select * into v_call from public.calls
  where tenant_id = p_tenant_id and id = p_call_id
  for update;
  if not found then
    return 'discard';
  end if;
  -- A landed copy is never deleted by a stale worker; deleting on refusal is a separate, later function.
  if v_call.recording_state = 'available' and v_call.audio_object_key = p_key then
    return 'stored';
  end if;
  if v_call.consent_state = 'refused' then
    return 'discard';
  end if;
  if v_call.recording_state not in ('pending', 'failed') then
    return 'discard';
  end if;

  update public.calls
  set recording_state = 'available', audio_object_key = p_key
  where tenant_id = p_tenant_id and id = p_call_id;
  delete from public.call_recording_outcomes where tenant_id = p_tenant_id and call_id = p_call_id;

  perform private.write_audit(p_tenant_id, null, 'service', 'call.recording_stored', 'call', p_call_id,
    jsonb_build_object('from_state', v_call.recording_state));
  return 'stored';
end;
$$;

-- ---------------------------------------------------------------- failed
-- Marks a pending recording failed with a reason from a closed list. Returns true when the state changed.
-- A recording that already landed (available) is never overwritten.
create or replace function public.call_recording_failed_service(p_tenant_id uuid, p_call_id uuid, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_state text;
begin
  if p_tenant_id is null or p_call_id is null
     or p_reason is null or p_reason not in ('too_large', 'provider_deleted', 'provider_error', 'expired', 'no_audio') then
    raise exception 'invalid recording failure' using errcode = '22023';
  end if;

  select recording_state into v_state from public.calls
  where tenant_id = p_tenant_id and id = p_call_id
  for update;
  if not found then
    return false;
  end if;

  if v_state = 'pending' then
    update public.calls set recording_state = 'failed' where tenant_id = p_tenant_id and id = p_call_id;
  elsif v_state <> 'failed' then
    return false;
  end if;

  insert into public.call_recording_outcomes (tenant_id, call_id, reason)
  values (p_tenant_id, p_call_id, p_reason)
  on conflict (call_id) do update set reason = excluded.reason, updated_at = now();

  perform private.write_audit(p_tenant_id, null, 'service', 'call.recording_failed', 'call', p_call_id,
    jsonb_build_object('reason', p_reason));
  return v_state = 'pending';
end;
$$;

-- ---------------------------------------------------------------- sweep candidates
-- Calls still pending after p_older_than_hours whose copy job is not live (not processing, and not processing
-- within the last p_lease_seconds). The caller checks storage for the object and then calls the stored or the
-- failed function; the sweep itself never deletes anything.
create or replace function public.call_recording_sweep_candidates_service(
  p_older_than_hours integer, p_lease_seconds integer, p_limit integer)
returns table (tenant_id uuid, call_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select c.tenant_id, c.id
  from public.calls c
  where c.recording_state = 'pending'
    and coalesce(c.ended_at, c.last_event_at, c.created_at) < now() - make_interval(hours => greatest(p_older_than_hours, 1))
    and not exists (
      select 1 from public.webhook_inbox w
      where w.provider = 'phonic'
        and w.dedupe_key = 'recording.copy:' || c.provider_conversation_id
        and w.state = 'processing'
        and w.locked_until > now() - make_interval(secs => greatest(p_lease_seconds, 0)))
  order by coalesce(c.ended_at, c.last_event_at, c.created_at), c.id
  limit least(greatest(p_limit, 1), 200);
$$;

-- ---------------------------------------------------------------- apply_call_snapshot, forward only
-- Same body as 20261209000200 except the recording_state CASE: none -> pending is allowed, pending never goes
-- back to none, and available / failed / deleted / withheld are written only by the storage functions.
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
    -- recording state only moves none -> pending here; it never goes back to none, and the storage
    -- functions alone write available / failed / deleted / withheld
    recording_state = case when c.recording_state = 'none' then excluded.recording_state
                           else c.recording_state end,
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

-- ---------------------------------------------------------------- grants
revoke all on function public.call_recording_stored_service(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.call_recording_failed_service(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.call_recording_sweep_candidates_service(integer, integer, integer) from public, anon, authenticated;
revoke all on function public.apply_call_snapshot(uuid, uuid, text, jsonb, jsonb, boolean, timestamptz)
  from public, anon, authenticated;
grant execute on function public.call_recording_stored_service(uuid, uuid, text) to service_role;
grant execute on function public.call_recording_failed_service(uuid, uuid, text) to service_role;
grant execute on function public.call_recording_sweep_candidates_service(integer, integer, integer) to service_role;
grant execute on function public.apply_call_snapshot(uuid, uuid, text, jsonb, jsonb, boolean, timestamptz)
  to service_role;
