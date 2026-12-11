-- S2 P26 | Scheduling v2: the desired-state calendar reconciler (public.calendar_events) replaces the old event ledger.
--
-- Why a forward migration: 20261209000500_scheduling.sql is already on main and migrations are immutable
-- (scripts/check-migrations-immutable.mjs). This file takes the objects 0500 created, drops the ones whose shape
-- changes or goes away, and creates the version this branch ships. It sorts before 20261209000600_measurement.sql, so
-- a fresh apply runs 0500 (old shape), 0550 (new shape), then 0600 unchanged.
--
-- Drops: every trigger, policy, function and table that 0500 created in the scheduling area. No cascade: the drops
-- run in dependency order, and a dependency from another object makes the drop fail loudly instead of removing it.
-- Kept (0500 only altered them, and the body below alters them the same way): calls_disposition_check,
-- contact_events_kind_check, the btree_gist extension.
-- No database holds scheduling data yet (no staging, no production): this migration has only run on throwaway local
-- and CI stacks. Rows are NOT carried over. Applying it to a database that already holds visits would delete them.
-- The 0500 version of the body follows the drops verbatim.

-- ---------------------------------------------------------------- triggers (0500)
drop trigger if exists staff_updated_at on public.staff;
drop trigger if exists appointment_types_updated_at on public.appointment_types;
drop trigger if exists appointments_updated_at on public.appointments;
drop trigger if exists calendar_connections_updated_at on public.calendar_connections;
drop trigger if exists calendar_tokens_updated_at on public.calendar_tokens;
drop trigger if exists staff_no_truncate on public.staff;
drop trigger if exists appointment_types_no_truncate on public.appointment_types;
drop trigger if exists staff_appointment_types_no_truncate on public.staff_appointment_types;
drop trigger if exists business_hours_no_truncate on public.business_hours;
drop trigger if exists closed_dates_no_truncate on public.closed_dates;
drop trigger if exists appointments_no_truncate on public.appointments;
drop trigger if exists calendar_connections_no_truncate on public.calendar_connections;
drop trigger if exists calendar_tokens_no_truncate on public.calendar_tokens;
drop trigger if exists job_leases_no_truncate on public.job_leases;
drop trigger if exists appointments_status_guard on public.appointments;

-- ---------------------------------------------------------------- policies (0500)
drop policy if exists staff_select on public.staff;
drop policy if exists appointment_types_select on public.appointment_types;
drop policy if exists staff_appointment_types_select on public.staff_appointment_types;
drop policy if exists business_hours_select on public.business_hours;
drop policy if exists closed_dates_select on public.closed_dates;
drop policy if exists appointments_select on public.appointments;
drop policy if exists calendar_connections_select on public.calendar_connections;

-- ---------------------------------------------------------------- functions (0500). Their grants go with them.
drop function if exists private.appointment_edge_allowed(text, text);
drop function if exists private.appointment_write_on();
drop function if exists private.appointment_write_off();
drop function if exists private.appointments_status_guard();
drop function if exists private.refresh_call_booking(uuid, uuid);
drop function if exists private.appointment_transition(uuid, uuid, text, jsonb);
drop function if exists private.appointment_event_id(uuid, integer);
drop function if exists private.appointment_json(public.appointments, boolean);
drop function if exists private.staff_calendar(uuid, uuid);
drop function if exists private.connection_dead(uuid, uuid);
drop function if exists private.claim_holds(public.appointments, uuid);
drop function if exists private.lock_staff(uuid, uuid);
drop function if exists private.lock_appointment(uuid, uuid);
drop function if exists private.appointment_slot_error(uuid, uuid, public.appointment_types, timestamptz, timestamptz, boolean);
drop function if exists private.expire_stale_holds(uuid, uuid, integer);
drop function if exists private.appointment_booked_effects(public.appointments, uuid);
drop function if exists private.appointment_hold_core(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, text, text, integer, text, uuid, text, text, boolean);
drop function if exists public.appointment_hold(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, text, text, integer, text);
drop function if exists public.appointment_hold_service(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, text, text, integer, text);
drop function if exists public.appointment_confirm(uuid, uuid);
drop function if exists public.appointment_claim_settle_service(uuid, uuid, uuid, integer);
drop function if exists public.appointment_release_settle_service(uuid, uuid, uuid);
drop function if exists public.appointment_begin_external_service(uuid, uuid, uuid);
drop function if exists public.appointment_confirm_service(uuid, uuid, uuid, uuid, text, text);
drop function if exists public.appointment_resolve_found_service(uuid, uuid, uuid, uuid, text, boolean);
drop function if exists public.appointment_fail_service(uuid, uuid, uuid, text);
drop function if exists public.appointment_reconcile_service(uuid, uuid, uuid, text, text, integer, uuid, text, text);
drop function if exists public.appointment_recheck_service(uuid, uuid, uuid, text, integer);
drop function if exists public.appointment_resolve(uuid, uuid, text);
drop function if exists public.appointment_move(uuid, uuid, timestamptz, uuid, timestamptz, uuid);
drop function if exists public.appointment_apply_change_service(uuid, uuid, uuid, uuid, text, text, boolean);
drop function if exists public.appointment_revert_change_service(uuid, uuid, uuid);
drop function if exists public.appointment_cancel(uuid, uuid, text, uuid);
drop function if exists public.appointment_finish(uuid, uuid, text);
drop function if exists public.appointments_expire_holds_service();
drop function if exists public.staff_save(uuid, uuid, text, text, text, uuid);
drop function if exists public.staff_set_active(uuid, uuid, boolean);
drop function if exists public.appointment_type_save(uuid, uuid, text, integer, integer, integer, integer, integer);
drop function if exists public.appointment_type_set_active(uuid, uuid, boolean);
drop function if exists public.staff_types_set(uuid, uuid, uuid[]);
drop function if exists public.business_hours_set(uuid, jsonb);
drop function if exists public.closed_date_add(uuid, date, text);
drop function if exists public.closed_date_remove(uuid, date);
drop function if exists public.calendar_connection_save_service(uuid, uuid, uuid, text, text, text, text, text, timestamptz);
drop function if exists public.appointment_reattach_service(uuid, uuid, uuid, uuid);
drop function if exists public.calendar_token_rotate_service(uuid, uuid, text, text, text, timestamptz);
drop function if exists public.calendar_refresh_claim_service(uuid, uuid, uuid, integer);
drop function if exists public.calendar_refresh_release_service(uuid, uuid, uuid);
drop function if exists public.calendar_refresh_failed_service(uuid, uuid, uuid);
drop function if exists public.calendar_connection_note_available_service(uuid, uuid, boolean);
drop function if exists public.job_lease_acquire_service(text, integer);
drop function if exists public.job_lease_release_service(text, uuid);
drop function if exists public.calendar_connection_set_status_service(uuid, uuid, text, text);

-- ---------------------------------------------------------------- tables (0500), dependents first. Indexes, constraints and grants go with them.
drop table if exists public.job_leases;
drop table if exists public.calendar_tokens;
drop table if exists public.appointments;
drop table if exists public.calendar_connections;
drop table if exists public.closed_dates;
drop table if exists public.business_hours;
drop table if exists public.staff_appointment_types;
drop table if exists public.appointment_types;
drop table if exists public.staff;

