-- S6 B3 | Pause the receptionist (owner decision D3): manual and scheduled pauses, the one SQL definition of "paused
-- now", and the table the routing job writes what it observed at the provider into.
-- Decision: factory/briefs/2026-12-11-s6/decision.md section 3 (red-team F2). Requirements: D3, UC15.
--
-- Rules kept (RULES.md, L-010, L-017, L-019, L-027):
--  * clients SELECT only; every change is one SECURITY DEFINER function that checks the role, locks the tenant row
--    first (L-017), writes and audits in the same transaction;
--  * one definition of "paused at a moment": private.receptionist_paused_at. Nothing else decides it;
--  * a scheduled pause stores two dates and the time zone the business had when it was made (a later zone change
--    does not move the promised end);
--  * no stored desired state (L-019): what should be true is derived from the pause rows; receptionist_routing holds
--    only what the routing job OBSERVED at the provider, written only by a service-role function;
--  * not found, other tenant, staff and suspended tenant all answer {error:'not_found'}; audit metadata holds ids and
--    enums only.

create extension if not exists btree_gist with schema extensions;

-- ---------------------------------------------------------------- receptionist_pauses
-- manual:    started_at set, open until ended_at.
-- scheduled: first_day and last_day (both included), timezone snapshotted at creation. The window runs from
--            first_day 00:00 to last_day + 1 day 00:00 in that zone. cancelled_at (before it started) or ended_at
--            (the owner resumed during it) take it out of play.
create table public.receptionist_pauses (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  kind text not null check (kind in ('manual', 'scheduled')),
  started_at timestamptz,
  first_day date,
  last_day date,
  timezone text,
  cancelled_at timestamptz,
  ended_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  ended_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  constraint receptionist_pauses_shape check (
    (kind = 'manual' and started_at is not null and first_day is null and last_day is null
       and timezone is null and cancelled_at is null)
    or (kind = 'scheduled' and started_at is null and first_day is not null and last_day is not null
       and timezone is not null and private.is_valid_timezone(timezone))),
  -- At most 60 days, both ends counted.
  constraint receptionist_pauses_span check (kind <> 'scheduled' or (last_day >= first_day and last_day - first_day <= 59)),
  constraint receptionist_pauses_manual_end check (kind <> 'manual' or ended_at is null or ended_at >= started_at),
  -- No two live scheduled pauses of one business share a day.
  constraint receptionist_pauses_no_overlap
    exclude using gist (tenant_id with =, daterange(first_day, last_day, '[]') with &&)
    where (kind = 'scheduled' and cancelled_at is null and ended_at is null)
);
-- One open manual pause per business.
create unique index receptionist_pauses_one_open_manual on public.receptionist_pauses (tenant_id)
  where kind = 'manual' and ended_at is null;
create index receptionist_pauses_tenant_idx on public.receptionist_pauses (tenant_id, created_at desc);

alter table public.receptionist_pauses enable row level security;
revoke all on public.receptionist_pauses from anon, authenticated;
grant select on public.receptionist_pauses to authenticated;
-- Owners and managers list the scheduled pauses; staff see the banner text only (through receptionist_pause_state).
create policy receptionist_pauses_select on public.receptionist_pauses for select to authenticated
  using ((select private.has_role(tenant_id, array['owner', 'manager']::public.member_role[])));
create trigger receptionist_pauses_no_truncate before truncate on public.receptionist_pauses
  for each statement execute function private.forbid_truncate();

-- ---------------------------------------------------------------- receptionist_routing
-- What the routing job last SAW at the provider for a business (never what it last wrote: L-019). One row per
-- business, written only by routing_observed_record_service. Members read their own row for the banner.
--   adapter_status  not_connected  no provider lever exists yet (S3/S8)
--                   observed       the last read worked; observed_* and observed_at are that read
--                   unknown        the last read failed; observed_* keep the previous read, observed_at is not moved
--   claimed_until   the routing job's turn on this business (a lease): another tick may not start on it until then
--   mismatch_since  when the provider was first seen (or unreadable) while it differed from what should be true;
--                   null while it matches. attempts counts the applies made since.
create table public.receptionist_routing (
  tenant_id uuid primary key references public.tenants (id) on delete cascade,
  adapter_status text not null default 'not_connected' check (adapter_status in ('not_connected', 'observed', 'unknown')),
  observed_paused boolean,
  observed_forward_to text check (observed_forward_to is null or observed_forward_to ~ '^\+[1-9][0-9]{6,14}$'),
  observed_at timestamptz,
  last_apply_at timestamptz,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z0-9_]{1,60}$'),
  attempts integer not null default 0 check (attempts >= 0),
  mismatch_since timestamptz,
  claimed_until timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.receptionist_routing enable row level security;
