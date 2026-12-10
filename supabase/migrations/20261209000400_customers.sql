-- S1 | Customers: contacts, jobs (leads), history (contact_events), call links, audited write RPCs.
-- Requirements: SRS-10, UC11, docs/03-data.md. Pattern: migration 0300 (L-010).
--
-- Invariants:
--  * Every table carries tenant_id and unique (tenant_id, id); all references are composite.
--  * Clients SELECT only. Every write is one SECURITY DEFINER function: check, write, audit row,
--    one transaction. Unknown id and another tenant's id give the same answer.
--  * Audit metadata and contact_events.meta hold ids, enum values, field NAMES and dates. Never
--    note text, names, phone numbers or addresses. (`merged` events hold id arrays so a merge can
--    be reversed.)
--  * link_call_contact is service role only (called by the inbox worker after a call snapshot).
--  * One lock order everywhere: contact rows first (in id order when two), then job, call and event rows.
--    contact_merge and contact_unmerge take both contacts in id order; every job function goes through
--    private.lock_lead (contact, then job) so a job write can never deadlock against a merge.

-- ---------------------------------------------------------------- tables
create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  name text check (name is null or char_length(name) between 1 and 120),
  phone_e164 text check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  email text check (email is null or (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  address text check (address is null or char_length(address) <= 300),
  merged_into_id uuid,
  merged_at timestamptz,
  -- Newest activity first in the list. Bumped by private.add_event (not typed by users).
  last_activity_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- What a form loaded. Moves on when a person-editable field changes (see private.bump_*_version), not on activity.
  version integer not null default 1,
  unique (tenant_id, id),
  foreign key (tenant_id, merged_into_id) references public.contacts (tenant_id, id),
  check (merged_into_id is null or merged_into_id <> id),
  check ((merged_into_id is null) = (merged_at is null))
);
create unique index contacts_live_phone_uidx on public.contacts (tenant_id, phone_e164)
  where phone_e164 is not null and merged_into_id is null;
create index contacts_tenant_activity_idx on public.contacts (tenant_id, last_activity_at desc);
-- The merged-away numbers of a customer (customer_list.other_phones, the merge chain) are read by this key.
create index contacts_merged_into_idx on public.contacts (tenant_id, merged_into_id) where merged_into_id is not null;
create trigger contacts_updated_at before update on public.contacts
  for each row execute function private.set_updated_at();

create table public.leads (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  contact_id uuid not null,
  source_call_id uuid,
  stage text not null default 'new' check (stage in ('new', 'contacted', 'visit_booked', 'quoted', 'won', 'lost')),
  -- Caller statements, never inferred.
  scope text check (scope is null or char_length(scope) <= 2000),
  site_address text check (site_address is null or char_length(site_address) <= 300),
  timeline text check (timeline is null or char_length(timeline) <= 200),
  budget_note text check (budget_note is null or char_length(budget_note) <= 200),
  assigned_user_id uuid,
  next_step text check (next_step is null or char_length(next_step) <= 200),
  next_step_due date,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  unique (tenant_id, id),
  foreign key (tenant_id, contact_id) references public.contacts (tenant_id, id),
  foreign key (tenant_id, source_call_id) references public.calls (tenant_id, id),
  foreign key (tenant_id, assigned_user_id) references public.memberships (tenant_id, user_id)
    on delete set null (assigned_user_id),
  check (next_step_due is null or next_step is not null)
);
create index leads_tenant_contact_idx on public.leads (tenant_id, contact_id, created_at desc);
create trigger leads_updated_at before update on public.leads
  for each row execute function private.set_updated_at();

create table public.contact_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  contact_id uuid not null,
  lead_id uuid,
  kind text not null check (kind in ('note', 'stage_changed', 'details_changed', 'next_step_set', 'next_step_done',
    'assigned', 'merged', 'unmerged', 'call_linked', 'job_created')),
  body text check (body is null or char_length(body) between 1 and 2000),
  meta jsonb not null default '{}'::jsonb,
  actor_user_id uuid references auth.users (id) on delete set null,
  edited_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, contact_id) references public.contacts (tenant_id, id),
  foreign key (tenant_id, lead_id) references public.leads (tenant_id, id),
  check ((kind = 'note') = (body is not null))
);
create index contact_events_tenant_contact_idx on public.contact_events (tenant_id, contact_id, created_at desc);
create trigger contact_events_updated_at before update on public.contact_events
  for each row execute function private.set_updated_at();

alter table public.calls add column contact_id uuid;
alter table public.calls add constraint calls_contact_fk
  foreign key (tenant_id, contact_id) references public.contacts (tenant_id, id);
create index calls_tenant_contact_idx on public.calls (tenant_id, contact_id);

-- ---------------------------------------------------------------- RLS: select only
alter table public.contacts enable row level security;
alter table public.leads enable row level security;
alter table public.contact_events enable row level security;

revoke all on public.contacts, public.leads, public.contact_events from anon, authenticated;
grant select on public.contacts, public.leads, public.contact_events to authenticated;