-- ================================================================ scheduling, version 2 (the former 0500 body)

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
--    More edges the brief needs and docs/05 does not list: completed|no_show->confirmed (24 h reversal of
--    "Mark done"), reconciliation_required->cancelled (the owner's decision) and pending_external->cancelled
--    (cancelling always succeeds in our records).
--  * Lock order everywhere (L-017): customer first (private.lock_lead: contact, then job; or the contact alone), then the
--    visit row, then the ledger row (for update), then the person (private.lock_staff). Settings writes lock the single
--    row they change.
--  * A visit is `confirmed` only on proof: either its person has no calendar connection (our calendar is the record)
--    or the provider answered that the event exists with these times. Not knowing is never proof. Every code path
--    that talks to the provider about a visit first claims it (settle_token / settle_until, one writer), and every
--    `_service` function that records a step passes that token.
--  * The outside calendar is tracked in an append-only LEDGER (public.calendar_events): one row per event id ever used
--    for a visit. A row holds facts only (what was sent, what was seen). What we WANT (present with the visit's times,
--    or absent) is derived from the visit (private.calendar_event_wanted), never stored. One decision table
--    (calendar_event_begin_service) says what to do next; one function (private.appointment_follow_ledger) is the only
--    place the engine changes a visit's status. Nothing about an event is overwritten or deleted. There is no automatic
--    revert: a move is final in our records the moment the database accepts it, and the calendar follows.
--  * Overnight opening hours are not supported (a day closes at 23:59 at the latest; ADR notes for P4).
--  * Weekdays are 0 = Sunday .. 6 = Saturday (Postgres extract(dow)). All local-time rules use the tenant time zone.
--  * Event id for the outside calendar = the appointment uuid without hyphens plus two hex digits of the ledger row's
--    seq (a generated column). An id is used once: a new event for the same visit takes the next seq.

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
  check (closes > opens and closes <= time '23:59')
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
  -- The visit's current event in the ledger (public.calendar_events): its own row only (composite key, added below).
  -- Null: no outside event (the person has no calendar). The visit never stores event ids itself.
  current_event uuid,
  -- One writer at a time per visit while anything talks to the provider.
  settle_token uuid,
  settle_until timestamptz,
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) between 8 and 128),
  site_address text check (site_address is null or char_length(site_address) <= 300),
  notes text check (notes is null or char_length(notes) <= 1000),
  created_by_kind text not null check (created_by_kind in ('user', 'receptionist')),
  created_by_user_id uuid references auth.users (id) on delete set null,
  cancel_reason text check (cancel_reason is null or char_length(cancel_reason) <= 200),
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
  check ((settle_token is null) = (settle_until is null)),
  check (status <> 'pending_external' or current_event is not null),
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
  status text not null default 'connected' check (status in ('connected', 'revoked', 'replaced', 'error')),
  last_checked_at timestamptz,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z_]{1,40}$'),
  -- Set while the connection's handle cannot be built (missing key or configuration, unreadable token, refresh
  -- failing); cleared by the first successful provider call. The count is the failed attempts since then. A visit
  -- treats a connection as gone only after 30 minutes of continuous trouble AND at least three failed attempts, so one
  -- passing error never marks a working connection dead.
  unavailable_since timestamptz,
  unavailable_count integer not null default 0 check (unavailable_count >= 0),
  -- One token refresh at a time per connection, and the count of failed refreshes (spaced at least 10 minutes).
  refresh_claim uuid,
  refresh_until timestamptz,
  refresh_failures integer not null default 0 check (refresh_failures >= 0),
  last_refresh_failed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, staff_id) references public.staff (tenant_id, id)
);
-- One live connection per person: not withdrawn (`revoked`) and not superseded by a reconnect (`replaced`).
create unique index calendar_connections_live_uidx on public.calendar_connections (tenant_id, staff_id)
  where status not in ('revoked', 'replaced');
create trigger calendar_connections_updated_at before update on public.calendar_connections
  for each row execute function private.set_updated_at();

-- The ledger of events on the outside calendar. One row per event id ever used for a visit. A row holds FACTS only:
-- what was sent and what was seen. Whether the event SHOULD be there is derived from the visit (private.calendar_event_wanted),
-- never stored, so it cannot drift. Nothing here is ever overwritten (identity columns) or deleted.
create table public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  appointment_id uuid not null,
  -- The event id counter of this visit: 0, 1, 2 ... An id is used once (a deleted id cannot be relied on again).
  seq smallint not null check (seq between 0 and 255),
  connection_id uuid not null,
  calendar_id text not null check (char_length(calendar_id) between 1 and 1024),
  -- The id of the outside event: the visit uuid without hyphens plus two hex digits of seq.
  event_id text generated always as (replace(appointment_id::text, '-', '') || lpad(to_hex(seq::integer), 2, '0')) stored,
  -- unknown: may or may not be on the calendar. exists: seen there. gone: not there (reason says why). released: a person dealt with it.
  state text not null default 'unknown' check (state in ('unknown', 'exists', 'gone', 'released')),
  gone_reason text check (gone_reason in ('absent', 'refused', 'never_sent')),
  seen_starts_at timestamptz,
  seen_ends_at timestamptz,
  sent_at timestamptz,
  -- A call ran out of time: until this moment no answer may conclude "not there".
  check_after timestamptz,
  unsettled_since timestamptz,
  needs_person boolean not null default false,
  refused_reason text check (refused_reason ~ '^[A-Za-z]{1,40}$'),
  -- The one step the engine is on (set by begin, checked and cleared by record).
  step_op text check (step_op in ('create', 'get', 'patch', 'delete')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (appointment_id, seq),
  unique (tenant_id, appointment_id, id),
  unique (tenant_id, id),
  foreign key (tenant_id, appointment_id) references public.appointments (tenant_id, id),
  foreign key (tenant_id, connection_id) references public.calendar_connections (tenant_id, id),
  check ((state = 'gone') = (gone_reason is not null)),
  check ((seen_starts_at is null) = (seen_ends_at is null))
);
create index calendar_events_live_idx on public.calendar_events (tenant_id, state) where state in ('unknown', 'exists');
create trigger calendar_events_updated_at before update on public.calendar_events
  for each row execute function private.set_updated_at();

-- The visit points at its current event, and only at one of its own (the composite key).
alter table public.appointments add constraint appointments_current_event_fk
  foreign key (tenant_id, id, current_event) references public.calendar_events (tenant_id, appointment_id, id);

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

-- One run of a background job at a time. Service role only: no grant, no policy.
create table public.job_leases (
  name text primary key check (char_length(name) between 1 and 60),
  token uuid not null,
  until timestamptz not null
);

-- ---------------------------------------------------------------- calls: a visit that is not confirmed is not "booked"
alter table public.calls drop constraint calls_disposition_check;
alter table public.calls add constraint calls_disposition_check check (disposition in (
  'unknown', 'lead_captured', 'booked', 'booking_pending', 'callback_requested', 'transferred', 'info_only', 'spam', 'abandoned'));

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
alter table public.calendar_events enable row level security;
alter table public.calendar_tokens enable row level security;
alter table public.job_leases enable row level security;

revoke all on public.staff, public.appointment_types, public.staff_appointment_types, public.business_hours,
  public.closed_dates, public.appointments, public.calendar_connections, public.calendar_events, public.calendar_tokens, public.job_leases from anon, authenticated;
grant select on public.staff, public.appointment_types, public.staff_appointment_types, public.business_hours,
  public.closed_dates, public.appointments, public.calendar_connections, public.calendar_events to authenticated;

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
create policy calendar_events_select on public.calendar_events for select to authenticated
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
create trigger calendar_events_no_truncate before truncate on public.calendar_events
  for each statement execute function private.forbid_truncate();
create trigger calendar_tokens_no_truncate before truncate on public.calendar_tokens
  for each statement execute function private.forbid_truncate();
create trigger job_leases_no_truncate before truncate on public.job_leases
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
    -- needed by the brief's "Mark done" undo, by the owner's decision on a visit that needs checking, and because
    -- cancelling always succeeds in our records; not in docs/05
    ('completed', 'confirmed'), ('no_show', 'confirmed'),
    ('reconciliation_required', 'cancelled'), ('pending_external', 'cancelled'));
$$;

-- The write flag. Only the private write helpers below switch it on, for the length of one statement, so a
-- direct UPDATE (any role, the service role included) cannot change a status, a time, the person or the current
-- event even along an allowed edge. It is transaction-local and always switched off again.
create or replace function private.appointment_write_on()
returns void
language sql
set search_path = ''
as $$ select pg_catalog.set_config('app.appointment_write', 'on', true); $$;
create or replace function private.appointment_write_off()
returns void
language sql
set search_path = ''
as $$ select pg_catalog.set_config('app.appointment_write', '', true); $$;

-- Backstop for direct SQL: no edge outside the table above, and nothing guarded changes without the write flag.
create or replace function private.appointments_status_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status and not private.appointment_edge_allowed(old.status, new.status) then
    raise exception 'invalid_transition' using errcode = '55000';
  end if;
  if (new.status, new.starts_at, new.ends_at, new.block_start, new.block_end, new.staff_id, new.current_event)
     is distinct from
     (old.status, old.starts_at, old.ends_at, old.block_start, old.block_end, old.staff_id, old.current_event)
     and coalesce(pg_catalog.current_setting('app.appointment_write', true), '') <> 'on' then
    raise exception 'direct_write_refused' using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger appointments_status_guard before update on public.appointments
  for each row execute function private.appointments_status_guard();

-- Backstop for the ledger (the same write flag): nothing is deleted (except along with its tenant), the identity of a
-- row never changes, the connection changes only through adoption, and a settled row (gone, released) never changes
-- its state or reason again. Any insert or update needs the write flag.
create or replace function private.calendar_events_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    -- Only the cascade of deleting a whole tenant (one trigger level deeper) may remove rows.
    if pg_catalog.pg_trigger_depth() > 1 then
      return old;
    end if;
    raise exception 'direct_write_refused' using errcode = '55000';
  end if;
  if coalesce(pg_catalog.current_setting('app.appointment_write', true), '') <> 'on' then
    raise exception 'direct_write_refused' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' then
    if (new.appointment_id, new.seq, new.calendar_id, new.tenant_id)
       is distinct from (old.appointment_id, old.seq, old.calendar_id, old.tenant_id) then
      raise exception 'direct_write_refused' using errcode = '55000';
    end if;
    if new.connection_id is distinct from old.connection_id
       and coalesce(pg_catalog.current_setting('app.calendar_adopt', true), '') <> 'on' then
      raise exception 'direct_write_refused' using errcode = '55000';
    end if;
    if old.state in ('gone', 'released')
       and (new.state is distinct from old.state or new.gone_reason is distinct from old.gone_reason) then
      raise exception 'invalid_transition' using errcode = '55000';
    end if;
  end if;
  return new;
