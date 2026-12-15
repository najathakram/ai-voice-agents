-- Q50, Q53, Q57: emergency calls alert the owner and count as needing a person; a failed tool call can be tried again and an
-- availability check is never replayed; a job taken on a call raises "A new job" when the call is linked. Forward migration.
-- Read before this was written (L-067), everything that fires or calls what changes here:
--  * calls: calls_updated_at (before update), calls_notify (after insert/update of status, disposition, follow_up_status). The
--    notify trigger now also watches urgency, and private.call_needs_person (its only caller) takes the urgency. The urgent
--    alert itself is private.notify_urgent_call (callers: public.notify_urgent_call_service, now the emergency tool, and
--    link_conversation_artifacts_service below); it is idempotent on its dedupe key 'urgent:<conversation>:<reason>'.
--  * link_conversation_artifacts_service: called by the inbox worker (src/modules/calls/process.ts) and tests only.
--  * tool_call_begin_service: called by src/server/tool-handler.ts only (the newest definition is 20261214010000).
--  * leads: leads_updated_at, leads_bump_version (before update), leads_no_truncate, leads_notify (after insert). The new
--    trigger below runs the same function on the one update that matters; private.notify drops a second alert for the same job
--    on its dedupe key, so a job is announced once however it got its call.
-- Not redefined here: private.notify, the functions of 20261215040000 and 20261215050000.

-- ---------------------------------------------------------------- an urgent call needs a person (Q50)
drop function private.call_needs_person(text, text, text);
create or replace function private.call_needs_person(p_status text, p_disposition text, p_follow_up text, p_urgency text default 'normal')
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_status in ('completed', 'failed')
    and (p_status = 'failed'
         or p_urgency = 'urgent'
         or p_disposition in ('callback_requested', 'lead_captured', 'booking_pending')
         or (p_disposition = 'transferred' and p_follow_up = 'needs_action'));
$$;
revoke all on function private.call_needs_person(text, text, text, text) from public, anon, authenticated;

create or replace function private.calls_notify_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old boolean := false;
begin
  begin
    if tg_op = 'UPDATE' then
      v_old := private.call_needs_person(old.status, old.disposition, old.follow_up_status, old.urgency);
    end if;
    if private.call_needs_person(new.status, new.disposition, new.follow_up_status, new.urgency) and not v_old then
      perform private.notify(new.tenant_id, 'call_needs_you', 'call', new.id, false, 'call_needs_you:' || new.id::text);
    end if;
  exception when others then
    if sqlstate in ('40001', '40P01') then
      raise;
    end if;
    perform private.trigger_failed('calls_notify', sqlstate);
  end;
  return null;
end;
$$;
drop trigger calls_notify on public.calls;
create trigger calls_notify after insert or update of status, disposition, follow_up_status, urgency on public.calls
  for each row execute function private.calls_notify_trigger();

