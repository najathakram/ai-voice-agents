-- M | Measurement: call feedback ("Something was wrong") and usage signals. Intent: docs/26-measurement.md.
-- Pattern: migration 0400 (L-010): clients SELECT only, every write is one SECURITY DEFINER function.
--
-- Invariants:
--  * Ids and enum values only. No free text anywhere (a note belongs on the customer, the transcript holds the details).
--  * call_feedback: members of the business can read it; one LIVE row per call and person; withdrawn rows stay.
--  * usage_signals: no grant and no policy for clients. Only the service role reads it (platform pilot review),
--    only in aggregate. record_signal is the one way in and drops rows silently past 200 per person per hour.
--  * Lock order: the call row first, then the feedback row (L-017).

-- ---------------------------------------------------------------- call_feedback
create table public.call_feedback (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  call_id uuid not null,
  user_id uuid,
  reason text not null check (reason in ('wrong_information', 'promised_something', 'wrong_price', 'booking_problem',
    'should_have_transferred', 'hard_to_understand', 'other')),
  created_at timestamptz not null default now(),
  withdrawn_at timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, call_id) references public.calls (tenant_id, id),
  -- The flag stays when the person leaves the business; only their link goes (no metric about a person).
  foreign key (tenant_id, user_id) references public.memberships (tenant_id, user_id)
    on delete set null (user_id)
);
create unique index call_feedback_live_uidx on public.call_feedback (tenant_id, call_id, user_id)
  where withdrawn_at is null;
create index call_feedback_tenant_call_idx on public.call_feedback (tenant_id, call_id);

alter table public.call_feedback enable row level security;
revoke all on public.call_feedback from anon, authenticated;
-- Column grant WITHOUT user_id: team members cannot see who flagged a call (no metric about a person).
-- The caller's own feedback is read through call_feedback_mine().
grant select (id, tenant_id, call_id, reason, created_at, withdrawn_at) on public.call_feedback to authenticated;
create policy call_feedback_select on public.call_feedback for select to authenticated
  using ((select private.is_member(tenant_id)));
create trigger call_feedback_no_truncate before truncate on public.call_feedback
  for each statement execute function private.forbid_truncate();

-- ---------------------------------------------------------------- usage_signals
create table public.usage_signals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  user_id uuid,
  signal text not null check (signal in ('undo_used', 'undo_refused', 'save_failed')),
  area text not null check (area in ('today', 'calls', 'customers', 'appointments', 'receptionist', 'settings',
    'notifications')),
  -- A closed list of the codes the app sends (src/modules/measurement/actions.ts), never free text.
  action text not null check (action in ('call.follow_up', 'call.feedback', 'call.undo', 'customer.change',
    'customer.undo')),
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, user_id) references public.memberships (tenant_id, user_id)
    on delete set null (user_id)
);
create index usage_signals_user_recent_idx on public.usage_signals (user_id, created_at desc);
create index usage_signals_created_idx on public.usage_signals (created_at);

alter table public.usage_signals enable row level security;
-- No grant and no policy: members cannot read it. The service role bypasses RLS and reads it in aggregate.
revoke all on public.usage_signals from anon, authenticated;
create trigger usage_signals_no_truncate before truncate on public.usage_signals
  for each statement execute function private.forbid_truncate();

