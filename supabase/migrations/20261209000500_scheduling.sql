-- S2 P1 | Scheduling: staff, visit types, hours, appointments, calendar connections, tokens, audited write RPCs.
-- Requirements: SRS-06, SRS-07, UC05, UC06, UC12, docs/05-booking.md, docs/14-sds.md "Booking transaction".
-- Pattern: migration 0400 (L-010, L-017).
--
-- Invariants:
--  * Every table carries tenant_id; references are composite (tenant_id, id). Clients SELECT only. Every write is one
--    SECURITY DEFINER function: check, write, audit row, one transaction. `_service` functions are service role only.
--  * Unknown id and another tenant's id give the same answer ({"error":"not_found"} or null).
--  * Audit metadata holds ids, enum values, field NAMES and dates. Never free text (notes, address, cancel reason,
--    closed-day reason, names, e-mail addresses). Tokens never reach any audit row, event or error message.
--  * No overlap for one person: the exclusion constraint `appointments_no_overlap` is the last line of defence.
--    Its violation is caught and returned as {"error":"slot_taken"}; nothing is checked first in a way that could
--    hide a broken constraint.
--  * The state machine is private.appointment_edge_allowed. Every status change goes through
--    private.appointment_transition, and a trigger refuses any other edge even for direct SQL.
--    docs/05 edges, plus (S2 brief): held->confirmed (no calendar connected), held->cancelled.
--    Two more edges the brief needs and docs/05 does not list: completed|no_show->confirmed (24 h reversal of
--    "Mark done") and confirmed->reconciliation_required (a move whose old slot was taken, or whose outside
--    calendar answer is unknown).
--  * Lock order everywhere: the job (private.lock_lead: contact, then job) first when the visit has one, then the
--    visit row. Settings writes lock the single row they change.
--  * Weekdays are 0 = Sunday .. 6 = Saturday (Postgres extract(dow)). All local-time rules use the tenant time zone.
--  * Event id for the outside calendar = the appointment uuid without hyphens (private.appointment_event_id).

create extension if not exists btree_gist with schema extensions;

-- ---------------------------------------------------------------- tables
create table public.staff (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  user_id uuid,
  name text not null check (char_length(name) between 1 and 80),
  role_label text check (role_label is null or char_length(role_label) <= 60),
  color text not null default 'blue' check (color in ('blue', 'slate', 'green', 'amber', 'violet')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, user_id) references public.memberships (tenant_id, user_id) on delete set null (user_id)
);
create unique index staff_tenant_user_uidx on public.staff (tenant_id, user_id) where user_id is not null;
create trigger staff_updated_at before update on public.staff
  for each row execute function private.set_updated_at();

create table public.appointment_types (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  duration_minutes integer not null check (duration_minutes between 15 and 480),
  buffer_before_minutes integer not null default 0 check (buffer_before_minutes between 0 and 240),
  buffer_after_minutes integer not null default 0 check (buffer_after_minutes between 0 and 240),
  min_lead_minutes integer not null default 120 check (min_lead_minutes between 0 and 43200),
  horizon_days integer not null default 30 check (horizon_days between 1 and 180),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create trigger appointment_types_updated_at before update on public.appointment_types
  for each row execute function private.set_updated_at();

-- Which person does which kind of visit. A type with no rows can be done by any active person.
create table public.staff_appointment_types (
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  staff_id uuid not null,
  appointment_type_id uuid not null,
  primary key (tenant_id, staff_id, appointment_type_id),
  foreign key (tenant_id, staff_id) references public.staff (tenant_id, id) on delete cascade,
  foreign key (tenant_id, appointment_type_id) references public.appointment_types (tenant_id, id) on delete cascade
);

-- No row for a weekday means closed.
create table public.business_hours (
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  weekday integer not null check (weekday between 0 and 6),
  opens time not null,
  closes time not null,
  primary key (tenant_id, weekday),
  check (closes > opens)
);

create table public.closed_dates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  day date not null,
  reason text check (reason is null or char_length(reason) <= 120),
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, day)
);

create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  staff_id uuid not null,
  appointment_type_id uuid not null,
  contact_id uuid,
  lead_id uuid,
  source_call_id uuid,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  -- Blocked time: the visit plus the type's buffers, set by the write functions.
  block_start timestamptz not null,
  block_end timestamptz not null,
  status text not null check (status in ('held', 'pending_external', 'confirmed', 'reconciliation_required',
    'failed', 'expired', 'cancelled', 'completed', 'no_show')),
  hold_expires_at timestamptz,
  finished_at timestamptz,
  external_provider text check (external_provider is null or external_provider = 'google'),
  external_calendar_id text check (external_calendar_id is null or char_length(external_calendar_id) between 1 and 1024),
  external_event_id text check (external_event_id is null or char_length(external_event_id) between 5 and 1024),
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) between 8 and 128),
  site_address text check (site_address is null or char_length(site_address) <= 300),
  notes text check (notes is null or char_length(notes) <= 1000),
  created_by_kind text not null check (created_by_kind in ('user', 'receptionist')),
  created_by_user_id uuid references auth.users (id) on delete set null,
  cancel_reason text check (cancel_reason is null or char_length(cancel_reason) <= 200),
  -- Old values of an unfinished move: staff_id, starts_at, ends_at, block_start, block_end. Ids and times only.
  pending_change jsonb,
  external_conflict boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, staff_id) references public.staff (tenant_id, id),
  foreign key (tenant_id, appointment_type_id) references public.appointment_types (tenant_id, id),
  foreign key (tenant_id, contact_id) references public.contacts (tenant_id, id),
  foreign key (tenant_id, lead_id) references public.leads (tenant_id, id),
  foreign key (tenant_id, source_call_id) references public.calls (tenant_id, id),
  check (ends_at > starts_at),
  check (block_start <= starts_at and block_end >= ends_at),
  check ((status = 'held') = (hold_expires_at is not null)),
  check ((status in ('completed', 'no_show')) = (finished_at is not null)),
  check ((external_provider is null) = (external_calendar_id is null)),
  check ((external_provider is null) = (external_event_id is null)),
  check (contact_id is not null or lead_id is null)
);
-- Created before the exclusion constraint so a replayed idempotency key is found first.
create unique index appointments_idempotency_uidx on public.appointments (tenant_id, idempotency_key);
alter table public.appointments add constraint appointments_no_overlap
  exclude using gist (tenant_id with =, staff_id with =, tstzrange(block_start, block_end) with &&)
  where (status in ('held', 'pending_external', 'confirmed', 'reconciliation_required'));
create index appointments_tenant_staff_start_idx on public.appointments (tenant_id, staff_id, starts_at);
create index appointments_tenant_start_idx on public.appointments (tenant_id, starts_at);
create index appointments_tenant_contact_idx on public.appointments (tenant_id, contact_id) where contact_id is not null;
create index appointments_open_idx on public.appointments (tenant_id, status, updated_at)
  where status in ('held', 'pending_external', 'reconciliation_required');
create trigger appointments_updated_at before update on public.appointments
  for each row execute function private.set_updated_at();

create table public.calendar_connections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  staff_id uuid not null,
  provider text not null default 'google' check (provider = 'google'),
  provider_calendar_id text not null check (char_length(provider_calendar_id) between 1 and 1024),
  account_email text check (account_email is null or char_length(account_email) <= 254),
  status text not null default 'connected' check (status in ('connected', 'revoked', 'error')),
  last_checked_at timestamptz,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z_]{1,40}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, staff_id) references public.staff (tenant_id, id)
);
-- One live (not revoked) connection per person.
create unique index calendar_connections_live_uidx on public.calendar_connections (tenant_id, staff_id)
  where status <> 'revoked';
create trigger calendar_connections_updated_at before update on public.calendar_connections
  for each row execute function private.set_updated_at();

