-- P26 | Scheduling: the Google Calendar copy becomes a desired-state reconciler (decision O2,
-- factory/briefs/2026-12-11-p26/decision.md). Forward migration: 0500 stays as it was applied.
--
-- The visit row is the only truth. Its sync columns say what the outside calendar should show; one pure planner in the
-- application compares that with what Google shows; ONE function here (calendar_sync_record_service) is the only place a
-- visit becomes confirmed by the calendar and the only writer of synced_version. The append-only event ledger, the claim
-- (settle_token) and the step protocol (begin, record, follow_ledger, adopt, release) go.
--
-- Invariants:
--  * Lock order everywhere (R8, L-017): the customer, then the people (in id order), then the visit row. Hold, confirm,
--    move, cancel, resolve, finish, the sweep and the record function all follow it (private.lock_visit_ordered).
--  * sync_version rises on any change of staff, times, status class (held, live, dead) or connection (one trigger, one
--    home). A change of the connection to another provider calendar also takes the next event generation (the event id is
--    the visit uuid without hyphens plus two hex digits of that generation, so an id is used once). At 255 the trigger
--    does not wrap: the visit is flagged `refused` and a person is asked.
--  * synced_version = sync_version means: the event of the current generation was seen on the current connection with the
--    visit's times. Only calendar_sync_record_service writes it (and it compares version, connection, generation and times
--    inside one transaction under the locks; otherwise it answers `stale`).
--  * Every timer is on the database clock (now()).
--  * No customer text and no event content reaches an audit row: ids, enum values and codes only.

-- ---------------------------------------------------------------- columns
alter table public.calendar_connections
  add column next_reconcile_at timestamptz not null default now(),
  add column sync_backoff_until timestamptz,
  add column sync_failures smallint not null default 0 check (sync_failures >= 0);

alter table public.appointments
  add column calendar_connection_id uuid,
  add column calendar_event_gen smallint not null default 0 check (calendar_event_gen between 0 and 255),
  add column sync_version integer not null default 0 check (sync_version >= 0),
  add column synced_version integer check (synced_version >= 0),
  add column sync_attempts smallint not null default 0 check (sync_attempts >= 0),
  add column next_sync_at timestamptz,
  -- When the current version became unsynced (the 30 minute rule counts from here).
  add column sync_dirty_since timestamptz,
  add column sync_problem text check (sync_problem in ('no_calendar', 'edited_in_google', 'removed_in_google', 'duplicate', 'refused', 'stale', 'off')),
  add column sync_problem_at timestamptz,
  -- What Google showed when a person edited the event (for the card: "Alice moved 10:00 to 11:00").
  add column sync_seen_starts_at timestamptz,
  add column sync_seen_ends_at timestamptz,
  add constraint appointments_synced_le check (synced_version is null or synced_version <= sync_version),
  add constraint appointments_calendar_connection_fk foreign key (tenant_id, calendar_connection_id)
    references public.calendar_connections (tenant_id, id);

-- ---------------------------------------------------------------- backfill from the ledger (local and test rows only)
-- gen = the ledger row's seq, the connection of the current row, synced only when the event was seen with the visit's times.
-- No live Google connection was ever made (H01 deferred); on any shared database export calendar_events and dry-run first.
select pg_catalog.set_config('app.appointment_write', 'on', true);
update public.appointments a
set calendar_connection_id = e.connection_id,
    calendar_event_gen = e.seq,
    sync_version = 1,
    synced_version = case when e.state = 'exists' and e.seen_starts_at = a.starts_at and e.seen_ends_at = a.ends_at then 1 end,
    sync_dirty_since = case when e.state = 'exists' and e.seen_starts_at = a.starts_at and e.seen_ends_at = a.ends_at then null else now() end,
    sync_problem = case when e.needs_person or (e.state = 'gone' and e.gone_reason in ('refused', 'never_sent')
                                               and a.status in ('confirmed', 'completed', 'no_show')) then 'stale' end,
    sync_problem_at = case when e.needs_person then now() end
from public.calendar_events e
where e.tenant_id = a.tenant_id and e.id = a.current_event and e.state <> 'released';
select pg_catalog.set_config('app.appointment_write', '', true);

-- ---------------------------------------------------------------- the guard and the version trigger
create or replace function private.appointments_status_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status and not private.appointment_edge_allowed(old.status, new.status) then
    raise exception 'invalid_transition' using errcode = '55000';
  end if;
  if (new.status, new.starts_at, new.ends_at, new.block_start, new.block_end, new.staff_id, new.calendar_connection_id,
      new.calendar_event_gen, new.sync_version, new.synced_version, new.sync_problem)
     is distinct from
     (old.status, old.starts_at, old.ends_at, old.block_start, old.block_end, old.staff_id, old.calendar_connection_id,
      old.calendar_event_gen, old.sync_version, old.synced_version, old.sync_problem)
     and coalesce(pg_catalog.current_setting('app.appointment_write', true), '') <> 'on' then
    raise exception 'direct_write_refused' using errcode = '55000';
  end if;
  return new;
end;
$$;

-- One home for "what Google should show changed". Runs after the guard (trigger names sort that way).
create or replace function private.appointments_sync_bump()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_old_class text := case when old.status = 'held' then 'h' when old.status in ('cancelled', 'failed', 'expired') then 'd' else 'l' end;
  v_new_class text := case when new.status = 'held' then 'h' when new.status in ('cancelled', 'failed', 'expired') then 'd' else 'l' end;
  v_old_cal text;
  v_new_cal text;
  v_bump boolean := false;
  v_new_gen boolean := false;
begin
  if (new.staff_id, new.starts_at, new.ends_at) is distinct from (old.staff_id, old.starts_at, old.ends_at)
     or v_old_class <> v_new_class
     or new.calendar_connection_id is distinct from old.calendar_connection_id then
    v_bump := true;
  end if;
  if new.calendar_connection_id is distinct from old.calendar_connection_id then
    if old.calendar_connection_id is not null and new.calendar_connection_id is not null then
      -- A calendar is one calendar id under one account: two accounts that both call theirs "primary" are two calendars.
      select c.provider_calendar_id || '|' || coalesce(c.account_email, c.id::text) into v_old_cal
      from public.calendar_connections c where c.tenant_id = old.tenant_id and c.id = old.calendar_connection_id;
      select c.provider_calendar_id || '|' || coalesce(c.account_email, c.id::text) into v_new_cal
      from public.calendar_connections c where c.tenant_id = new.tenant_id and c.id = new.calendar_connection_id;
      v_new_gen := v_old_cal is distinct from v_new_cal;
    elsif old.calendar_connection_id is null and new.calendar_connection_id is not null
          and (old.synced_version is not null or old.status <> 'held') then
      -- The visit may have a copy somewhere before it lost its calendar (a move through a person with none): a synced one,
      -- or one whose write was begun and never answered (L-027: unknown, not absent). Whatever calendar it lands on is a
      -- different place for that copy, so it starts the next generation (P26 reviews 1 and 2, M1): the old copy is then an
      -- older generation and is looked up and deleted once the new one is synced. A held visit has written nothing yet.
      v_new_gen := true;
    end if;
    if v_new_gen then
      if old.calendar_event_gen >= 255 then
        new.sync_problem := 'refused';
        new.sync_problem_at := now();
      else
        new.calendar_event_gen := old.calendar_event_gen + 1;
        new.synced_version := null;
      end if;
    end if;
  end if;
  if v_bump then
    new.sync_version := old.sync_version + 1;
    new.next_sync_at := null;
    new.sync_attempts := 0;
    if old.synced_version is not distinct from old.sync_version or old.sync_dirty_since is null then
      new.sync_dirty_since := now();
    end if;
    -- A person who moves the visit has answered "edited in Google"; and a visit that ended up dead has nothing to ask.
    if v_new_class = 'd' or (old.sync_problem = 'edited_in_google'
                             and (new.staff_id, new.starts_at, new.ends_at) is distinct from (old.staff_id, old.starts_at, old.ends_at)) then
      new.sync_problem := null;
      new.sync_problem_at := null;
      new.sync_seen_starts_at := null;
      new.sync_seen_ends_at := null;
    end if;
  end if;
  return new;
