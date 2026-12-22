-- Q104 | A business that is out of service (suspended, or lapsed) gets the holding line only (owner ruling 2026-12-21).
-- The "out of service" decision itself lives in one place, src/modules/billing/service-state.ts; nothing here repeats it.
--  * agents.service_hold_since: set BEFORE the live agent is switched to the holding line (the provider write may only half
--    happen), cleared only after it was restored. It is also the date the staff count 14 days from.
--  * service_held_calls: one row per call that arrived while the business was out of service. The row count is the only thing
--    kept: no transcript, audio, caller number or summary. The conversation id is what keeps a replay from counting twice.
alter table public.agents add column service_hold_since timestamptz;

create table public.service_held_calls (
  provider_conversation_id text primary key check (char_length(provider_conversation_id) between 1 and 200),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  received_at timestamptz not null default now()
);
create index service_held_calls_tenant_idx on public.service_held_calls (tenant_id, received_at);
alter table public.service_held_calls enable row level security;
revoke all on public.service_held_calls from public, anon, authenticated;
-- No policies: members and anonymous users cannot read or write. Writes go through the function below.

-- True when this call is counted as out of service (the caller of the function stores nothing else). False when the call was
-- already taken while the business was in service (stored, queued, or a tool of it ran): it stays an ordinary call.
create or replace function public.service_held_call_record_service(p_tenant_id uuid, p_conversation_id text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_tenant_id is null or p_conversation_id is null or char_length(p_conversation_id) not between 1 and 200 then
    raise exception 'invalid_call' using errcode = '22023';
  end if;
  -- A tool that already ran in this call may have promised something: the call is then stored as an ordinary one.
  if exists (select 1 from public.calls c where c.provider = 'phonic' and c.provider_conversation_id = p_conversation_id)
     or exists (select 1 from public.tool_calls t where t.tenant_id = p_tenant_id and t.provider_conversation_id = p_conversation_id)
     or exists (select 1 from public.webhook_inbox w where w.provider = 'phonic'
                and w.dedupe_key in ('conversation.ended:' || p_conversation_id, 'reconcile.ended:' || p_conversation_id)) then
    return false;
  end if;
  insert into public.service_held_calls (provider_conversation_id, tenant_id)
  values (p_conversation_id, p_tenant_id)
  on conflict (provider_conversation_id) do nothing;
  -- An event of the same call that arrived first (the analysis payload carries the caller's number) is emptied.
  update public.webhook_inbox
  set payload = '{}'::jsonb, state = 'processed', processed_at = now(), locked_until = null, claim_token = null, last_error = null
  where provider = 'phonic'
    and dedupe_key in ('conversation.analysis:' || p_conversation_id, 'conversation.transferred:' || p_conversation_id,
                       'reconcile.repair:' || p_conversation_id);
  return true;
end;
$$;

-- Sets or clears the hold mark and returns it (null when cleared). Idempotent: the first date stays.
create or replace function public.agent_service_hold_service(p_tenant_id uuid, p_agent_id uuid, p_held boolean)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old timestamptz;
  v_new timestamptz;
begin
  if p_held is null then
    raise exception 'invalid_hold' using errcode = '22023';
  end if;
  select a.service_hold_since into v_old from public.agents a
  where a.tenant_id = p_tenant_id and a.id = p_agent_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  v_new := case when p_held then coalesce(v_old, now()) end;
  if v_new is distinct from v_old then
    update public.agents set service_hold_since = v_new where tenant_id = p_tenant_id and id = p_agent_id;
    perform private.write_audit(p_tenant_id, null, 'service',
      case when p_held then 'agent.service_hold_started' else 'agent.service_hold_ended' end, 'agent', p_agent_id, '{}'::jsonb);
  end if;
  return v_new;
end;
$$;

revoke all on function public.service_held_call_record_service(uuid, text) from public, anon, authenticated;
revoke all on function public.agent_service_hold_service(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.service_held_call_record_service(uuid, text) to service_role;
grant execute on function public.agent_service_hold_service(uuid, uuid, boolean) to service_role;