-- Encrypted OAuth tokens (AES-256-GCM, done in the application). Service role only: no grant, no policy.
create table public.calendar_tokens (
  connection_id uuid primary key,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  ciphertext text not null check (char_length(ciphertext) between 1 and 16384),
  iv text not null check (char_length(iv) between 1 and 64),
  auth_tag text not null check (char_length(auth_tag) between 1 and 64),
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (tenant_id, connection_id) references public.calendar_connections (tenant_id, id) on delete cascade
);
create trigger calendar_tokens_updated_at before update on public.calendar_tokens
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- history kinds
alter table public.contact_events drop constraint contact_events_kind_check;
alter table public.contact_events add constraint contact_events_kind_check check (kind in ('note', 'stage_changed',
  'details_changed', 'next_step_set', 'next_step_done', 'assigned', 'merged', 'unmerged', 'call_linked', 'job_created',
  'visit_booked', 'visit_moved', 'visit_cancelled'));

-- ---------------------------------------------------------------- RLS: select only; tokens not readable at all
alter table public.staff enable row level security;
alter table public.appointment_types enable row level security;
alter table public.staff_appointment_types enable row level security;
alter table public.business_hours enable row level security;
alter table public.closed_dates enable row level security;
alter table public.appointments enable row level security;
alter table public.calendar_connections enable row level security;
alter table public.calendar_tokens enable row level security;

revoke all on public.staff, public.appointment_types, public.staff_appointment_types, public.business_hours,
  public.closed_dates, public.appointments, public.calendar_connections, public.calendar_tokens from anon, authenticated;
grant select on public.staff, public.appointment_types, public.staff_appointment_types, public.business_hours,
  public.closed_dates, public.appointments, public.calendar_connections to authenticated;

create policy staff_select on public.staff for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy appointment_types_select on public.appointment_types for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy staff_appointment_types_select on public.staff_appointment_types for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy business_hours_select on public.business_hours for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy closed_dates_select on public.closed_dates for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy appointments_select on public.appointments for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy calendar_connections_select on public.calendar_connections for select to authenticated
  using ((select private.is_member(tenant_id)));
-- calendar_tokens: RLS on, no policy, no grant.

create trigger staff_no_truncate before truncate on public.staff
  for each statement execute function private.forbid_truncate();
create trigger appointment_types_no_truncate before truncate on public.appointment_types
  for each statement execute function private.forbid_truncate();
create trigger staff_appointment_types_no_truncate before truncate on public.staff_appointment_types
  for each statement execute function private.forbid_truncate();
create trigger business_hours_no_truncate before truncate on public.business_hours
  for each statement execute function private.forbid_truncate();
create trigger closed_dates_no_truncate before truncate on public.closed_dates
  for each statement execute function private.forbid_truncate();
create trigger appointments_no_truncate before truncate on public.appointments
  for each statement execute function private.forbid_truncate();
create trigger calendar_connections_no_truncate before truncate on public.calendar_connections
  for each statement execute function private.forbid_truncate();
create trigger calendar_tokens_no_truncate before truncate on public.calendar_tokens
  for each statement execute function private.forbid_truncate();

-- ---------------------------------------------------------------- the state machine (one place)
create or replace function private.appointment_edge_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (p_from, p_to) in (
    -- docs/05-booking.md
    ('held', 'pending_external'), ('held', 'expired'),
    ('pending_external', 'confirmed'), ('pending_external', 'reconciliation_required'), ('pending_external', 'failed'),
    ('reconciliation_required', 'confirmed'), ('reconciliation_required', 'failed'),
    ('confirmed', 'cancelled'), ('confirmed', 'completed'), ('confirmed', 'no_show'),
    -- S2 brief
    ('held', 'confirmed'), ('held', 'cancelled'),
    -- needed by the brief's move and "Mark done" undo; not in docs/05
    ('confirmed', 'reconciliation_required'), ('completed', 'confirmed'), ('no_show', 'confirmed'));
$$;

-- Backstop for direct SQL: no edge outside the table above, whoever writes.
create or replace function private.appointments_status_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status and not private.appointment_edge_allowed(old.status, new.status) then
    raise exception 'invalid_transition' using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger appointments_status_guard before update on public.appointments
  for each row execute function private.appointments_status_guard();

-- The one function that changes a status. p_set may carry: external_provider, external_calendar_id,
-- external_event_id, cancel_reason, pending_change (json null clears), external_conflict.
create or replace function private.appointment_transition(
  p_tenant_id uuid, p_id uuid, p_to text, p_set jsonb default '{}'::jsonb)
returns public.appointments
language plpgsql
set search_path = ''
as $$
declare
  v_row public.appointments;
begin
  select * into v_row from public.appointments where id = p_id and tenant_id = p_tenant_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if not private.appointment_edge_allowed(v_row.status, p_to) then
    raise exception 'invalid_transition' using errcode = '55000';
  end if;
  update public.appointments a
  set status = p_to,
      hold_expires_at = null,
      finished_at = case when p_to in ('completed', 'no_show') then now() else null end,
      external_provider = case when p_set ? 'external_provider' then p_set ->> 'external_provider' else a.external_provider end,
      external_calendar_id = case when p_set ? 'external_calendar_id' then p_set ->> 'external_calendar_id' else a.external_calendar_id end,
      external_event_id = case when p_set ? 'external_event_id' then p_set ->> 'external_event_id' else a.external_event_id end,
      cancel_reason = case when p_set ? 'cancel_reason' then p_set ->> 'cancel_reason' else a.cancel_reason end,
      pending_change = case when p_set ? 'pending_change' then nullif(p_set -> 'pending_change', 'null'::jsonb) else a.pending_change end,
      external_conflict = case when p_set ? 'external_conflict' then (p_set ->> 'external_conflict')::boolean else a.external_conflict end
  where a.id = p_id and a.tenant_id = p_tenant_id
  returning * into v_row;
  return v_row;
end;
$$;

-- ---------------------------------------------------------------- private helpers
create or replace function private.appointment_event_id(p_id uuid)
returns text
language sql
immutable
set search_path = ''
as $$ select replace(p_id::text, '-', ''); $$;

create or replace function private.appointment_json(p public.appointments, p_replayed boolean default false)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('id', p.id, 'status', p.status, 'staff_id', p.staff_id, 'starts_at', p.starts_at,
    'ends_at', p.ends_at, 'hold_expires_at', p.hold_expires_at, 'pending', p.pending_change is not null,
    'replayed', p_replayed);
$$;

-- True when this person has a calendar a visit must be written to (connected, or in error but not withdrawn).
create or replace function private.staff_calendar(p_tenant_id uuid, p_staff_id uuid)
returns public.calendar_connections
language sql
stable
set search_path = ''
as $$
  select c.* from public.calendar_connections c
  where c.tenant_id = p_tenant_id and c.staff_id = p_staff_id and c.status in ('connected', 'error')
  limit 1;
$$;

-- One writer at a time per person's calendar. The exclusion constraint alone is correct but, with many writers on
-- one slot, each insert waits on the others' half-finished rows and Postgres has to break the resulting deadlocks one
-- second at a time. Taking this lock first (after the visit row, never before: L-017) keeps the constraint as the last
-- line of defence but makes the common race a short queue. `for no key update` does not clash with the key-share
-- locks that foreign keys take on the same staff row.
create or replace function private.lock_staff(p_tenant_id uuid, p_staff_id uuid)
returns void
language sql
set search_path = ''
as $$
  select 1 from public.staff s where s.id = p_staff_id and s.tenant_id = p_tenant_id for no key update;
$$;
revoke all on function private.lock_staff(uuid, uuid) from public, anon, authenticated;