-- ---------------------------------------------------------------- the ingest safety net for the urgent alert (Q50)
-- The body of 20261212010000_receptionist.sql plus one block after the call row is updated: for each urgent reason of the
-- conversation, raise the alert (a no-op when the emergency tool already did) and attach the call to it.
create or replace function public.link_conversation_artifacts_service(p_tenant_id uuid, p_call_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv text;
  v_call public.calls;
  v_lead_id uuid;
  v_contact uuid;
  v_tz text;
  v_today date;
  v_lang text;
  v_urgent boolean;
  v_callback boolean;
  v_has_lead boolean;
  v_answered boolean;
  v_disp text;
  v_follow text;
  v_rows integer;
  v_steps integer := 0;
  v_reason text;
begin
  select c.provider_conversation_id into v_conv from public.calls c where c.id = p_call_id and c.tenant_id = p_tenant_id;
  if not found then
    return false;
  end if;

  for v_lead_id in
    select l.id from public.leads l
    where l.tenant_id = p_tenant_id and l.source_conversation_id = v_conv order by l.id
  loop
    perform private.lock_lead(p_tenant_id, v_lead_id);
  end loop;
  select * into v_call from public.calls c where c.id = p_call_id and c.tenant_id = p_tenant_id for update;
  if not found then
    return false;
  end if;

  update public.conversation_intents set call_id = p_call_id
  where tenant_id = p_tenant_id and provider_conversation_id = v_conv and call_id is null;
  update public.leads set source_call_id = p_call_id
  where tenant_id = p_tenant_id and source_conversation_id = v_conv and source_call_id is null;

  select case when coalesce(bool_or(t.lang = 'es'), false) then 'es'
              when coalesce(bool_or(t.lang = 'en'), false) then 'en' end
  into v_lang
  from public.tool_calls t where t.tenant_id = p_tenant_id and t.provider_conversation_id = v_conv;
  select coalesce(bool_or(i.kind = 'urgent'), false), coalesce(bool_or(i.kind = 'callback'), false)
  into v_urgent, v_callback
  from public.conversation_intents i where i.tenant_id = p_tenant_id and i.provider_conversation_id = v_conv;
  v_has_lead := exists (select 1 from public.leads l where l.tenant_id = p_tenant_id and l.source_conversation_id = v_conv);
  v_answered := exists (select 1 from public.tool_calls t
                        where t.tenant_id = p_tenant_id and t.provider_conversation_id = v_conv
                          and t.tool in ('knowledge', 'pricing') and t.status = 'ok');

  v_disp := v_call.disposition;
  if v_call.disposition in ('unknown', 'transferred') then
    if v_callback then
      v_disp := 'callback_requested';
    elsif v_has_lead then
      v_disp := 'lead_captured';
    elsif v_call.disposition = 'unknown' and v_answered then
      v_disp := 'info_only';
    end if;
  end if;
  v_follow := v_call.follow_up_status;
  if v_callback and v_follow = 'none' then
    v_follow := 'needs_action';
  end if;

  update public.calls
  set language = v_lang,
      urgency = case when v_urgent then 'urgent' else urgency end,
      disposition = v_disp,
      follow_up_status = v_follow
  where id = p_call_id and tenant_id = p_tenant_id
    and (language, urgency, disposition, follow_up_status)
        is distinct from (v_lang, case when v_urgent then 'urgent' else v_call.urgency end, v_disp, v_follow);
  get diagnostics v_rows = row_count;

  -- The ingest safety net for the urgent alert (Q50): the emergency tool raises it mid-call, and when that failed or the
  -- call row did not exist yet, it is raised here. One alert per conversation and reason whichever runs first (the
  -- dedupe key), and a failure never stops the ingest: it is logged with a fixed code and the next run tries again.
  if v_urgent then
    begin
      for v_reason in
        select distinct i.reason from public.conversation_intents i
        where i.tenant_id = p_tenant_id and i.provider_conversation_id = v_conv and i.kind = 'urgent' and i.reason is not null
        order by 1
      loop
        perform private.notify_urgent_call(p_tenant_id, v_conv, p_call_id, v_reason, v_call.caller_e164);
      end loop;
    exception when others then
      if sqlstate in ('40001', '40P01') then
        raise;
      end if;
      perform private.trigger_failed('link_urgent_alert', sqlstate);
    end;
  end if;

  if v_callback then
    select t.timezone into v_tz from public.tenants t where t.id = p_tenant_id;
    v_today := (now() at time zone coalesce(v_tz, 'UTC'))::date;
    for v_lead_id, v_contact in
      select l.id, l.contact_id from public.leads l
      where l.tenant_id = p_tenant_id and l.source_conversation_id = v_conv
        and l.closed_at is null and coalesce(btrim(l.next_step), '') = ''
      order by l.id
    loop
      update public.leads set next_step = 'Call back', next_step_due = v_today
      where id = v_lead_id and tenant_id = p_tenant_id;
      perform private.add_event(p_tenant_id, v_contact, v_lead_id, 'next_step_set', null,
        jsonb_build_object('due', v_today, 'cleared', false), null);
      v_steps := v_steps + 1;
    end loop;
  end if;

  if v_rows > 0 or v_steps > 0 then
    perform private.write_audit(p_tenant_id, null, 'service', 'call.artifacts_linked', 'call', p_call_id,
      jsonb_build_object('language', v_lang, 'disposition', v_disp, 'urgent', v_urgent, 'next_steps', v_steps));
  end if;
  return true;
end;
$$;

-- ---------------------------------------------------------------- tool calls (Q53)
-- Verbatim from 20261214010000_voice_booking.sql except the reopen step. A finished row whose answer was an error is opened
-- again (a retry after a short outage is a new attempt), and a finished check_availability row always is (a stored list of
-- times goes stale the moment one is taken). One UPDATE does it, so two simultaneous retries cannot both reopen: the second
-- finds the row unfinished again and is told it is pending. A book_visit row keeps its own rules: its answer, whatever it
-- was, is replayed, because a visit may already exist.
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
     or p_tool is null or p_tool not in ('knowledge', 'pricing', 'lead', 'callback', 'emergency', 'check_availability', 'book_visit')
     or p_lang is null or p_lang not in ('en', 'es') then
    raise exception 'invalid_tool_call' using errcode = '22023';
  end if;
  insert into public.tool_calls as t (tenant_id, provider_conversation_id, tool, request_key, lang, topic)
  values (p_tenant_id, p_conversation_id, p_tool, p_request_key, p_lang, left(p_topic, 40))
  on conflict (tenant_id, provider_conversation_id, tool, request_key) do nothing
  returning t.id into v_id;
  if v_id is null and p_tool <> 'book_visit' then
    update public.tool_calls t
    set status = null, reason = null, result = null, duration_ms = null, completed_at = null
    where t.tenant_id = p_tenant_id and t.provider_conversation_id = p_conversation_id
      and t.tool = p_tool and t.request_key = p_request_key
      and t.completed_at is not null and (p_tool = 'check_availability' or t.status = 'error')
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

-- ---------------------------------------------------------------- "A new job" for a job taken on a call (Q57)
-- The job is made before the call row exists; source_call_id is filled in when the call is linked. Fire once, on that change
-- from empty to set (a merge or a relink moves a job that already has a call: old is not null, so nothing fires).
create trigger leads_notify_call after update of source_call_id on public.leads
  for each row when (old.source_call_id is null and new.source_call_id is not null)
  execute function private.leads_notify_trigger();
