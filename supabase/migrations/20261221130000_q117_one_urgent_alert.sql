-- Q117: one urgent flag and one urgent alert per call, however the emergency tool and the check after the call overlap.
-- The check used to look for a flag and then write one, so two writers could both pass the look. Both now write under one
-- lock per call, and the receptionist's own flag (the tool, during the call) wins over the check's.
alter table public.conversation_intents add column from_safety_check boolean not null default false;

-- The body of 20261212010000_receptionist.sql with the lock and the take-over added. Replacing keeps the grants.
create or replace function public.urgent_intent_service(p_tenant_id uuid, p_conversation_id text, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_old text;
begin
  if p_conversation_id is null or char_length(p_conversation_id) not between 1 and 200
     or p_reason is null or p_reason not in ('gas_smell', 'carbon_monoxide', 'caller_emergency') then
    raise exception 'invalid_intent' using errcode = '22023';
  end if;
  -- One writer at a time per call. A writer that fails releases the lock with nothing written, so the next one still writes.
  perform pg_advisory_xact_lock(hashtextextended('urgent_intent:' || p_tenant_id || ':' || p_conversation_id, 0));

  select i.id, i.reason into v_id, v_old from public.conversation_intents i
  where i.tenant_id = p_tenant_id and i.provider_conversation_id = p_conversation_id and i.kind = 'urgent' and i.from_safety_check;
  if found then
    -- The check got there first. The call row first: a link run that has read the check's reason holds it, so its alert is
    -- committed, and can be taken over below, before this goes on.
    perform 1 from public.calls c
    where c.tenant_id = p_tenant_id and c.provider = 'phonic' and c.provider_conversation_id = p_conversation_id
    for update;
    update public.conversation_intents set reason = p_reason, from_safety_check = false, updated_at = now()
    where id = v_id and tenant_id = p_tenant_id;
    -- The alert the check raised becomes the receptionist's, so the tool's own raise (same reason) adds no second one.
    update public.notification_events e
    set reason = p_reason, dedupe_key = 'urgent:' || p_conversation_id || ':' || p_reason
    where e.tenant_id = p_tenant_id and e.dedupe_key = 'urgent:' || p_conversation_id || ':' || v_old
      and not exists (select 1 from public.notification_events n
                      where n.tenant_id = p_tenant_id and n.dedupe_key = 'urgent:' || p_conversation_id || ':' || p_reason);
  else
    insert into public.conversation_intents (tenant_id, provider_conversation_id, call_id, kind, reason)
    values (p_tenant_id, p_conversation_id,
            (select c.id from public.calls c where c.tenant_id = p_tenant_id and c.provider = 'phonic' and c.provider_conversation_id = p_conversation_id),
            'urgent', p_reason)
    on conflict (tenant_id, provider_conversation_id, reason) where kind = 'urgent' do nothing
    returning id into v_id;
    if v_id is null then
      return false;
    end if;
  end if;
  perform private.write_audit(p_tenant_id, null, 'service', 'intent.urgent_recorded', 'conversation', null,
    jsonb_build_object('reason', p_reason));
  return true;
end;
$$;

-- The safety-word check after a call: its flag is written only when the call has none, in one step. True when it wrote.
create function public.urgent_intent_check_service(p_tenant_id uuid, p_conversation_id text, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('urgent_intent:' || p_tenant_id || ':' || p_conversation_id, 0));
  if exists (select 1 from public.conversation_intents i
             where i.tenant_id = p_tenant_id and i.provider_conversation_id = p_conversation_id and i.kind = 'urgent') then
    return false;
  end if;
  perform public.urgent_intent_service(p_tenant_id, p_conversation_id, p_reason);
  update public.conversation_intents set from_safety_check = true
  where tenant_id = p_tenant_id and provider_conversation_id = p_conversation_id and kind = 'urgent';
  return true;
end;
$$;
revoke all on function public.urgent_intent_check_service(uuid, text, text) from public, anon, authenticated;
grant execute on function public.urgent_intent_check_service(uuid, text, text) to service_role;
