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

-- One all-or-nothing save for a list of calls (Today: Done on a card that stands for several calls, and its Undo).
-- Same checks as set_follow_up_status, per call, in one transaction: an unknown id, another tenant's id or a
-- caller who is not an active member refuses the whole list (returns null, nothing written). Returns the calls it
-- really changed as [{"id", "from"}], so Undo can send exactly those back to where each one was.
-- p_only_if makes the write conditional: a call that is not in that state any more is left alone and is not in
-- the result (Undo passes the state Done left, so a call someone changed since is never overwritten).
-- Rows are locked in id order, so two lists that overlap cannot deadlock (L-017).
create or replace function public.set_follow_up_status_many(
  p_tenant_id uuid, p_call_ids uuid[], p_statuses text[], p_only_if text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_n integer := coalesce(cardinality(p_call_ids), 0);
  v_seen integer := 0;
  v_changed jsonb := '[]'::jsonb;
  r record;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if v_n = 0 or v_n > 100 or v_n <> coalesce(cardinality(p_statuses), 0)
     or exists (select 1 from unnest(p_call_ids) x where x is null)
     or (select count(distinct x) from unnest(p_call_ids) x) <> v_n then
    raise exception 'invalid call list' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(p_statuses) s where s is null or s not in ('none', 'needs_action', 'done'))
     or (p_only_if is not null and p_only_if not in ('none', 'needs_action', 'done')) then
    raise exception 'invalid follow-up status' using errcode = '22023';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager', 'staff']::public.member_role[]) then
    return null;
  end if;
  if (select count(*) from public.calls c where c.tenant_id = p_tenant_id and c.id = any (p_call_ids)) <> v_n then
    return null; -- an unknown id or another tenant's call: the same answer, and nothing is written
  end if;

  for r in
    select c.id, c.follow_up_status as old_status, s.status as new_status
    from public.calls c
    join unnest(p_call_ids, p_statuses) as s(id, status) on s.id = c.id
    where c.tenant_id = p_tenant_id
    order by c.id
    for update of c
  loop
    v_seen := v_seen + 1;
    if r.old_status = r.new_status or (p_only_if is not null and r.old_status <> p_only_if) then
      continue;
    end if;
    update public.calls set follow_up_status = r.new_status, updated_at = now()
    where id = r.id and tenant_id = p_tenant_id;
    insert into public.audit_log (tenant_id, actor_user_id, actor_kind, action, resource_type, resource_id, metadata)
    values (p_tenant_id, v_uid, 'user', 'call.follow_up_status_set', 'call', r.id::text,
            jsonb_build_object('from', r.old_status, 'to', r.new_status));
    v_changed := v_changed || jsonb_build_object('id', r.id, 'from', r.old_status);
  end loop;
  if v_seen <> v_n then
    raise exception 'call list changed while saving' using errcode = '40001';
  end if;
  return v_changed;
end;
$$;
revoke all on function public.set_follow_up_status_many(uuid, uuid[], text[], text) from public, anon;
grant execute on function public.set_follow_up_status_many(uuid, uuid[], text[], text) to authenticated;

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