-- Locks a visit the safe way round (L-017): the job first (contact, then job), then the visit row.
-- Returns a row with a null id when the visit is unknown in this tenant.
create or replace function private.lock_appointment(p_tenant_id uuid, p_id uuid)
returns public.appointments
language plpgsql
set search_path = ''
as $$
declare
  v_lead uuid;
  v_row public.appointments;
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    select a.lead_id into v_lead from public.appointments a where a.id = p_id and a.tenant_id = p_tenant_id;
    if not found then
      return null;
    end if;
    if v_lead is not null then
      perform private.lock_lead(p_tenant_id, v_lead);
    end if;
    select * into v_row from public.appointments a where a.id = p_id and a.tenant_id = p_tenant_id for update;
    if not found then
      return null;
    end if;
    if v_row.lead_id is not distinct from v_lead then
      return v_row;
    end if;
    if v_try >= 2 then
      return null;
    end if;
  end loop;
end;
$$;

-- Returns the code a time is refused with, or null when it is allowed. The visit itself must sit inside the
-- opening hours of its local day; buffers may stick out. min_lead is skipped when p_skip_lead (a member).
create or replace function private.appointment_slot_error(
  p_tenant_id uuid, p_staff_id uuid, p_type public.appointment_types,
  p_starts_at timestamptz, p_ends_at timestamptz, p_skip_lead boolean)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_staff public.staff;
  v_tz text;
  v_ls timestamp;
  v_le timestamp;
  v_hours public.business_hours;
begin
  select * into v_staff from public.staff s where s.id = p_staff_id and s.tenant_id = p_tenant_id;
  if not found or not v_staff.active then
    return 'staff_unavailable';
  end if;
  if exists (select 1 from public.staff_appointment_types t
             where t.tenant_id = p_tenant_id and t.appointment_type_id = p_type.id)
     and not exists (select 1 from public.staff_appointment_types t
                     where t.tenant_id = p_tenant_id and t.appointment_type_id = p_type.id and t.staff_id = p_staff_id) then
    return 'staff_unavailable';
  end if;
  if p_starts_at <= now() then
    return 'in_past';
  end if;
  select t.timezone into v_tz from public.tenants t where t.id = p_tenant_id;
  v_ls := p_starts_at at time zone v_tz;
  v_le := p_ends_at at time zone v_tz;
  if exists (select 1 from public.closed_dates d where d.tenant_id = p_tenant_id and d.day = v_ls::date) then
    return 'closed_day';
  end if;
  select * into v_hours from public.business_hours h
  where h.tenant_id = p_tenant_id and h.weekday = extract(dow from v_ls)::integer;
  if not found then
    return 'closed_day';
  end if;
  if v_le::date <> v_ls::date or v_ls::time < v_hours.opens or v_le::time > v_hours.closes then
    return 'outside_hours';
  end if;
  if not p_skip_lead and p_starts_at < now() + p_type.min_lead_minutes * interval '1 minute' then
    return 'too_soon';
  end if;
  if p_starts_at > now() + p_type.horizon_days * interval '24 hours' then
    return 'too_far';
  end if;
  return null;
end;
$$;

-- Moves stale holds to expired (so they stop blocking). One audit row per visit. p_tenant_id null = every tenant.
create or replace function private.expire_stale_holds(p_tenant_id uuid, p_staff_id uuid)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  r record;
  v_count integer := 0;
begin
  for r in
    select a.id, a.tenant_id from public.appointments a
    where (p_tenant_id is null or a.tenant_id = p_tenant_id)
      and (p_staff_id is null or a.staff_id = p_staff_id)
      and a.status = 'held' and a.hold_expires_at <= now()
    order by a.id
    for update skip locked
  loop
    perform private.appointment_transition(r.tenant_id, r.id, 'expired');
    perform private.write_audit(r.tenant_id, null, 'service', 'appointment.hold_expired', 'appointment', r.id, '{}'::jsonb);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- What happens to the job when a visit becomes confirmed. Returns the audit fragment (or '{}').