end;
$$;
create trigger calendar_events_guard before insert or update or delete on public.calendar_events
  for each row execute function private.calendar_events_guard();

-- A call says "booked" only while one of its visits is confirmed (or done). Asked to book but not confirmed yet is
-- "booking_pending"; when no visit is left alive the call goes back to "unknown" so the owner must look.
-- Never touches follow_up_status.
create or replace function private.refresh_call_booking(p_tenant_id uuid, p_call_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_old text;
  v_new text;
begin
  select c.disposition into v_old from public.calls c where c.id = p_call_id and c.tenant_id = p_tenant_id for update;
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

-- The one function that changes a status. p_set may carry: cancel_reason, external_conflict.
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
  perform private.appointment_write_on();
  update public.appointments a
  set status = p_to,
      hold_expires_at = null,
      finished_at = case when p_to in ('completed', 'no_show') then now() else null end,
      cancel_reason = case when p_set ? 'cancel_reason' then p_set ->> 'cancel_reason' else a.cancel_reason end,
      external_conflict = case when p_set ? 'external_conflict' then (p_set ->> 'external_conflict')::boolean else a.external_conflict end
  where a.id = p_id and a.tenant_id = p_tenant_id
  returning * into v_row;
  perform private.appointment_write_off();
  if v_row.source_call_id is not null then
    perform private.refresh_call_booking(p_tenant_id, v_row.source_call_id);
  end if;
  return v_row;
end;
$$;

-- ---------------------------------------------------------------- private helpers
-- ---------------------------------------------------------------- derived facts (one definition each, used everywhere)
-- live: state in (unknown, exists): the event may be on a calendar.
-- wanted: the row is the current event of a visit that still wants an event: it should be present with the visit's
--   times. Not wanted means it should be absent. Left behind = live and not wanted.
create or replace function private.calendar_event_wanted(p_event public.calendar_events)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.appointments a
                 where a.tenant_id = p_event.tenant_id and a.id = p_event.appointment_id and a.current_event = p_event.id
                   and a.status in ('pending_external', 'confirmed', 'reconciliation_required', 'completed', 'no_show'));
$$;

-- converged: wanted and seen on the calendar with the visit's times; or not wanted and no longer live.
create or replace function private.calendar_event_converged(p_event public.calendar_events)
returns boolean
language sql
stable
set search_path = ''
as $$
  select case
    when private.calendar_event_wanted(p_event) then
      p_event.state = 'exists' and exists (select 1 from public.appointments a
        where a.tenant_id = p_event.tenant_id and a.id = p_event.appointment_id
          and a.starts_at = p_event.seen_starts_at and a.ends_at = p_event.seen_ends_at)
    else p_event.state not in ('unknown', 'exists')
  end;
$$;

-- What the screen says about a visit's outside calendar: needs_person, syncing, synced, none. Security invoker: a
-- PostgREST computed field, so a member reads it through the ledger's own SELECT policy.
create or replace function public.appointment_calendar_state(p_appointment public.appointments)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when exists (select 1 from public.calendar_events e
                 where e.tenant_id = p_appointment.tenant_id and e.appointment_id = p_appointment.id
                   and e.state in ('unknown', 'exists') and e.needs_person)
      or (p_appointment.status in ('confirmed', 'completed', 'no_show') and exists (
            select 1 from public.calendar_events e
            where e.tenant_id = p_appointment.tenant_id and e.id = p_appointment.current_event
              and e.state = 'gone' and e.gone_reason in ('refused', 'never_sent')))
      then 'needs_person'
    when exists (select 1 from public.calendar_events e
                 where e.tenant_id = p_appointment.tenant_id and e.id = p_appointment.current_event
                   and not private.calendar_event_converged(e))
      or exists (select 1 from public.calendar_events e
                 where e.tenant_id = p_appointment.tenant_id and e.appointment_id = p_appointment.id
                   and e.state in ('unknown', 'exists') and not private.calendar_event_wanted(e))
      then 'syncing'
    when p_appointment.current_event is not null then 'synced'
    else 'none'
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
    'stale', public.appointment_calendar_state(p) = 'needs_person', 'replayed', p_replayed);
$$;

-- The person's live calendar connection (any status but withdrawn or replaced), or a row with a null id. Whether it can be
-- written to right now is the application's question (its status, its tokens); here it only says "this person
-- has a calendar", which is what decides whether our calendar alone is the record.
create or replace function private.staff_calendar(p_tenant_id uuid, p_staff_id uuid)
returns public.calendar_connections
language sql
stable
set search_path = ''
as $$
  select c.* from public.calendar_connections c
  where c.tenant_id = p_tenant_id and c.staff_id = p_staff_id and c.status not in ('revoked', 'replaced')
  limit 1;
$$;