-- ---------------------------------------------------------------- call_feedback_set
-- Inserts or changes the caller's own live feedback on a call. Returns the feedback id, or null when the call is
-- unknown, belongs to another business, or the caller is not a member (all the same answer).
-- A call whose follow-up was 'none' becomes 'needs_action' in the same transaction (it now needs a person), with
-- its own audit row. A later withdrawal does not undo that.
create or replace function public.call_feedback_set(p_tenant_id uuid, p_call_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_follow text;
  v_id uuid;
  v_old text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_reason is null or p_reason not in ('wrong_information', 'promised_something', 'wrong_price', 'booking_problem',
      'should_have_transferred', 'hard_to_understand', 'other') then
    raise exception 'invalid reason' using errcode = '22023';
  end if;
  if not private.is_member(p_tenant_id) then
    return null;
  end if;

  select c.follow_up_status into v_follow
  from public.calls c
  where c.id = p_call_id and c.tenant_id = p_tenant_id
  for update;
  if not found then
    return null;
  end if;

  select f.id, f.reason into v_id, v_old
  from public.call_feedback f
  where f.tenant_id = p_tenant_id and f.call_id = p_call_id and f.user_id = v_uid and f.withdrawn_at is null
  for update;

  if v_id is null then
    insert into public.call_feedback (tenant_id, call_id, user_id, reason)
    values (p_tenant_id, p_call_id, v_uid, p_reason)
    returning id into v_id;
    perform private.write_audit(p_tenant_id, v_uid, 'user', 'call.feedback_set', 'call', p_call_id,
      jsonb_build_object('feedback_id', v_id, 'reason', p_reason));
  elsif v_old is distinct from p_reason then
    update public.call_feedback set reason = p_reason where id = v_id and tenant_id = p_tenant_id;
    perform private.write_audit(p_tenant_id, v_uid, 'user', 'call.feedback_set', 'call', p_call_id,
      jsonb_build_object('feedback_id', v_id, 'reason', p_reason, 'from', v_old));
  end if;

  if v_follow = 'none' then
    update public.calls set follow_up_status = 'needs_action', updated_at = now()
    where id = p_call_id and tenant_id = p_tenant_id and follow_up_status = 'none';
    if found then
    perform private.write_audit(p_tenant_id, v_uid, 'user', 'call.follow_up_status_set', 'call', p_call_id,
      jsonb_build_object('from', 'none', 'to', 'needs_action', 'via', 'call_feedback'));
    end if;
  end if;
  return v_id;
end;
$$;
revoke all on function public.call_feedback_set(uuid, uuid, text) from public, anon;
grant execute on function public.call_feedback_set(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------- call_feedback_withdraw
-- Withdraws the caller's own live feedback (the Undo). False when there is nothing of theirs to withdraw.
create or replace function public.call_feedback_withdraw(p_tenant_id uuid, p_call_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_reason text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    return false;
  end if;

  perform 1 from public.calls c where c.id = p_call_id and c.tenant_id = p_tenant_id for update;
  if not found then
    return false;
  end if;

  select f.id, f.reason into v_id, v_reason
  from public.call_feedback f
  where f.tenant_id = p_tenant_id and f.call_id = p_call_id and f.user_id = v_uid and f.withdrawn_at is null
  for update;
  if v_id is null then
    return false;
  end if;

  update public.call_feedback set withdrawn_at = now() where id = v_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'call.feedback_withdrawn', 'call', p_call_id,
    jsonb_build_object('feedback_id', v_id, 'reason', v_reason));
  return true;
end;
$$;
revoke all on function public.call_feedback_withdraw(uuid, uuid) from public, anon;
grant execute on function public.call_feedback_withdraw(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------- call_feedback_mine
-- The caller's own live feedback on some calls (so the screen can show "You said: ..."), without exposing user_id.
create or replace function public.call_feedback_mine(p_tenant_id uuid, p_call_ids uuid[])
returns table (call_id uuid, reason text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    return;
  end if;
  return query
    select f.call_id, f.reason
    from public.call_feedback f
    where f.tenant_id = p_tenant_id and f.call_id = any (p_call_ids)
      and f.user_id = auth.uid() and f.withdrawn_at is null;
end;
$$;
revoke all on function public.call_feedback_mine(uuid, uuid[]) from public, anon;
grant execute on function public.call_feedback_mine(uuid, uuid[]) to authenticated;

-- ---------------------------------------------------------------- record_signal
-- Aggregate mistake signals (docs/26). Members only; not audited (it is telemetry, not a business write, and it
-- holds no resource id). Unknown values are refused. Past 200 rows per person per hour a call is dropped silently
-- (returns false) so a stuck client can never fill the table. A non-member also gets false.
create or replace function public.record_signal(p_tenant_id uuid, p_signal text, p_area text, p_action text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_signal is null or p_signal not in ('undo_used', 'undo_refused', 'save_failed')
     or p_area is null or p_area not in ('today', 'calls', 'customers', 'appointments', 'receptionist', 'settings', 'notifications')
     or p_action is null or p_action not in ('call.follow_up', 'call.feedback', 'call.undo', 'customer.change',
       'customer.undo') then
    raise exception 'invalid signal' using errcode = '22023';
  end if;
  if not private.is_member(p_tenant_id) then
    return false;
  end if;

  -- One writer per person at a time, so the cap is exact under parallel calls.
  perform pg_advisory_xact_lock(hashtextextended('record_signal:' || v_uid::text, 0));
  if (select count(*) from public.usage_signals s
      where s.user_id = v_uid and s.created_at > now() - interval '1 hour') >= 200 then
    return false;
  end if;

  insert into public.usage_signals (tenant_id, user_id, signal, area, action)
  values (p_tenant_id, v_uid, p_signal, p_area, p_action);
  return true;
end;
$$;
revoke all on function public.record_signal(uuid, text, text, text) from public, anon;
grant execute on function public.record_signal(uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------- purge_usage_signals
-- Service role only (the maintenance job). Deletes rows older than the given number of days (180 by default).
create or replace function public.purge_usage_signals(p_older_than_days integer default 180)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_older_than_days is null or p_older_than_days < 1 then
    raise exception 'invalid age' using errcode = '22023';
  end if;
  delete from public.usage_signals where created_at < now() - make_interval(days => p_older_than_days);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.purge_usage_signals(integer) from public, anon, authenticated;
grant execute on function public.purge_usage_signals(integer) to service_role;