-- The caller already holds the job lock (private.lock_appointment).
create or replace function private.appointment_booked_effects(p_row public.appointments, p_actor uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_stage text;
  v_meta jsonb := '{}'::jsonb;
begin
  if p_row.contact_id is null then
    return v_meta;
  end if;
  if p_row.lead_id is not null then
    select l.stage into v_stage from public.leads l where l.id = p_row.lead_id and l.tenant_id = p_row.tenant_id;
    if v_stage in ('new', 'contacted') then
      update public.leads set stage = 'visit_booked' where id = p_row.lead_id and tenant_id = p_row.tenant_id;
      perform private.add_event(p_row.tenant_id, p_row.contact_id, p_row.lead_id, 'stage_changed', null,
        jsonb_build_object('from', v_stage, 'to', 'visit_booked'), p_actor);
      v_meta := jsonb_build_object('lead_stage_from', v_stage, 'lead_stage_to', 'visit_booked');
    end if;
  end if;
  perform private.add_event(p_row.tenant_id, p_row.contact_id, p_row.lead_id, 'visit_booked', null,
    jsonb_build_object('appointment_id', p_row.id), p_actor);
  return v_meta;
end;
$$;

-- ---------------------------------------------------------------- hold (shared body)
create or replace function private.appointment_hold_core(
  p_tenant_id uuid, p_staff_id uuid, p_type_id uuid, p_starts_at timestamptz,
  p_contact_id uuid, p_lead_id uuid, p_source_call_id uuid, p_site_address text, p_notes text,
  p_hold_minutes integer, p_key text, p_actor uuid, p_actor_kind text, p_created_by_kind text, p_skip_lead boolean)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_existing public.appointments;
  v_type public.appointment_types;
  v_lead public.leads;
  v_contact uuid := p_contact_id;
  v_err text;
  v_ends timestamptz;
  v_hold integer := coalesce(p_hold_minutes, 15);
  v_site text := nullif(btrim(p_site_address), '');
  v_notes text := nullif(btrim(p_notes), '');
  v_row public.appointments;
begin
  if p_key is not null and char_length(p_key) not between 8 and 128 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if p_key is not null then
    select * into v_existing from public.appointments a where a.tenant_id = p_tenant_id and a.idempotency_key = p_key;
    if found then
      if v_existing.staff_id = p_staff_id and v_existing.appointment_type_id = p_type_id and v_existing.starts_at = p_starts_at then
        return private.appointment_json(v_existing, true);
      end if;
      return jsonb_build_object('error', 'invalid');
    end if;
  end if;

  if p_starts_at is null or date_trunc('minute', p_starts_at) <> p_starts_at
     or v_hold not between 1 and 4320
     or char_length(v_site) > 300 or char_length(v_notes) > 1000 then
    return jsonb_build_object('error', 'invalid');
  end if;
  select * into v_type from public.appointment_types t
  where t.id = p_type_id and t.tenant_id = p_tenant_id and t.active;
  if not found then
    return jsonb_build_object('error', 'invalid');
  end if;
  if p_lead_id is not null then
    select * into v_lead from public.leads l where l.id = p_lead_id and l.tenant_id = p_tenant_id;
    if not found or (v_contact is not null and v_contact <> v_lead.contact_id) then
      return jsonb_build_object('error', 'invalid');
    end if;
    v_contact := v_lead.contact_id;
  end if;
  if v_contact is not null and not exists (
       select 1 from public.contacts c
       where c.id = v_contact and c.tenant_id = p_tenant_id and c.merged_into_id is null) then
    return jsonb_build_object('error', 'invalid');
  end if;
  if p_source_call_id is not null and not exists (
       select 1 from public.calls c where c.id = p_source_call_id and c.tenant_id = p_tenant_id) then
    return jsonb_build_object('error', 'invalid');
  end if;

  v_ends := p_starts_at + v_type.duration_minutes * interval '1 minute';
  perform private.lock_staff(p_tenant_id, p_staff_id);
  v_err := private.appointment_slot_error(p_tenant_id, p_staff_id, v_type, p_starts_at, v_ends, p_skip_lead);
  if v_err is not null then
    return jsonb_build_object('error', v_err);
  end if;

  perform private.expire_stale_holds(p_tenant_id, p_staff_id);

  begin
    insert into public.appointments (tenant_id, staff_id, appointment_type_id, contact_id, lead_id, source_call_id,
      starts_at, ends_at, block_start, block_end, status, hold_expires_at, idempotency_key, site_address, notes,
      created_by_kind, created_by_user_id)
    values (p_tenant_id, p_staff_id, p_type_id, v_contact, p_lead_id, p_source_call_id,
      p_starts_at, v_ends,
      p_starts_at - v_type.buffer_before_minutes * interval '1 minute',
      v_ends + v_type.buffer_after_minutes * interval '1 minute',
      'held', least(now() + v_hold * interval '1 minute', p_starts_at), p_key, v_site, v_notes,
      p_created_by_kind, p_actor)
    returning * into v_row;
  exception
    when exclusion_violation or deadlock_detected then
      -- Two requests with one key can race: the loser sees the winner's row, not a refusal.
      if p_key is not null then
        select * into v_existing from public.appointments a where a.tenant_id = p_tenant_id and a.idempotency_key = p_key;
        if found and v_existing.staff_id = p_staff_id and v_existing.appointment_type_id = p_type_id
           and v_existing.starts_at = p_starts_at then
          return private.appointment_json(v_existing, true);
        end if;
      end if;
      return jsonb_build_object('error', 'slot_taken');
    when unique_violation then
      select * into v_existing from public.appointments a where a.tenant_id = p_tenant_id and a.idempotency_key = p_key;
      if found and v_existing.staff_id = p_staff_id and v_existing.appointment_type_id = p_type_id
         and v_existing.starts_at = p_starts_at then
        return private.appointment_json(v_existing, true);
      end if;
      return jsonb_build_object('error', 'invalid');
  end;

  perform private.write_audit(p_tenant_id, p_actor, p_actor_kind, 'appointment.held', 'appointment', v_row.id,
    jsonb_build_object('staff_id', p_staff_id, 'appointment_type_id', p_type_id, 'created_by_kind', p_created_by_kind,
      'hold_minutes', v_hold));
  return private.appointment_json(v_row);
end;
$$;

create or replace function public.appointment_hold(
  p_tenant_id uuid, p_staff_id uuid, p_appointment_type_id uuid, p_starts_at timestamptz,
  p_contact_id uuid default null, p_lead_id uuid default null, p_source_call_id uuid default null,
  p_site_address text default null, p_notes text default null, p_hold_minutes integer default 15,
  p_idempotency_key text default null)
returns jsonb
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
  if not private.is_member(p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  return private.appointment_hold_core(p_tenant_id, p_staff_id, p_appointment_type_id, p_starts_at, p_contact_id,
    p_lead_id, p_source_call_id, p_site_address, p_notes, p_hold_minutes, p_idempotency_key,
    v_uid, 'user', 'user', true);
end;
$$;

create or replace function public.appointment_hold_service(
  p_tenant_id uuid, p_staff_id uuid, p_appointment_type_id uuid, p_starts_at timestamptz,
  p_contact_id uuid default null, p_lead_id uuid default null, p_source_call_id uuid default null,
  p_site_address text default null, p_notes text default null, p_hold_minutes integer default 15,
  p_idempotency_key text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status <> 'suspended') then
    return jsonb_build_object('error', 'not_found');
  end if;
  return private.appointment_hold_core(p_tenant_id, p_staff_id, p_appointment_type_id, p_starts_at, p_contact_id,
    p_lead_id, p_source_call_id, p_site_address, p_notes, p_hold_minutes, p_idempotency_key,
    null, 'service', 'receptionist', false);
end;
$$;

-- ---------------------------------------------------------------- confirm ("customer said yes")
create or replace function public.appointment_confirm(p_tenant_id uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.appointments;
  v_meta jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_row := private.lock_appointment(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status = 'confirmed' and v_row.pending_change is null then
    -- A second click on Confirm: the visit already is confirmed. Nothing is written.
    return private.appointment_json(v_row, true);
  end if;
  if v_row.status <> 'held' then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  if v_row.hold_expires_at <= now() then
    perform private.appointment_transition(p_tenant_id, p_id, 'expired');
    perform private.write_audit(p_tenant_id, null, 'service', 'appointment.hold_expired', 'appointment', p_id, '{}'::jsonb);
    return jsonb_build_object('error', 'hold_expired', 'status', 'expired');
  end if;
  if (private.staff_calendar(p_tenant_id, v_row.staff_id)).id is not null then
    return jsonb_build_object('id', p_id, 'status', 'held', 'needs_external', true);
  end if;

  v_row := private.appointment_transition(p_tenant_id, p_id, 'confirmed');
  v_meta := private.appointment_booked_effects(v_row, v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.confirmed', 'appointment', p_id,
    jsonb_build_object('from', 'held', 'external', false) || v_meta);
  return private.appointment_json(v_row);
end;
$$;

-- ---------------------------------------------------------------- outside calendar transitions (service role)
create or replace function public.appointment_begin_external_service(p_tenant_id uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.appointments;
  v_conn public.calendar_connections;
begin
  v_row := private.lock_appointment(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status = 'pending_external' then
    return private.appointment_json(v_row, true) || jsonb_build_object('external', jsonb_build_object(
      'provider', v_row.external_provider, 'calendar_id', v_row.external_calendar_id, 'event_id', v_row.external_event_id));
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
  if v_conn.id is null then
    return jsonb_build_object('error', 'no_calendar', 'status', v_row.status);
  end if;

  v_row := private.appointment_transition(p_tenant_id, p_id, 'pending_external', jsonb_build_object(
    'external_provider', v_conn.provider, 'external_calendar_id', v_conn.provider_calendar_id,
    'external_event_id', private.appointment_event_id(p_id)));
  perform private.write_audit(p_tenant_id, null, 'service', 'appointment.external_begun', 'appointment', p_id,
    jsonb_build_object('staff_id', v_row.staff_id, 'provider', v_conn.provider));
  return private.appointment_json(v_row) || jsonb_build_object('external', jsonb_build_object(
    'provider', v_row.external_provider, 'calendar_id', v_row.external_calendar_id, 'event_id', v_row.external_event_id));
end;
$$;

create or replace function public.appointment_confirm_service(
  p_tenant_id uuid, p_id uuid, p_calendar_id text, p_event_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.appointments;
  v_meta jsonb;
  v_from text;
begin
  if p_calendar_id is null or char_length(p_calendar_id) not between 1 and 1024
     or p_event_id is null or char_length(p_event_id) not between 5 and 1024 or p_event_id !~ '^[a-v0-9]+$' then
    return jsonb_build_object('error', 'invalid');
  end if;
  v_row := private.lock_appointment(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status = 'confirmed' and v_row.pending_change is null then
    return private.appointment_json(v_row, true);
  end if;
  if v_row.status not in ('pending_external', 'reconciliation_required') then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  v_from := v_row.status;
  v_row := private.appointment_transition(p_tenant_id, p_id, 'confirmed', jsonb_build_object(
    'external_provider', 'google', 'external_calendar_id', p_calendar_id, 'external_event_id', p_event_id,
    'pending_change', 'null'::jsonb, 'external_conflict', false));
  v_meta := private.appointment_booked_effects(v_row, null);
  perform private.write_audit(p_tenant_id, null, 'service', 'appointment.confirmed', 'appointment', p_id,
    jsonb_build_object('from', v_from, 'external', true) || v_meta);
  return private.appointment_json(v_row);
end;
$$;

create or replace function public.appointment_fail_service(p_tenant_id uuid, p_id uuid, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.appointments;
  v_from text;
begin
  if p_code is null or p_code not in ('provider_failed', 'auth_revoked', 'rate_limited', 'timeout', 'not_connected') then
    return jsonb_build_object('error', 'invalid');
  end if;
  v_row := private.lock_appointment(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status = 'failed' then
    return private.appointment_json(v_row, true);
  end if;
  -- A move that is waiting for its outside calendar is never failed: the customer still has a visit.
  if v_row.status not in ('pending_external', 'reconciliation_required') or v_row.pending_change is not null then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  v_from := v_row.status;
  v_row := private.appointment_transition(p_tenant_id, p_id, 'failed');
  perform private.write_audit(p_tenant_id, null, 'service', 'appointment.failed', 'appointment', p_id,
    jsonb_build_object('from', v_from, 'code', p_code));
  return private.appointment_json(v_row);
end;
$$;

create or replace function public.appointment_reconcile_service(p_tenant_id uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.appointments;
  v_from text;
begin
  v_row := private.lock_appointment(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status = 'reconciliation_required' then
    return private.appointment_json(v_row, true);
  end if;
  if not (v_row.status = 'pending_external' or (v_row.status = 'confirmed' and v_row.pending_change is not null)) then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  v_from := v_row.status;
  v_row := private.appointment_transition(p_tenant_id, p_id, 'reconciliation_required');
  perform private.write_audit(p_tenant_id, null, 'service', 'appointment.reconciliation_required', 'appointment', p_id,
    jsonb_build_object('from', v_from, 'reason', 'outside_calendar_unknown'));
  return private.appointment_json(v_row);
end;
$$;

-- ---------------------------------------------------------------- move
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
  v_staff uuid;
  v_err text;
  v_len interval;
  v_before interval;
  v_after interval;
  v_ends timestamptz;
  v_pending boolean;
  v_old jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_row := private.lock_appointment(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status not in ('held', 'confirmed') then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  if v_row.pending_change is not null then
    return jsonb_build_object('error', 'change_pending', 'status', v_row.status);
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

  -- The visit keeps its own length and buffers, whatever the type says today.
  select * into v_type from public.appointment_types t where t.id = v_row.appointment_type_id and t.tenant_id = p_tenant_id;
  v_len := v_row.ends_at - v_row.starts_at;
  v_before := v_row.starts_at - v_row.block_start;
  v_after := v_row.block_end - v_row.ends_at;
  v_ends := p_starts_at + v_len;
  perform private.lock_staff(p_tenant_id, v_staff);
  v_err := private.appointment_slot_error(p_tenant_id, v_staff, v_type, p_starts_at, v_ends, true);
  if v_err is not null then
    return jsonb_build_object('error', v_err);
  end if;

  perform private.expire_stale_holds(p_tenant_id, v_staff);
  v_pending := v_row.status = 'confirmed'
    and (v_row.external_event_id is not null or (private.staff_calendar(p_tenant_id, v_staff)).id is not null);
  v_old := jsonb_build_object('staff_id', v_row.staff_id, 'starts_at', v_row.starts_at, 'ends_at', v_row.ends_at,
    'block_start', v_row.block_start, 'block_end', v_row.block_end);

  begin
    update public.appointments
    set staff_id = v_staff, starts_at = p_starts_at, ends_at = v_ends,
        block_start = p_starts_at - v_before, block_end = v_ends + v_after,
        pending_change = case when v_pending then v_old else null end
    where id = p_id and tenant_id = p_tenant_id
    returning * into v_new;
  exception
    when exclusion_violation or deadlock_detected then
      return jsonb_build_object('error', 'slot_taken');
  end;

  if v_new.contact_id is not null and v_new.status = 'confirmed' then
    perform private.add_event(p_tenant_id, v_new.contact_id, v_new.lead_id, 'visit_moved', null,
      jsonb_build_object('appointment_id', p_id, 'pending', v_pending), v_uid);
  end if;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.moved', 'appointment', p_id,
    jsonb_build_object('from_staff_id', v_row.staff_id, 'to_staff_id', v_staff, 'pending', v_pending));
  return private.appointment_json(v_new) || jsonb_build_object('previous', jsonb_build_object(
    'starts_at', v_row.starts_at, 'staff_id', v_row.staff_id));
end;
$$;

create or replace function public.appointment_apply_change_service(p_tenant_id uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.appointments;
  v_conn public.calendar_connections;
begin
  v_row := private.lock_appointment(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status <> 'confirmed' or v_row.pending_change is null then
    if v_row.status = 'confirmed' then
      return private.appointment_json(v_row, true);
    end if;
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  -- The outside calendar has accepted: the visit now lives on its current person's calendar (or on ours).
  v_conn := private.staff_calendar(p_tenant_id, v_row.staff_id);
  update public.appointments
  set pending_change = null,
      external_provider = case when v_conn.id is null then null else v_conn.provider end,
      external_calendar_id = case when v_conn.id is null then null else v_conn.provider_calendar_id end,
      external_event_id = case when v_conn.id is null then null else private.appointment_event_id(p_id) end
  where id = p_id and tenant_id = p_tenant_id
  returning * into v_row;
  perform private.write_audit(p_tenant_id, null, 'service', 'appointment.change_applied', 'appointment', p_id,
    jsonb_build_object('staff_id', v_row.staff_id));
  return private.appointment_json(v_row);
end;
$$;

create or replace function public.appointment_revert_change_service(p_tenant_id uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.appointments;
  v_old jsonb;
  v_new public.appointments;
begin
  v_row := private.lock_appointment(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status <> 'confirmed' or v_row.pending_change is null then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  v_old := v_row.pending_change;
  perform private.lock_staff(p_tenant_id, (v_old ->> 'staff_id')::uuid);
  begin
    update public.appointments
    set staff_id = (v_old ->> 'staff_id')::uuid, starts_at = (v_old ->> 'starts_at')::timestamptz,
        ends_at = (v_old ->> 'ends_at')::timestamptz, block_start = (v_old ->> 'block_start')::timestamptz,
        block_end = (v_old ->> 'block_end')::timestamptz, pending_change = null
    where id = p_id and tenant_id = p_tenant_id
    returning * into v_new;
  exception
    when exclusion_violation or deadlock_detected then
      -- The old slot was taken while the outside calendar was thinking: keep the new time, needs checking.
      v_new := private.appointment_transition(p_tenant_id, p_id, 'reconciliation_required');
      perform private.write_audit(p_tenant_id, null, 'service', 'appointment.reconciliation_required', 'appointment', p_id,
        jsonb_build_object('from', 'confirmed', 'reason', 'old_slot_taken'));
      return private.appointment_json(v_new) || jsonb_build_object('reverted', false);
  end;
  if v_new.contact_id is not null then
    perform private.add_event(p_tenant_id, v_new.contact_id, v_new.lead_id, 'visit_moved', null,
      jsonb_build_object('appointment_id', p_id, 'reverted', true), null);
  end if;
  perform private.write_audit(p_tenant_id, null, 'service', 'appointment.change_reverted', 'appointment', p_id,
    jsonb_build_object('staff_id', v_new.staff_id));
  return private.appointment_json(v_new) || jsonb_build_object('reverted', true);
end;
$$;

-- ---------------------------------------------------------------- cancel
create or replace function public.appointment_cancel(p_tenant_id uuid, p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.appointments;
  v_reason text := nullif(btrim(p_reason), '');
  v_from text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if char_length(v_reason) > 200 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not private.is_member(p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_row := private.lock_appointment(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status not in ('held', 'confirmed') then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  if v_row.pending_change is not null then
    return jsonb_build_object('error', 'change_pending', 'status', v_row.status);
  end if;
  v_from := v_row.status;
  v_row := private.appointment_transition(p_tenant_id, p_id, 'cancelled', jsonb_build_object('cancel_reason', v_reason));
  if v_row.contact_id is not null and v_from = 'confirmed' then
    perform private.add_event(p_tenant_id, v_row.contact_id, v_row.lead_id, 'visit_cancelled', null,
      jsonb_build_object('appointment_id', p_id), v_uid);
  end if;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.cancelled', 'appointment', p_id,
    jsonb_build_object('from', v_from, 'has_reason', v_reason is not null));
  return private.appointment_json(v_row) || jsonb_build_object('external', case when v_row.external_event_id is null then null
    else jsonb_build_object('calendar_id', v_row.external_calendar_id, 'event_id', v_row.external_event_id) end);
end;
$$;

-- ---------------------------------------------------------------- finish (and its 24 hour undo)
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
  v_row := private.lock_appointment(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_from := v_row.status;
  if p_outcome = 'confirmed' then
    if v_from not in ('completed', 'no_show') or v_row.finished_at <= now() - interval '24 hours' then
      return jsonb_build_object('error', 'invalid_state', 'status', v_from);
    end if;
    -- Back to confirmed: the slot must still be free (another visit may have taken it since).
    perform private.lock_staff(p_tenant_id, v_row.staff_id);
    begin
      v_row := private.appointment_transition(p_tenant_id, p_id, 'confirmed');
    exception when exclusion_violation or deadlock_detected then
      return jsonb_build_object('error', 'slot_taken', 'status', v_from);
    end;
    perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.finish_reversed', 'appointment', p_id,
      jsonb_build_object('from', v_from));
    return private.appointment_json(v_row);
  end if;

  if v_from <> 'confirmed' then
    return jsonb_build_object('error', 'invalid_state', 'status', v_from);
  end if;
  if v_row.pending_change is not null then
    return jsonb_build_object('error', 'change_pending', 'status', v_from);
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

-- ---------------------------------------------------------------- sweep
create or replace function public.appointments_expire_holds_service()
returns integer
language sql
security definer
set search_path = ''
as $$
  select private.expire_stale_holds(null, null);
$$;

-- ---------------------------------------------------------------- settings (owner and manager)
create or replace function public.staff_save(
  p_tenant_id uuid, p_staff_id uuid, p_name text, p_role_label text, p_color text, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_name text := nullif(btrim(p_name), '');
  v_label text := nullif(btrim(p_role_label), '');
  v_old public.staff;
  v_id uuid;
  v_fields text[];
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_name is null or char_length(v_name) > 80 or char_length(v_label) > 60
     or p_color is null or p_color not in ('blue', 'slate', 'green', 'amber', 'violet') then
    return jsonb_build_object('error', 'invalid');
  end if;
  if p_user_id is not null then
    if not exists (select 1 from public.memberships m where m.tenant_id = p_tenant_id and m.user_id = p_user_id and m.active) then
      return jsonb_build_object('error', 'invalid');
    end if;
    if exists (select 1 from public.staff s where s.tenant_id = p_tenant_id and s.user_id = p_user_id
               and s.id is distinct from p_staff_id) then
      return jsonb_build_object('error', 'user_in_use');
    end if;
  end if;

  if p_staff_id is null then
    begin
      insert into public.staff (tenant_id, user_id, name, role_label, color)
      values (p_tenant_id, p_user_id, v_name, v_label, p_color) returning id into v_id;
    exception when unique_violation then
      return jsonb_build_object('error', 'user_in_use');
    end;
    perform private.write_audit(p_tenant_id, v_uid, 'user', 'staff.created', 'staff', v_id,
      jsonb_build_object('color', p_color, 'linked_user', p_user_id is not null));
    return jsonb_build_object('id', v_id, 'created', true);
  end if;

  select * into v_old from public.staff s where s.id = p_staff_id and s.tenant_id = p_tenant_id for no key update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_fields := array_remove(array[
    case when v_old.name is distinct from v_name then 'name' end,
    case when v_old.role_label is distinct from v_label then 'role_label' end,
    case when v_old.color is distinct from p_color then 'color' end,
    case when v_old.user_id is distinct from p_user_id then 'user' end], null);
  if coalesce(array_length(v_fields, 1), 0) = 0 then
    return jsonb_build_object('id', p_staff_id, 'unchanged', true);
  end if;
  begin
    update public.staff set name = v_name, role_label = v_label, color = p_color, user_id = p_user_id
    where id = p_staff_id and tenant_id = p_tenant_id;
  exception when unique_violation then
    return jsonb_build_object('error', 'user_in_use');
  end;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'staff.updated', 'staff', p_staff_id,
    jsonb_build_object('fields', to_jsonb(v_fields)));
  return jsonb_build_object('id', p_staff_id);
end;
$$;

create or replace function public.staff_set_active(p_tenant_id uuid, p_staff_id uuid, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_old public.staff;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_active is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_old from public.staff s where s.id = p_staff_id and s.tenant_id = p_tenant_id for no key update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_old.active = p_active then
    return jsonb_build_object('id', p_staff_id, 'active', p_active, 'unchanged', true);
  end if;
  if not p_active and exists (
       select 1 from public.appointments a
       where a.tenant_id = p_tenant_id and a.staff_id = p_staff_id and a.ends_at > now()
         and a.status in ('held', 'pending_external', 'confirmed', 'reconciliation_required')) then
    return jsonb_build_object('error', 'has_future_visits');
  end if;
  update public.staff set active = p_active where id = p_staff_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'staff.active_set', 'staff', p_staff_id,
    jsonb_build_object('from', v_old.active, 'to', p_active));
  return jsonb_build_object('id', p_staff_id, 'active', p_active);
end;
$$;

create or replace function public.appointment_type_save(
  p_tenant_id uuid, p_type_id uuid, p_name text, p_duration_minutes integer, p_buffer_before_minutes integer,
  p_buffer_after_minutes integer, p_min_lead_minutes integer, p_horizon_days integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_name text := nullif(btrim(p_name), '');
  v_old public.appointment_types;
  v_id uuid;
  v_fields text[];
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_name is null or char_length(v_name) > 80
     or p_duration_minutes is null or p_duration_minutes not between 15 and 480
     or p_buffer_before_minutes is null or p_buffer_before_minutes not between 0 and 240
     or p_buffer_after_minutes is null or p_buffer_after_minutes not between 0 and 240
     or p_min_lead_minutes is null or p_min_lead_minutes not between 0 and 43200
     or p_horizon_days is null or p_horizon_days not between 1 and 180 then
    return jsonb_build_object('error', 'invalid');
  end if;

  if p_type_id is null then
    insert into public.appointment_types (tenant_id, name, duration_minutes, buffer_before_minutes, buffer_after_minutes,
      min_lead_minutes, horizon_days)
    values (p_tenant_id, v_name, p_duration_minutes, p_buffer_before_minutes, p_buffer_after_minutes,
      p_min_lead_minutes, p_horizon_days)
    returning id into v_id;
    perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment_type.created', 'appointment_type', v_id,
      jsonb_build_object('duration_minutes', p_duration_minutes));
    return jsonb_build_object('id', v_id, 'created', true);
  end if;

  select * into v_old from public.appointment_types t where t.id = p_type_id and t.tenant_id = p_tenant_id for no key update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_fields := array_remove(array[
    case when v_old.name is distinct from v_name then 'name' end,
    case when v_old.duration_minutes <> p_duration_minutes then 'duration_minutes' end,
    case when v_old.buffer_before_minutes <> p_buffer_before_minutes then 'buffer_before_minutes' end,
    case when v_old.buffer_after_minutes <> p_buffer_after_minutes then 'buffer_after_minutes' end,
    case when v_old.min_lead_minutes <> p_min_lead_minutes then 'min_lead_minutes' end,
    case when v_old.horizon_days <> p_horizon_days then 'horizon_days' end], null);
  if coalesce(array_length(v_fields, 1), 0) = 0 then
    return jsonb_build_object('id', p_type_id, 'unchanged', true);
  end if;
  update public.appointment_types
  set name = v_name, duration_minutes = p_duration_minutes, buffer_before_minutes = p_buffer_before_minutes,
      buffer_after_minutes = p_buffer_after_minutes, min_lead_minutes = p_min_lead_minutes, horizon_days = p_horizon_days
  where id = p_type_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment_type.updated', 'appointment_type', p_type_id,
    jsonb_build_object('fields', to_jsonb(v_fields)));
  return jsonb_build_object('id', p_type_id);
end;
$$;

create or replace function public.appointment_type_set_active(p_tenant_id uuid, p_type_id uuid, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_old public.appointment_types;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_active is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_old from public.appointment_types t where t.id = p_type_id and t.tenant_id = p_tenant_id for no key update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_old.active = p_active then
    return jsonb_build_object('id', p_type_id, 'active', p_active, 'unchanged', true);
  end if;
  update public.appointment_types set active = p_active where id = p_type_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment_type.active_set', 'appointment_type', p_type_id,
    jsonb_build_object('from', v_old.active, 'to', p_active));
  return jsonb_build_object('id', p_type_id, 'active', p_active);
end;
$$;

-- Replaces the list of visit types one person does. An empty list means "no restriction recorded for this person".
create or replace function public.staff_types_set(p_tenant_id uuid, p_staff_id uuid, p_type_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ids uuid[];
  v_before uuid[];
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_type_ids is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform 1 from public.staff s where s.id = p_staff_id and s.tenant_id = p_tenant_id for no key update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select coalesce(array_agg(distinct x order by x), '{}') into v_ids from unnest(p_type_ids) as x;
  if (select count(*) from public.appointment_types t where t.tenant_id = p_tenant_id and t.id = any (v_ids))
     <> coalesce(array_length(v_ids, 1), 0) then
    return jsonb_build_object('error', 'invalid');
  end if;
  select coalesce(array_agg(t.appointment_type_id order by t.appointment_type_id), '{}') into v_before
  from public.staff_appointment_types t where t.tenant_id = p_tenant_id and t.staff_id = p_staff_id;
  if v_before = v_ids then
    return jsonb_build_object('id', p_staff_id, 'unchanged', true);
  end if;
  delete from public.staff_appointment_types where tenant_id = p_tenant_id and staff_id = p_staff_id;
  insert into public.staff_appointment_types (tenant_id, staff_id, appointment_type_id)
  select p_tenant_id, p_staff_id, x from unnest(v_ids) as x;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'staff.types_set', 'staff', p_staff_id,
    jsonb_build_object('type_ids', to_jsonb(v_ids)));
  return jsonb_build_object('id', p_staff_id, 'previous_type_ids', to_jsonb(v_before));
end;
$$;

-- The whole week in one call: [{"weekday":1,"opens":"08:00","closes":"17:00"}, ...]. A weekday not listed is closed.
create or replace function public.business_hours_set(p_tenant_id uuid, p_hours jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  e jsonb;
  v_day integer;
  v_opens time;
  v_closes time;
  v_seen integer[] := '{}';
  v_before jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_hours is null or jsonb_typeof(p_hours) <> 'array' or jsonb_array_length(p_hours) > 7 then
    return jsonb_build_object('error', 'invalid');
  end if;
  for e in select * from jsonb_array_elements(p_hours) loop
    begin
      v_day := (e ->> 'weekday')::integer;
      v_opens := (e ->> 'opens')::time;
      v_closes := (e ->> 'closes')::time;
    exception when others then
      return jsonb_build_object('error', 'invalid');
    end;
    if v_day is null or v_day not between 0 and 6 or v_opens is null or v_closes is null or v_closes <= v_opens
       or v_day = any (v_seen) then
      return jsonb_build_object('error', 'invalid');
    end if;
    v_seen := v_seen || v_day;
  end loop;

  perform 1 from public.tenants t where t.id = p_tenant_id for no key update;
  select coalesce(jsonb_agg(jsonb_build_object('weekday', h.weekday, 'opens', to_char(h.opens, 'HH24:MI'),
    'closes', to_char(h.closes, 'HH24:MI')) order by h.weekday), '[]'::jsonb) into v_before
  from public.business_hours h where h.tenant_id = p_tenant_id;
  delete from public.business_hours where tenant_id = p_tenant_id;
  insert into public.business_hours (tenant_id, weekday, opens, closes)
  select p_tenant_id, (x ->> 'weekday')::integer, (x ->> 'opens')::time, (x ->> 'closes')::time
  from jsonb_array_elements(p_hours) as x;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'business_hours.set', 'tenant', p_tenant_id,
    jsonb_build_object('weekdays', to_jsonb(array(select (x ->> 'weekday')::integer from jsonb_array_elements(p_hours) as x
                                                 order by 1))));
  return jsonb_build_object('ok', true, 'previous', v_before);
end;
$$;

create or replace function public.closed_date_add(p_tenant_id uuid, p_day date, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := nullif(btrim(p_reason), '');
  v_old public.closed_dates;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_day is null or char_length(v_reason) > 120 then
    return jsonb_build_object('error', 'invalid');
  end if;
  select * into v_old from public.closed_dates d where d.tenant_id = p_tenant_id and d.day = p_day for update;
  if found then
    if v_old.reason is not distinct from v_reason then
      return jsonb_build_object('id', v_old.id, 'unchanged', true);
    end if;
    update public.closed_dates set reason = v_reason where id = v_old.id and tenant_id = p_tenant_id;
    perform private.write_audit(p_tenant_id, v_uid, 'user', 'closed_date.updated', 'closed_date', v_old.id,
      jsonb_build_object('day', p_day));
    return jsonb_build_object('id', v_old.id);
  end if;
  begin
    insert into public.closed_dates (tenant_id, day, reason) values (p_tenant_id, p_day, v_reason) returning id into v_id;
  exception when unique_violation then
    select d.id into v_id from public.closed_dates d where d.tenant_id = p_tenant_id and d.day = p_day;
    return jsonb_build_object('id', v_id, 'unchanged', true);
  end;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'closed_date.added', 'closed_date', v_id,
    jsonb_build_object('day', p_day));
  return jsonb_build_object('id', v_id);
end;
$$;

create or replace function public.closed_date_remove(p_tenant_id uuid, p_day date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_old public.closed_dates;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_old from public.closed_dates d where d.tenant_id = p_tenant_id and d.day = p_day for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  delete from public.closed_dates where id = v_old.id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'closed_date.removed', 'closed_date', v_old.id,
    jsonb_build_object('day', p_day));
  -- The reason is returned (not audited) so the screen can offer Undo.
  return jsonb_build_object('ok', true, 'day', p_day, 'reason', v_old.reason);
end;
$$;

-- ---------------------------------------------------------------- calendar connections (service role)
create or replace function public.calendar_connection_save_service(
  p_tenant_id uuid, p_staff_id uuid, p_provider_calendar_id text, p_account_email text,
  p_ciphertext text, p_iv text, p_auth_tag text, p_expires_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn public.calendar_connections;
  v_email text := nullif(btrim(p_account_email), '');
  v_reconnect boolean := false;
begin
  if p_provider_calendar_id is null or char_length(p_provider_calendar_id) not between 1 and 1024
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
  select * into v_conn from public.calendar_connections c
  where c.tenant_id = p_tenant_id and c.staff_id = p_staff_id and c.status <> 'revoked' for no key update;
  if found then
    v_reconnect := true;
    update public.calendar_connections
    set provider_calendar_id = p_provider_calendar_id, account_email = v_email, status = 'connected',
        last_error_code = null, last_checked_at = now()
    where id = v_conn.id and tenant_id = p_tenant_id;
  else
    insert into public.calendar_connections (tenant_id, staff_id, provider, provider_calendar_id, account_email, status, last_checked_at)
    values (p_tenant_id, p_staff_id, 'google', p_provider_calendar_id, v_email, 'connected', now())
    returning * into v_conn;
  end if;
  insert into public.calendar_tokens (connection_id, tenant_id, ciphertext, iv, auth_tag, expires_at)
  values (v_conn.id, p_tenant_id, p_ciphertext, p_iv, p_auth_tag, p_expires_at)
  on conflict (connection_id) do update
    set ciphertext = excluded.ciphertext, iv = excluded.iv, auth_tag = excluded.auth_tag, expires_at = excluded.expires_at;
  perform private.write_audit(p_tenant_id, null, 'service', 'calendar.connected', 'calendar_connection', v_conn.id,
    jsonb_build_object('staff_id', p_staff_id, 'provider', 'google', 'reconnect', v_reconnect));
  return jsonb_build_object('id', v_conn.id, 'status', 'connected');
end;
$$;

-- Stores a refreshed token. Returns false when the connection is unknown or withdrawn.
create or replace function public.calendar_token_rotate_service(
  p_tenant_id uuid, p_connection_id uuid, p_ciphertext text, p_iv text, p_auth_tag text, p_expires_at timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_ciphertext is null or p_iv is null or p_auth_tag is null
     or char_length(p_ciphertext) not between 1 and 16384 or char_length(p_iv) not between 1 and 64
     or char_length(p_auth_tag) not between 1 and 64 then
    return false;
  end if;
  perform 1 from public.calendar_connections c
  where c.id = p_connection_id and c.tenant_id = p_tenant_id and c.status <> 'revoked' for no key update;
  if not found then
    return false;
  end if;
  update public.calendar_tokens
  set ciphertext = p_ciphertext, iv = p_iv, auth_tag = p_auth_tag, expires_at = p_expires_at
  where connection_id = p_connection_id and tenant_id = p_tenant_id;
  if not found then
    return false;
  end if;
  perform private.write_audit(p_tenant_id, null, 'service', 'calendar.token_rotated', 'calendar_connection', p_connection_id,
    '{}'::jsonb);
  return true;
end;
$$;

-- Status of a connection. Tokens are deleted when it is withdrawn. The audit row is written when the status or
-- the error code changes; a check that finds nothing new only moves last_checked_at.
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
  if v_old.status = 'revoked' and p_status <> 'revoked' then
    -- A withdrawn connection is replaced through calendar_connection_save_service, never revived.
    return jsonb_build_object('error', 'invalid_state', 'status', v_old.status);
  end if;
  update public.calendar_connections
  set status = p_status, last_error_code = case when p_status = 'connected' then null else p_error_code end,
      last_checked_at = now()
  where id = p_connection_id and tenant_id = p_tenant_id;
  if p_status = 'revoked' then
    delete from public.calendar_tokens where connection_id = p_connection_id and tenant_id = p_tenant_id;
  end if;
  if v_old.status is distinct from p_status
     or v_old.last_error_code is distinct from (case when p_status = 'connected' then null else p_error_code end) then
    perform private.write_audit(p_tenant_id, null, 'service', 'calendar.status_set', 'calendar_connection', p_connection_id,
      jsonb_build_object('from', v_old.status, 'to', p_status, 'code', case when p_status = 'connected' then null else p_error_code end));
  end if;
  return jsonb_build_object('id', p_connection_id, 'status', p_status);
end;
$$;

-- ---------------------------------------------------------------- function privileges
revoke all on function private.appointment_edge_allowed(text, text) from public, anon, authenticated;
revoke all on function private.appointments_status_guard() from public, anon, authenticated;
revoke all on function private.appointment_transition(uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function private.appointment_event_id(uuid) from public, anon, authenticated;
revoke all on function private.appointment_json(public.appointments, boolean) from public, anon, authenticated;
revoke all on function private.staff_calendar(uuid, uuid) from public, anon, authenticated;
revoke all on function private.lock_appointment(uuid, uuid) from public, anon, authenticated;
revoke all on function private.appointment_slot_error(uuid, uuid, public.appointment_types, timestamptz, timestamptz, boolean) from public, anon, authenticated;
revoke all on function private.expire_stale_holds(uuid, uuid) from public, anon, authenticated;
revoke all on function private.appointment_booked_effects(public.appointments, uuid) from public, anon, authenticated;
revoke all on function private.appointment_hold_core(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, text, text, integer, text, uuid, text, text, boolean) from public, anon, authenticated;

revoke all on function public.appointment_hold(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, text, text, integer, text) from public, anon;
revoke all on function public.appointment_confirm(uuid, uuid) from public, anon;
revoke all on function public.appointment_move(uuid, uuid, timestamptz, uuid, timestamptz, uuid) from public, anon;
revoke all on function public.appointment_cancel(uuid, uuid, text) from public, anon;
revoke all on function public.appointment_finish(uuid, uuid, text) from public, anon;
revoke all on function public.staff_save(uuid, uuid, text, text, text, uuid) from public, anon;
revoke all on function public.staff_set_active(uuid, uuid, boolean) from public, anon;
revoke all on function public.appointment_type_save(uuid, uuid, text, integer, integer, integer, integer, integer) from public, anon;
revoke all on function public.appointment_type_set_active(uuid, uuid, boolean) from public, anon;
revoke all on function public.staff_types_set(uuid, uuid, uuid[]) from public, anon;
revoke all on function public.business_hours_set(uuid, jsonb) from public, anon;
revoke all on function public.closed_date_add(uuid, date, text) from public, anon;
revoke all on function public.closed_date_remove(uuid, date) from public, anon;
grant execute on function public.appointment_hold(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, text, text, integer, text) to authenticated;
grant execute on function public.appointment_confirm(uuid, uuid) to authenticated;
grant execute on function public.appointment_move(uuid, uuid, timestamptz, uuid, timestamptz, uuid) to authenticated;
grant execute on function public.appointment_cancel(uuid, uuid, text) to authenticated;
grant execute on function public.appointment_finish(uuid, uuid, text) to authenticated;
grant execute on function public.staff_save(uuid, uuid, text, text, text, uuid) to authenticated;
grant execute on function public.staff_set_active(uuid, uuid, boolean) to authenticated;
grant execute on function public.appointment_type_save(uuid, uuid, text, integer, integer, integer, integer, integer) to authenticated;
grant execute on function public.appointment_type_set_active(uuid, uuid, boolean) to authenticated;
grant execute on function public.staff_types_set(uuid, uuid, uuid[]) to authenticated;
grant execute on function public.business_hours_set(uuid, jsonb) to authenticated;
grant execute on function public.closed_date_add(uuid, date, text) to authenticated;
grant execute on function public.closed_date_remove(uuid, date) to authenticated;

revoke all on function public.appointment_hold_service(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, text, text, integer, text) from public, anon, authenticated;
revoke all on function public.appointment_begin_external_service(uuid, uuid) from public, anon, authenticated;
revoke all on function public.appointment_confirm_service(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.appointment_fail_service(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.appointment_reconcile_service(uuid, uuid) from public, anon, authenticated;
revoke all on function public.appointment_apply_change_service(uuid, uuid) from public, anon, authenticated;
revoke all on function public.appointment_revert_change_service(uuid, uuid) from public, anon, authenticated;
revoke all on function public.appointments_expire_holds_service() from public, anon, authenticated;
revoke all on function public.calendar_connection_save_service(uuid, uuid, text, text, text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.calendar_token_rotate_service(uuid, uuid, text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.calendar_connection_set_status_service(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.appointment_hold_service(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, text, text, integer, text) to service_role;
grant execute on function public.appointment_begin_external_service(uuid, uuid) to service_role;
grant execute on function public.appointment_confirm_service(uuid, uuid, text, text) to service_role;
grant execute on function public.appointment_fail_service(uuid, uuid, text) to service_role;
grant execute on function public.appointment_reconcile_service(uuid, uuid) to service_role;
grant execute on function public.appointment_apply_change_service(uuid, uuid) to service_role;
grant execute on function public.appointment_revert_change_service(uuid, uuid) to service_role;
grant execute on function public.appointments_expire_holds_service() to service_role;
grant execute on function public.calendar_connection_save_service(uuid, uuid, text, text, text, text, text, timestamptz) to service_role;
grant execute on function public.calendar_token_rotate_service(uuid, uuid, text, text, text, timestamptz) to service_role;
grant execute on function public.calendar_connection_set_status_service(uuid, uuid, text, text) to service_role;
