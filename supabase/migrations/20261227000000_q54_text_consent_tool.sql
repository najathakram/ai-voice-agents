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

-- ---------------------------------------------------------------- the caller's answer
-- Same body as 20261212020200_texts.sql with the lock added. Grants are kept by "or replace".
create or replace function public.text_consent_record_service(
  p_tenant_id uuid, p_provider_conversation_id text, p_phone_e164 text, p_granted boolean, p_language text,
  p_script_version text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv text := btrim(p_provider_conversation_id);
  v_phone text := btrim(p_phone_e164);
  v_call_id uuid;
  v_call_tenant uuid;
  v_last public.text_consents;
  v_id uuid;
  v_appt uuid;
begin
  if v_conv is null or char_length(v_conv) not between 1 and 200
     or v_phone is null or v_phone !~ '^\+[1-9][0-9]{6,14}$'
     or p_granted is null or p_language is null or p_language not in ('en', 'es')
     or p_script_version is null or p_script_version !~ '^[A-Za-z0-9._-]{1,40}$' then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select c.id, c.tenant_id into v_call_id, v_call_tenant from public.calls c
  where c.provider = 'phonic' and c.provider_conversation_id = v_conv;
  if found and v_call_tenant <> p_tenant_id then
    return jsonb_build_object('error', 'not_found');
  end if;

  -- One answer of a call at a time (Q172): a yes still waiting for a visit's lock must not land after a later no.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('text_consent:' || v_conv, 0));
  -- Lock the visits of this call next (L-017); a yes may arrive after the visit was booked.
  if p_granted then
    perform 1 from public.appointments a
    where a.tenant_id = p_tenant_id
      and ((v_call_id is not null and a.source_call_id = v_call_id) or to_jsonb(a) ->> 'source_conversation_id' = v_conv)
    order by a.id for update;
  end if;
  select * into v_last from public.text_consents tc
  where tc.tenant_id = p_tenant_id and tc.scope = 'tenant' and tc.provider_conversation_id = v_conv and tc.phone_e164 = v_phone
  order by tc.seq desc limit 1;
  if found and v_last.granted = p_granted and v_last.language = p_language and v_last.script_version = p_script_version then
    return jsonb_build_object('id', v_last.id, 'created', false);
  end if;

  insert into public.text_consents (tenant_id, phone_e164, scope, granted, source, provider_conversation_id, call_id,
    language, script_version)
  values (p_tenant_id, v_phone, 'tenant', p_granted, 'call_verbal', v_conv, v_call_id, p_language, p_script_version)
  returning id into v_id;
  perform private.write_audit(p_tenant_id, null, 'service', 'text_consent.recorded', 'text_consent', v_id,
    jsonb_build_object('granted', p_granted, 'language', p_language, 'script_version', p_script_version));
  if p_granted then
    for v_appt in
      select a.id from public.appointments a
      where a.tenant_id = p_tenant_id and a.status = 'confirmed'
        and ((v_call_id is not null and a.source_call_id = v_call_id) or to_jsonb(a) ->> 'source_conversation_id' = v_conv)
      order by a.id
    loop
      perform private.enqueue_caller_confirmation(p_tenant_id, v_appt);
    end loop;
  end if;
  return jsonb_build_object('id', v_id, 'created', true);
end;
$$;