revoke all on public.receptionist_routing from anon, authenticated;
grant select on public.receptionist_routing to authenticated;
create policy receptionist_routing_select on public.receptionist_routing for select to authenticated
  using ((select private.is_member(tenant_id)));
create trigger receptionist_routing_no_truncate before truncate on public.receptionist_routing
  for each statement execute function private.forbid_truncate();

-- ---------------------------------------------------------------- the one definition of "paused at a moment"
-- Always exactly one row. paused is true when any live pause covers p_at:
--   manual:    started_at <= p_at and (ended_at is null or ended_at > p_at)
--   scheduled: not cancelled, p_at in [first_day 00:00, last_day + 1 day 00:00) in the row's own zone, and
--              (ended_at is null or ended_at > p_at)
-- When a manual and a scheduled pause both cover the moment the business is paused once, and the manual one is
-- the one reported (kind, until, pause_id). until is null for a manual pause that is still open.
create or replace function private.receptionist_paused_at(p_tenant_id uuid, p_at timestamptz)
returns table (paused boolean, kind text, until timestamptz, pause_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  with active as (
    select p.id as a_id, p.kind as a_kind,
           case when p.kind = 'manual' then p.ended_at
                else least(((p.last_day + 1)::timestamp at time zone p.timezone), coalesce(p.ended_at, 'infinity'::timestamptz))
           end as a_until
    from public.receptionist_pauses p
    where p.tenant_id = p_tenant_id
      and p.cancelled_at is null
      and (p.ended_at is null or p.ended_at > p_at)
      and ((p.kind = 'manual' and p.started_at <= p_at)
        or (p.kind = 'scheduled'
            and p_at >= (p.first_day::timestamp at time zone p.timezone)
            and p_at < ((p.last_day + 1)::timestamp at time zone p.timezone)))
  ), pick as (
    select a_id, a_kind, a_until from active order by (a_kind = 'manual') desc, a_until nulls last limit 1
  )
  select exists (select 1 from active),
         (select a_kind from pick),
         (select a_until from pick),
         (select a_id from pick);
$$;
revoke all on function private.receptionist_paused_at(uuid, timestamptz) from public, anon, authenticated;
grant execute on function private.receptionist_paused_at(uuid, timestamptz) to service_role;

-- ---------------------------------------------------------------- receptionist_pause_state
-- Any member reads it (staff see the banner text). Answers:
--   {paused, kind, until, pause_id, since, voicemail_number, timezone, now,
--    next: null | {id, first_day, last_day, starts_at, ends_at, timezone}}
--   {error:'not_found'}  not a member of this business (or no such business, or suspended)
-- since: when the reported pause began. next: the nearest scheduled pause that has not started.
create or replace function public.receptionist_pause_state(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_t public.tenants;
  v_p record;
  v_n public.receptionist_pauses;
  v_since timestamptz;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null or not private.is_member(p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_t from public.tenants t where t.id = p_tenant_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;

  select * into v_p from private.receptionist_paused_at(p_tenant_id, now());
  if v_p.paused then
    select case when p.kind = 'manual' then p.started_at else (p.first_day::timestamp at time zone p.timezone) end
      into v_since from public.receptionist_pauses p where p.id = v_p.pause_id and p.tenant_id = p_tenant_id;
  end if;

  select * into v_n from public.receptionist_pauses p
  where p.tenant_id = p_tenant_id and p.kind = 'scheduled' and p.cancelled_at is null and p.ended_at is null
    and (p.first_day::timestamp at time zone p.timezone) > now()
  order by p.first_day limit 1;

  return jsonb_build_object(
    'paused', v_p.paused, 'kind', v_p.kind, 'until', v_p.until, 'pause_id', v_p.pause_id, 'since', v_since,
    'voicemail_number', v_t.voicemail_number, 'timezone', v_t.timezone, 'now', now(),
    'next', case when v_n.id is null then null else jsonb_build_object(
      'id', v_n.id, 'first_day', v_n.first_day, 'last_day', v_n.last_day,
      'starts_at', (v_n.first_day::timestamp at time zone v_n.timezone),
      'ends_at', ((v_n.last_day + 1)::timestamp at time zone v_n.timezone),
      'timezone', v_n.timezone) end);
end;
$$;
revoke all on function public.receptionist_pause_state(uuid) from public, anon;
grant execute on function public.receptionist_pause_state(uuid) to authenticated;

-- ---------------------------------------------------------------- pause_now
-- Owner or manager. {ok:true, id, already} | {error:'not_found'} | {error:'needs_voicemail_number'}.
-- Pausing needs somewhere to send calls. Asking again while a manual pause is open changes nothing (already:true).
create or replace function public.pause_now(p_tenant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_t public.tenants;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null
     or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_t from public.tenants t where t.id = p_tenant_id for update;
  if not found or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_t.voicemail_number is null then
    return jsonb_build_object('error', 'needs_voicemail_number');
  end if;

  select p.id into v_id from public.receptionist_pauses p
  where p.tenant_id = p_tenant_id and p.kind = 'manual' and p.ended_at is null;
  if found then
    return jsonb_build_object('ok', true, 'id', v_id, 'already', true);
  end if;

  -- Never before the last manual pause ended: a resume that committed while this call waited for the business lock
  -- may carry a later time than this transaction's start (L-017, L-056).
  insert into public.receptionist_pauses (tenant_id, kind, started_at, created_by)
  values (p_tenant_id, 'manual', greatest(now(), (select max(p.ended_at) from public.receptionist_pauses p
    where p.tenant_id = p_tenant_id and p.kind = 'manual')), v_uid)
  returning id into v_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'pause.started', 'pause', v_id,
    jsonb_build_object('pause_id', v_id, 'kind', 'manual'));
  return jsonb_build_object('ok', true, 'id', v_id, 'already', false);
end;
$$;
revoke all on function public.pause_now(uuid) from public, anon;
grant execute on function public.pause_now(uuid) to authenticated;

-- ---------------------------------------------------------------- pause_resume
-- Owner or manager. Ends the open manual pause AND any scheduled pause that is running now; pauses scheduled for
-- later are left alone. With p_ids it ends only those of them (the Undo of "pause now" ends the pause it made and
-- nothing else). {ok:true, ids:[uuid]} (empty when nothing was paused; no audit row then) | {error:'not_found'}.
create or replace function public.pause_resume(p_tenant_id uuid, p_ids uuid[] default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ids uuid[];
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null
     or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform 1 from public.tenants t where t.id = p_tenant_id for update;
  if not found or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;

  -- A manual pause ends no earlier than it started: one that committed while this call waited for the business lock
  -- may carry a later start than this transaction's start (L-017, L-056). Scheduled rows have no started_at (greatest skips null).
  with ended as (
    update public.receptionist_pauses p set ended_at = greatest(now(), p.started_at), ended_by = v_uid
    where p.tenant_id = p_tenant_id and p.ended_at is null and p.cancelled_at is null
      and (p_ids is null or p.id = any (p_ids))
      and (p.kind = 'manual'
        or (p.kind = 'scheduled'
            and now() >= (p.first_day::timestamp at time zone p.timezone)
            and now() < ((p.last_day + 1)::timestamp at time zone p.timezone)))
    returning p.id
  )
  select coalesce(array_agg(e.id order by e.id), '{}'::uuid[]) into v_ids from ended e;

  if cardinality(v_ids) > 0 then
    perform private.write_audit(p_tenant_id, v_uid, 'user', 'pause.resumed', 'pause', v_ids[1],
      jsonb_build_object('ids', to_jsonb(v_ids)));
  end if;
  return jsonb_build_object('ok', true, 'ids', to_jsonb(v_ids));
end;
$$;
revoke all on function public.pause_resume(uuid, uuid[]) from public, anon;
grant execute on function public.pause_resume(uuid, uuid[]) to authenticated;

-- ---------------------------------------------------------------- pause_reopen
-- The Undo of a resume. Owner or manager. Clears ended_at on the listed rows that THIS caller ended in the last 60
-- seconds and whose window is still current (a scheduled pause whose last day has passed is not). A row that cannot
-- come back because something else took its place is skipped.
-- {ok:true, ids:[uuid]} | {error:'expired'} (nothing could be reopened) | {error:'not_found'}.
create or replace function public.pause_reopen(p_tenant_id uuid, p_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_done uuid[] := '{}';
  r record;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null
     or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform 1 from public.tenants t where t.id = p_tenant_id for update;
  if not found or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;

  for r in
    select p.id, p.kind, p.last_day, p.timezone
    from public.receptionist_pauses p
    where p.tenant_id = p_tenant_id
      and p.id = any (coalesce(p_ids, '{}'::uuid[]))
      and p.ended_by = v_uid
      and p.ended_at is not null
      and p.ended_at > now() - interval '60 seconds'
      and p.cancelled_at is null
    order by p.id
    for update
  loop
    if r.kind = 'scheduled' and now() >= ((r.last_day + 1)::timestamp at time zone r.timezone) then
      continue;
    end if;
    begin
      update public.receptionist_pauses set ended_at = null, ended_by = null where id = r.id and tenant_id = p_tenant_id;
      v_done := array_append(v_done, r.id);
    exception when unique_violation or exclusion_violation then
      null;
    end;
  end loop;

  if cardinality(v_done) = 0 then
    return jsonb_build_object('error', 'expired');
  end if;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'pause.reopened', 'pause', v_done[1],
    jsonb_build_object('ids', to_jsonb(v_done)));
  return jsonb_build_object('ok', true, 'ids', to_jsonb(v_done));
end;
$$;
revoke all on function public.pause_reopen(uuid, uuid[]) from public, anon;
grant execute on function public.pause_reopen(uuid, uuid[]) to authenticated;

-- ---------------------------------------------------------------- pause_schedule
-- Owner or manager. Both days are included. The zone is the business's zone at this moment and is kept on the row.
-- {ok:true, id, first_day, last_day, timezone, starts_at, ends_at}
-- | {error:'not_found'} | {error:'needs_voicemail_number'}
-- | {error:'invalid', field:'first_day'|'last_day'}  missing, last before first, first before today in the business's
--                                                      zone or more than 365 days ahead
-- | {error:'too_long'}   more than 60 days
-- | {error:'too_many'}   12 upcoming pauses already
-- | {error:'overlaps'}   shares a day with another live scheduled pause
create or replace function public.pause_schedule(p_tenant_id uuid, p_first_day date, p_last_day date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_t public.tenants;
  v_today date;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null
     or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_t from public.tenants t where t.id = p_tenant_id for update;
  if not found or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_t.voicemail_number is null then
    return jsonb_build_object('error', 'needs_voicemail_number');
  end if;

  v_today := (now() at time zone v_t.timezone)::date;
  if p_first_day is null or p_first_day < v_today or p_first_day > v_today + 365 then
    return jsonb_build_object('error', 'invalid', 'field', 'first_day');
  end if;
  if p_last_day is null or p_last_day < p_first_day then
    return jsonb_build_object('error', 'invalid', 'field', 'last_day');
  end if;
  if p_last_day - p_first_day > 59 then
    return jsonb_build_object('error', 'too_long');
  end if;
  if (select count(*) from public.receptionist_pauses p
      where p.tenant_id = p_tenant_id and p.kind = 'scheduled' and p.cancelled_at is null and p.ended_at is null
        and ((p.last_day + 1)::timestamp at time zone p.timezone) > now()) >= 12 then
    return jsonb_build_object('error', 'too_many');
  end if;

  begin
    insert into public.receptionist_pauses (tenant_id, kind, first_day, last_day, timezone, created_by)
    values (p_tenant_id, 'scheduled', p_first_day, p_last_day, v_t.timezone, v_uid)
    returning id into v_id;
  exception when exclusion_violation then
    return jsonb_build_object('error', 'overlaps');
  end;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'pause.scheduled', 'pause', v_id,
    jsonb_build_object('pause_id', v_id, 'kind', 'scheduled'));
  return jsonb_build_object('ok', true, 'id', v_id, 'first_day', p_first_day, 'last_day', p_last_day,
    'timezone', v_t.timezone,
    'starts_at', (p_first_day::timestamp at time zone v_t.timezone),
    'ends_at', ((p_last_day + 1)::timestamp at time zone v_t.timezone));
end;
$$;
revoke all on function public.pause_schedule(uuid, date, date) from public, anon;
grant execute on function public.pause_schedule(uuid, date, date) to authenticated;

-- ---------------------------------------------------------------- pause_cancel
-- Owner or manager. Cancels a scheduled pause that has not started. One that is running is ended through pause_resume.
-- {ok:true} | {error:'not_found'} (unknown, other business, already cancelled, ended or over)
-- | {error:'in_progress'}
create or replace function public.pause_cancel(p_tenant_id uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_p public.receptionist_pauses;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null
     or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform 1 from public.tenants t where t.id = p_tenant_id for update;
  if not found or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;

  select * into v_p from public.receptionist_pauses p
  where p.id = p_id and p.tenant_id = p_tenant_id and p.kind = 'scheduled' for update;
  if not found or v_p.cancelled_at is not null or v_p.ended_at is not null
     or now() >= ((v_p.last_day + 1)::timestamp at time zone v_p.timezone) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if now() >= (v_p.first_day::timestamp at time zone v_p.timezone) then
    return jsonb_build_object('error', 'in_progress');
  end if;

  update public.receptionist_pauses set cancelled_at = now() where id = p_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'pause.cancelled', 'pause', p_id,
    jsonb_build_object('pause_id', p_id, 'kind', 'scheduled'));
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.pause_cancel(uuid, uuid) from public, anon;
grant execute on function public.pause_cancel(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------- pause_history
-- Owner or manager. The last 50 pause changes, newest first: when, what, who. The dates of a scheduled pause come
-- from the pause row (audit metadata holds ids only). [] for anyone else.
create or replace function public.pause_history(p_tenant_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_tenant_id is not null
               and private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[])
    then coalesce((
      select jsonb_agg(h.entry order by h.sort_id desc)
      from (
        select a.id as sort_id,
               jsonb_build_object('id', a.id, 'at', a.created_at, 'action', a.action, 'actor_kind', a.actor_kind,
                 'actor_email', u.email, 'first_day', p.first_day, 'last_day', p.last_day, 'timezone', p.timezone) as entry
        from public.audit_log a
        left join auth.users u on u.id = a.actor_user_id
        left join public.receptionist_pauses p
          on p.tenant_id = a.tenant_id
         and p.id::text = a.metadata->>'pause_id'
        where a.tenant_id = p_tenant_id and a.action like 'pause.%'
        order by a.id desc
        limit 50
      ) h), '[]'::jsonb)
    else '[]'::jsonb end;
$$;
revoke all on function public.pause_history(uuid) from public, anon;
grant execute on function public.pause_history(uuid) to authenticated;

-- ---------------------------------------------------------------- routing_desired_service
-- Service role only (the routing job). For every active or suspended business (or just p_tenant_id): its status,
-- whether the receptionist should be paused now, and the voicemail number it would hand calls to. Derived from the
-- pause rows on every call; nothing is stored. A suspended business is listed so the job can READ its provider state
-- and record it, but the job never changes the provider for it (the status column says which is which).
create or replace function public.routing_desired_service(p_tenant_id uuid default null)
returns table (tenant_id uuid, status text, paused boolean, kind text, until timestamptz, voicemail_number text)
language sql
stable
security definer
set search_path = ''
as $$
  select t.id, t.status::text, d.paused, d.kind, d.until, t.voicemail_number
  from public.tenants t
  cross join lateral private.receptionist_paused_at(t.id, now()) d
  where t.status in ('active', 'suspended')
    and (p_tenant_id is null or t.id = p_tenant_id)
  order by t.id;
$$;
revoke all on function public.routing_desired_service(uuid) from public, anon, authenticated;
grant execute on function public.routing_desired_service(uuid) to service_role;

-- ---------------------------------------------------------------- routing_claim_service
-- Service role only. Each business takes its turn: a tick claims the business for p_lease_seconds before it reads or
-- changes the provider, and records (routing_observed_record_service) release it. A second tick, or a "Try again",
-- that finds the lease held gets false and leaves that business to the first, so a slow tick can never apply a state
-- that has since changed while another tick works on the same business. Locks the tenant row first (L-017).
create or replace function public.routing_claim_service(p_tenant_id uuid, p_lease_seconds integer default 30)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_got boolean;
begin
  if p_lease_seconds is null or p_lease_seconds < 1 or p_lease_seconds > 300 then
    raise exception 'invalid lease' using errcode = '22023';
  end if;
  perform 1 from public.tenants t where t.id = p_tenant_id for update;
  if not found then
    return false;
  end if;
  insert into public.receptionist_routing as r (tenant_id, claimed_until)
  values (p_tenant_id, now() + make_interval(secs => p_lease_seconds))
  on conflict (tenant_id) do update set claimed_until = excluded.claimed_until
    where r.claimed_until is null or r.claimed_until <= now()
  returning true into v_got;
  return coalesce(v_got, false);
end;
$$;
revoke all on function public.routing_claim_service(uuid, integer) from public, anon, authenticated;
grant execute on function public.routing_claim_service(uuid, integer) to service_role;

-- ---------------------------------------------------------------- routing_observed_record_service
-- Service role only. Records what the job saw at the provider after its last read (L-019: never what it wrote).
--   p_adapter_status   'not_connected' | 'observed' | 'unknown'
--   p_observed_*       the read's result; used only when 'observed'
--   p_in_sync          true: provider matches what should be true; false: it does not (or could not be read);
--                      null: not applicable (no provider lever). Moves mismatch_since and attempts.
--   p_applied          the job changed the provider this tick (counts an attempt when still not in sync)
--   p_error_code       a short snake_case code, null clears it
--   p_audit_action     null | 'routing.applied' | 'routing.reapplied': the job changed the provider and the read-back
--                      matched. Actor is the service; metadata holds only whether the business is paused.
-- Recording ends the job's turn on the business (claimed_until is cleared). Locks the tenant row first (L-017).
-- {ok:true} | {error:'not_found'}.
create or replace function public.routing_observed_record_service(
  p_tenant_id uuid, p_adapter_status text, p_observed_paused boolean, p_observed_forward_to text,
  p_in_sync boolean, p_applied boolean, p_error_code text,
  p_audit_action text default null, p_desired_paused boolean default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_adapter_status is null or p_adapter_status not in ('not_connected', 'observed', 'unknown') then
    raise exception 'invalid adapter status' using errcode = '22023';
  end if;
  if p_audit_action is not null and p_audit_action not in ('routing.applied', 'routing.reapplied') then
    raise exception 'invalid audit action' using errcode = '22023';
  end if;
  perform 1 from public.tenants t where t.id = p_tenant_id for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;

  insert into public.receptionist_routing as r
    (tenant_id, adapter_status, observed_paused, observed_forward_to, observed_at, last_apply_at, last_error_code,
     attempts, mismatch_since, claimed_until, updated_at)
  values (
    p_tenant_id, p_adapter_status,
    case when p_adapter_status = 'observed' then p_observed_paused end,
    case when p_adapter_status = 'observed' then p_observed_forward_to end,
    case when p_adapter_status = 'observed' then now() end,
    case when coalesce(p_applied, false) then now() end,
    p_error_code,
    case when p_in_sync is false and coalesce(p_applied, false) then 1 else 0 end,
    case when p_in_sync is false then now() end,
    null,
    now())
  on conflict (tenant_id) do update set
    adapter_status = excluded.adapter_status,
    observed_paused = case excluded.adapter_status when 'observed' then excluded.observed_paused
                                                   when 'unknown' then r.observed_paused end,
    observed_forward_to = case excluded.adapter_status when 'observed' then excluded.observed_forward_to
                                                       when 'unknown' then r.observed_forward_to end,
    observed_at = case excluded.adapter_status when 'observed' then now() when 'unknown' then r.observed_at end,
    last_apply_at = coalesce(excluded.last_apply_at, r.last_apply_at),
    last_error_code = excluded.last_error_code,
    attempts = case when p_in_sync is not false then 0
                    when coalesce(p_applied, false) then r.attempts + 1
                    else r.attempts end,
    mismatch_since = case when p_in_sync is not false then null else coalesce(r.mismatch_since, now()) end,
    claimed_until = null,
    updated_at = now();

  if p_audit_action is not null then
    perform private.write_audit(p_tenant_id, null, 'service', p_audit_action, 'tenant', p_tenant_id,
      jsonb_build_object('paused', coalesce(p_desired_paused, false)));
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.routing_observed_record_service(uuid, text, boolean, text, boolean, boolean, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.routing_observed_record_service(uuid, text, boolean, text, boolean, boolean, text, text, boolean)
  to service_role;
