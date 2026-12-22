-- Q88: a caller's refusal to be recorded is captured and kept (owner ruling 2026-12-21).
--
--  * The decline_recording tool writes a 'recording_refused' conversation intent through recording_refuse_service. It works
--    before the calls row exists (ingest runs after the call).
--  * A refused call keeps its row, times, duration, job, callback and notes. It keeps no transcript, no model summary and no
--    audio. The database enforces that for every writer (ingest, reconcile, replay); the text is still in memory at ingest, so
--    checks that read what the caller said run first.
--  * Refused is final.
--  * Phonic has already recorded the call and cannot be told to stop (docs/contracts/provider-contracts.md): once the full
--    snapshot is in, one job deletes the conversation there. Its dedupe key is not the copy job's, so deleting a customer
--    (which drops queued copies) does not drop it.

-- ---------------------------------------------------------------- the refusal
alter table public.conversation_intents drop constraint conversation_intents_kind_check;
alter table public.conversation_intents add constraint conversation_intents_kind_check
  check (kind in ('callback', 'urgent', 'text_consent', 'recording_refused'));
create unique index conversation_intents_refused_uidx on public.conversation_intents (tenant_id, provider_conversation_id)
  where kind = 'recording_refused';

-- ---------------------------------------------------------------- what a refused call may keep
create or replace function private.calls_keep_refusal()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_marked boolean := exists (
    select 1 from public.conversation_intents i
    where i.tenant_id = new.tenant_id and i.provider_conversation_id = new.provider_conversation_id
      and i.kind = 'recording_refused');
  v_was boolean := false;
begin
  if tg_op = 'UPDATE' then
    v_was := old.consent_state = 'refused';
  end if;
  if not (v_marked or v_was or new.consent_state = 'refused') then
    return new;
  end if;
  new.consent_state := 'refused';
  new.summary := null;
  -- 'deleted' (a blank row kept for billing, hidden from members) stays as it is.
  if v_marked and new.recording_state <> 'deleted' then
    new.recording_state := 'withheld';
    new.audio_object_key := null;
  end if;
  return new;
end;
$$;
revoke all on function private.calls_keep_refusal() from public, anon, authenticated;
create trigger calls_keep_refusal before insert or update on public.calls
  for each row execute function private.calls_keep_refusal();

create or replace function private.refused_call_has_no_transcript()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.calls c
             where c.id = new.call_id and c.tenant_id = new.tenant_id and c.consent_state = 'refused') then
    return null;
  end if;
  return new;
end;
$$;
revoke all on function private.refused_call_has_no_transcript() from public, anon, authenticated;
create trigger transcript_turns_keep_refusal before insert or update on public.transcript_turns
  for each row execute function private.refused_call_has_no_transcript();

-- ---------------------------------------------------------------- delete it at the phone service
create or replace function private.forget_refused_call()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Ids only. 50 attempts with the queue's backoff (capped at an hour) rides out about two days of provider trouble.
  insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, lane, max_attempts)
  values ('phonic', 'recording.forget:' || new.provider_conversation_id, 'recording.copy',
          jsonb_build_object('tenant_id', new.tenant_id, 'call_id', new.id,
                             'conversation_id', new.provider_conversation_id, 'forget', true),
          'job', 50)
  on conflict (provider, dedupe_key) do nothing;
  return null;
end;
$$;
revoke all on function private.forget_refused_call() from public, anon, authenticated;
-- Only once the full snapshot is in: until then the provider may still be working on the call.
create trigger calls_forget_refused after insert or update on public.calls
  for each row when (new.consent_state = 'refused' and new.has_full_snapshot)
  execute function private.forget_refused_call();

-- ---------------------------------------------------------------- the one writer
create or replace function public.recording_refuse_service(p_tenant_id uuid, p_conversation_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_call_id uuid;
  v_intent uuid;
begin
  if p_tenant_id is null or p_conversation_id is null or char_length(p_conversation_id) not between 1 and 200 then
    raise exception 'invalid_refusal' using errcode = '22023';
  end if;
  -- The lock apply_call_snapshot takes: a snapshot running now either lands first (cleared below) or sees the refusal.
  perform pg_advisory_xact_lock(hashtextextended('conversation:' || p_conversation_id, 0));
  select c.id into v_call_id from public.calls c
  where c.tenant_id = p_tenant_id and c.provider = 'phonic' and c.provider_conversation_id = p_conversation_id;

  insert into public.conversation_intents (tenant_id, provider_conversation_id, call_id, kind)
  values (p_tenant_id, p_conversation_id, v_call_id, 'recording_refused')
  on conflict (tenant_id, provider_conversation_id) where kind = 'recording_refused' do nothing
  returning id into v_intent;

  if v_call_id is not null then
    update public.calls set consent_state = 'refused' where tenant_id = p_tenant_id and id = v_call_id;
    delete from public.transcript_turns where tenant_id = p_tenant_id and call_id = v_call_id;
  end if;
  if v_intent is not null then
    perform private.write_audit(p_tenant_id, null, 'service', 'call.recording_refused', 'conversation_intent', v_intent, '{}'::jsonb);
  end if;
end;
$$;
revoke all on function public.recording_refuse_service(uuid, text) from public, anon, authenticated;
grant execute on function public.recording_refuse_service(uuid, text) to service_role;

-- ---------------------------------------------------------------- the tool
alter table public.tool_calls drop constraint tool_calls_tool_check;
alter table public.tool_calls add constraint tool_calls_tool_check
  check (tool in ('knowledge', 'pricing', 'lead', 'callback', 'emergency', 'check_availability', 'book_visit', 'decline_recording'));

-- Same body as 20261215110000_r2_backend.sql with decline_recording added to the list. Grants are kept by "or replace".
create or replace function public.tool_call_begin_service(
  p_tenant_id uuid, p_conversation_id text, p_tool text, p_request_key text, p_lang text, p_topic text)
returns table (id uuid, existing_result jsonb, is_new boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_id uuid;
begin
  if p_conversation_id is null or char_length(p_conversation_id) not between 1 and 200
     or p_request_key is null or char_length(p_request_key) not between 1 and 200
     or p_tool is null or p_tool not in ('knowledge', 'pricing', 'lead', 'callback', 'emergency', 'check_availability', 'book_visit', 'decline_recording')
     or p_lang is null or p_lang not in ('en', 'es') then
    raise exception 'invalid_tool_call' using errcode = '22023';
  end if;
  insert into public.tool_calls as t (tenant_id, provider_conversation_id, tool, request_key, lang, topic)
  values (p_tenant_id, p_conversation_id, p_tool, p_request_key, p_lang, left(p_topic, 40))
  on conflict (tenant_id, provider_conversation_id, tool, request_key) do nothing
  returning t.id into v_id;
  if v_id is null then
    update public.tool_calls t
    set status = null, reason = null, result = null, duration_ms = null, completed_at = null
    where t.tenant_id = p_tenant_id and t.provider_conversation_id = p_conversation_id
      and t.tool = p_tool and t.request_key = p_request_key
      and t.completed_at is not null
      and (t.status = 'error'
           or (p_tool = 'check_availability' and t.completed_at < now() - interval '60 seconds')
           or (p_tool = 'book_visit' and t.status in ('unavailable', 'needs_info')))
    returning t.id into v_id;
  end if;
  if v_id is not null then
    return query select v_id, null::jsonb, true;
    return;
  end if;
  return query
    select t.id, t.result, false from public.tool_calls t
    where t.tenant_id = p_tenant_id and t.provider_conversation_id = p_conversation_id
      and t.tool = p_tool and t.request_key = p_request_key;
end;
$$;