create policy contacts_select on public.contacts for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy leads_select on public.leads for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy contact_events_select on public.contact_events for select to authenticated
  using ((select private.is_member(tenant_id)));

create trigger contacts_no_truncate before truncate on public.contacts
  for each statement execute function private.forbid_truncate();
create trigger leads_no_truncate before truncate on public.leads
  for each statement execute function private.forbid_truncate();
create trigger contact_events_no_truncate before truncate on public.contact_events
  for each statement execute function private.forbid_truncate();

-- ---------------------------------------------------------------- list view (current job per contact)
-- The current job is the open lead that most needs attention: next step overdue (in the business's own
-- calendar day), then no next step, then next step due soonest (overdue ones oldest first), then newest.
-- If every lead is closed, the newest lead. src/modules/customers/triage.ts currentLead() says the same;
-- tests/integration/customers.test.ts keeps them in step.
-- security_invoker: the caller's RLS on contacts, leads and tenants applies.
create view public.customer_list with (security_invoker = true) as
select c.id, c.tenant_id, c.name, c.phone_e164, c.email, c.address, c.last_activity_at,
       l.id as lead_id, l.stage, l.next_step, l.next_step_due, l.assigned_user_id,
       op.other_phones
from public.contacts c
cross join lateral (
  select (now() at time zone coalesce((select t.timezone from public.tenants t where t.id = c.tenant_id), 'UTC'))::date as d
) today
left join lateral (
  select x.id, x.stage, x.next_step, x.next_step_due, x.assigned_user_id
  from public.leads x
  where x.tenant_id = c.tenant_id and x.contact_id = c.id
  order by
    (x.stage in ('won', 'lost')) asc,
    -- Only open jobs are ranked by their next step. A closed job keeps its stored next step, but it never counts
    -- as overdue or as having none: when every job is closed they all tie here and the newest job wins below.
    case when x.stage in ('won', 'lost') then 3
         when x.next_step_due is not null and x.next_step_due < today.d then 0
         when x.next_step is null then 1
         else 2 end asc,
    case when x.stage in ('won', 'lost') then null
         when x.next_step_due is not null and x.next_step_due < today.d then x.next_step_due
         when x.next_step is not null then x.next_step_due end asc nulls last,
    x.created_at desc, x.id desc
  limit 1
) l on true
-- Numbers of the customers merged into this one (and into those, at most 10 steps deep), so a customer can be
-- found by either number. They go back to their own customer when a merge is undone, because nothing is copied.
left join lateral (
  with recursive chain as (
    select m.id, m.phone_e164, 1 as depth from public.contacts m
    where m.tenant_id = c.tenant_id and m.merged_into_id = c.id
    union all
    select m.id, m.phone_e164, ch.depth + 1 from public.contacts m
    join chain ch on m.merged_into_id = ch.id
    where m.tenant_id = c.tenant_id and ch.depth < 10
  )
  select string_agg(ch.phone_e164, ' ' order by ch.depth, ch.phone_e164) as other_phones
  from chain ch where ch.phone_e164 is not null
) op on true
where c.merged_into_id is null;
revoke all on public.customer_list from anon, authenticated;
grant select on public.customer_list to authenticated;

-- ---------------------------------------------------------------- private helpers
create or replace function private.clean_text(p_text text, p_max integer)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := nullif(btrim(p_text), '');
begin
  if v is not null and char_length(v) > p_max then
    raise exception 'text too long' using errcode = '22023';
  end if;
  return v;
end;
$$;

create or replace function private.write_audit(
  p_tenant_id uuid, p_actor uuid, p_actor_kind text, p_action text,
  p_resource_type text, p_resource_id uuid, p_metadata jsonb)
returns void
language sql
set search_path = ''
as $$
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, action, resource_type, resource_id, metadata)
  values (p_tenant_id, p_actor, p_actor_kind, p_action, p_resource_type, p_resource_id::text, p_metadata);
$$;

create or replace function private.add_event(
  p_tenant_id uuid, p_contact_id uuid, p_lead_id uuid, p_kind text, p_body text, p_meta jsonb, p_actor uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.contact_events (tenant_id, contact_id, lead_id, kind, body, meta, actor_user_id)
  values (p_tenant_id, p_contact_id, p_lead_id, p_kind, p_body, coalesce(p_meta, '{}'::jsonb), p_actor)
  returning id into v_id;
  update public.contacts set last_activity_at = now() where id = p_contact_id and tenant_id = p_tenant_id;
  return v_id;
end;
$$;

-- Locks a job the safe way round: read its contact without a lock, lock that contact, then lock the job and
-- check the job still belongs to that contact (a merge may have moved it); retry once from the top.
-- Returns a row with a null id when the job is unknown in this tenant.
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
    perform 1 from public.contacts c where c.id = v_contact and c.tenant_id = p_tenant_id for update;
    select * into v_lead from public.leads l where l.id = p_lead_id and l.tenant_id = p_tenant_id for update;
    if not found then
      return null;
    end if;
    if v_lead.contact_id = v_contact then
      return v_lead;
    end if;
    if v_try >= 2 then
      return null;
    end if;
  end loop;
end;
$$;

-- Version counters for "no silent overwrite". A save sends the version its form loaded; the function refuses it
-- when the row has moved on. The counter moves only when something a person can edit changes, so a call being
-- linked or a note being added never makes someone's open form stale.
create or replace function private.bump_contact_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.name, new.phone_e164, new.email, new.address, new.merged_into_id)
     is distinct from (old.name, old.phone_e164, old.email, old.address, old.merged_into_id) then
    new.version := old.version + 1;
  end if;
  return new;