end;
$$;
create trigger appointments_sync_bump before update on public.appointments
  for each row execute function private.appointments_sync_bump();

-- ---------------------------------------------------------------- what the screen says
create or replace function public.appointment_calendar_state(p_appointment public.appointments)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when p_appointment.sync_problem in ('edited_in_google', 'removed_in_google', 'duplicate', 'refused', 'stale') then 'needs_person'
    when p_appointment.calendar_connection_id is null then 'none'
    when p_appointment.sync_problem in ('off', 'no_calendar') then 'none'
    when p_appointment.synced_version is distinct from p_appointment.sync_version then 'syncing'
    else 'synced'
  end;
$$;

create or replace function private.appointment_json(p public.appointments, p_replayed boolean default false)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('id', p.id, 'status', p.status, 'staff_id', p.staff_id, 'starts_at', p.starts_at,
    'ends_at', p.ends_at, 'hold_expires_at', p.hold_expires_at,
    'calendar', public.appointment_calendar_state(p),
    'pending', public.appointment_calendar_state(p) = 'syncing',
    'stale', public.appointment_calendar_state(p) = 'needs_person', 'replayed', p_replayed,
    'gen', p.calendar_event_gen, 'connection_id', p.calendar_connection_id, 'sync_problem', p.sync_problem,
    'version', p.sync_version);
$$;