-- True when a connection can no longer be written to and a change must go ahead in our calendar alone: it is
-- withdrawn, replaced, in error, unknown, or has been unavailable for 30 minutes without a break AND at least three
-- attempts failed in that time (a success clears both, so one passing error never marks a working connection dead).
create or replace function private.connection_dead(p_tenant_id uuid, p_connection_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((select c.status in ('revoked', 'replaced', 'error')
                          or (c.unavailable_since is not null and c.unavailable_since < now() - interval '30 minutes'
                              and c.unavailable_count >= 3)
                   from public.calendar_connections c where c.id = p_connection_id and c.tenant_id = p_tenant_id), true);
$$;

-- Does this token hold the visit's live claim?
create or replace function private.claim_holds(p_row public.appointments, p_token uuid)
returns boolean
language sql
stable
set search_path = ''
as $$ select coalesce(p_token is not null and p_row.settle_token = p_token and p_row.settle_until >= now(), false); $$;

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

-- Locks a visit the safe way round (L-017): the customer first (the job: contact, then job; or the contact alone),
-- then the visit row. The person (private.lock_staff) always comes last.
-- Returns a row with a null id when the visit is unknown in this tenant.
create or replace function private.lock_appointment(p_tenant_id uuid, p_id uuid)
returns public.appointments
language plpgsql
set search_path = ''
as $$
declare
  v_lead uuid;
  v_contact uuid;
  v_row public.appointments;
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    select a.lead_id, a.contact_id into v_lead, v_contact
    from public.appointments a where a.id = p_id and a.tenant_id = p_tenant_id;
    if not found then
      return null;
    end if;
    if v_lead is not null then
      perform private.lock_lead(p_tenant_id, v_lead);
    elsif v_contact is not null then
      perform 1 from public.contacts c where c.id = v_contact and c.tenant_id = p_tenant_id for update;
    end if;
    select * into v_row from public.appointments a where a.id = p_id and a.tenant_id = p_tenant_id for update;
    if not found then
      return null;
    end if;
    if v_row.lead_id is not distinct from v_lead and v_row.contact_id is not distinct from v_contact then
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
create or replace function private.expire_stale_holds(p_tenant_id uuid, p_staff_id uuid, p_limit integer default null)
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
  -- Lock order (L-017): the customer first (contact, then job), then the person below. Another visit of the same
  -- customer that is being moved or cancelled holds the customer first too, so the two can never wait on each other.
  if p_lead_id is not null then
    if (private.lock_lead(p_tenant_id, p_lead_id)).id is null then
      return jsonb_build_object('error', 'invalid');
    end if;
  elsif v_contact is not null then
    perform 1 from public.contacts c where c.id = v_contact and c.tenant_id = p_tenant_id for update;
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
    when deadlock_detected or serialization_failure then
      -- Never "slot taken": the time may well be free. The caller asks again.
      return jsonb_build_object('error', 'busy');
    when exclusion_violation then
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

  if v_row.source_call_id is not null then
    perform private.refresh_call_booking(p_tenant_id, v_row.source_call_id);
  end if;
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
  if v_row.status = 'confirmed' then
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

-- ---------------------------------------------------------------- one writer per visit (claim)
-- Everything that talks to the outside calendar about a visit claims it first, for a few seconds. One UPDATE, so the
-- database decides who won. Every `_service` transition below passes the token and is refused without the live claim.
create or replace function public.appointment_claim_settle_service(
  p_tenant_id uuid, p_id uuid, p_token uuid, p_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_token is null or p_seconds is null or p_seconds not between 1 and 300 then
    return false;
  end if;
  update public.appointments
  set settle_token = p_token, settle_until = now() + p_seconds * interval '1 second'
  where id = p_id and tenant_id = p_tenant_id and (settle_until is null or settle_until < now());
  return found;
end;
$$;

create or replace function public.appointment_release_settle_service(p_tenant_id uuid, p_id uuid, p_token uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.appointments set settle_token = null, settle_until = null
  where id = p_id and tenant_id = p_tenant_id and settle_token = p_token;
  return found;
end;
$$;

-- ---------------------------------------------------------------- the ledger: open a row, follow it
-- Opens the next ledger row for a visit (the caller holds the visit lock) and makes it the visit's current event, or,
-- when the person has no calendar, clears current_event (our calendar is the record). seq above 255 raises 22023.
create or replace function private.open_event_row(p_tenant_id uuid, p_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_row public.appointments;
  v_conn public.calendar_connections;
  v_seq integer;
  v_new uuid;
begin
  select * into v_row from public.appointments a where a.id = p_id and a.tenant_id = p_tenant_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  v_conn := private.staff_calendar(p_tenant_id, v_row.staff_id);
  if v_conn.id is null then
    if v_row.current_event is not null then
      perform private.appointment_write_on();
      update public.appointments set current_event = null where id = p_id and tenant_id = p_tenant_id;
      perform private.appointment_write_off();
    end if;
    return;
  end if;
  select coalesce(max(e.seq) + 1, 0) into v_seq
  from public.calendar_events e where e.tenant_id = p_tenant_id and e.appointment_id = p_id;
  if v_seq > 255 then
    raise exception 'event_limit' using errcode = '22023';
  end if;
  perform private.appointment_write_on();
  insert into public.calendar_events (tenant_id, appointment_id, seq, connection_id, calendar_id)
  values (p_tenant_id, p_id, v_seq, v_conn.id, v_conn.provider_calendar_id)
  returning id into v_new;
  update public.appointments set current_event = v_new where id = p_id and tenant_id = p_tenant_id;
  perform private.appointment_write_off();
end;
$$;

-- The ONLY place the engine changes a visit's status. The caller holds the visit lock. Reads the visit's current row
-- and does at most one thing; never changes staff or times.
create or replace function private.appointment_follow_ledger(p_tenant_id uuid, p_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_row public.appointments;
  v_cur public.calendar_events;
  v_from text;
  v_meta jsonb;
begin
  select * into v_row from public.appointments a where a.id = p_id and a.tenant_id = p_tenant_id;
  if not found or v_row.current_event is null then
    return;
  end if;
  select * into v_cur from public.calendar_events e where e.id = v_row.current_event and e.tenant_id = p_tenant_id;
  v_from := v_row.status;
  if v_from in ('pending_external', 'reconciliation_required') then
    if private.calendar_event_converged(v_cur) then
      v_row := private.appointment_transition(p_tenant_id, p_id, 'confirmed', jsonb_build_object('external_conflict', false));
      v_meta := private.appointment_booked_effects(v_row, null);
      perform private.write_audit(p_tenant_id, null, 'service', 'appointment.confirmed', 'appointment', p_id,
        jsonb_build_object('from', v_from, 'external', true) || v_meta);
    elsif v_cur.state = 'gone' and v_cur.gone_reason in ('absent', 'refused') then
      v_row := private.appointment_transition(p_tenant_id, p_id, 'failed');
      perform private.write_audit(p_tenant_id, null, 'service', 'appointment.failed', 'appointment', p_id,
        jsonb_build_object('from', v_from, 'code', v_cur.gone_reason));
    elsif v_from = 'pending_external' and v_cur.state = 'gone' and v_cur.gone_reason = 'never_sent' then
      v_row := private.appointment_transition(p_tenant_id, p_id, 'reconciliation_required');
      perform private.write_audit(p_tenant_id, null, 'service', 'appointment.reconciliation_required', 'appointment', p_id,
        jsonb_build_object('from', v_from, 'reason', 'never_sent'));
    end if;
  elsif v_from = 'confirmed' and v_cur.state = 'gone' and v_cur.gone_reason = 'absent' then
    -- The event vanished from the calendar of a booked visit: write a new one under the next id.
    perform private.open_event_row(p_tenant_id, p_id);
  end if;
end;
$$;

-- ---------------------------------------------------------------- outside calendar: begin
create or replace function public.appointment_begin_external_service(p_tenant_id uuid, p_id uuid, p_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.appointments;
  v_conn public.calendar_connections;
  v_ev public.calendar_events;
begin
  v_row := private.lock_appointment(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if not private.claim_holds(v_row, p_token) then
    return jsonb_build_object('error', 'not_claimed', 'status', v_row.status);
  end if;
  if v_row.status = 'pending_external' then
    select * into v_ev from public.calendar_events e where e.id = v_row.current_event and e.tenant_id = p_tenant_id;
    return private.appointment_json(v_row, true) || jsonb_build_object('external', jsonb_build_object(
      'row_id', v_ev.id, 'connection_id', v_ev.connection_id, 'calendar_id', v_ev.calendar_id, 'event_id', v_ev.event_id));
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

  -- The ledger row says where and under which id the event WILL be written; the visit is not confirmed by it.
  begin
    perform private.open_event_row(p_tenant_id, p_id);
  exception when invalid_parameter_value then
    return jsonb_build_object('error', 'invalid');
  end;
  v_row := private.appointment_transition(p_tenant_id, p_id, 'pending_external');
  select * into v_ev from public.calendar_events e where e.id = v_row.current_event and e.tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, null, 'service', 'appointment.external_begun', 'appointment', p_id,
    jsonb_build_object('staff_id', v_row.staff_id, 'provider', v_conn.provider));
  return private.appointment_json(v_row) || jsonb_build_object('external', jsonb_build_object(
    'row_id', v_ev.id, 'connection_id', v_ev.connection_id, 'calendar_id', v_ev.calendar_id, 'event_id', v_ev.event_id));
end;
$$;

-- ---------------------------------------------------------------- outside calendar: the decision table
-- Decides the next action for one ledger row with DATABASE time and records the step. Needs the visit's live claim.
-- Returns {action, row_id, connection_id, calendar_id, event_id, starts_at, ends_at, time_zone, summary, location}.
-- action: none | wait | get | create | patch | delete. First match wins:
--   gone/released -> none | check_after in the future -> wait | connection dead and never sent -> conclude gone/never_sent
--   | connection dead and sent -> needs_person | wanted and converged -> none | wanted, exists, seen times differ -> patch
--   | wanted, exists with no seen times or unknown but sent -> get | wanted, unknown, never sent -> create
--   | not wanted and never sent -> conclude gone/never_sent | not wanted -> delete.
create or replace function public.calendar_event_begin_service(p_tenant_id uuid, p_row_id uuid, p_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_appt_id uuid;
  v_appt public.appointments;
  v_row public.calendar_events;
  v_action text;
  v_wanted boolean;
  v_dead boolean;
  v_conclude boolean := false;
  v_flag boolean := false;
  v_clear boolean := false;
  v_summary text;
  v_tz text;
  v_starts timestamptz;
  v_ends timestamptz;
  v_loc text;
begin
  select e.appointment_id into v_appt_id from public.calendar_events e where e.id = p_row_id and e.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_appt := private.lock_appointment(p_tenant_id, v_appt_id);
  if v_appt.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if not private.claim_holds(v_appt, p_token) then
    return jsonb_build_object('error', 'not_claimed', 'status', v_appt.status);
  end if;
  select * into v_row from public.calendar_events e where e.id = p_row_id and e.tenant_id = p_tenant_id for update;

  v_wanted := private.calendar_event_wanted(v_row);
  v_dead := private.connection_dead(p_tenant_id, v_row.connection_id);
  if v_row.state in ('gone', 'released') then
    v_action := 'none';
  elsif v_row.check_after is not null and v_row.check_after > now() then
    v_action := 'wait';
  elsif v_dead and v_row.sent_at is null then
    v_action := 'none';
    v_conclude := true;
  elsif v_dead then
    v_action := 'none';
    v_flag := true;
  elsif v_wanted and private.calendar_event_converged(v_row) then
    v_action := 'none';
    v_clear := true;
  elsif v_wanted and v_row.state = 'exists' and v_row.seen_starts_at is not null then
    v_action := 'patch';
  elsif v_wanted and ((v_row.state = 'exists' and v_row.seen_starts_at is null)
                      or (v_row.state = 'unknown' and v_row.sent_at is not null)) then
    v_action := 'get';
  elsif v_wanted then
    v_action := 'create';
  elsif v_row.sent_at is null then
    v_action := 'none';
    v_conclude := true;
  else
    v_action := 'delete';
  end if;

  perform private.appointment_write_on();
  if v_conclude then
    update public.calendar_events set state = 'gone', gone_reason = 'never_sent', step_op = null
    where id = p_row_id and tenant_id = p_tenant_id;
  elsif v_flag then
    update public.calendar_events set needs_person = true, step_op = null
    where id = p_row_id and tenant_id = p_tenant_id;
  elsif v_clear then
    update public.calendar_events set unsettled_since = null, needs_person = false, step_op = null
    where id = p_row_id and tenant_id = p_tenant_id
      and (unsettled_since is not null or needs_person or step_op is not null);
  elsif v_action in ('create', 'get', 'patch', 'delete') then
    update public.calendar_events
    set step_op = v_action, sent_at = case when v_action = 'create' then now() else sent_at end
    where id = p_row_id and tenant_id = p_tenant_id;
  else
    update public.calendar_events set step_op = null
    where id = p_row_id and tenant_id = p_tenant_id and step_op is not null;
  end if;
  perform private.appointment_write_off();
  if v_conclude then
    perform private.appointment_follow_ledger(p_tenant_id, v_appt_id);
  end if;

  select a.starts_at, a.ends_at, a.site_address, coalesce(ty.name, 'Visit') || coalesce(': ' || c.name, ''), coalesce(t.timezone, 'UTC')
  into v_starts, v_ends, v_loc, v_summary, v_tz
  from public.appointments a
  join public.tenants t on t.id = a.tenant_id
  left join public.appointment_types ty on ty.tenant_id = a.tenant_id and ty.id = a.appointment_type_id
  left join public.contacts c on c.tenant_id = a.tenant_id and c.id = a.contact_id
  where a.id = v_appt_id and a.tenant_id = p_tenant_id;
  return jsonb_build_object('action', v_action, 'row_id', v_row.id, 'connection_id', v_row.connection_id,
    'calendar_id', v_row.calendar_id, 'event_id', v_row.event_id, 'starts_at', v_starts, 'ends_at', v_ends,
    'time_zone', v_tz, 'summary', v_summary, 'location', v_loc);
end;
$$;

-- What the engine learned from one step. p_op must be the step begin set (and is cleared). Answers:
--   present (with the seen times) | absent | refused | timed_out | in_doubt | no_access.
-- Then, for every answer: converged clears unsettled_since and needs_person, otherwise unsettled_since starts. Then follow.
create or replace function public.calendar_event_record_service(
  p_tenant_id uuid, p_row_id uuid, p_token uuid, p_op text, p_answer text,
  p_seen_starts_at timestamptz default null, p_seen_ends_at timestamptz default null, p_refused_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_appt_id uuid;
  v_appt public.appointments;
  v_row public.calendar_events;
  v_ans text := p_answer;
begin
  if p_op is null or p_op not in ('create', 'get', 'patch', 'delete')
     or p_answer is null or p_answer not in ('present', 'absent', 'refused', 'timed_out', 'in_doubt', 'no_access')
     or (p_answer = 'present' and (p_seen_starts_at is null or p_seen_ends_at is null or p_seen_ends_at <= p_seen_starts_at))
     or (p_answer = 'refused' and p_op = 'get')
     or (p_refused_reason is not null and p_refused_reason !~ '^[A-Za-z]{1,40}$') then
    return jsonb_build_object('error', 'invalid');
  end if;
  select e.appointment_id into v_appt_id from public.calendar_events e where e.id = p_row_id and e.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_appt := private.lock_appointment(p_tenant_id, v_appt_id);
  if v_appt.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if not private.claim_holds(v_appt, p_token) then
    return jsonb_build_object('error', 'not_claimed', 'status', v_appt.status);
  end if;
  select * into v_row from public.calendar_events e where e.id = p_row_id and e.tenant_id = p_tenant_id for update;
  if v_row.step_op is distinct from p_op then
    return jsonb_build_object('error', 'invalid_state', 'status', v_appt.status);
  end if;
  if v_row.state in ('gone', 'released') then
    -- Nothing to learn about an event that is already settled; only the step is cleared.
    perform private.appointment_write_on();
    update public.calendar_events set step_op = null where id = p_row_id and tenant_id = p_tenant_id;
    perform private.appointment_write_off();
    return private.appointment_json(v_appt) || jsonb_build_object('row', jsonb_build_object('id', p_row_id, 'answer', v_ans, 'state', v_row.state));
  end if;
  -- A call that ran out of time may still land: until its wait is over "not there" is not an answer.
  if v_ans = 'absent' and v_row.check_after is not null and v_row.check_after > now() then
    v_ans := 'in_doubt';
  end if;

  perform private.appointment_write_on();
  if v_ans = 'present' then
    update public.calendar_events
    set state = 'exists', seen_starts_at = p_seen_starts_at, seen_ends_at = p_seen_ends_at, check_after = null, step_op = null
    where id = p_row_id and tenant_id = p_tenant_id;
  elsif v_ans = 'absent' then
    update public.calendar_events set state = 'gone', gone_reason = 'absent', step_op = null
    where id = p_row_id and tenant_id = p_tenant_id;
  elsif v_ans = 'refused' then
    if p_op = 'create' then
      update public.calendar_events set state = 'gone', gone_reason = 'refused', refused_reason = p_refused_reason, step_op = null
      where id = p_row_id and tenant_id = p_tenant_id;
    else
      update public.calendar_events set needs_person = true, refused_reason = p_refused_reason, step_op = null
      where id = p_row_id and tenant_id = p_tenant_id;
    end if;
  elsif v_ans = 'timed_out' then
    update public.calendar_events
    set check_after = now() + interval '120 seconds',
        state = case when p_op in ('create', 'delete') then 'unknown' else state end,
        seen_starts_at = case when p_op = 'patch' then null else seen_starts_at end,
        seen_ends_at = case when p_op = 'patch' then null else seen_ends_at end,
        step_op = null
    where id = p_row_id and tenant_id = p_tenant_id;
  elsif v_ans = 'in_doubt' then
    update public.calendar_events
    set state = case when p_op = 'delete' then 'unknown' else state end,
        seen_starts_at = case when p_op = 'patch' then null else seen_starts_at end,
        seen_ends_at = case when p_op = 'patch' then null else seen_ends_at end,
        step_op = null
    where id = p_row_id and tenant_id = p_tenant_id;
  else
    update public.calendar_events set step_op = null where id = p_row_id and tenant_id = p_tenant_id;
  end if;
  select * into v_row from public.calendar_events e where e.id = p_row_id and e.tenant_id = p_tenant_id;
  if private.calendar_event_converged(v_row) then
    update public.calendar_events set unsettled_since = null, needs_person = false
    where id = p_row_id and tenant_id = p_tenant_id and (unsettled_since is not null or needs_person);
  else
    update public.calendar_events set unsettled_since = coalesce(unsettled_since, now())
    where id = p_row_id and tenant_id = p_tenant_id and unsettled_since is null;
  end if;
  perform private.appointment_write_off();

  perform private.appointment_follow_ledger(p_tenant_id, v_appt_id);
  select * into v_appt from public.appointments a where a.id = v_appt_id and a.tenant_id = p_tenant_id;
  select * into v_row from public.calendar_events e where e.id = p_row_id and e.tenant_id = p_tenant_id;
  return private.appointment_json(v_appt) || jsonb_build_object('row', jsonb_build_object(
    'id', p_row_id, 'answer', v_ans, 'state', v_row.state, 'gone_reason', v_row.gone_reason, 'needs_person', v_row.needs_person));
end;
$$;

-- The visit as the screen would show it (read only).
create or replace function public.appointment_state_service(p_tenant_id uuid, p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row public.appointments;
begin
  select * into v_row from public.appointments a where a.id = p_id and a.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  return private.appointment_json(v_row);
end;
$$;

-- ---------------------------------------------------------------- the job's database half
-- Ages and dead connections, database only, in batches of 500. Order: the visit, then the ledger row (L-017).
--  (a) a new booking waiting more than 30 minutes, or on a dead connection: reconciliation_required
--  (b) live rows on a dead connection: never sent -> gone/never_sent, otherwise needs_person
--  (c) live rows unsettled for more than 30 minutes: needs_person
-- Returns {reconciled, never_sent, flagged, aged_out}.
create or replace function public.calendar_events_flag_service()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v_appt public.appointments;
  v_row public.calendar_events;
  v_reason text;
  v_reconciled integer := 0;
  v_never integer := 0;
  v_flagged integer := 0;
  v_aged integer := 0;
begin
  for r in
    select a.id, a.tenant_id from public.appointments a
    join public.calendar_events e on e.tenant_id = a.tenant_id and e.id = a.current_event
    where a.status = 'pending_external'
      and (e.created_at < now() - interval '30 minutes' or private.connection_dead(a.tenant_id, e.connection_id))
    order by a.updated_at, a.id
    limit 500
  loop
    v_appt := private.lock_appointment(r.tenant_id, r.id);
    if v_appt.id is null or v_appt.status <> 'pending_external' then
      continue;
    end if;
    select * into v_row from public.calendar_events e where e.id = v_appt.current_event and e.tenant_id = r.tenant_id;
    v_reason := case when private.connection_dead(r.tenant_id, v_row.connection_id) then 'calendar_dead'
                     when v_row.created_at < now() - interval '30 minutes' then 'too_long' end;
    if v_reason is null then
      continue;
    end if;
    perform private.appointment_transition(r.tenant_id, r.id, 'reconciliation_required');
    perform private.write_audit(r.tenant_id, null, 'service', 'appointment.reconciliation_required', 'appointment', r.id,
      jsonb_build_object('from', 'pending_external', 'reason', v_reason));
    v_reconciled := v_reconciled + 1;
  end loop;

  for r in
    select e.id, e.tenant_id, e.appointment_id from public.calendar_events e
    where e.state in ('unknown', 'exists') and (e.sent_at is null or not e.needs_person)
      and private.connection_dead(e.tenant_id, e.connection_id)
    order by e.updated_at, e.id
    limit 500
  loop
    v_appt := private.lock_appointment(r.tenant_id, r.appointment_id);
    if v_appt.id is null then
      continue;
    end if;
    select * into v_row from public.calendar_events e where e.id = r.id and e.tenant_id = r.tenant_id for update;
    if v_row.state not in ('unknown', 'exists') or not private.connection_dead(r.tenant_id, v_row.connection_id) then
      continue;
    end if;
    perform private.appointment_write_on();
    if v_row.sent_at is null then
      update public.calendar_events set state = 'gone', gone_reason = 'never_sent', step_op = null
      where id = r.id and tenant_id = r.tenant_id;
      perform private.appointment_write_off();
      perform private.appointment_follow_ledger(r.tenant_id, r.appointment_id);
      v_never := v_never + 1;
    elsif not v_row.needs_person then
      update public.calendar_events set needs_person = true where id = r.id and tenant_id = r.tenant_id;
      perform private.appointment_write_off();
      v_flagged := v_flagged + 1;
    else
      perform private.appointment_write_off();
    end if;
  end loop;

  for r in
    select e.id, e.tenant_id, e.appointment_id from public.calendar_events e
    where e.state in ('unknown', 'exists') and not e.needs_person and e.unsettled_since < now() - interval '30 minutes'
    order by e.unsettled_since, e.id
    limit 500
  loop
    v_appt := private.lock_appointment(r.tenant_id, r.appointment_id);
    if v_appt.id is null then
      continue;
    end if;
    select * into v_row from public.calendar_events e where e.id = r.id and e.tenant_id = r.tenant_id for update;
    if v_row.state not in ('unknown', 'exists') or v_row.needs_person
       or v_row.unsettled_since is null or v_row.unsettled_since >= now() - interval '30 minutes' then
      continue;
    end if;
    perform private.appointment_write_on();
    update public.calendar_events set needs_person = true where id = r.id and tenant_id = r.tenant_id;
    perform private.appointment_write_off();
    v_aged := v_aged + 1;
  end loop;
  return jsonb_build_object('reconciled', v_reconciled, 'never_sent', v_never, 'flagged', v_flagged, 'aged_out', v_aged);
end;
$$;

-- Rows the job should work on, oldest activity first. kind:
--   booking: the current row of a visit that is pending_external or reconciliation_required
--   upkeep: every other live row that still has work (not converged, or flagged)
--   adopt: live rows whose connection was replaced or withdrawn, with the connected connection of the same person
--          and calendar id (new_connection_id)
create or replace function public.calendar_events_due_service(p_kind text, p_limit integer)
returns table (row_id uuid, tenant_id uuid, appointment_id uuid, new_connection_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if p_kind is null or p_kind not in ('booking', 'upkeep', 'adopt') or p_limit is null or p_limit not between 1 and 200 then
    return;
  end if;
  if p_kind = 'adopt' then
    return query
    select e.id, e.tenant_id, e.appointment_id, n.id
    from public.calendar_events e
    join public.calendar_connections o on o.tenant_id = e.tenant_id and o.id = e.connection_id
    join lateral (select c.id from public.calendar_connections c
                  where c.tenant_id = o.tenant_id and c.staff_id = o.staff_id and c.status = 'connected'
                    and c.provider_calendar_id = e.calendar_id
                  limit 1) n on true
    where e.state in ('unknown', 'exists') and o.status in ('replaced', 'revoked')
      and (e.check_after is null or e.check_after <= now())
    order by e.updated_at, e.created_at, e.id
    limit p_limit;
    return;
  end if;
  return query
  select e.id, e.tenant_id, e.appointment_id, null::uuid
  from public.calendar_events e
  join public.appointments a on a.tenant_id = e.tenant_id and a.id = e.appointment_id
  where e.state in ('unknown', 'exists')
    and (e.check_after is null or e.check_after <= now())
    and (not private.calendar_event_converged(e) or e.needs_person)
    and not private.connection_dead(e.tenant_id, e.connection_id)
    and (p_kind = 'booking') = coalesce(a.current_event = e.id and a.status in ('pending_external', 'reconciliation_required'), false)
  order by e.updated_at, e.created_at, e.id
  limit p_limit;
end;
$$;

-- A row whose connection was replaced or withdrawn moves to the person's new connection, but only when the new one is
-- the same person's, on the row's own calendar id, and connected. The engine has found the event there first (its
-- own `get`). Touches nothing else: the ordinary steps then converge the row (and clear a flag).
create or replace function public.calendar_event_adopt_service(p_tenant_id uuid, p_row_id uuid, p_token uuid, p_connection_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_appt_id uuid;
  v_appt public.appointments;
  v_row public.calendar_events;
  v_old public.calendar_connections;
  v_new public.calendar_connections;
begin
  if p_connection_id is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  select e.appointment_id into v_appt_id from public.calendar_events e where e.id = p_row_id and e.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_appt := private.lock_appointment(p_tenant_id, v_appt_id);
  if v_appt.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if not private.claim_holds(v_appt, p_token) then
    return jsonb_build_object('error', 'not_claimed', 'status', v_appt.status);
  end if;
  select * into v_row from public.calendar_events e where e.id = p_row_id and e.tenant_id = p_tenant_id for update;
  if v_row.state not in ('unknown', 'exists') then
    return jsonb_build_object('error', 'invalid_state', 'status', v_appt.status);
  end if;
  select * into v_old from public.calendar_connections c where c.id = v_row.connection_id and c.tenant_id = p_tenant_id;
  select * into v_new from public.calendar_connections c
  where c.id = p_connection_id and c.tenant_id = p_tenant_id and c.status = 'connected';
  if v_new.id is null or v_old.id is null or v_old.status not in ('replaced', 'revoked')
     or v_new.staff_id is distinct from v_old.staff_id or v_new.provider_calendar_id is distinct from v_row.calendar_id then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform private.appointment_write_on();
  perform pg_catalog.set_config('app.calendar_adopt', 'on', true);
  update public.calendar_events set connection_id = p_connection_id where id = p_row_id and tenant_id = p_tenant_id;
  perform pg_catalog.set_config('app.calendar_adopt', '', true);
  perform private.appointment_write_off();
  perform private.write_audit(p_tenant_id, null, 'service', 'calendar_event.adopted', 'calendar_event', p_row_id,
    jsonb_build_object('appointment_id', v_appt_id, 'from_connection_id', v_old.id, 'to_connection_id', p_connection_id));
  return jsonb_build_object('row_id', p_row_id, 'connection_id', p_connection_id);
end;
$$;

-- A person says "I dealt with it in Google Calendar": a live row that needs a person is released. If it is the visit's
-- current row the visit has no current event any more. Owner or manager. Audited as a manual decision.
create or replace function public.calendar_event_release(p_tenant_id uuid, p_row_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_appt_id uuid;
  v_appt public.appointments;
  v_row public.calendar_events;
  v_current boolean;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select e.appointment_id into v_appt_id from public.calendar_events e where e.id = p_row_id and e.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_appt := private.lock_appointment(p_tenant_id, v_appt_id);
  if v_appt.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_row from public.calendar_events e where e.id = p_row_id and e.tenant_id = p_tenant_id for update;
  if v_row.state not in ('unknown', 'exists') or not v_row.needs_person then
    return jsonb_build_object('error', 'invalid_state', 'status', v_appt.status);
  end if;
  v_current := v_appt.current_event is not distinct from p_row_id;
  if v_current and v_appt.status = 'pending_external' then
    return jsonb_build_object('error', 'invalid_state', 'status', v_appt.status);
  end if;
  perform private.appointment_write_on();
  update public.calendar_events set state = 'released', step_op = null where id = p_row_id and tenant_id = p_tenant_id;
  if v_current then
    update public.appointments set current_event = null where id = v_appt_id and tenant_id = p_tenant_id;
  end if;
  perform private.appointment_write_off();
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'calendar_event.released', 'calendar_event', p_row_id,
    jsonb_build_object('appointment_id', v_appt_id, 'was_current', v_current, 'manual', true));
  select * into v_appt from public.appointments a where a.id = v_appt_id and a.tenant_id = p_tenant_id;
  return private.appointment_json(v_appt);
end;
$$;

-- The owner or a manager decides a visit that needs checking: keep it (it becomes confirmed; the engine goes on
-- bringing its event in line), or cancel it. Audited as a manual decision.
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
  v_state text;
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
  v_row := private.lock_appointment(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status <> 'reconciliation_required' then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  if p_choice = 'cancel' then
    return private.appointment_cancel_core(p_tenant_id, p_id, null, v_uid, 'cancel');
  end if;
  v_row := private.appointment_transition(p_tenant_id, p_id, 'confirmed', jsonb_build_object('external_conflict', false));
  select e.state into v_state from public.calendar_events e where e.id = v_row.current_event and e.tenant_id = p_tenant_id;
  if v_state = 'gone' then
    perform private.appointment_write_on();
    update public.appointments set current_event = null where id = p_id and tenant_id = p_tenant_id
    returning * into v_row;
    perform private.appointment_write_off();
  end if;
  v_meta := private.appointment_booked_effects(v_row, v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.resolved', 'appointment', p_id,
    jsonb_build_object('choice', p_choice, 'manual', true) || v_meta);
  return private.appointment_json(v_row);
end;
$$;

-- ---------------------------------------------------------------- move
-- A move is final in our records the moment the database accepts it; the calendar follows. The visit's staff and
-- times are the truth: the ledger derives what the calendar should show. A new ledger row opens only when the person
-- changed, the visit has no usable current event, or its connection is not the new person's connection.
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
  v_cur public.calendar_events;
  v_cal public.calendar_connections;
  v_staff uuid;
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
  v_row := private.lock_appointment(p_tenant_id, p_id);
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

  begin
    perform private.appointment_write_on();
    update public.appointments
    set staff_id = v_staff, starts_at = p_starts_at, ends_at = v_ends,
        block_start = p_starts_at - v_before, block_end = v_ends + v_after
    where id = p_id and tenant_id = p_tenant_id
    returning * into v_new;
    perform private.appointment_write_off();
    if v_new.status = 'confirmed' then
      select * into v_cur from public.calendar_events e where e.id = v_new.current_event and e.tenant_id = p_tenant_id;
      v_cal := private.staff_calendar(p_tenant_id, v_staff);
      if v_row.staff_id <> v_staff or v_new.current_event is null or v_cur.state in ('gone', 'released')
         or v_cur.connection_id is distinct from v_cal.id then
        perform private.open_event_row(p_tenant_id, p_id);
      end if;
    end if;
  exception
    when deadlock_detected or serialization_failure then
      return jsonb_build_object('error', 'busy');
    when exclusion_violation then
      return jsonb_build_object('error', 'slot_taken');
    when invalid_parameter_value then
      return jsonb_build_object('error', 'invalid');
  end;
  select * into v_new from public.appointments a where a.id = p_id and a.tenant_id = p_tenant_id;

  if v_new.contact_id is not null and v_new.status = 'confirmed' then
    perform private.add_event(p_tenant_id, v_new.contact_id, v_new.lead_id, 'visit_moved', null,
      jsonb_build_object('appointment_id', p_id), v_uid);
  end if;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'appointment.moved', 'appointment', p_id,
    jsonb_build_object('from_staff_id', v_row.staff_id, 'to_staff_id', v_staff));
  return private.appointment_json(v_new) || jsonb_build_object('previous', jsonb_build_object(
    'starts_at', v_row.starts_at, 'staff_id', v_row.staff_id));
end;
$$;

-- ---------------------------------------------------------------- cancel
-- Cancelling always succeeds in our records: held, pending_external, confirmed and reconciliation_required become
-- cancelled. No claim, no connection check. The visit's event is then no longer wanted, so the ledger removes it.
-- p_choice is set when a person cancels through "Resolve" (audited as that decision).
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
  v_row := private.lock_appointment(p_tenant_id, p_id);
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

create or replace function public.appointment_cancel(p_tenant_id uuid, p_id uuid, p_reason text)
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
  if char_length(nullif(btrim(p_reason), '')) > 200 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not private.is_member(p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  return private.appointment_cancel_core(p_tenant_id, p_id, p_reason, v_uid);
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
    -- Back to confirmed: the slot must still be free (another visit may have taken it since). A hold that ran out
    -- does not count: sweep it first, the same way a new hold does.
    perform private.lock_staff(p_tenant_id, v_row.staff_id);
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

-- ---------------------------------------------------------------- sweep
-- Works in batches of 500 and says how many stale holds are left, so a backlog never makes one run too long.
create or replace function public.appointments_expire_holds_service()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expired integer;
  v_remaining integer;
begin
  v_expired := private.expire_stale_holds(null, null, 500);
  select count(*)::integer into v_remaining from public.appointments a
  where a.status = 'held' and a.hold_expires_at <= now();
  return jsonb_build_object('expired', v_expired, 'remaining', v_remaining);
end;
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
       where a.tenant_id = p_tenant_id and a.staff_id = p_staff_id and a.starts_at > now()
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
       or v_closes > time '23:59' or v_day = any (v_seen) then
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
-- p_connection_id is chosen by the application BEFORE it encrypts: the token's additional authenticated data is
-- `tenant:connection_id`, so a blob copied to another connection cannot be decrypted. Every connect passes a NEW id.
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
  -- Every connect is a NEW connection with a new id (the id is part of what the tokens are encrypted for). An id that
  -- already exists is refused: a row never changes hands. A live connection of this person is replaced, and every
  -- event still on it is adopted by the new one only after the engine finds that event there (calendar_event_adopt_service),
  -- so nothing is silently re-pointed.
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
  insert into public.calendar_connections (id, tenant_id, staff_id, provider, provider_calendar_id, account_email, status, last_checked_at)
  values (p_connection_id, p_tenant_id, p_staff_id, 'google', p_provider_calendar_id, v_email, 'connected', now())
  returning * into v_conn;
  insert into public.calendar_tokens (connection_id, tenant_id, ciphertext, iv, auth_tag, expires_at)
  values (v_conn.id, p_tenant_id, p_ciphertext, p_iv, p_auth_tag, p_expires_at);
  perform private.write_audit(p_tenant_id, null, 'service', 'calendar.connected', 'calendar_connection', v_conn.id,
    jsonb_build_object('staff_id', p_staff_id, 'provider', 'google', 'reconnect', v_old.id is not null));
  return jsonb_build_object('id', v_conn.id, 'status', 'connected');
end;
$$;

-- Stores a refreshed token. Returns false when the connection is unknown or withdrawn. A refresh that worked ends
-- the run of failed refreshes and gives the claim back.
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
  where c.id = p_connection_id and c.tenant_id = p_tenant_id and c.status not in ('revoked', 'replaced') for no key update;
  if not found then
    return false;
  end if;
  update public.calendar_tokens
  set ciphertext = p_ciphertext, iv = p_iv, auth_tag = p_auth_tag, expires_at = p_expires_at
  where connection_id = p_connection_id and tenant_id = p_tenant_id;
  if not found then
    return false;
  end if;
  update public.calendar_connections
  set refresh_failures = 0, last_refresh_failed_at = null, refresh_claim = null, refresh_until = null,
      unavailable_since = null, unavailable_count = 0
  where id = p_connection_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, null, 'service', 'calendar.token_rotated', 'calendar_connection', p_connection_id,
    '{}'::jsonb);
  return true;
end;
$$;

-- One refresh at a time per connection (a claim on the connection row, like the visit claim).
create or replace function public.calendar_refresh_claim_service(
  p_tenant_id uuid, p_connection_id uuid, p_token uuid, p_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_token is null or p_seconds is null or p_seconds not between 1 and 120 then
    return false;
  end if;
  update public.calendar_connections
  set refresh_claim = p_token, refresh_until = now() + p_seconds * interval '1 second'
  where id = p_connection_id and tenant_id = p_tenant_id and status = 'connected'
    and (refresh_until is null or refresh_until < now());
  return found;
end;
$$;

create or replace function public.calendar_refresh_release_service(p_tenant_id uuid, p_connection_id uuid, p_token uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.calendar_connections set refresh_claim = null, refresh_until = null
  where id = p_connection_id and tenant_id = p_tenant_id and refresh_claim = p_token;
  return found;
end;
$$;

-- A refresh the token endpoint refused (HTTP 400 or 401). Counted only when the last counted failure is at least
-- ten minutes old; at the third counted failure the connection becomes `error` ("Access may have been withdrawn").
-- Every refresh failure also marks the connection unavailable (visits wait, then follow the 30 minute rule).
create or replace function public.calendar_refresh_failed_service(p_tenant_id uuid, p_connection_id uuid, p_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn public.calendar_connections;
  v_failures integer;
begin
  select * into v_conn from public.calendar_connections c
  where c.id = p_connection_id and c.tenant_id = p_tenant_id for no key update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_conn.status <> 'connected' then
    return jsonb_build_object('id', p_connection_id, 'status', v_conn.status, 'failures', v_conn.refresh_failures);
  end if;
  v_failures := v_conn.refresh_failures;
  if v_conn.last_refresh_failed_at is null or v_conn.last_refresh_failed_at <= now() - interval '10 minutes' then
    v_failures := v_failures + 1;
  end if;
  update public.calendar_connections
  set refresh_failures = v_failures,
      last_refresh_failed_at = case when v_failures <> v_conn.refresh_failures then now() else v_conn.last_refresh_failed_at end,
      unavailable_since = coalesce(v_conn.unavailable_since, now()),
      unavailable_count = v_conn.unavailable_count + 1,
      last_checked_at = now(),
      refresh_claim = case when refresh_claim = p_token then null else refresh_claim end,
      refresh_until = case when refresh_claim = p_token then null else refresh_until end,
      status = case when v_failures >= 3 then 'error' else status end,
      last_error_code = case when v_failures >= 3 then 'refresh_failed' else last_error_code end
  where id = p_connection_id and tenant_id = p_tenant_id;
  if v_failures >= 3 then
    perform private.write_audit(p_tenant_id, null, 'service', 'calendar.status_set', 'calendar_connection', p_connection_id,
      jsonb_build_object('from', 'connected', 'to', 'error', 'code', 'refresh_failed'));
  end if;
  return jsonb_build_object('id', p_connection_id, 'status', case when v_failures >= 3 then 'error' else 'connected' end,
    'failures', v_failures);
end;
$$;

-- The application could (or could not) use this connection just now. Each "could not" is one failed attempt and the
-- first starts the clock; a "could" (any successful provider call) stops it and clears the count.
create or replace function public.calendar_connection_note_available_service(
  p_tenant_id uuid, p_connection_id uuid, p_available boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_available is null then
    return false;
  end if;
  if p_available then
    update public.calendar_connections
    set unavailable_since = null, unavailable_count = 0
    where id = p_connection_id and tenant_id = p_tenant_id and status not in ('revoked', 'replaced')
      and (unavailable_since is not null or unavailable_count > 0);
  else
    update public.calendar_connections
    set unavailable_since = coalesce(unavailable_since, now()), unavailable_count = unavailable_count + 1
    where id = p_connection_id and tenant_id = p_tenant_id and status not in ('revoked', 'replaced');
  end if;
  return found;
end;
$$;

-- A background job runs one copy at a time (a lease with an expiry, so a crashed run does not block the next).
create or replace function public.job_lease_acquire_service(p_name text, p_seconds integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token uuid := gen_random_uuid();
begin
  if p_name is null or char_length(p_name) not between 1 and 60 or p_seconds is null or p_seconds not between 1 and 3600 then
    return null;
  end if;
  insert into public.job_leases as l (name, token, until)
  values (p_name, v_token, now() + p_seconds * interval '1 second')
  on conflict (name) do update set token = excluded.token, until = excluded.until
  where l.until < now();
  if found then
    return v_token;
  end if;
  return null;
end;
$$;

create or replace function public.job_lease_release_service(p_name text, p_token uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.job_leases where name = p_name and token = p_token;
  return found;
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
  if v_old.status in ('revoked', 'replaced') and p_status <> v_old.status then
    -- A withdrawn or replaced connection is superseded through calendar_connection_save_service, never revived.
    return jsonb_build_object('error', 'invalid_state', 'status', v_old.status);
  end if;
  update public.calendar_connections
  set status = p_status, last_error_code = case when p_status = 'connected' then null else p_error_code end,
      last_checked_at = now(),
      unavailable_since = case when p_status = 'connected' then null else unavailable_since end,
      unavailable_count = case when p_status = 'connected' then 0 else unavailable_count end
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
revoke all on function private.appointment_write_on() from public, anon, authenticated;
revoke all on function private.appointment_write_off() from public, anon, authenticated;
revoke all on function private.appointments_status_guard() from public, anon, authenticated;
revoke all on function private.refresh_call_booking(uuid, uuid) from public, anon, authenticated;
revoke all on function private.appointment_transition(uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function private.calendar_events_guard() from public, anon, authenticated;
revoke all on function private.calendar_event_wanted(public.calendar_events) from public, anon;
revoke all on function private.calendar_event_converged(public.calendar_events) from public, anon;
grant execute on function private.calendar_event_wanted(public.calendar_events) to authenticated, service_role;
grant execute on function private.calendar_event_converged(public.calendar_events) to authenticated, service_role;
revoke all on function private.open_event_row(uuid, uuid) from public, anon, authenticated;
revoke all on function private.appointment_follow_ledger(uuid, uuid) from public, anon, authenticated;
revoke all on function private.appointment_cancel_core(uuid, uuid, text, uuid, text) from public, anon, authenticated;
revoke all on function private.appointment_json(public.appointments, boolean) from public, anon, authenticated;
revoke all on function private.staff_calendar(uuid, uuid) from public, anon, authenticated;
revoke all on function private.connection_dead(uuid, uuid) from public, anon, authenticated;
revoke all on function private.claim_holds(public.appointments, uuid) from public, anon, authenticated;
revoke all on function private.lock_appointment(uuid, uuid) from public, anon, authenticated;
revoke all on function private.appointment_slot_error(uuid, uuid, public.appointment_types, timestamptz, timestamptz, boolean) from public, anon, authenticated;
revoke all on function private.expire_stale_holds(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function private.appointment_booked_effects(public.appointments, uuid) from public, anon, authenticated;
revoke all on function private.appointment_hold_core(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, text, text, integer, text, uuid, text, text, boolean) from public, anon, authenticated;

revoke all on function public.appointment_hold(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, text, text, integer, text) from public, anon;
revoke all on function public.appointment_confirm(uuid, uuid) from public, anon;
revoke all on function public.appointment_move(uuid, uuid, timestamptz, uuid, timestamptz, uuid) from public, anon;
revoke all on function public.appointment_cancel(uuid, uuid, text) from public, anon;
revoke all on function public.calendar_event_release(uuid, uuid) from public, anon;
revoke all on function public.appointment_calendar_state(public.appointments) from public, anon;
revoke all on function public.appointment_resolve(uuid, uuid, text) from public, anon;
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
grant execute on function public.calendar_event_release(uuid, uuid) to authenticated;
grant execute on function public.appointment_calendar_state(public.appointments) to authenticated, service_role;
grant execute on function public.appointment_resolve(uuid, uuid, text) to authenticated;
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
revoke all on function public.appointment_claim_settle_service(uuid, uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.appointment_release_settle_service(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.appointment_begin_external_service(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.calendar_event_begin_service(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.calendar_event_record_service(uuid, uuid, uuid, text, text, timestamptz, timestamptz, text) from public, anon, authenticated;
revoke all on function public.calendar_events_flag_service() from public, anon, authenticated;
revoke all on function public.calendar_events_due_service(text, integer) from public, anon, authenticated;
revoke all on function public.calendar_event_adopt_service(uuid, uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.appointment_state_service(uuid, uuid) from public, anon, authenticated;
revoke all on function public.appointments_expire_holds_service() from public, anon, authenticated;
revoke all on function public.calendar_connection_save_service(uuid, uuid, uuid, text, text, text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.calendar_token_rotate_service(uuid, uuid, text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.calendar_connection_set_status_service(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.calendar_refresh_claim_service(uuid, uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.calendar_refresh_release_service(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.calendar_refresh_failed_service(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.calendar_connection_note_available_service(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.job_lease_acquire_service(text, integer) from public, anon, authenticated;
revoke all on function public.job_lease_release_service(text, uuid) from public, anon, authenticated;
grant execute on function public.appointment_hold_service(uuid, uuid, uuid, timestamptz, uuid, uuid, uuid, text, text, integer, text) to service_role;
grant execute on function public.appointment_claim_settle_service(uuid, uuid, uuid, integer) to service_role;
grant execute on function public.appointment_release_settle_service(uuid, uuid, uuid) to service_role;
grant execute on function public.appointment_begin_external_service(uuid, uuid, uuid) to service_role;
grant execute on function public.calendar_event_begin_service(uuid, uuid, uuid) to service_role;
grant execute on function public.calendar_event_record_service(uuid, uuid, uuid, text, text, timestamptz, timestamptz, text) to service_role;
grant execute on function public.calendar_events_flag_service() to service_role;
grant execute on function public.calendar_events_due_service(text, integer) to service_role;
grant execute on function public.calendar_event_adopt_service(uuid, uuid, uuid, uuid) to service_role;
grant execute on function public.appointment_state_service(uuid, uuid) to service_role;
grant execute on function public.appointments_expire_holds_service() to service_role;
grant execute on function public.calendar_connection_save_service(uuid, uuid, uuid, text, text, text, text, text, timestamptz) to service_role;
grant execute on function public.calendar_token_rotate_service(uuid, uuid, text, text, text, timestamptz) to service_role;
grant execute on function public.calendar_connection_set_status_service(uuid, uuid, text, text) to service_role;
grant execute on function public.calendar_refresh_claim_service(uuid, uuid, uuid, integer) to service_role;
grant execute on function public.calendar_refresh_release_service(uuid, uuid, uuid) to service_role;
grant execute on function public.calendar_refresh_failed_service(uuid, uuid, uuid) to service_role;
grant execute on function public.calendar_connection_note_available_service(uuid, uuid, boolean) to service_role;
grant execute on function public.job_lease_acquire_service(text, integer) to service_role;
grant execute on function public.job_lease_release_service(text, uuid) to service_role;
