-- Q54: the text_consent tool (the caller's answer to the text message question) may be recorded in tool_calls.

-- ---------------------------------------------------------------- the tool
alter table public.tool_calls drop constraint tool_calls_tool_check;
alter table public.tool_calls add constraint tool_calls_tool_check
  check (tool in ('knowledge', 'pricing', 'lead', 'callback', 'emergency', 'check_availability', 'book_visit', 'decline_recording', 'text_consent'));

-- Same body as 20261221100000_q88_recording_refusal.sql with text_consent added to the list. Grants are kept by "or replace".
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
     or p_tool is null or p_tool not in ('knowledge', 'pricing', 'lead', 'callback', 'emergency', 'check_availability', 'book_visit', 'decline_recording', 'text_consent')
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