-- ---------------------------------------------------------------- the one lock order (R8, P19)
-- The customer (the visit's contact and its job's contact, lowest id first, then the job), then the people involved
-- (lowest id first), then the visit row. The unlocked read up front only says WHICH rows to lock; after the visit is
-- locked the same facts are read again and, if one moved (a merge, a move by somebody else), the attempt is rolled back
-- (a sub-transaction: every lock of the attempt is let go) and the whole attempt starts over. Returns null when the
-- visit is unknown in this tenant.
create or replace function private.lock_visit_ordered(p_tenant_id uuid, p_id uuid, p_extra_staff uuid default null)
returns public.appointments
language plpgsql
set search_path = ''
as $$
declare
  v_lead uuid;
  v_contact uuid;
  v_staff uuid;
  v_lead_contact uuid;
  v_status text;
  v_job public.leads;
  v_row public.appointments;
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    select a.lead_id, a.contact_id, a.staff_id, a.status into v_lead, v_contact, v_staff, v_status
    from public.appointments a where a.id = p_id and a.tenant_id = p_tenant_id;
    if not found then
      return null;
    end if;
    v_lead_contact := null;
    if v_lead is not null then
      select l.contact_id into v_lead_contact from public.leads l where l.id = v_lead and l.tenant_id = p_tenant_id;
    end if;
    begin
      -- The job's contact always; the visit's own contact too once the visit is past `held` (a change then writes the
      -- customer's history). Both in id order, the order contact_merge and contact_unmerge use.
      if v_lead_contact is not null or (v_contact is not null and v_status <> 'held') then
        perform 1 from public.contacts c
        where c.tenant_id = p_tenant_id
          and c.id = any (array_remove(array[v_lead_contact, case when v_status <> 'held' then v_contact end], null))
        order by c.id for update;
      end if;
      if v_lead is not null then
        select * into v_job from public.leads l where l.id = v_lead and l.tenant_id = p_tenant_id for update;
        if not found or v_job.contact_id is distinct from v_lead_contact then
          raise exception 'lock_retry' using errcode = 'LL001';
        end if;
      end if;
      if p_extra_staff is null or p_extra_staff = v_staff then
        perform private.lock_staff(p_tenant_id, v_staff);
      else
        perform private.lock_staff(p_tenant_id, least(v_staff, p_extra_staff));
        perform private.lock_staff(p_tenant_id, greatest(v_staff, p_extra_staff));
      end if;
      select * into v_row from public.appointments a where a.id = p_id and a.tenant_id = p_tenant_id for update;
      if not found then
        return null;
      end if;
      if v_row.lead_id is not distinct from v_lead and v_row.contact_id is not distinct from v_contact and v_row.staff_id = v_staff then
        return v_row;
      end if;
      raise exception 'lock_retry' using errcode = 'LL001';
    exception
      when sqlstate 'LL001' then
        null; -- the sub-transaction is rolled back: nothing from this attempt stays locked
    end;
    if v_try >= 3 then
      return null;
    end if;
  end loop;
end;
$$;
revoke all on function private.lock_visit_ordered(uuid, uuid, uuid) from public, anon, authenticated;

-- A job is locked the safe way round: its contact first (read without a lock), then the job, and the job must still belong to
-- that contact (a merge may have moved it). When it does not, the attempt is rolled back (a sub-transaction), so the old
-- contact is NOT held while the next attempt waits for the new one (lock rules: nothing is held while waiting).
create or replace function private.lock_lead(p_tenant_id uuid, p_lead_id uuid)
returns public.leads
language plpgsql
set search_path = ''
as $$
declare
  v_contact uuid;
  v_lead public.leads;
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    select l.contact_id into v_contact from public.leads l where l.id = p_lead_id and l.tenant_id = p_tenant_id;
    if not found then
      return null;
    end if;
    begin
      perform 1 from public.contacts c where c.id = v_contact and c.tenant_id = p_tenant_id for update;
      select * into v_lead from public.leads l where l.id = p_lead_id and l.tenant_id = p_tenant_id for update;
      if not found then
        return null;
      end if;
      if v_lead.contact_id = v_contact then
        return v_lead;
      end if;
      raise exception 'lock_retry' using errcode = 'LL001';
    exception
      when sqlstate 'LL001' then
        null;
    end;
    if v_try >= 2 then
      return null;
    end if;
  end loop;
end;
$$;

-- A call says "booked" only while one of its visits is confirmed; unchanged except for the lock: FOR NO KEY UPDATE (not FOR
-- UPDATE) so two holds from one call, each holding the call's KEY SHARE through its foreign key, no longer upgrade into a cycle.
create or replace function private.refresh_call_booking(p_tenant_id uuid, p_call_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_old text;
  v_new text;
begin
  select c.disposition into v_old from public.calls c where c.id = p_call_id and c.tenant_id = p_tenant_id for no key update;
  if not found then
    return;
  end if;
  if exists (select 1 from public.appointments a where a.tenant_id = p_tenant_id and a.source_call_id = p_call_id
             and a.status in ('confirmed', 'completed')) then
    v_new := 'booked';
  elsif exists (select 1 from public.appointments a where a.tenant_id = p_tenant_id and a.source_call_id = p_call_id
                and a.status in ('held', 'pending_external', 'reconciliation_required')) then
    v_new := 'booking_pending';
  elsif v_old in ('booked', 'booking_pending') then
    v_new := 'unknown';
  else
    return;
  end if;
  if v_new <> v_old then
    update public.calls set disposition = v_new where id = p_call_id and tenant_id = p_tenant_id;
  end if;
end;
$$;

-- The hold sweep locks the calls of the stale holds first, lowest id first (the order contact_unmerge uses), then expires
-- the holds it can lock (skip locked: a visit somebody else holds is left for the next run).
create or replace function private.expire_stale_holds(p_tenant_id uuid, p_staff_id uuid, p_limit integer default null)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  r record;
  v_count integer := 0;
begin
  perform 1 from public.calls k
  where k.id in (
    select a.source_call_id from public.appointments a
    where (p_tenant_id is null or a.tenant_id = p_tenant_id)
      and (p_staff_id is null or a.staff_id = p_staff_id)
      and a.status = 'held' and a.hold_expires_at <= now() and a.source_call_id is not null)
  order by k.id for no key update;
  for r in
    select a.id, a.tenant_id from public.appointments a
    where (p_tenant_id is null or a.tenant_id = p_tenant_id)
      and (p_staff_id is null or a.staff_id = p_staff_id)
      and a.status = 'held' and a.hold_expires_at <= now()
    order by a.id
    limit p_limit
    for update skip locked
  loop
    perform private.appointment_transition(r.tenant_id, r.id, 'expired');
    perform private.write_audit(r.tenant_id, null, 'service', 'appointment.hold_expired', 'appointment', r.id, '{}'::jsonb);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

create or replace function public.contact_unmerge(p_tenant_id uuid, p_from_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_from public.contacts;
  v_into public.contacts;
  v_into_id uuid;
  v_meta jsonb;
  v_calls uuid[];
  v_leads uuid[];
  v_events uuid[];
  v_filled text[];
  v_later_calls uuid[];
  v_moved_leads uuid[];
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return false;
  end if;
  -- Learn the partner without a lock, then lock both contacts in id order (the order contact_merge uses).
  select c.merged_into_id into v_into_id from public.contacts c where c.id = p_from_id and c.tenant_id = p_tenant_id;
  if v_into_id is null then
    return false;
  end if;
  perform 1 from public.contacts
  where tenant_id = p_tenant_id and id in (p_from_id, v_into_id) order by id for update;
  select * into v_from from public.contacts where id = p_from_id and tenant_id = p_tenant_id;
  if not found or v_from.merged_into_id is distinct from v_into_id then
    return false;
  end if;
  select * into v_into from public.contacts where id = v_into_id and tenant_id = p_tenant_id;
  -- Unmerge is the reverse of merge, in order: the customer it was merged into must not be merged itself.
  if v_into.merged_into_id is not null then
    raise exception 'merge_order' using errcode = '55000';
  end if;

  select e.meta into v_meta from public.contact_events e
  where e.tenant_id = p_tenant_id and e.kind = 'merged' and e.meta ->> 'from_id' = p_from_id::text
  order by e.created_at desc, e.id desc limit 1;
  if v_meta is null then
    return false;
  end if;

  v_calls := array(select x::uuid from jsonb_array_elements_text(v_meta -> 'call_ids') x);
  v_leads := array(select x::uuid from jsonb_array_elements_text(v_meta -> 'lead_ids') x);
  v_events := array(select x::uuid from jsonb_array_elements_text(v_meta -> 'event_ids') x);
  v_filled := array(select x from jsonb_array_elements_text(v_meta -> 'filled') x);

  -- Calls that came in after the merge from the merged customer's own number were linked to the live one.
  v_later_calls := case when v_from.phone_e164 is null then '{}'::uuid[] else array(
    select k.id from public.calls k
    where k.tenant_id = p_tenant_id and k.contact_id = v_into.id and k.caller_e164 = v_from.phone_e164
      and not (k.id = any (v_calls))
      and exists (select 1 from public.contact_events e
                  where e.tenant_id = p_tenant_id and e.kind = 'call_linked' and e.contact_id = v_into.id
                    and e.meta ->> 'call_id' = k.id::text and e.created_at > v_from.merged_at)) end;

  -- The calls that move back are locked first, lowest id first: the order the hold sweep uses (P19, no cycle between the two).
  perform 1 from public.calls k where k.tenant_id = p_tenant_id and (k.id = any (v_calls) or k.id = any (v_later_calls)) order by k.id for no key update;
  -- Only rows that still sit on the contact they were merged into move back.
  update public.calls set contact_id = p_from_id
  where tenant_id = p_tenant_id and contact_id = v_into.id and (id = any (v_calls) or id = any (v_later_calls));
  with moved as (
    update public.leads set contact_id = p_from_id
    where tenant_id = p_tenant_id and contact_id = v_into.id
      and (id = any (v_leads) or source_call_id = any (v_later_calls))
    returning id)
  select coalesce(array_agg(id), '{}'::uuid[]) into v_moved_leads from moved;
  -- A job's later history (stage changes, notes written on the job) follows the job.
  update public.contact_events set contact_id = p_from_id
  where tenant_id = p_tenant_id and contact_id = v_into.id
    and (id = any (v_events) or lead_id = any (v_moved_leads)
         or (kind = 'call_linked' and meta ->> 'call_id' = any (array(select x::text from unnest(v_later_calls) x))));

  -- Clear only what the merge filled, and only if it still holds the value it was filled with.
  update public.contacts c
  set name = case when 'name' = any (v_filled) and c.name is not distinct from v_from.name then null else c.name end,
      email = case when 'email' = any (v_filled) and c.email is not distinct from v_from.email then null else c.email end,
      address = case when 'address' = any (v_filled) and c.address is not distinct from v_from.address then null else c.address end
  where c.id = v_into.id and c.tenant_id = p_tenant_id;

  begin
    update public.contacts set merged_into_id = null, merged_at = null
    where id = p_from_id and tenant_id = p_tenant_id;
  exception when unique_violation then
    raise exception 'phone_in_use' using errcode = '23505';
  end;

  perform private.add_event(p_tenant_id, p_from_id, null, 'unmerged', null,
    jsonb_build_object('from_id', p_from_id, 'into_id', v_into.id), v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'contact.unmerged', 'contact', p_from_id,
    jsonb_build_object('from_id', p_from_id, 'into_id', v_into.id));
  return true;
end;
$$;

-- ---------------------------------------------------------------- confirm ("customer said yes")
-- With a calendar the visit goes held -> pending_external here (the connection is recorded on the visit) and the
-- application writes the event; it becomes confirmed only through calendar_sync_record_service. Without one it is
-- confirmed at once (our calendar is the record).
create or replace function public.appointment_confirm(p_tenant_id uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.appointments;
  v_conn public.calendar_connections;
  v_meta jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_row := private.lock_visit_ordered(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status in ('confirmed', 'pending_external') then
    -- A second click on Confirm: nothing is written.
    return private.appointment_json(v_row, true) || case when v_row.status = 'pending_external' then jsonb_build_object('needs_external', true) else '{}'::jsonb end;
  end if;
  if v_row.status <> 'held' then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  if v_row.hold_expires_at <= now() then
    perform private.appointment_transition(p_tenant_id, p_id, 'expired');
    perform private.write_audit(p_tenant_id, null, 'service', 'appointment.hold_expired', 'appointment', p_id, '{}'::jsonb);
    return jsonb_build_object('error', 'hold_expired', 'status', 'expired');
  end if;
  v_conn := private.staff_calendar(p_tenant_id, v_row.staff_id);
  if v_conn.id is not null then
    perform private.appointment_write_on();
    update public.appointments set calendar_connection_id = v_conn.id where id = p_id and tenant_id = p_tenant_id;
    perform private.appointment_write_off();
    v_row := private.appointment_transition(p_tenant_id, p_id, 'pending_external');
    perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.external_begun', 'appointment', p_id,
      jsonb_build_object('staff_id', v_row.staff_id, 'provider', v_conn.provider));
    return private.appointment_json(v_row) || jsonb_build_object('needs_external', true);
  end if;

  v_row := private.appointment_transition(p_tenant_id, p_id, 'confirmed');
  v_meta := private.appointment_booked_effects(v_row, v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.confirmed', 'appointment', p_id,
    jsonb_build_object('from', 'held', 'external', false) || v_meta);
  return private.appointment_json(v_row);
end;
$$;

-- ---------------------------------------------------------------- resolve (a visit that needs checking)
create or replace function public.appointment_resolve(p_tenant_id uuid, p_id uuid, p_choice text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.appointments;
  v_meta jsonb := '{}'::jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_choice is null or p_choice not in ('keep', 'cancel') then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_row := private.lock_visit_ordered(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status <> 'reconciliation_required' then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  if p_choice = 'cancel' then
    return private.appointment_cancel_core(p_tenant_id, p_id, null, v_uid, 'cancel');
  end if;
  -- "Keep, not on Google": the visit stays booked in our calendar and nothing more is written to Google for it.
  v_row := private.appointment_transition(p_tenant_id, p_id, 'confirmed', jsonb_build_object('external_conflict', false));
  perform private.appointment_write_on();
  update public.appointments set sync_problem = 'off', sync_problem_at = now(), sync_seen_starts_at = null, sync_seen_ends_at = null
  where id = p_id and tenant_id = p_tenant_id returning * into v_row;
  perform private.appointment_write_off();
  v_meta := private.appointment_booked_effects(v_row, v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.resolved', 'appointment', p_id,
    jsonb_build_object('choice', p_choice, 'manual', true) || v_meta);
  return private.appointment_json(v_row);
end;
$$;

-- ---------------------------------------------------------------- move
-- Final in our records the moment the database accepts it (the exclusion holds the new slot); the calendar follows.
-- A confirmed visit's connection is re-pointed at the new person's connection; the trigger takes the next event
-- generation when that is another provider calendar.
create or replace function public.appointment_move(
  p_tenant_id uuid, p_id uuid, p_starts_at timestamptz, p_staff_id uuid,
  p_expected_starts_at timestamptz default null, p_expected_staff_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.appointments;
  v_new public.appointments;
  v_type public.appointment_types;
  v_cal public.calendar_connections;
  v_staff uuid;
  v_conn uuid;
  v_err text;
  v_len interval;
  v_before interval;
  v_after interval;
  v_ends timestamptz;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_row := private.lock_visit_ordered(p_tenant_id, p_id, p_staff_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status not in ('held', 'confirmed') then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  if (p_expected_starts_at is not null and v_row.starts_at <> p_expected_starts_at)
     or (p_expected_staff_id is not null and v_row.staff_id <> p_expected_staff_id) then
    return jsonb_build_object('error', 'changed', 'status', v_row.status);
  end if;
  if v_row.status = 'held' and v_row.hold_expires_at <= now() then
    perform private.appointment_transition(p_tenant_id, p_id, 'expired');
    perform private.write_audit(p_tenant_id, null, 'service', 'appointment.hold_expired', 'appointment', p_id, '{}'::jsonb);
    return jsonb_build_object('error', 'hold_expired', 'status', 'expired');
  end if;

  v_staff := coalesce(p_staff_id, v_row.staff_id);
  if p_starts_at is null or date_trunc('minute', p_starts_at) <> p_starts_at then
    return jsonb_build_object('error', 'invalid');
  end if;
  if p_starts_at = v_row.starts_at and v_staff = v_row.staff_id then
    return private.appointment_json(v_row) || jsonb_build_object('unchanged', true);
  end if;

  select * into v_type from public.appointment_types t where t.id = v_row.appointment_type_id and t.tenant_id = p_tenant_id;
  v_len := v_row.ends_at - v_row.starts_at;
  v_before := v_row.starts_at - v_row.block_start;
  v_after := v_row.block_end - v_row.ends_at;
  v_ends := p_starts_at + v_len;
  v_err := private.appointment_slot_error(p_tenant_id, v_staff, v_type, p_starts_at, v_ends, true);
  if v_err is not null then
    return jsonb_build_object('error', v_err);
  end if;

  perform private.expire_stale_holds(p_tenant_id, v_staff);

  v_conn := v_row.calendar_connection_id;
  if v_row.status = 'confirmed' then
    v_cal := private.staff_calendar(p_tenant_id, v_staff);
    v_conn := case when v_staff <> v_row.staff_id then v_cal.id else coalesce(v_cal.id, v_row.calendar_connection_id) end;
  end if;

  begin
    perform private.appointment_write_on();
    update public.appointments
    set staff_id = v_staff, starts_at = p_starts_at, ends_at = v_ends,
        block_start = p_starts_at - v_before, block_end = v_ends + v_after,
        calendar_connection_id = v_conn
    where id = p_id and tenant_id = p_tenant_id
    returning * into v_new;
    perform private.appointment_write_off();
  exception
    when deadlock_detected or serialization_failure then
      return jsonb_build_object('error', 'busy');
    when exclusion_violation then
      return jsonb_build_object('error', 'slot_taken');
  end;

  if v_new.contact_id is not null and v_new.status = 'confirmed' then
    perform private.add_event(p_tenant_id, v_new.contact_id, v_new.lead_id, 'visit_moved', null,
      jsonb_build_object('appointment_id', p_id), v_uid);
  end if;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.moved', 'appointment', p_id,
    jsonb_build_object('from_staff_id', v_row.staff_id, 'to_staff_id', v_staff));
  return private.appointment_json(v_new) || jsonb_build_object('previous', jsonb_build_object(
    'starts_at', v_row.starts_at, 'staff_id', v_row.staff_id, 'gen', v_row.calendar_event_gen,
    'connection_id', v_row.calendar_connection_id));
end;
$$;

-- ---------------------------------------------------------------- cancel
create or replace function private.appointment_cancel_core(
  p_tenant_id uuid, p_id uuid, p_reason text, p_actor uuid, p_choice text default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_row public.appointments;
  v_reason text := nullif(btrim(p_reason), '');
  v_from text;
begin
  v_row := private.lock_visit_ordered(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status not in ('held', 'pending_external', 'confirmed', 'reconciliation_required') then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  v_from := v_row.status;
  v_row := private.appointment_transition(p_tenant_id, p_id, 'cancelled', jsonb_build_object('cancel_reason', v_reason));
  if v_row.contact_id is not null and v_from = 'confirmed' then
    perform private.add_event(p_tenant_id, v_row.contact_id, v_row.lead_id, 'visit_cancelled', null,
      jsonb_build_object('appointment_id', p_id), p_actor);
  end if;
  if p_choice is not null then
    perform private.write_audit(p_tenant_id, p_actor, 'user', 'appointment.resolved', 'appointment', p_id,
      jsonb_build_object('choice', p_choice, 'manual', true));
  else
    perform private.write_audit(p_tenant_id, p_actor, 'user', 'appointment.cancelled', 'appointment', p_id,
      jsonb_build_object('from', v_from, 'has_reason', v_reason is not null));
  end if;
  return private.appointment_json(v_row);
end;
$$;

-- ---------------------------------------------------------------- finish (and its 24 hour undo)
-- completed and no_show are live states for the calendar: the event stays (the visit may return to confirmed).
create or replace function public.appointment_finish(p_tenant_id uuid, p_id uuid, p_outcome text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.appointments;
  v_from text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_outcome is null or p_outcome not in ('completed', 'no_show', 'confirmed') then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not private.is_member(p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_row := private.lock_visit_ordered(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_from := v_row.status;
  if p_outcome = 'confirmed' then
    if v_from not in ('completed', 'no_show') or v_row.finished_at <= now() - interval '24 hours' then
      return jsonb_build_object('error', 'invalid_state', 'status', v_from);
    end if;
    -- Back to confirmed: the slot must still be free (another visit may have taken it since). A hold that ran out
    -- does not count: sweep it first, the same way a new hold does. The person is already locked (R8).
    perform private.expire_stale_holds(p_tenant_id, v_row.staff_id);
    begin
      v_row := private.appointment_transition(p_tenant_id, p_id, 'confirmed');
    exception
      when deadlock_detected or serialization_failure then
        return jsonb_build_object('error', 'busy', 'status', v_from);
      when exclusion_violation then
        return jsonb_build_object('error', 'slot_taken', 'status', v_from);
    end;
    perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.finish_reversed', 'appointment', p_id,
      jsonb_build_object('from', v_from));
    return private.appointment_json(v_row);
  end if;

  if v_from <> 'confirmed' then
    return jsonb_build_object('error', 'invalid_state', 'status', v_from);
  end if;
  if v_row.starts_at > now() then
    return jsonb_build_object('error', 'too_early', 'status', v_from);
  end if;
  v_row := private.appointment_transition(p_tenant_id, p_id, p_outcome);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.finished', 'appointment', p_id,
    jsonb_build_object('outcome', p_outcome));
  return private.appointment_json(v_row);
end;
$$;

-- ---------------------------------------------------------------- the visit as the sync needs it (read only)
-- Everything one write to the outside calendar needs, in one answer: the visit's facts, its connection and calendar.
create or replace function public.calendar_sync_load_service(p_tenant_id uuid, p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select jsonb_build_object('id', a.id, 'status', a.status, 'staff_id', a.staff_id, 'starts_at', a.starts_at,
      'ends_at', a.ends_at, 'gen', a.calendar_event_gen, 'version', a.sync_version, 'synced_version', a.synced_version,
      'sync_problem', a.sync_problem, 'connection_id', a.calendar_connection_id,
      'calendar_id', c.provider_calendar_id, 'connection_status', c.status,
      'time_zone', coalesce(t.timezone, 'UTC'),
      'summary', coalesce(ty.name, 'Visit') || coalesce(': ' || ct.name, ''), 'location', a.site_address)
    from public.appointments a
    join public.tenants t on t.id = a.tenant_id
    left join public.calendar_connections c on c.tenant_id = a.tenant_id and c.id = a.calendar_connection_id
    left join public.appointment_types ty on ty.tenant_id = a.tenant_id and ty.id = a.appointment_type_id
    left join public.contacts ct on ct.tenant_id = a.tenant_id and ct.id = a.contact_id
    where a.id = p_id and a.tenant_id = p_tenant_id), jsonb_build_object('error', 'not_found'));
$$;

-- ---------------------------------------------------------------- the one gate: record what the calendar showed
-- p_kind:
--   present   the event of generation p_gen was seen on p_connection_id with p_starts_at/p_ends_at (a 2xx write, or a live
--             get after a 409, or a listing). A pending or reconciliation_required visit becomes confirmed HERE and
--             nowhere else; synced_version := sync_version.
--   removed   the event of a visit that is cancelled, failed or expired is gone (or never was); synced_version := sync_version.
--   problem   a person must look: p_problem is one of the five asks (the times the event shows go to the card).
--   bump_gen  the id of this generation cannot be used (a cancelled event holds it): take the next generation.
-- Everything is compared under the locks (customer, person, visit) with what the caller read: the version, the
-- connection, the generation and (present) the times. Anything else answers {"recorded": false, "reason": "stale"}.
create or replace function public.calendar_sync_record_service(
  p_tenant_id uuid, p_id uuid, p_version integer, p_connection_id uuid, p_gen integer, p_kind text,
  p_starts_at timestamptz default null, p_ends_at timestamptz default null, p_problem text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.appointments;
  v_from text;
  v_meta jsonb := '{}'::jsonb;
  v_stale constant jsonb := jsonb_build_object('recorded', false, 'reason', 'stale');
begin
  if p_kind is null or p_kind not in ('present', 'removed', 'problem', 'bump_gen')
     or p_version is null or p_gen is null or p_gen not between 0 and 255
     or (p_kind = 'present' and (p_starts_at is null or p_ends_at is null))
     or (p_kind = 'problem' and (p_problem is null or p_problem not in ('edited_in_google', 'removed_in_google', 'duplicate', 'refused', 'stale'))) then
    return jsonb_build_object('error', 'invalid');
  end if;
  v_row := private.lock_visit_ordered(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.sync_version <> p_version or v_row.calendar_connection_id is distinct from p_connection_id
     or v_row.calendar_event_gen <> p_gen then
    return v_stale || private.appointment_json(v_row);
  end if;
  v_from := v_row.status;

  if p_kind = 'present' then
    if v_from not in ('pending_external', 'reconciliation_required', 'confirmed', 'completed', 'no_show')
       or v_row.starts_at <> p_starts_at or v_row.ends_at <> p_ends_at then
      return v_stale || private.appointment_json(v_row);
    end if;
    if v_from in ('pending_external', 'reconciliation_required') then
      v_row := private.appointment_transition(p_tenant_id, p_id, 'confirmed', jsonb_build_object('external_conflict', false));
      v_meta := private.appointment_booked_effects(v_row, null);
      perform private.write_audit(p_tenant_id, null, 'service', 'appointment.confirmed', 'appointment', p_id,
        jsonb_build_object('from', v_from, 'external', true) || v_meta);
    end if;
    perform private.appointment_write_on();
    update public.appointments
    set synced_version = sync_version, sync_dirty_since = null, sync_attempts = 0, next_sync_at = null,
        sync_problem = case when sync_problem in ('stale', 'no_calendar') then null else sync_problem end,
        sync_problem_at = case when sync_problem in ('stale', 'no_calendar') then null else sync_problem_at end
    where id = p_id and tenant_id = p_tenant_id returning * into v_row;
    perform private.appointment_write_off();
  elsif p_kind = 'removed' then
    if v_from not in ('cancelled', 'failed', 'expired') then
      return v_stale || private.appointment_json(v_row);
    end if;
    perform private.appointment_write_on();
    update public.appointments
    set synced_version = sync_version, sync_dirty_since = null, sync_attempts = 0, next_sync_at = null
    where id = p_id and tenant_id = p_tenant_id returning * into v_row;
    perform private.appointment_write_off();
  elsif p_kind = 'problem' then
    if v_from in ('cancelled', 'failed', 'expired', 'held') then
      return v_stale || private.appointment_json(v_row);
    end if;
    perform private.appointment_write_on();
    update public.appointments
    set sync_problem = p_problem, sync_problem_at = now(), sync_seen_starts_at = p_starts_at, sync_seen_ends_at = p_ends_at
    where id = p_id and tenant_id = p_tenant_id returning * into v_row;
    perform private.appointment_write_off();
    perform private.write_audit(p_tenant_id, null, 'service', 'appointment.sync_problem', 'appointment', p_id,
      jsonb_build_object('problem', p_problem));
  else
    if v_from in ('cancelled', 'failed', 'expired', 'held') then
      return v_stale || private.appointment_json(v_row);
    end if;
    perform private.appointment_write_on();
    if v_row.calendar_event_gen >= 255 then
      update public.appointments set sync_problem = 'refused', sync_problem_at = now()
      where id = p_id and tenant_id = p_tenant_id returning * into v_row;
    else
      update public.appointments
      set calendar_event_gen = calendar_event_gen + 1, synced_version = null, sync_version = sync_version + 1,
          sync_attempts = 0, next_sync_at = null, sync_dirty_since = coalesce(sync_dirty_since, now())
      where id = p_id and tenant_id = p_tenant_id returning * into v_row;
      perform private.write_audit(p_tenant_id, null, 'service', 'appointment.sync_generation', 'appointment', p_id,
        jsonb_build_object('gen', v_row.calendar_event_gen));
    end if;
    perform private.appointment_write_off();
  end if;
  return private.appointment_json(v_row) || jsonb_build_object('recorded', true);
end;
$$;

-- A try failed (nothing is known): count it and schedule the next one. Two clocks, kept apart on purpose (P26 review 1, M2):
--  - the visit's own (`next_sync_at`, 1, 2, 4, 8, 10 minutes by `sync_attempts`): one visit that fails every time waits
--    its turn and never holds anybody else;
--  - the connection's (1, 2, 4, 8, 10 minutes): only for a failure that says something about the connection (no tokens,
--    revoked, rate limit, timeout, 5xx). A refusal of one visit passes `p_visit_only` and leaves the connection alone, so
--    the calendar's listing and every other visit on it keep running.
create or replace function public.calendar_sync_note_service(
  p_tenant_id uuid, p_connection_id uuid, p_ok boolean, p_id uuid default null, p_visit_only boolean default false)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_ok is null then
    return false;
  end if;
  if p_ok then
    update public.calendar_connections set sync_failures = 0, sync_backoff_until = null
    where id = p_connection_id and tenant_id = p_tenant_id and (sync_failures > 0 or sync_backoff_until is not null);
  else
    if not coalesce(p_visit_only, false) or p_id is null then
      update public.calendar_connections
      set sync_failures = least(sync_failures + 1, 30),
          sync_backoff_until = now() + least(power(2, sync_failures)::integer, 10) * interval '1 minute'
      where id = p_connection_id and tenant_id = p_tenant_id and status not in ('revoked', 'replaced');
    end if;
    if p_id is not null then
      update public.appointments
      set sync_attempts = least(sync_attempts + 1, 1000),
          next_sync_at = now() + least(power(2, least(sync_attempts, 10))::integer, 10) * interval '1 minute'
      where id = p_id and tenant_id = p_tenant_id;
    end if;
  end if;
  return true;
end;
$$;

-- Is this connection in backoff right now? (A caller that is about to make an inline call asks first.)
create or replace function public.calendar_sync_backoff_service(p_tenant_id uuid, p_connection_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select c.sync_backoff_until > now() from public.calendar_connections c
                   where c.id = p_connection_id and c.tenant_id = p_tenant_id), false);
$$;

-- ---------------------------------------------------------------- the job's lists
-- Visits whose copy is behind: oldest first, usable connections only, not in backoff. Writes stop for a visit that a
-- person has been asked about (edited, removed, duplicate, refused) and for one kept off Google; a dead visit
-- (cancelled, failed, expired) is always worked on because its event must go.
create or replace function public.calendar_sync_due_service(p_limit integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('tenant_id', x.tenant_id, 'appointment_id', x.id, 'connection_id', x.calendar_connection_id)), '[]'::jsonb)
  from (
    select a.tenant_id, a.id, a.calendar_connection_id
    from public.appointments a
    join public.calendar_connections c on c.tenant_id = a.tenant_id and c.id = a.calendar_connection_id
    where a.calendar_connection_id is not null
      and a.synced_version is distinct from a.sync_version
      and c.status = 'connected'
      and (c.sync_backoff_until is null or c.sync_backoff_until <= now())
      and (a.next_sync_at is null or a.next_sync_at <= now())
      and (a.status in ('cancelled', 'failed', 'expired')
           or (a.status <> 'held' and (a.sync_problem is null or a.sync_problem in ('stale', 'no_calendar'))))
    order by coalesce(a.sync_dirty_since, a.updated_at), a.id
    limit greatest(coalesce(p_limit, 100), 1)
  ) x;
$$;

-- Calendars due for a listing: one entry per (tenant, provider calendar), whatever the number of connections on it
-- (red F2: a calendar belongs to nobody in particular). Claims what it returns for 5 minutes, so one run takes about
-- a fifth of the calendars and a crashed run costs at most one interval.
create or replace function public.calendar_reconcile_due_service(p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_out jsonb;
begin
  -- One listing per (tenant, calendar, account): two staff on one shared calendar are listed once per account (each by
  -- its own login), and two accounts that both call their calendar "primary" are never mixed up.
  with due as (
    select c.tenant_id, c.provider_calendar_id, coalesce(c.account_email, c.id::text) as account, min(c.id::text)::uuid as connection_id
    from public.calendar_connections c
    where c.status = 'connected' and c.next_reconcile_at <= now()
      and (c.sync_backoff_until is null or c.sync_backoff_until <= now())
    group by c.tenant_id, c.provider_calendar_id, coalesce(c.account_email, c.id::text)
    order by min(c.next_reconcile_at)
    limit greatest(coalesce(p_limit, 200), 1)
  ), claimed as (
    update public.calendar_connections c set next_reconcile_at = now() + interval '5 minutes'
    from due where c.tenant_id = due.tenant_id and c.provider_calendar_id = due.provider_calendar_id
      and coalesce(c.account_email, c.id::text) = due.account and c.status = 'connected'
    returning due.tenant_id, due.provider_calendar_id, due.connection_id
  )
  select coalesce(jsonb_agg(distinct jsonb_build_object('tenant_id', claimed.tenant_id, 'calendar_id', claimed.provider_calendar_id,
    'connection_id', claimed.connection_id)), '[]'::jsonb) into v_out from claimed;
  return v_out;
end;
$$;

-- Connections that can no longer be written to (withdrawn, replaced, in error, or unavailable 30 minutes with three
-- failed attempts): a waiting booking goes to a person at once, a confirmed visit stays confirmed with `no_calendar`, a
-- visit that only has to lose its event is done (nothing can be removed through that connection).
create or replace function private.flag_dead_connection_visits(p_tenant_id uuid, p_connection_id uuid)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  r record;
  v_count integer := 0;
begin
  for r in
    select a.id, a.status from public.appointments a
    where a.tenant_id = p_tenant_id and a.calendar_connection_id = p_connection_id
      and (a.synced_version is distinct from a.sync_version or a.sync_problem is distinct from 'no_calendar')
      and (a.status in ('pending_external', 'reconciliation_required', 'confirmed', 'completed', 'no_show')
           or a.synced_version is distinct from a.sync_version)
    order by a.id
    for update skip locked
  loop
    if r.status in ('cancelled', 'failed', 'expired') then
      perform private.appointment_write_on();
      update public.appointments set synced_version = sync_version, sync_dirty_since = null where id = r.id and tenant_id = p_tenant_id;
      perform private.appointment_write_off();
    else
      if r.status = 'pending_external' then
        perform private.appointment_transition(p_tenant_id, r.id, 'reconciliation_required');
        perform private.write_audit(p_tenant_id, null, 'service', 'appointment.reconciliation_required', 'appointment', r.id,
          jsonb_build_object('from', 'pending_external', 'reason', 'no_calendar'));
      end if;
      perform private.appointment_write_on();
      update public.appointments set sync_problem = 'no_calendar', sync_problem_at = now()
      where id = r.id and tenant_id = p_tenant_id and (sync_problem is null or sync_problem in ('stale', 'no_calendar'));
      perform private.appointment_write_off();
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- The job's database half (no provider call). Returns {dead, pending_stale, confirmed_stale, put_back}.
--  (a) visits on a dead connection (see above);
--  (b) a pending booking older than 30 minutes goes to a person (reconciliation_required, `stale`), the job keeps trying;
--  (c) a live visit whose copy has been behind for 30 minutes is flagged `stale`;
--  (d) an Edited-in-Google card unanswered when the visit is within 60 minutes: put it back (the next version makes the
--      planner repair it as our own write), audited.
create or replace function public.appointments_flag_stale_service()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v_dead integer := 0;
  v_pending integer := 0;
  v_confirmed integer := 0;
  v_put integer := 0;
begin
  for r in
    select distinct a.tenant_id, a.calendar_connection_id from public.appointments a
    where a.calendar_connection_id is not null
      and private.connection_dead(a.tenant_id, a.calendar_connection_id)
      and (a.synced_version is distinct from a.sync_version or a.sync_problem is distinct from 'no_calendar')
    limit 200
  loop
    v_dead := v_dead + private.flag_dead_connection_visits(r.tenant_id, r.calendar_connection_id);
  end loop;

  for r in
    select a.tenant_id, a.id from public.appointments a
    where a.status = 'pending_external' and a.sync_dirty_since <= now() - interval '30 minutes'
    order by a.id limit 500 for update skip locked
  loop
    perform private.appointment_transition(r.tenant_id, r.id, 'reconciliation_required');
    perform private.appointment_write_on();
    update public.appointments set sync_problem = coalesce(sync_problem, 'stale'), sync_problem_at = coalesce(sync_problem_at, now())
    where id = r.id and tenant_id = r.tenant_id;
    perform private.appointment_write_off();
    perform private.write_audit(r.tenant_id, null, 'service', 'appointment.reconciliation_required', 'appointment', r.id,
      jsonb_build_object('from', 'pending_external', 'reason', 'stale'));
    v_pending := v_pending + 1;
  end loop;

  for r in
    select a.tenant_id, a.id from public.appointments a
    where a.status in ('confirmed', 'completed', 'no_show', 'reconciliation_required') and a.calendar_connection_id is not null
      and a.synced_version is distinct from a.sync_version and a.sync_problem is null
      and a.sync_dirty_since <= now() - interval '30 minutes'
    order by a.id limit 500 for update skip locked
  loop
    perform private.appointment_write_on();
    update public.appointments set sync_problem = 'stale', sync_problem_at = now() where id = r.id and tenant_id = r.tenant_id;
    perform private.appointment_write_off();
    perform private.write_audit(r.tenant_id, null, 'service', 'appointment.sync_problem', 'appointment', r.id, jsonb_build_object('problem', 'stale'));
    v_confirmed := v_confirmed + 1;
  end loop;

  for r in
    select a.tenant_id, a.id from public.appointments a
    where a.sync_problem = 'edited_in_google' and a.status = 'confirmed' and a.starts_at > now()
      and a.starts_at <= now() + interval '60 minutes'
    order by a.id limit 500 for update skip locked
  loop
    perform private.appointment_write_on();
    update public.appointments
    set sync_problem = null, sync_problem_at = null, sync_seen_starts_at = null, sync_seen_ends_at = null,
        sync_version = sync_version + 1, sync_attempts = 0, next_sync_at = null,
        sync_dirty_since = coalesce(sync_dirty_since, now())
    where id = r.id and tenant_id = r.tenant_id;
    perform private.appointment_write_off();
    perform private.write_audit(r.tenant_id, null, 'service', 'appointment.sync_put_back', 'appointment', r.id, '{}'::jsonb);
    v_put := v_put + 1;
  end loop;
  return jsonb_build_object('dead', v_dead, 'pending_stale', v_pending, 'confirmed_stale', v_confirmed, 'put_back', v_put);
end;
$$;

-- ---------------------------------------------------------------- the owner's answers on a card
-- p_action: put_back (the visit's row is right: clear the ask and let the planner repair Google; a removed event gets
-- the next generation), keep (Keep, not on Google: `off`, nothing more is written), cancel (cancel the visit).
-- One action clears every ask on the visit (INV-11). Owner and manager only. Audited with the action and the old problem.
create or replace function public.calendar_sync_problem_resolve(p_tenant_id uuid, p_id uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.appointments;
  v_old text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('put_back', 'keep', 'cancel') then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_row := private.lock_visit_ordered(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_old := v_row.sync_problem;
  if v_old is null or v_old in ('off', 'no_calendar') or v_row.status in ('held', 'cancelled', 'failed', 'expired') then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  if p_action = 'cancel' then
    perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.sync_resolved', 'appointment', p_id,
      jsonb_build_object('action', p_action, 'problem', v_old));
    return private.appointment_cancel_core(p_tenant_id, p_id, null, v_uid, 'cancel');
  end if;
  perform private.appointment_write_on();
  if p_action = 'keep' then
    update public.appointments set sync_problem = 'off', sync_problem_at = now(), sync_seen_starts_at = null, sync_seen_ends_at = null
    where id = p_id and tenant_id = p_tenant_id returning * into v_row;
  elsif v_old = 'removed_in_google' and v_row.calendar_event_gen >= 255 then
    update public.appointments set sync_problem = 'refused', sync_problem_at = now()
    where id = p_id and tenant_id = p_tenant_id returning * into v_row;
  elsif v_old = 'removed_in_google' then
    update public.appointments
    set sync_problem = null, sync_problem_at = null, sync_seen_starts_at = null, sync_seen_ends_at = null,
        calendar_event_gen = calendar_event_gen + 1, synced_version = null, sync_version = sync_version + 1,
        sync_attempts = 0, next_sync_at = null, sync_dirty_since = coalesce(sync_dirty_since, now())
    where id = p_id and tenant_id = p_tenant_id returning * into v_row;
  else
    update public.appointments
    set sync_problem = null, sync_problem_at = null, sync_seen_starts_at = null, sync_seen_ends_at = null,
        sync_version = sync_version + 1, sync_attempts = 0, next_sync_at = null,
        sync_dirty_since = coalesce(sync_dirty_since, now())
    where id = p_id and tenant_id = p_tenant_id returning * into v_row;
  end if;
  perform private.appointment_write_off();
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.sync_resolved', 'appointment', p_id,
    jsonb_build_object('action', p_action, 'problem', v_old));
  return private.appointment_json(v_row);
end;
$$;

-- ---------------------------------------------------------------- connections
-- A reconnect replaces the person's live connection. Their visits that were on an earlier connection follow it:
-- same provider calendar = the same events (version bump, the first sync finds them by id); another calendar = the
-- trigger takes the next generation and the visit is written there. Audited by count.
create or replace function public.calendar_connection_save_service(
  p_tenant_id uuid, p_staff_id uuid, p_connection_id uuid, p_provider_calendar_id text, p_account_email text,
  p_ciphertext text, p_iv text, p_auth_tag text, p_expires_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.calendar_connections;
  v_conn public.calendar_connections;
  v_email text := nullif(btrim(p_account_email), '');
  v_moved integer;
begin
  if p_connection_id is null or p_provider_calendar_id is null or char_length(p_provider_calendar_id) not between 1 and 1024
     or char_length(v_email) > 254
     or p_ciphertext is null or p_iv is null or p_auth_tag is null
     or char_length(p_ciphertext) not between 1 and 16384 or char_length(p_iv) not between 1 and 64
     or char_length(p_auth_tag) not between 1 and 64 then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform 1 from public.staff s where s.id = p_staff_id and s.tenant_id = p_tenant_id for no key update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_old from public.calendar_connections c
  where c.tenant_id = p_tenant_id and c.staff_id = p_staff_id and c.status not in ('revoked', 'replaced') for no key update;
  if exists (select 1 from public.calendar_connections c where c.id = p_connection_id) then
    return jsonb_build_object('error', 'invalid');
  end if;
  if found then
    update public.calendar_connections set status = 'replaced', last_checked_at = now()
    where id = v_old.id and tenant_id = p_tenant_id;
    delete from public.calendar_tokens where connection_id = v_old.id and tenant_id = p_tenant_id;
    perform private.write_audit(p_tenant_id, null, 'service', 'calendar.replaced', 'calendar_connection', v_old.id,
      jsonb_build_object('staff_id', p_staff_id, 'new_connection_id', p_connection_id));
  end if;
  insert into public.calendar_connections (id, tenant_id, staff_id, provider, provider_calendar_id, account_email, status, last_checked_at, next_reconcile_at)
  values (p_connection_id, p_tenant_id, p_staff_id, 'google', p_provider_calendar_id, v_email, 'connected', now(),
    now() + (abs(hashtext(p_connection_id::text)) % 5) * interval '1 minute')
  returning * into v_conn;
  insert into public.calendar_tokens (connection_id, tenant_id, ciphertext, iv, auth_tag, expires_at)
  values (v_conn.id, p_tenant_id, p_ciphertext, p_iv, p_auth_tag, p_expires_at);

  perform private.appointment_write_on();
  update public.appointments a
  set calendar_connection_id = v_conn.id,
      sync_problem = case when a.sync_problem = 'no_calendar' then null else a.sync_problem end,
      sync_problem_at = case when a.sync_problem = 'no_calendar' then null else a.sync_problem_at end
  where a.tenant_id = p_tenant_id and a.staff_id = p_staff_id and a.calendar_connection_id is not null
    and a.calendar_connection_id <> v_conn.id
    and a.status in ('pending_external', 'confirmed', 'reconciliation_required');
  get diagnostics v_moved = row_count;
  perform private.appointment_write_off();

  perform private.write_audit(p_tenant_id, null, 'service', 'calendar.connected', 'calendar_connection', v_conn.id,
    jsonb_build_object('staff_id', p_staff_id, 'provider', 'google', 'reconnect', v_old.id is not null, 'visits_followed', v_moved));
  return jsonb_build_object('id', v_conn.id, 'status', 'connected');
end;
$$;

create or replace function public.calendar_connection_set_status_service(
  p_tenant_id uuid, p_connection_id uuid, p_status text, p_error_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.calendar_connections;
begin
  if p_status is null or p_status not in ('connected', 'revoked', 'error')
     or (p_error_code is not null and p_error_code !~ '^[a-z_]{1,40}$') then
    return jsonb_build_object('error', 'invalid');
  end if;
  select * into v_old from public.calendar_connections c
  where c.id = p_connection_id and c.tenant_id = p_tenant_id for no key update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_old.status in ('revoked', 'replaced') and p_status <> v_old.status then
    return jsonb_build_object('error', 'invalid_state', 'status', v_old.status);
  end if;
  update public.calendar_connections
  set status = p_status, last_error_code = case when p_status = 'connected' then null else p_error_code end,
      last_checked_at = now(),
      unavailable_since = case when p_status = 'connected' then null else unavailable_since end,
      unavailable_count = case when p_status = 'connected' then 0 else unavailable_count end,
      sync_failures = case when p_status = 'connected' then 0 else sync_failures end,
      sync_backoff_until = case when p_status = 'connected' then null else sync_backoff_until end
  where id = p_connection_id and tenant_id = p_tenant_id;
  if p_status = 'revoked' then
    delete from public.calendar_tokens where connection_id = p_connection_id and tenant_id = p_tenant_id;
  end if;
  if p_status in ('revoked', 'error') then
    perform private.flag_dead_connection_visits(p_tenant_id, p_connection_id);
  end if;
  if v_old.status is distinct from p_status
     or v_old.last_error_code is distinct from (case when p_status = 'connected' then null else p_error_code end) then
    perform private.write_audit(p_tenant_id, null, 'service', 'calendar.status_set', 'calendar_connection', p_connection_id,
      jsonb_build_object('from', v_old.status, 'to', p_status, 'code', case when p_status = 'connected' then null else p_error_code end));
  end if;
  return jsonb_build_object('id', p_connection_id, 'status', p_status);
end;
$$;

-- ---------------------------------------------------------------- what goes
drop function public.appointment_claim_settle_service(uuid, uuid, uuid, integer);
drop function public.appointment_release_settle_service(uuid, uuid, uuid);
drop function public.appointment_begin_external_service(uuid, uuid, uuid);
drop function public.calendar_event_begin_service(uuid, uuid, uuid);
drop function public.calendar_event_record_service(uuid, uuid, uuid, text, text, timestamptz, timestamptz, text);
drop function public.calendar_events_flag_service();
drop function public.calendar_events_due_service(text, integer);
drop function public.calendar_event_adopt_service(uuid, uuid, uuid, uuid);
drop function public.calendar_event_release(uuid, uuid);
drop function private.open_event_row(uuid, uuid);
drop function private.appointment_follow_ledger(uuid, uuid);
drop function private.claim_holds(public.appointments, uuid);
drop function private.calendar_event_converged(public.calendar_events);
drop function private.calendar_event_wanted(public.calendar_events);
alter table public.appointments drop column current_event, drop column settle_token, drop column settle_until;
drop table public.calendar_events;
drop function private.calendar_events_guard();
alter table public.appointments add constraint appointments_pending_connection
  check (status <> 'pending_external' or calendar_connection_id is not null);

create index appointments_sync_due_idx on public.appointments (tenant_id, sync_dirty_since)
  where calendar_connection_id is not null and synced_version is distinct from sync_version;
create index appointments_connection_idx on public.appointments (tenant_id, calendar_connection_id)
  where calendar_connection_id is not null;

-- ---------------------------------------------------------------- privileges
revoke all on function private.appointments_sync_bump() from public, anon, authenticated;
revoke all on function private.flag_dead_connection_visits(uuid, uuid) from public, anon, authenticated;
revoke all on function public.appointment_calendar_state(public.appointments) from public, anon;
grant execute on function public.appointment_calendar_state(public.appointments) to authenticated, service_role;
revoke all on function public.calendar_sync_load_service(uuid, uuid) from public, anon, authenticated;
revoke all on function public.calendar_sync_record_service(uuid, uuid, integer, uuid, integer, text, timestamptz, timestamptz, text) from public, anon, authenticated;
revoke all on function public.calendar_sync_note_service(uuid, uuid, boolean, uuid, boolean) from public, anon, authenticated;
revoke all on function public.calendar_sync_backoff_service(uuid, uuid) from public, anon, authenticated;
revoke all on function public.calendar_sync_due_service(integer) from public, anon, authenticated;
revoke all on function public.calendar_reconcile_due_service(integer) from public, anon, authenticated;
revoke all on function public.appointments_flag_stale_service() from public, anon, authenticated;
revoke all on function public.calendar_sync_problem_resolve(uuid, uuid, text) from public, anon;
grant execute on function public.calendar_sync_load_service(uuid, uuid) to service_role;
grant execute on function public.calendar_sync_record_service(uuid, uuid, integer, uuid, integer, text, timestamptz, timestamptz, text) to service_role;
grant execute on function public.calendar_sync_note_service(uuid, uuid, boolean, uuid, boolean) to service_role;
grant execute on function public.calendar_sync_backoff_service(uuid, uuid) to service_role;
grant execute on function public.calendar_sync_due_service(integer) to service_role;
grant execute on function public.calendar_reconcile_due_service(integer) to service_role;
grant execute on function public.appointments_flag_stale_service() to service_role;
grant execute on function public.calendar_sync_problem_resolve(uuid, uuid, text) to authenticated;