end;
$$;
create or replace function private.bump_lead_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.stage, new.scope, new.site_address, new.timeline, new.budget_note, new.assigned_user_id, new.next_step, new.next_step_due)
     is distinct from (old.stage, old.scope, old.site_address, old.timeline, old.budget_note, old.assigned_user_id, old.next_step, old.next_step_due) then
    new.version := old.version + 1;
  end if;
  return new;
end;
$$;
create trigger contacts_bump_version before update on public.contacts
  for each row execute function private.bump_contact_version();
create trigger leads_bump_version before update on public.leads
  for each row execute function private.bump_lead_version();
revoke all on function private.bump_contact_version() from public, anon, authenticated;
revoke all on function private.bump_lead_version() from public, anon, authenticated;

revoke all on function private.clean_text(text, integer) from public, anon, authenticated;
revoke all on function private.write_audit(uuid, uuid, text, text, text, uuid, jsonb) from public, anon, authenticated;
revoke all on function private.add_event(uuid, uuid, uuid, text, text, jsonb, uuid) from public, anon, authenticated;
revoke all on function private.lock_lead(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- contact_save
create or replace function public.contact_save(
  p_tenant_id uuid, p_contact_id uuid, p_name text, p_phone_e164 text, p_email text, p_address text,
  p_expected_version integer default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_phone text := nullif(btrim(p_phone_e164), '');
  v_email text;
  v_address text;
  v_old public.contacts;
  v_id uuid;
  v_fields text[] := '{}';
  v_holder uuid;
  v_next uuid;
  v_hop integer;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  v_name := private.clean_text(p_name, 120);
  v_email := private.clean_text(p_email, 254);
  v_address := private.clean_text(p_address, 300);
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{6,14}$' then
    raise exception 'invalid phone' using errcode = '22023';
  end if;
  if v_email is not null and v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'invalid email' using errcode = '22023';
  end if;
  if not private.is_member(p_tenant_id) then
    return null;
  end if;

  -- A number is taken by a live customer and also by one merged into another (its number now belongs to the
  -- customer it was merged into, and comes back to it on undo). The refusal names the live customer holding it.
  if v_phone is not null then
    select c.id into v_holder from public.contacts c
    where c.tenant_id = p_tenant_id and c.phone_e164 = v_phone and c.id is distinct from p_contact_id
    order by (c.merged_into_id is null) desc, c.merged_at desc nulls last, c.id desc limit 1;
    if v_holder is not null then
      for v_hop in 1..10 loop
        select c.merged_into_id into v_next from public.contacts c where c.id = v_holder and c.tenant_id = p_tenant_id;
        exit when v_next is null;
        v_holder := v_next;
      end loop;
      raise exception 'phone_in_use' using errcode = '23505', detail = v_holder::text;
    end if;
  end if;

  if p_contact_id is null then
    if v_name is null and v_phone is null then
      raise exception 'a name or a number is required' using errcode = '22023';
    end if;
    begin
      insert into public.contacts (tenant_id, name, phone_e164, email, address)
      values (p_tenant_id, v_name, v_phone, v_email, v_address)
      returning id into v_id;
    exception when unique_violation then
      raise exception 'phone_in_use' using errcode = '23505';
    end;
    select array_remove(array[
      case when v_name is not null then 'name' end, case when v_phone is not null then 'phone' end,
      case when v_email is not null then 'email' end, case when v_address is not null then 'address' end], null)
      into v_fields;
    perform private.add_event(p_tenant_id, v_id, null, 'details_changed',
      null, jsonb_build_object('fields', to_jsonb(v_fields), 'created', true), v_uid);
    perform private.write_audit(p_tenant_id, v_uid, 'user', 'contact.created', 'contact', v_id,
      jsonb_build_object('fields', to_jsonb(v_fields)));
    return v_id;
  end if;

  select * into v_old from public.contacts
  where id = p_contact_id and tenant_id = p_tenant_id for update;
  if not found or v_old.merged_into_id is not null then
    return null; -- unknown, another tenant's, or merged away: same answer
  end if;
  -- A form sends the version it loaded; an Undo sends none (last change wins, ADR-004).
  if p_expected_version is not null and v_old.version <> p_expected_version then
    raise exception 'stale_version' using errcode = '55006';
  end if;

  select array_remove(array[
    case when v_old.name is distinct from v_name then 'name' end,
    case when v_old.phone_e164 is distinct from v_phone then 'phone' end,
    case when v_old.email is distinct from v_email then 'email' end,
    case when v_old.address is distinct from v_address then 'address' end], null)
    into v_fields;
  if coalesce(array_length(v_fields, 1), 0) = 0 then
    return p_contact_id; -- nothing changed: no write, no audit row
  end if;

  begin
    update public.contacts
    set name = v_name, phone_e164 = v_phone, email = v_email, address = v_address
    where id = p_contact_id and tenant_id = p_tenant_id;
  exception when unique_violation then
    raise exception 'phone_in_use' using errcode = '23505';
  end;
  perform private.add_event(p_tenant_id, p_contact_id, null, 'details_changed',
    null, jsonb_build_object('fields', to_jsonb(v_fields)), v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'contact.updated', 'contact', p_contact_id,
    jsonb_build_object('fields', to_jsonb(v_fields)));
  return p_contact_id;
end;
$$;

-- ---------------------------------------------------------------- contact_save_versioned
-- contact_save plus the version the customer is at afterwards, read in the same transaction while contact_save
-- still holds the row lock, so it is never a version someone else wrote. Runs as the caller (RLS applies).
create or replace function public.contact_save_versioned(
  p_tenant_id uuid, p_contact_id uuid, p_name text, p_phone_e164 text, p_email text, p_address text,
  p_expected_version integer default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
  v_version integer;
begin
  v_id := public.contact_save(p_tenant_id, p_contact_id, p_name, p_phone_e164, p_email, p_address, p_expected_version);
  if v_id is null then
    return null;
  end if;
  select version into v_version from public.contacts where id = v_id and tenant_id = p_tenant_id;
  return jsonb_build_object('id', v_id, 'version', v_version);
end;
$$;

-- ---------------------------------------------------------------- lead_create
create or replace function public.lead_create(p_tenant_id uuid, p_contact_id uuid, p_scope text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_scope text;
  v_id uuid;
  v_merged uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  v_scope := private.clean_text(p_scope, 2000);
  if not private.is_member(p_tenant_id) then
    return null;
  end if;
  select c.merged_into_id into v_merged from public.contacts c
  where c.id = p_contact_id and c.tenant_id = p_tenant_id for update;
  if not found or v_merged is not null then
    return null;
  end if;

  insert into public.leads (tenant_id, contact_id, scope) values (p_tenant_id, p_contact_id, v_scope)
  returning id into v_id;
  perform private.add_event(p_tenant_id, p_contact_id, v_id, 'job_created', null,
    jsonb_build_object('lead_id', v_id), v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'lead.created', 'lead', v_id,
    jsonb_build_object('contact_id', p_contact_id));
  return v_id;
end;
$$;

-- ---------------------------------------------------------------- lead_set_stage
create or replace function public.lead_set_stage(p_tenant_id uuid, p_lead_id uuid, p_stage text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_lead public.leads;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_stage is null or p_stage not in ('new', 'contacted', 'visit_booked', 'quoted', 'won', 'lost') then
    raise exception 'invalid stage' using errcode = '22023';
  end if;
  if not private.is_member(p_tenant_id) then
    return false;
  end if;
  v_lead := private.lock_lead(p_tenant_id, p_lead_id);
  if v_lead.id is null then
    return false;
  end if;
  if v_lead.stage = p_stage then
    return true;
  end if;

  update public.leads
  set stage = p_stage,
      closed_at = case when p_stage in ('won', 'lost') then now() else null end
  where id = p_lead_id and tenant_id = p_tenant_id;
  perform private.add_event(p_tenant_id, v_lead.contact_id, p_lead_id, 'stage_changed', null,
    jsonb_build_object('from', v_lead.stage, 'to', p_stage), v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'lead.stage_set', 'lead', p_lead_id,
    jsonb_build_object('from', v_lead.stage, 'to', p_stage));
  return true;
end;
$$;

-- ---------------------------------------------------------------- lead_set_next_step
create or replace function public.lead_set_next_step(p_tenant_id uuid, p_lead_id uuid, p_text text, p_due date, p_expected_version integer default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_text text;
  v_lead public.leads;
  v_new integer;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  v_text := private.clean_text(p_text, 200);
  if v_text is null and p_due is not null then
    raise exception 'a due date needs a next step' using errcode = '22023';
  end if;
  if not private.is_member(p_tenant_id) then
    return null;
  end if;
  v_lead := private.lock_lead(p_tenant_id, p_lead_id);
  if v_lead.id is null then
    return null;
  end if;
  if p_expected_version is not null and v_lead.version <> p_expected_version then
    raise exception 'stale_version' using errcode = '55006';
  end if;
  if v_lead.next_step is not distinct from v_text and v_lead.next_step_due is not distinct from p_due then
    return v_lead.version; -- nothing changed: no write, no audit row
  end if;

  update public.leads set next_step = v_text, next_step_due = p_due
  where id = p_lead_id and tenant_id = p_tenant_id
  returning version into v_new;
  perform private.add_event(p_tenant_id, v_lead.contact_id, p_lead_id, 'next_step_set', null,
    jsonb_build_object('due', p_due, 'cleared', v_text is null), v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'lead.next_step_set', 'lead', p_lead_id,
    jsonb_build_object('due', p_due, 'cleared', v_text is null));
  return v_new; -- the version after this save: the form holds it from now on
end;
$$;

-- ---------------------------------------------------------------- lead_complete_next_step
create or replace function public.lead_complete_next_step(p_tenant_id uuid, p_lead_id uuid, p_expected_text text, p_expected_due date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_lead public.leads;
  v_new integer;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    return null;
  end if;
  v_lead := private.lock_lead(p_tenant_id, p_lead_id);
  if v_lead.id is null or v_lead.next_step is null then
    return null;
  end if;
  -- Done clears what the person saw. If a colleague saved another step (or another date) since, it is theirs: refuse.
  if v_lead.next_step is distinct from p_expected_text or v_lead.next_step_due is distinct from p_expected_due then
    raise exception 'stale_version' using errcode = '55006';
  end if;

  update public.leads set next_step = null, next_step_due = null
  where id = p_lead_id and tenant_id = p_tenant_id
  returning version into v_new;
  perform private.add_event(p_tenant_id, v_lead.contact_id, p_lead_id, 'next_step_done', null,
    jsonb_build_object('due', v_lead.next_step_due), v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'lead.next_step_done', 'lead', p_lead_id,
    jsonb_build_object('due', v_lead.next_step_due));
  return jsonb_build_object('text', v_lead.next_step, 'due', v_lead.next_step_due, 'version', v_new);
end;
$$;

-- ---------------------------------------------------------------- lead_assign
create or replace function public.lead_assign(p_tenant_id uuid, p_lead_id uuid, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_lead public.leads;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    return false;
  end if;
  v_lead := private.lock_lead(p_tenant_id, p_lead_id);
  if v_lead.id is null then
    return false;
  end if;
  if p_user_id is not null and not exists (
    select 1 from public.memberships m
    where m.tenant_id = p_tenant_id and m.user_id = p_user_id and m.active) then
    raise exception 'not an active member' using errcode = '22023';
  end if;
  if v_lead.assigned_user_id is not distinct from p_user_id then
    return true;
  end if;

  update public.leads set assigned_user_id = p_user_id where id = p_lead_id and tenant_id = p_tenant_id;
  perform private.add_event(p_tenant_id, v_lead.contact_id, p_lead_id, 'assigned', null,
    jsonb_build_object('from_user_id', v_lead.assigned_user_id, 'to_user_id', p_user_id), v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'lead.assigned', 'lead', p_lead_id,
    jsonb_build_object('from_user_id', v_lead.assigned_user_id, 'to_user_id', p_user_id));
  return true;
end;
$$;

-- ---------------------------------------------------------------- lead_save_details
create or replace function public.lead_save_details(
  p_tenant_id uuid, p_lead_id uuid, p_scope text, p_site_address text, p_timeline text, p_budget_note text,
  p_expected_version integer default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_scope text;
  v_site text;
  v_timeline text;
  v_budget text;
  v_lead public.leads;
  v_fields text[];
  v_new integer;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  v_scope := private.clean_text(p_scope, 2000);
  v_site := private.clean_text(p_site_address, 300);
  v_timeline := private.clean_text(p_timeline, 200);
  v_budget := private.clean_text(p_budget_note, 200);
  if not private.is_member(p_tenant_id) then
    return null;
  end if;
  v_lead := private.lock_lead(p_tenant_id, p_lead_id);
  if v_lead.id is null then
    return null;
  end if;

  if p_expected_version is not null and v_lead.version <> p_expected_version then
    raise exception 'stale_version' using errcode = '55006';
  end if;
  select array_remove(array[
    case when v_lead.scope is distinct from v_scope then 'scope' end,
    case when v_lead.site_address is distinct from v_site then 'site_address' end,
    case when v_lead.timeline is distinct from v_timeline then 'timeline' end,
    case when v_lead.budget_note is distinct from v_budget then 'budget_note' end], null)
    into v_fields;
  if coalesce(array_length(v_fields, 1), 0) = 0 then
    return v_lead.version; -- nothing changed: no write, no audit row
  end if;

  update public.leads
  set scope = v_scope, site_address = v_site, timeline = v_timeline, budget_note = v_budget
  where id = p_lead_id and tenant_id = p_tenant_id
  returning version into v_new;
  perform private.add_event(p_tenant_id, v_lead.contact_id, p_lead_id, 'details_changed', null,
    jsonb_build_object('fields', to_jsonb(v_fields)), v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'lead.details_saved', 'lead', p_lead_id,
    jsonb_build_object('fields', to_jsonb(v_fields)));
  return v_new; -- the version after this save: the form holds it from now on
end;
$$;

-- ---------------------------------------------------------------- notes
create or replace function public.contact_note_add(p_tenant_id uuid, p_contact_id uuid, p_lead_id uuid, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_body text;
  v_merged uuid;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  v_body := private.clean_text(p_body, 2000);
  if v_body is null then
    raise exception 'empty note' using errcode = '22023';
  end if;
  if not private.is_member(p_tenant_id) then
    return null;
  end if;
  select c.merged_into_id into v_merged from public.contacts c
  where c.id = p_contact_id and c.tenant_id = p_tenant_id for update;
  if not found or v_merged is not null then
    return null;
  end if;
  if p_lead_id is not null and not exists (
    select 1 from public.leads l where l.id = p_lead_id and l.tenant_id = p_tenant_id and l.contact_id = p_contact_id) then
    return null;
  end if;

  v_id := private.add_event(p_tenant_id, p_contact_id, p_lead_id, 'note', v_body, '{}'::jsonb, v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'contact.note_added', 'contact_event', v_id,
    jsonb_build_object('contact_id', p_contact_id, 'lead_id', p_lead_id));
  return v_id;
end;
$$;

create or replace function public.contact_note_edit(p_tenant_id uuid, p_event_id uuid, p_body text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_body text;
  v_ev public.contact_events;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  v_body := private.clean_text(p_body, 2000);
  if v_body is null then
    raise exception 'empty note' using errcode = '22023';
  end if;
  if not private.is_member(p_tenant_id) then
    return false;
  end if;
  select * into v_ev from public.contact_events
  where id = p_event_id and tenant_id = p_tenant_id and kind = 'note' and deleted_at is null for update;
  if not found then
    return false;
  end if;
  if v_ev.actor_user_id is distinct from v_uid
     and not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return false;
  end if;

  update public.contact_events set body = v_body, edited_at = now() where id = p_event_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'contact.note_edited', 'contact_event', p_event_id,
    jsonb_build_object('contact_id', v_ev.contact_id));
  return true;
end;
$$;

create or replace function public.contact_note_delete(p_tenant_id uuid, p_event_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ev public.contact_events;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    return false;
  end if;
  select * into v_ev from public.contact_events
  where id = p_event_id and tenant_id = p_tenant_id and kind = 'note' and deleted_at is null for update;
  if not found then
    return false;
  end if;
  if v_ev.actor_user_id is distinct from v_uid
     and not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return false;
  end if;

  update public.contact_events set deleted_at = now() where id = p_event_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'contact.note_deleted', 'contact_event', p_event_id,
    jsonb_build_object('contact_id', v_ev.contact_id));
  return true;
end;
$$;

create or replace function public.contact_note_restore(p_tenant_id uuid, p_event_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ev public.contact_events;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    return false;
  end if;
  select * into v_ev from public.contact_events
  where id = p_event_id and tenant_id = p_tenant_id and kind = 'note' and deleted_at is not null for update;
  if not found then
    return false;
  end if;
  if v_ev.actor_user_id is distinct from v_uid
     and not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return false;
  end if;

  update public.contact_events set deleted_at = null where id = p_event_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'contact.note_restored', 'contact_event', p_event_id,
    jsonb_build_object('contact_id', v_ev.contact_id));
  return true;
end;
$$;

-- ---------------------------------------------------------------- merge
create or replace function public.contact_merge(p_tenant_id uuid, p_from_id uuid, p_into_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_from public.contacts;
  v_into public.contacts;
  v_calls uuid[];
  v_leads uuid[];
  v_events uuid[];
  v_filled text[] := '{}';
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_from_id is null or p_into_id is null or p_from_id = p_into_id then
    raise exception 'invalid merge' using errcode = '22023';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return false;
  end if;
  -- Lock in a fixed order so two merges cannot deadlock.
  perform 1 from public.contacts
  where tenant_id = p_tenant_id and id in (p_from_id, p_into_id) order by id for update;
  select * into v_from from public.contacts where id = p_from_id and tenant_id = p_tenant_id;
  if not found then
    return false;
  end if;
  select * into v_into from public.contacts where id = p_into_id and tenant_id = p_tenant_id;
  if not found then
    return false;
  end if;
  if v_from.merged_into_id is not null or v_into.merged_into_id is not null then
    raise exception 'already merged' using errcode = '22023';
  end if;

  select coalesce(array_agg(id order by id), '{}') into v_calls
    from public.calls where tenant_id = p_tenant_id and contact_id = p_from_id;
  select coalesce(array_agg(id order by id), '{}') into v_leads
    from public.leads where tenant_id = p_tenant_id and contact_id = p_from_id;
  select coalesce(array_agg(id order by id), '{}') into v_events
    from public.contact_events where tenant_id = p_tenant_id and contact_id = p_from_id;

  update public.calls set contact_id = p_into_id where tenant_id = p_tenant_id and id = any (v_calls);
  update public.leads set contact_id = p_into_id where tenant_id = p_tenant_id and id = any (v_leads);
  update public.contact_events set contact_id = p_into_id where tenant_id = p_tenant_id and id = any (v_events);

  select array_remove(array[
    case when v_into.name is null and v_from.name is not null then 'name' end,
    case when v_into.email is null and v_from.email is not null then 'email' end,
    case when v_into.address is null and v_from.address is not null then 'address' end], null)
    into v_filled;

  update public.contacts
  set name = coalesce(v_into.name, v_from.name),
      email = coalesce(v_into.email, v_from.email),
      address = coalesce(v_into.address, v_from.address)
  where id = p_into_id and tenant_id = p_tenant_id;
  update public.contacts set merged_into_id = p_into_id, merged_at = now()
  where id = p_from_id and tenant_id = p_tenant_id;

  perform private.add_event(p_tenant_id, p_into_id, null, 'merged', null,
    jsonb_build_object('from_id', p_from_id, 'into_id', p_into_id, 'call_ids', to_jsonb(v_calls),
      'lead_ids', to_jsonb(v_leads), 'event_ids', to_jsonb(v_events), 'filled', to_jsonb(v_filled)), v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'contact.merged', 'contact', p_into_id,
    jsonb_build_object('from_id', p_from_id, 'into_id', p_into_id, 'filled', to_jsonb(v_filled)));
  return true;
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

-- ---------------------------------------------------------------- link_call_contact (service role only)
-- Lock order: contact first, then the call row (the same order contact_merge takes).
create or replace function public.link_call_contact(p_tenant_id uuid, p_call_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_call public.calls;
  v_contact uuid;
  v_created boolean := false;
  v_lead uuid;
  v_hop integer;
  v_next uuid;
begin
  select * into v_call from public.calls where id = p_call_id and tenant_id = p_tenant_id;
  if not found then
    return null;
  end if;

  v_contact := v_call.contact_id;
  if v_contact is null then
    if v_call.caller_e164 is null or v_call.caller_withheld then
      return null;
    end if;
    -- A live contact with this number first; else the newest merged-away one (followed below to the live one).
    select c.id into v_contact from public.contacts c
    where c.tenant_id = p_tenant_id and c.phone_e164 = v_call.caller_e164 and c.merged_into_id is null;
    if v_contact is null then
      select c.id into v_contact from public.contacts c
      where c.tenant_id = p_tenant_id and c.phone_e164 = v_call.caller_e164 and c.merged_into_id is not null
      order by c.merged_at desc, c.id desc limit 1;
    end if;
    if v_contact is null then
      -- Two calls from a new number can arrive in parallel (different call rows, so no shared lock):
      -- the unique index decides who creates, the other one reads the winner's row.
      insert into public.contacts (tenant_id, phone_e164) values (p_tenant_id, v_call.caller_e164)
      on conflict (tenant_id, phone_e164) where phone_e164 is not null and merged_into_id is null do nothing
      returning id into v_contact;
      if v_contact is null then
        select c.id into v_contact from public.contacts c
        where c.tenant_id = p_tenant_id and c.phone_e164 = v_call.caller_e164 and c.merged_into_id is null;
      else
        v_created := true;
      end if;
    end if;
  end if;

  -- Follow merges to the live contact without locks, then lock the one we will use and check it again:
  -- if a merge got there first, follow the chain from the locked row and lock that one instead.
  v_hop := 0;
  loop
    select c.merged_into_id into v_next from public.contacts c where c.id = v_contact and c.tenant_id = p_tenant_id;
    exit when v_next is null;
    v_hop := v_hop + 1;
    if v_hop > 10 then
      raise exception 'merge chain too long' using errcode = '55000';
    end if;
    v_contact := v_next;
  end loop;
  v_hop := 0;
  loop
    select c.merged_into_id into v_next from public.contacts c
    where c.id = v_contact and c.tenant_id = p_tenant_id for update;
    exit when v_next is null;
    v_hop := v_hop + 1;
    if v_hop > 10 then
      raise exception 'merge chain too long' using errcode = '55000';
    end if;
    v_contact := v_next;
  end loop;

  select * into v_call from public.calls where id = p_call_id and tenant_id = p_tenant_id for update;
  if not found then
    return null;
  end if;
  if v_call.contact_id is null then
    update public.calls set contact_id = v_contact where id = p_call_id and tenant_id = p_tenant_id;
    perform private.add_event(p_tenant_id, v_contact, null, 'call_linked', null,
      jsonb_build_object('call_id', p_call_id), null);
    perform private.write_audit(p_tenant_id, null, 'service', 'call.contact_linked', 'contact', v_contact,
      jsonb_build_object('call_id', p_call_id, 'contact_created', v_created));
  elsif v_call.contact_id <> v_contact then
    -- Another worker or a merge moved the call while we resolved it: let the inbox retry.
    raise exception 'call moved, retry' using errcode = '40001';
  end if;

  -- A call opens a job only when the customer had no job that was open when the call started, so an old
  -- call that is linked again later never opens a job.
  if v_call.disposition in ('lead_captured', 'callback_requested', 'booked')
     and not exists (select 1 from public.leads l
                     where l.tenant_id = p_tenant_id and l.contact_id = v_contact
                       and l.created_at <= v_call.sort_at and (l.closed_at is null or l.closed_at > v_call.sort_at))
     and not exists (select 1 from public.leads l
                     where l.tenant_id = p_tenant_id and l.source_call_id = p_call_id) then
    insert into public.leads (tenant_id, contact_id, source_call_id) values (p_tenant_id, v_contact, p_call_id)
    returning id into v_lead;
    perform private.add_event(p_tenant_id, v_contact, v_lead, 'job_created', null,
      jsonb_build_object('lead_id', v_lead, 'call_id', p_call_id), null);
    perform private.write_audit(p_tenant_id, null, 'service', 'lead.created', 'lead', v_lead,
      jsonb_build_object('contact_id', v_contact, 'call_id', p_call_id));
  end if;
  return v_contact;
end;
$$;

-- ---------------------------------------------------------------- lead_undo_create (the Undo of "New job")
-- Deletes a job only while it is exactly as created: by the caller, under 10 minutes ago, still new, no source
-- call, no assignee, no next step, and no history other than its own creation. Anything else: not_found.
create or replace function public.lead_undo_create(p_tenant_id uuid, p_lead_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_lead public.leads;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  v_lead := private.lock_lead(p_tenant_id, p_lead_id);
  if v_lead.id is null
     or v_lead.stage <> 'new'
     or v_lead.source_call_id is not null
     or v_lead.assigned_user_id is not null
     or v_lead.next_step is not null
     or v_lead.created_at <= now() - interval '10 minutes'
     or not exists (select 1 from public.contact_events e
                    where e.tenant_id = p_tenant_id and e.lead_id = p_lead_id and e.kind = 'job_created'
                      and e.actor_user_id = v_uid)
     or exists (select 1 from public.contact_events e
                where e.tenant_id = p_tenant_id and e.lead_id = p_lead_id and e.kind <> 'job_created') then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  delete from public.contact_events where tenant_id = p_tenant_id and lead_id = p_lead_id;
  delete from public.leads where id = p_lead_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'lead.undo_create', 'lead', p_lead_id,
    jsonb_build_object('contact_id', v_lead.contact_id));
  return true;
end;
$$;

-- ---------------------------------------------------------------- tenant_member_names
-- Names of the active members, for "Looked after by". No role, no email. The caller must be an active member
-- of an active tenant (private.is_member); anyone else gets no rows.
create or replace function public.tenant_member_names(p_tenant_id uuid)
returns table (user_id uuid, display_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_member(p_tenant_id) then
    return;
  end if;
  return query
  select m.user_id,
         left(coalesce(nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
                       nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
                       nullif(split_part(u.email, '@', 1), ''),
                       'Team member'), 80)
  from public.memberships m
  join auth.users u on u.id = m.user_id
  where m.tenant_id = p_tenant_id and m.active;
end;
$$;

-- ---------------------------------------------------------------- grants
revoke all on function public.contact_save(uuid, uuid, text, text, text, text, integer) from public, anon;
revoke all on function public.contact_save_versioned(uuid, uuid, text, text, text, text, integer) from public, anon;
revoke all on function public.lead_create(uuid, uuid, text) from public, anon;
revoke all on function public.lead_set_stage(uuid, uuid, text) from public, anon;
revoke all on function public.lead_set_next_step(uuid, uuid, text, date, integer) from public, anon;
revoke all on function public.lead_complete_next_step(uuid, uuid, text, date) from public, anon;
revoke all on function public.lead_assign(uuid, uuid, uuid) from public, anon;
revoke all on function public.lead_save_details(uuid, uuid, text, text, text, text, integer) from public, anon;
revoke all on function public.contact_note_add(uuid, uuid, uuid, text) from public, anon;
revoke all on function public.contact_note_edit(uuid, uuid, text) from public, anon;
revoke all on function public.contact_note_delete(uuid, uuid) from public, anon;
revoke all on function public.contact_note_restore(uuid, uuid) from public, anon;
revoke all on function public.contact_merge(uuid, uuid, uuid) from public, anon;
revoke all on function public.contact_unmerge(uuid, uuid) from public, anon;
revoke all on function public.lead_undo_create(uuid, uuid) from public, anon;
revoke all on function public.tenant_member_names(uuid) from public, anon;
grant execute on function public.contact_save(uuid, uuid, text, text, text, text, integer) to authenticated;
grant execute on function public.contact_save_versioned(uuid, uuid, text, text, text, text, integer) to authenticated;
grant execute on function public.lead_create(uuid, uuid, text) to authenticated;
grant execute on function public.lead_set_stage(uuid, uuid, text) to authenticated;
grant execute on function public.lead_set_next_step(uuid, uuid, text, date, integer) to authenticated;
grant execute on function public.lead_complete_next_step(uuid, uuid, text, date) to authenticated;
grant execute on function public.lead_assign(uuid, uuid, uuid) to authenticated;
grant execute on function public.lead_save_details(uuid, uuid, text, text, text, text, integer) to authenticated;
grant execute on function public.contact_note_add(uuid, uuid, uuid, text) to authenticated;
grant execute on function public.contact_note_edit(uuid, uuid, text) to authenticated;
grant execute on function public.contact_note_delete(uuid, uuid) to authenticated;
grant execute on function public.contact_note_restore(uuid, uuid) to authenticated;
grant execute on function public.contact_merge(uuid, uuid, uuid) to authenticated;
grant execute on function public.contact_unmerge(uuid, uuid) to authenticated;
grant execute on function public.lead_undo_create(uuid, uuid) to authenticated;
grant execute on function public.tenant_member_names(uuid) to authenticated;

revoke all on function public.link_call_contact(uuid, uuid) from public, anon, authenticated;
grant execute on function public.link_call_contact(uuid, uuid) to service_role;
