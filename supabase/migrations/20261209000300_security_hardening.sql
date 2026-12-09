-- Security review fixes (factory/EVIDENCE.md, review of f8452d1).
-- F2: follow-up writes only through an audited, atomic RPC (no direct client UPDATE).
-- F3: dead-lettered inbox rows are scrubbed of payload PII; redelivery requeues dead rows.
-- F4: clients get SELECT only (no TRUNCATE/REFERENCES/TRIGGER); audit_log refuses TRUNCATE.
-- F5: expired leases past max_attempts dead-letter instead of being reclaimed forever.

-- ---------------------------------------------------------------- F4 least privilege
revoke all on public.tenants, public.memberships, public.platform_admins, public.audit_log,
  public.agents, public.calls, public.transcript_turns from anon, authenticated;
grant select on public.tenants, public.memberships, public.platform_admins, public.audit_log,
  public.agents, public.calls, public.transcript_turns to authenticated;
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;

create or replace function private.forbid_truncate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = '42501';
end;
$$;
create trigger audit_log_no_truncate before truncate on public.audit_log
  for each statement execute function private.forbid_truncate();

-- ---------------------------------------------------------------- F2 audited follow-up
drop policy if exists calls_update_follow_up on public.calls;

create or replace function public.set_follow_up_status(p_tenant_id uuid, p_call_id uuid, p_status text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_old text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('none', 'needs_action', 'done') then
    raise exception 'invalid follow-up status' using errcode = '22023';
  end if;
  if not private.is_member(p_tenant_id) then
    return false;
  end if;

  select c.follow_up_status into v_old
  from public.calls c
  where c.id = p_call_id and c.tenant_id = p_tenant_id
  for update;
  if not found then
    return false; -- unknown id or another tenant's call: same answer, no disclosure
  end if;

  update public.calls set follow_up_status = p_status, updated_at = now()
  where id = p_call_id and tenant_id = p_tenant_id;

  -- Same transaction: the change and its audit row commit or roll back together.
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, action, resource_type, resource_id, metadata)
  values (p_tenant_id, v_uid, 'user', 'call.follow_up_status_set', 'call', p_call_id::text,
          jsonb_build_object('from', v_old, 'to', p_status));
  return true;
end;
$$;
revoke all on function public.set_follow_up_status(uuid, uuid, text) from public, anon;
grant execute on function public.set_follow_up_status(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------- F3 inbox retention + requeue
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
                                              + floor(random() * 5)::int),
      -- A dead row will never be processed again: keep only routing metadata, drop caller data.
      payload = case when p_permanent or attempts >= max_attempts
                     then jsonb_build_object('event_type', event_type, 'dedupe_key', dedupe_key, 'scrubbed', true) else payload end
  where id = p_id and state = 'processing'
  returning state into v_state;
  return v_state;
end;
$$;

-- Insert a verified event; a redelivery of a DEAD event (e.g. after fixing an agent mapping)
-- replaces the scrubbed payload and requeues it. Returns inserted | requeued | duplicate.
create or replace function public.inbox_enqueue(
  p_provider text, p_dedupe_key text, p_delivery_id text, p_event_type text, p_payload jsonb)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_inserted boolean;
begin
  insert into public.webhook_inbox as w (provider, dedupe_key, delivery_id, event_type, payload)
  values (p_provider, p_dedupe_key, p_delivery_id, p_event_type, p_payload)
  on conflict (provider, dedupe_key) do update
    set payload = excluded.payload, delivery_id = excluded.delivery_id, state = 'pending',
        attempts = 0, next_attempt_at = now(), locked_until = null, last_error = null
    where w.state = 'dead'
  returning (xmax = 0) into v_inserted;
  if v_inserted is null then
    return 'duplicate';
  end if;
  return case when v_inserted then 'inserted' else 'requeued' end;
end;
$$;
revoke all on function public.inbox_enqueue(text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.inbox_enqueue(text, text, text, text, jsonb) to service_role;

-- ---------------------------------------------------------------- F5 poison events
create or replace function public.inbox_claim(p_batch integer, p_lease_seconds integer)
returns setof public.webhook_inbox
language sql
security invoker
set search_path = ''
as $$
  -- A row whose lease expired after its last allowed attempt crashed or timed out the worker
  -- every time: dead-letter it (scrubbed) instead of reclaiming it forever.
  update public.webhook_inbox
  set state = 'dead', locked_until = null, last_error = 'lease_expired_max_attempts',
      payload = jsonb_build_object('event_type', event_type, 'dedupe_key', dedupe_key, 'scrubbed', true)
  where state = 'processing' and locked_until < now() and attempts >= max_attempts;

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
