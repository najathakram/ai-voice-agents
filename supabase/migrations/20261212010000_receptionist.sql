-- S3-A | Receptionist: facts, Spanish review, prices, tool credentials and calls, conversation intents,
-- agent releases, call ingest link. Decision: factory/briefs/2026-12-11-s3/decision.md. Pattern: migrations 0300, 0400 (L-010).
--
-- Invariants:
--  * Every table carries tenant_id and unique (tenant_id, id); references are composite where a parent exists.
--  * Clients SELECT only. Every member write is one SECURITY DEFINER function: check, write, audit row, one
--    transaction. A caller outside the tenant and an unknown id get the same answer.
--  * Service-role-only functions (tool runtime, ingest) are revoked from public, anon and authenticated.
--  * tool_credentials.secret_hash has no client grant at all (column privileges): the service role reads it.
--  * knowledge_versions.content is English only. Spanish lives in knowledge_translations, keyed by a fixed
--    path and the sha256 of the English text at that path; only knowledge_translation_review writes it, and it
--    recomputes the hash from the tenant's DRAFT (L-035). A draft save never touches a translation.
--  * Lock order: the tenant's knowledge advisory lock, then its draft row, then the published row (L-017);
--    contact first, then job, then call everywhere else (as 0400).
--  * Audit metadata holds ids, versions, enum values and field names; never text typed by users or callers.
--  * New tables and nullable columns only; no table that another open migration alters is changed here
--    except the new columns calls.urgency, calls.language and leads.source_conversation_id.

-- ---------------------------------------------------------------- columns on existing tables
alter table public.calls add column urgency text not null default 'normal' check (urgency in ('normal', 'urgent'));
alter table public.calls add column language text check (language is null or language in ('en', 'es'));

alter table public.leads add column source_conversation_id text
  check (source_conversation_id is null or char_length(source_conversation_id) between 1 and 200);
create unique index leads_conversation_uidx on public.leads (tenant_id, source_conversation_id)
  where source_conversation_id is not null;

-- ---------------------------------------------------------------- knowledge
create table public.knowledge_versions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  version integer not null check (version > 0),
  status text not null check (status in ('draft', 'published', 'archived')),
  content jsonb not null check (jsonb_typeof(content) = 'object'),
  -- Moves on every draft save; a form that loaded revision N saves against N (L-035).
  revision integer not null default 1,
  restored_from integer,
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  published_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  unique (tenant_id, id),
  unique (tenant_id, version),
  check ((status = 'draft') = (published_at is null))
);
create unique index knowledge_versions_one_draft_uidx on public.knowledge_versions (tenant_id) where status = 'draft';
create unique index knowledge_versions_one_published_uidx on public.knowledge_versions (tenant_id) where status = 'published';
create trigger knowledge_versions_updated_at before update on public.knowledge_versions
  for each row execute function private.set_updated_at();

-- Append-only. The newest row for a path with en_sha256 = sha256(current published English) and
-- reviewed_at <= published_at is the Spanish a caller hears.
create table public.knowledge_translations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  path text not null check (path ~ '^(about|serviceArea\.summary|emergency\.script|services\[[a-z0-9-]{1,40}\]\.(name|description)|faqs\[[a-z0-9-]{1,40}\]\.(question|answer)|policies\[[a-z0-9-]{1,40}\]\.text)$'),
  en_sha256 text not null check (en_sha256 ~ '^[0-9a-f]{64}$'),
  es_text text not null check (char_length(es_text) between 1 and 600),
  reviewed_by uuid references auth.users (id) on delete set null,
  reviewed_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create index knowledge_translations_path_idx on public.knowledge_translations (tenant_id, path, reviewed_at desc);

-- ---------------------------------------------------------------- prices
create table public.pricing_rules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  service_key text not null check (service_key ~ '^[a-z0-9-]{1,40}$'),
  label text not null check (char_length(label) between 1 and 120),
  label_es text check (label_es is null or char_length(label_es) between 1 and 120),
  unit text not null check (unit in ('job', 'visit', 'hour', 'sq_ft', 'linear_ft')),
  min_cents bigint not null check (min_cents >= 0),
  max_cents bigint not null check (max_cents >= 0),
  min_quantity numeric check (min_quantity is null or min_quantity >= 0),
  max_quantity numeric check (max_quantity is null or max_quantity >= 0),
  assumptions text check (assumptions is null or char_length(assumptions) <= 400),
  assumptions_es text check (assumptions_es is null or char_length(assumptions_es) <= 400),
  valid_from date not null,
  valid_to date,
  status text not null default 'draft' check (status in ('draft', 'approved', 'retired')),
  created_by uuid references auth.users (id) on delete set null,
  approved_by uuid references auth.users (id) on delete set null,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  check (min_cents <= max_cents),
  check (min_quantity is null or max_quantity is null or min_quantity <= max_quantity),
  check (valid_to is null or valid_to >= valid_from),
  check ((status = 'approved') = (approved_at is not null) or status = 'retired')
);
create index pricing_rules_service_idx on public.pricing_rules (tenant_id, service_key, status);
create trigger pricing_rules_updated_at before update on public.pricing_rules
  for each row execute function private.set_updated_at();

-- An approved or retired rule never changes its content. The one allowed move is approved -> retired.
create or replace function private.pricing_rule_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status = 'draft' then
    return new;
  end if;
  if old.status = 'approved' and new.status = 'retired'
     and (new.service_key, new.label, new.label_es, new.unit, new.min_cents, new.max_cents, new.min_quantity,
          new.max_quantity, new.assumptions, new.assumptions_es, new.valid_from, new.valid_to)
         is not distinct from
         (old.service_key, old.label, old.label_es, old.unit, old.min_cents, old.max_cents, old.min_quantity,
          old.max_quantity, old.assumptions, old.assumptions_es, old.valid_from, old.valid_to) then
    return new;
  end if;
  raise exception 'rule_locked' using errcode = '55000';
end;
$$;
create trigger pricing_rules_guard before update on public.pricing_rules
  for each row execute function private.pricing_rule_guard();

-- ---------------------------------------------------------------- transfer destinations and phone numbers
create table public.transfer_destinations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  label text not null check (char_length(label) between 1 and 80),
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, phone_e164)
);
create trigger transfer_destinations_updated_at before update on public.transfer_destinations
  for each row execute function private.set_updated_at();

create table public.phone_numbers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  public_number text not null check (public_number ~ '^\+[1-9][0-9]{6,14}$'),
  forwarding_did text check (forwarding_did is null or forwarding_did ~ '^\+[1-9][0-9]{6,14}$'),
  carrier text check (carrier is null or char_length(carrier) <= 80),
  note text check (note is null or char_length(note) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, public_number)
);
-- A number belongs to one tenant, whoever saves it: the same public number or forwarding number twice is refused.
create unique index phone_numbers_public_number_uidx on public.phone_numbers (public_number);
create unique index phone_numbers_forwarding_did_uidx on public.phone_numbers (forwarding_did) where forwarding_did is not null;
create trigger phone_numbers_updated_at before update on public.phone_numbers
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- tool credentials (hash only, service role reads it)
create table public.tool_credentials (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  agent_id uuid not null,
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  revoked boolean not null default false,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, agent_id) references public.agents (tenant_id, id) on delete cascade
);
create index tool_credentials_agent_idx on public.tool_credentials (agent_id, seq desc);

-- ---------------------------------------------------------------- tool calls (idempotency record and sticky language)
create table public.tool_calls (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  provider_conversation_id text not null check (char_length(provider_conversation_id) between 1 and 200),
  tool text not null check (tool in ('knowledge', 'pricing', 'lead', 'callback', 'emergency')),
  request_key text not null check (char_length(request_key) between 1 and 200),
  lang text not null check (lang in ('en', 'es')),
  topic text check (topic is null or char_length(topic) <= 40),
  status text check (status is null or status in ('ok', 'unavailable', 'needs_info', 'pending', 'error')),
  reason text check (reason is null or char_length(reason) <= 40),
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  result jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (tenant_id, id),
  unique (tenant_id, provider_conversation_id, tool, request_key)
);

-- ---------------------------------------------------------------- conversation intents
create table public.conversation_intents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  provider_conversation_id text not null check (char_length(provider_conversation_id) between 1 and 200),
  call_id uuid,
  kind text not null check (kind in ('callback', 'urgent', 'text_consent')),
  reason text check (reason is null or char_length(reason) <= 300),
  best_time text check (best_time is null or char_length(best_time) <= 100),
  callback_e164 text check (callback_e164 is null or callback_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  phone_e164 text check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  granted boolean,
  lang text check (lang is null or lang in ('en', 'es')),
  script_version text check (script_version is null or char_length(script_version) <= 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, call_id) references public.calls (tenant_id, id) on delete set null (call_id),
  check ((kind = 'text_consent') = (granted is not null))
);
create unique index conversation_intents_callback_uidx on public.conversation_intents (tenant_id, provider_conversation_id)
  where kind = 'callback';
create unique index conversation_intents_urgent_uidx on public.conversation_intents (tenant_id, provider_conversation_id, reason)
  where kind = 'urgent';
create unique index conversation_intents_consent_uidx on public.conversation_intents (tenant_id, provider_conversation_id)
  where kind = 'text_consent';
create index conversation_intents_call_idx on public.conversation_intents (tenant_id, call_id) where call_id is not null;
create trigger conversation_intents_updated_at before update on public.conversation_intents
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- agent releases
create table public.agent_releases (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  agent_id uuid not null,
  knowledge_version_id uuid not null,
  status text not null default 'draft' check (status in ('draft', 'approved', 'published', 'superseded', 'failed')),
  config jsonb not null check (jsonb_typeof(config) = 'object'),
  fixed_lines_sha256 text not null check (fixed_lines_sha256 ~ '^[0-9a-f]{64}$'),
  fixed_lines jsonb not null check (jsonb_typeof(fixed_lines) = 'object'),
  spanish_coverage jsonb not null check (jsonb_typeof(spanish_coverage) = 'object'),
  additional_languages text[] not null default '{}' check (additional_languages <@ array['es']::text[]),
  approved_by uuid references auth.users (id) on delete set null,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, agent_id) references public.agents (tenant_id, id),
  foreign key (tenant_id, knowledge_version_id) references public.knowledge_versions (tenant_id, id),
  check (status in ('draft', 'failed') or approved_at is not null)
);
create unique index agent_releases_one_published_uidx on public.agent_releases (tenant_id, agent_id) where status = 'published';
create index agent_releases_agent_idx on public.agent_releases (tenant_id, agent_id, created_at desc);
create trigger agent_releases_updated_at before update on public.agent_releases
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- RLS: select only
alter table public.knowledge_versions enable row level security;
alter table public.knowledge_translations enable row level security;
alter table public.pricing_rules enable row level security;
alter table public.transfer_destinations enable row level security;
alter table public.phone_numbers enable row level security;
alter table public.tool_credentials enable row level security;
alter table public.tool_calls enable row level security;
alter table public.conversation_intents enable row level security;
alter table public.agent_releases enable row level security;

revoke all on public.knowledge_versions, public.knowledge_translations, public.pricing_rules,
  public.transfer_destinations, public.phone_numbers, public.tool_credentials, public.tool_calls,
  public.conversation_intents, public.agent_releases from anon, authenticated;
grant select on public.knowledge_versions, public.knowledge_translations, public.pricing_rules,
  public.transfer_destinations, public.phone_numbers, public.tool_calls, public.conversation_intents,
  public.agent_releases to authenticated;
-- Column grant: secret_hash is not in this list, so a member's select of it is "permission denied".
grant select (id, tenant_id, agent_id, revoked, created_by, created_at) on public.tool_credentials to authenticated;

create policy knowledge_versions_select on public.knowledge_versions for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy knowledge_translations_select on public.knowledge_translations for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy pricing_rules_select on public.pricing_rules for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy transfer_destinations_select on public.transfer_destinations for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy phone_numbers_select on public.phone_numbers for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy tool_credentials_select on public.tool_credentials for select to authenticated
  using ((select private.has_role(tenant_id, array['owner', 'manager']::public.member_role[])));
create policy tool_calls_select on public.tool_calls for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy conversation_intents_select on public.conversation_intents for select to authenticated
  using ((select private.is_member(tenant_id)));
create policy agent_releases_select on public.agent_releases for select to authenticated
  using ((select private.is_member(tenant_id)));

create trigger knowledge_translations_no_truncate before truncate on public.knowledge_translations
  for each statement execute function private.forbid_truncate();
create trigger tool_calls_no_truncate before truncate on public.tool_calls
  for each statement execute function private.forbid_truncate();

-- ---------------------------------------------------------------- private helpers
-- The English text at a fixed path of a knowledge document, or null when the path is unknown, malformed or empty.
create or replace function private.knowledge_text_at(p_content jsonb, p_path text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  m text[];
  v text;
begin
  if p_content is null or p_path is null then
    return null;
  end if;
  if p_path = 'about' then
    v := p_content ->> 'about';
  elsif p_path = 'serviceArea.summary' then
    v := p_content #>> '{serviceArea,summary}';
  elsif p_path = 'emergency.script' then
    v := p_content #>> '{emergency,script}';
  else
    m := regexp_match(p_path, '^(services|faqs|policies)\[([a-z0-9-]{1,40})\]\.([a-z]+)$');
    if m is null then
      return null;
    end if;
    if not ((m[1] = 'services' and m[3] in ('name', 'description'))
         or (m[1] = 'faqs' and m[3] in ('question', 'answer'))
         or (m[1] = 'policies' and m[3] = 'text')) then
      return null;
    end if;
    select e ->> m[3] into v
    from jsonb_array_elements(case when jsonb_typeof(p_content -> m[1]) = 'array' then p_content -> m[1] else '[]'::jsonb end) e
    where e ->> 'id' = m[2]
    limit 1;
  end if;
  if v is null or btrim(v) = '' then
    return null;
  end if;
  return v;
end;
$$;

-- The longest Spanish text a path may hold (the same limit as its English field).
create or replace function private.knowledge_path_max(p_path text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when p_path = 'about' then 600
    when p_path = 'serviceArea.summary' then 400
    when p_path = 'emergency.script' then 600
    when p_path ~ '^services\[[a-z0-9-]+\]\.name$' then 80
    when p_path ~ '^services\[[a-z0-9-]+\]\.description$' then 400
    when p_path ~ '^faqs\[[a-z0-9-]+\]\.question$' then 200
    when p_path ~ '^faqs\[[a-z0-9-]+\]\.answer$' then 600
    when p_path ~ '^policies\[[a-z0-9-]+\]\.text$' then 600
    else 0 end;
$$;

-- Shape checks that must hold in the database whatever the app sends: an object, list items with unique ids.
create or replace function private.knowledge_validate(p_content jsonb)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
  k text;
  v jsonb;
begin
  if p_content is null or jsonb_typeof(p_content) <> 'object' then
    raise exception 'invalid_content' using errcode = '22023';
  end if;
  if octet_length(p_content::text) > 200000 then
    raise exception 'content_too_large' using errcode = '22023';
  end if;
  foreach k in array array['services', 'faqs', 'policies'] loop
    v := p_content -> k;
    if v is null then
      continue;
    end if;
    if jsonb_typeof(v) <> 'array' then
      raise exception 'invalid_content' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(v) e
               where jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'id') <> 'string'
                  or (e ->> 'id') !~ '^[a-z0-9-]{1,40}$') then
      raise exception 'invalid_item_id' using errcode = '22023';
    end if;
    if (select count(*) from jsonb_array_elements(v)) <> (select count(distinct e ->> 'id') from jsonb_array_elements(v) e) then
      raise exception 'duplicate_id' using errcode = '22023';
    end if;
  end loop;
end;
$$;

-- The live, locked contact for a phone number, created when none exists (the same rules as link_call_contact).
create or replace function private.conversation_contact(p_tenant_id uuid, p_phone text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_contact uuid;
  v_next uuid;
  v_hop integer := 0;
begin
  select c.id into v_contact from public.contacts c
  where c.tenant_id = p_tenant_id and c.phone_e164 = p_phone and c.merged_into_id is null;
  if v_contact is null then
    select c.id into v_contact from public.contacts c
    where c.tenant_id = p_tenant_id and c.phone_e164 = p_phone and c.merged_into_id is not null
    order by c.merged_at desc, c.id desc limit 1;
  end if;
  if v_contact is null then
    insert into public.contacts (tenant_id, phone_e164) values (p_tenant_id, p_phone)
    on conflict (tenant_id, phone_e164) where phone_e164 is not null and merged_into_id is null do nothing
    returning id into v_contact;
    if v_contact is null then
      select c.id into v_contact from public.contacts c
      where c.tenant_id = p_tenant_id and c.phone_e164 = p_phone and c.merged_into_id is null;
    end if;
  end if;
  if v_contact is null then
    return null;
  end if;
  -- Follow merges to the live contact, then lock it and look again (a merge may have got there first).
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
  return v_contact;
end;
$$;

revoke all on function private.knowledge_text_at(jsonb, text) from public, anon, authenticated;
revoke all on function private.knowledge_path_max(text) from public, anon, authenticated;
revoke all on function private.knowledge_validate(jsonb) from public, anon, authenticated;
revoke all on function private.conversation_contact(uuid, text) from public, anon, authenticated;
revoke all on function private.pricing_rule_guard() from public, anon, authenticated;

-- ================================================================ member functions
-- Role failures raise 42501 'not_allowed' for a stranger, a wrong role and an unknown tenant alike.

-- ---------------------------------------------------------------- knowledge_draft_save
create or replace function public.knowledge_draft_save(p_tenant_id uuid, p_content jsonb, p_expected_revision integer default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_draft public.knowledge_versions;
  v_id uuid;
  v_created boolean := false;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  perform private.knowledge_validate(p_content);

  perform pg_advisory_xact_lock(hashtextextended('knowledge:' || p_tenant_id::text, 0));
  select * into v_draft from public.knowledge_versions k
  where k.tenant_id = p_tenant_id and k.status = 'draft' for update;
  if found then
    if p_expected_revision is not null and v_draft.revision <> p_expected_revision then
      raise exception 'stale_version' using errcode = '55006';
    end if;
    -- Only the English content moves. No translation row is read or written here.
    update public.knowledge_versions
    set content = p_content, revision = v_draft.revision + 1, updated_by = v_uid
    where id = v_draft.id and tenant_id = p_tenant_id;
    v_id := v_draft.id;
  else
    insert into public.knowledge_versions (tenant_id, version, status, content, created_by, updated_by)
    values (p_tenant_id,
            coalesce((select max(k.version) from public.knowledge_versions k where k.tenant_id = p_tenant_id), 0) + 1,
            'draft', p_content, v_uid, v_uid)
    returning id into v_id;
    v_created := true;
  end if;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'knowledge.draft_saved', 'knowledge_version', v_id,
    jsonb_build_object('created', v_created));
  return v_id;
end;
$$;

-- ---------------------------------------------------------------- knowledge_draft_discard
create or replace function public.knowledge_draft_discard(p_tenant_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('knowledge:' || p_tenant_id::text, 0));
  delete from public.knowledge_versions k where k.tenant_id = p_tenant_id and k.status = 'draft' returning k.id into v_id;
  if v_id is null then
    return false;
  end if;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'knowledge.draft_discarded', 'knowledge_version', v_id, '{}'::jsonb);
  return true;
end;
$$;

-- ---------------------------------------------------------------- knowledge_publish (owner only)
create or replace function public.knowledge_publish(p_tenant_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_draft public.knowledge_versions;
  v_old uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('knowledge:' || p_tenant_id::text, 0));
  select * into v_draft from public.knowledge_versions k
  where k.tenant_id = p_tenant_id and k.status = 'draft' for update;
  if not found then
    raise exception 'no_draft' using errcode = 'P0002';
  end if;
  perform private.knowledge_validate(v_draft.content);

  update public.knowledge_versions set status = 'archived'
  where tenant_id = p_tenant_id and status = 'published'
  returning id into v_old;
  update public.knowledge_versions
  set status = 'published', published_at = now(), published_by = v_uid
  where id = v_draft.id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'knowledge.published', 'knowledge_version', v_draft.id,
    jsonb_build_object('version', v_draft.version, 'replaced', v_old));
  return v_draft.version;
end;
$$;

-- ---------------------------------------------------------------- knowledge_restore
-- Copies an old version into a new draft. Publishing it sets published_at = now(), so every translation whose
-- English still matches is served again. It never overwrites a draft that exists.
create or replace function public.knowledge_restore(p_tenant_id uuid, p_version integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_src public.knowledge_versions;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('knowledge:' || p_tenant_id::text, 0));
  if exists (select 1 from public.knowledge_versions k where k.tenant_id = p_tenant_id and k.status = 'draft') then
    raise exception 'draft_exists' using errcode = '55000';
  end if;
  select * into v_src from public.knowledge_versions k
  where k.tenant_id = p_tenant_id and k.version = p_version and k.status <> 'draft';
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  insert into public.knowledge_versions (tenant_id, version, status, content, restored_from, created_by, updated_by)
  values (p_tenant_id,
          (select max(k.version) from public.knowledge_versions k where k.tenant_id = p_tenant_id) + 1,
          'draft', v_src.content, v_src.version, v_uid, v_uid)
  returning id into v_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'knowledge.restored', 'knowledge_version', v_id,
    jsonb_build_object('from_version', v_src.version));
  return v_id;
end;
$$;

-- ---------------------------------------------------------------- knowledge_translation_review
-- A person reviewed the Spanish for the English text they saw. The hash is recomputed here from the DRAFT, so a
-- stale or forged hash, an unknown path and a missing draft all give the same answer (L-035).
create or replace function public.knowledge_translation_review(p_tenant_id uuid, p_path text, p_en_sha256 text, p_es_text text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_draft public.knowledge_versions;
  v_en text;
  v_es text;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  v_es := private.clean_text(p_es_text, 600);
  if v_es is null then
    raise exception 'translation text is required' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('knowledge:' || p_tenant_id::text, 0));
  select * into v_draft from public.knowledge_versions k
  where k.tenant_id = p_tenant_id and k.status = 'draft' for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  v_en := private.knowledge_text_at(v_draft.content, p_path);
  if v_en is null
     or p_en_sha256 is distinct from encode(sha256(convert_to(v_en, 'UTF8')), 'hex')
     or char_length(v_es) > private.knowledge_path_max(p_path) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  insert into public.knowledge_translations (tenant_id, path, en_sha256, es_text, reviewed_by)
  values (p_tenant_id, p_path, p_en_sha256, v_es, v_uid)
  returning id into v_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'knowledge.translation_reviewed', 'knowledge_translation', v_id,
    jsonb_build_object('path', p_path, 'version', v_draft.version));
  return v_id;
end;
$$;

-- ---------------------------------------------------------------- prices
-- p_rule keys: id (optional), service_key, label, label_es, unit, min_cents, max_cents, min_quantity, max_quantity,
-- assumptions, assumptions_es, valid_from, valid_to. Always lands as a draft: the id of a draft updates it in place;
-- the id of an approved or retired rule starts a new draft from the changed values (an approved rule never changes).
create or replace function public.pricing_rule_save(p_tenant_id uuid, p_rule jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_from uuid;
  v_old public.pricing_rules;
  v_in_place boolean := false;
  v_id uuid;
  v_key text;
  v_label text;
  v_label_es text;
  v_unit text;
  v_min bigint;
  v_max bigint;
  v_qmin numeric;
  v_qmax numeric;
  v_ass text;
  v_ass_es text;
  v_vfrom date;
  v_vto date;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_rule is null or jsonb_typeof(p_rule) <> 'object' then
    raise exception 'invalid_rule' using errcode = '22023';
  end if;
  begin
    v_from := nullif(p_rule ->> 'id', '')::uuid;
    v_key := p_rule ->> 'service_key';
    v_label := private.clean_text(p_rule ->> 'label', 120);
    v_label_es := private.clean_text(p_rule ->> 'label_es', 120);
    v_unit := p_rule ->> 'unit';
    v_min := (p_rule ->> 'min_cents')::bigint;
    v_max := (p_rule ->> 'max_cents')::bigint;
    v_qmin := nullif(p_rule ->> 'min_quantity', '')::numeric;
    v_qmax := nullif(p_rule ->> 'max_quantity', '')::numeric;
    v_ass := private.clean_text(p_rule ->> 'assumptions', 400);
    v_ass_es := private.clean_text(p_rule ->> 'assumptions_es', 400);
    v_vfrom := (p_rule ->> 'valid_from')::date;
    v_vto := nullif(p_rule ->> 'valid_to', '')::date;
  exception when others then
    raise exception 'invalid_rule' using errcode = '22023';
  end;
  if v_label is null or v_key is null or v_unit is null or v_min is null or v_max is null or v_vfrom is null then
    raise exception 'invalid_rule' using errcode = '22023';
  end if;

  if v_from is not null then
    select * into v_old from public.pricing_rules r where r.id = v_from and r.tenant_id = p_tenant_id for update;
    if not found then
      raise exception 'not_found' using errcode = 'P0002';
    end if;
    v_in_place := v_old.status = 'draft';
  end if;
  if v_in_place then
    update public.pricing_rules
    set service_key = v_key, label = v_label, label_es = v_label_es, unit = v_unit, min_cents = v_min, max_cents = v_max,
        min_quantity = v_qmin, max_quantity = v_qmax, assumptions = v_ass, assumptions_es = v_ass_es,
        valid_from = v_vfrom, valid_to = v_vto
    where id = v_from and tenant_id = p_tenant_id;
    v_id := v_from;
  else
    insert into public.pricing_rules (tenant_id, service_key, label, label_es, unit, min_cents, max_cents, min_quantity,
      max_quantity, assumptions, assumptions_es, valid_from, valid_to, status, created_by)
    values (p_tenant_id, v_key, v_label, v_label_es, v_unit, v_min, v_max, v_qmin, v_qmax, v_ass, v_ass_es,
      v_vfrom, v_vto, 'draft', v_uid)
    returning id into v_id;
  end if;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'pricing_rule.saved', 'pricing_rule', v_id,
    jsonb_build_object('from_rule', v_from, 'service_key', v_key));
  return v_id;
end;
$$;

create or replace function public.pricing_rule_approve(p_tenant_id uuid, p_rule_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_rule public.pricing_rules;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select * into v_rule from public.pricing_rules r where r.id = p_rule_id and r.tenant_id = p_tenant_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_rule.status = 'approved' then
    return true;
  end if;
  if v_rule.status <> 'draft' then
    raise exception 'not_draft' using errcode = '55000';
  end if;
  update public.pricing_rules set status = 'approved', approved_by = v_uid, approved_at = now()
  where id = p_rule_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'pricing_rule.approved', 'pricing_rule', p_rule_id,
    jsonb_build_object('service_key', v_rule.service_key));
  return true;
end;
$$;

create or replace function public.pricing_rule_retire(p_tenant_id uuid, p_rule_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_rule public.pricing_rules;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select * into v_rule from public.pricing_rules r where r.id = p_rule_id and r.tenant_id = p_tenant_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_rule.status = 'retired' then
    return true;
  end if;
  update public.pricing_rules set status = 'retired' where id = p_rule_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'pricing_rule.retired', 'pricing_rule', p_rule_id,
    jsonb_build_object('from', v_rule.status));
  return true;
end;
$$;

-- ---------------------------------------------------------------- transfer destinations and phone numbers (owner only for transfers)
create or replace function public.transfer_destination_save(p_tenant_id uuid, p_label text, p_phone_e164 text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_label text;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  v_label := private.clean_text(p_label, 80);
  if v_label is null or p_phone_e164 is null or p_phone_e164 !~ '^\+[1-9][0-9]{6,14}$' then
    raise exception 'invalid_destination' using errcode = '22023';
  end if;
  insert into public.transfer_destinations (tenant_id, label, phone_e164) values (p_tenant_id, v_label, p_phone_e164)
  on conflict (tenant_id, phone_e164) do update set label = excluded.label, active = true
  returning id into v_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'transfer_destination.saved', 'transfer_destination', v_id, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function public.transfer_destination_set_active(p_tenant_id uuid, p_id uuid, p_active boolean)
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
  if not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_active is null then
    raise exception 'invalid_destination' using errcode = '22023';
  end if;
  update public.transfer_destinations set active = p_active where id = p_id and tenant_id = p_tenant_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'transfer_destination.set_active', 'transfer_destination', p_id,
    jsonb_build_object('active', p_active));
  return true;
end;
$$;

-- Members save the public number, carrier and note. forwarding_did (our DID) is never written here: only the
-- service role sets it (phone_number_set_forwarding_service). A number another tenant holds is refused with an
-- answer that does not say who holds it.
create or replace function public.phone_number_save(
  p_tenant_id uuid, p_public_number text, p_carrier text, p_note text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_carrier text;
  v_note text;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  v_carrier := private.clean_text(p_carrier, 80);
  v_note := private.clean_text(p_note, 300);
  if p_public_number is null or p_public_number !~ '^\+[1-9][0-9]{6,14}$' then
    raise exception 'invalid_number' using errcode = '22023';
  end if;
  -- One of our forwarding numbers is never a customer's public number (any tenant's).
  if exists (select 1 from public.phone_numbers p where p.forwarding_did = p_public_number) then
    raise exception 'number_unavailable' using errcode = '22023';
  end if;
  begin
    insert into public.phone_numbers (tenant_id, public_number, carrier, note)
    values (p_tenant_id, p_public_number, v_carrier, v_note)
    on conflict (tenant_id, public_number) do update set carrier = excluded.carrier, note = excluded.note
    returning id into v_id;
  exception when unique_violation then
    raise exception 'number_unavailable' using errcode = '22023';
  end;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'phone_number.saved', 'phone_number', v_id, '{}'::jsonb);
  return v_id;
end;
$$;

-- Service role only: sets our forwarding number on a number the tenant already saved.
create or replace function public.phone_number_set_forwarding_service(p_tenant_id uuid, p_public_number text, p_forwarding_did text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_forwarding_did is null or p_forwarding_did !~ '^\+[1-9][0-9]{6,14}$' then
    raise exception 'invalid_number' using errcode = '22023';
  end if;
  if exists (select 1 from public.phone_numbers p where p.public_number = p_forwarding_did) then
    raise exception 'number_unavailable' using errcode = '22023';
  end if;
  begin
    update public.phone_numbers set forwarding_did = p_forwarding_did
    where tenant_id = p_tenant_id and public_number = p_public_number
    returning id into v_id;
  exception when unique_violation then
    raise exception 'number_unavailable' using errcode = '22023';
  end;
  if v_id is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  perform private.write_audit(p_tenant_id, null, 'service', 'phone_number.forwarding_set', 'phone_number', v_id, '{}'::jsonb);
  return v_id;
end;
$$;

-- ---------------------------------------------------------------- agent_release_approve (owner or platform admin)
create or replace function public.agent_release_approve(p_tenant_id uuid, p_release_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_owner boolean;
  v_rel public.agent_releases;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  v_owner := private.has_role(p_tenant_id, array['owner']::public.member_role[]);
  if not v_owner and not private.is_platform_admin() then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select * into v_rel from public.agent_releases r where r.id = p_release_id and r.tenant_id = p_tenant_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_rel.status in ('approved', 'published') then
    return true;
  end if;
  if v_rel.status <> 'draft' then
    raise exception 'not_pending' using errcode = '55000';
  end if;
  update public.agent_releases set status = 'approved', approved_by = v_uid, approved_at = now()
  where id = p_release_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, case when v_owner then 'user' else 'platform_admin' end,
    'agent_release.approved', 'agent_release', p_release_id, '{}'::jsonb);
  return true;
end;
$$;

-- ================================================================ service-role functions
-- All raise 22023 on malformed input. They are the only writers the tool runtime and ingest use.

-- ---------------------------------------------------------------- tool credentials
create or replace function public.tool_credential_lookup_service(p_agent_id uuid)
returns table (tenant_id uuid, secret_hash text, revoked boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select c.tenant_id, c.secret_hash, c.revoked
  from public.tool_credentials c
  where c.agent_id = p_agent_id
  order by c.seq desc;
$$;

-- Revokes every older key of the agent and adds the new hash in one transaction. Only the hash is stored.
create or replace function public.tool_credential_rotate_service(p_tenant_id uuid, p_agent_id uuid, p_secret_hash text, p_actor uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_secret_hash is null or p_secret_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_hash' using errcode = '22023';
  end if;
  perform 1 from public.agents a where a.id = p_agent_id and a.tenant_id = p_tenant_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  update public.tool_credentials set revoked = true
  where tenant_id = p_tenant_id and agent_id = p_agent_id and not revoked;
  insert into public.tool_credentials (tenant_id, agent_id, secret_hash, created_by)
  values (p_tenant_id, p_agent_id, p_secret_hash, p_actor)
  returning id into v_id;
  perform private.write_audit(p_tenant_id, p_actor, case when p_actor is null then 'service' else 'user' end,
    'tool_credential.rotated', 'agent', p_agent_id, jsonb_build_object('credential_id', v_id));
  return v_id;
end;
$$;

-- ---------------------------------------------------------------- tool calls
-- Starts a call record, or finds the one for the same key. existing_result is null while that call is unfinished;
-- is_new is true only for the call that inserted the row (a repeat of an unfinished call answers pending).
create or replace function public.tool_call_begin_service(
  p_tenant_id uuid, p_conversation_id text, p_tool text, p_request_key text, p_lang text, p_topic text)
returns table (id uuid, existing_result jsonb, is_new boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_id uuid;
begin
  if p_conversation_id is null or char_length(p_conversation_id) not between 1 and 200
     or p_request_key is null or char_length(p_request_key) not between 1 and 200
     or p_tool is null or p_tool not in ('knowledge', 'pricing', 'lead', 'callback', 'emergency')
     or p_lang is null or p_lang not in ('en', 'es') then
    raise exception 'invalid_tool_call' using errcode = '22023';
  end if;
  insert into public.tool_calls as t (tenant_id, provider_conversation_id, tool, request_key, lang, topic)
  values (p_tenant_id, p_conversation_id, p_tool, p_request_key, p_lang, left(p_topic, 40))
  on conflict (tenant_id, provider_conversation_id, tool, request_key) do nothing
  returning t.id into v_id;
  if v_id is not null then
    return query select v_id, null::jsonb, true;
    return;
  end if;
  return query
    select t.id, t.result, false from public.tool_calls t
    where t.tenant_id = p_tenant_id and t.provider_conversation_id = p_conversation_id
      and t.tool = p_tool and t.request_key = p_request_key;
end;
$$;

create or replace function public.tool_call_finish_service(
  p_tenant_id uuid, p_id uuid, p_status text, p_reason text, p_result jsonb, p_duration_ms integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_status is null or p_status not in ('ok', 'unavailable', 'needs_info', 'pending', 'error') then
    raise exception 'invalid_tool_call' using errcode = '22023';
  end if;
  update public.tool_calls
  set status = p_status, reason = left(p_reason, 40), result = p_result,
      duration_ms = greatest(p_duration_ms, 0), completed_at = now()
  where id = p_id and tenant_id = p_tenant_id and completed_at is null;
end;
$$;

-- Sticky Spanish: 'es' once any call of the conversation was made with lang es, else null.
create or replace function public.tool_conversation_lang_service(p_tenant_id uuid, p_conversation_id text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case when exists (
    select 1 from public.tool_calls t
    where t.tenant_id = p_tenant_id and t.provider_conversation_id = p_conversation_id and t.lang = 'es'
  ) then 'es' else null end;
$$;

-- ---------------------------------------------------------------- lead_upsert_for_conversation_service
-- p_fields keys: name, callback_e164, email, address (contact); scope, site_address, timeline, budget_note (job).
-- One job per (tenant, conversation). A later call fills values and never erases one with null. The contact is the
-- one for the caller number, or the callback number when the caller number is withheld, found or created the way
-- link_call_contact does it. Returns the job id, or null when there is no number to make a contact from.
create or replace function public.lead_upsert_for_conversation_service(
  p_tenant_id uuid, p_conversation_id text, p_caller_e164 text, p_fields jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_f jsonb := coalesce(p_fields, '{}'::jsonb);
  v_phone text;
  v_name text;
  v_email text;
  v_address text;
  v_scope text;
  v_site text;
  v_timeline text;
  v_budget text;
  v_contact uuid;
  v_lead_id uuid;
  v_lead public.leads;
  v_call uuid;
  v_created boolean := false;
begin
  if p_conversation_id is null or char_length(p_conversation_id) not between 1 and 200 or jsonb_typeof(v_f) <> 'object' then
    raise exception 'invalid_lead' using errcode = '22023';
  end if;
  v_phone := case when p_caller_e164 ~ '^\+[1-9][0-9]{6,14}$' then p_caller_e164
                  when (v_f ->> 'callback_e164') ~ '^\+[1-9][0-9]{6,14}$' then v_f ->> 'callback_e164'
                  else null end;
  v_name := private.clean_text(v_f ->> 'name', 120);
  v_email := private.clean_text(v_f ->> 'email', 254);
  if v_email is not null and v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    v_email := null;
  end if;
  v_address := private.clean_text(v_f ->> 'address', 300);
  v_scope := private.clean_text(v_f ->> 'scope', 2000);
  v_site := private.clean_text(v_f ->> 'site_address', 300);
  v_timeline := private.clean_text(v_f ->> 'timeline', 200);
  v_budget := private.clean_text(v_f ->> 'budget_note', 200);

  select l.id into v_lead_id from public.leads l
  where l.tenant_id = p_tenant_id and l.source_conversation_id = p_conversation_id;

  if v_lead_id is null then
    if v_phone is null then
      return null;
    end if;
    v_contact := private.conversation_contact(p_tenant_id, v_phone);
    if v_contact is null then
      return null;
    end if;
    select c.id into v_call from public.calls c
    where c.tenant_id = p_tenant_id and c.provider = 'phonic' and c.provider_conversation_id = p_conversation_id;
    insert into public.leads (tenant_id, contact_id, source_call_id, source_conversation_id, scope, site_address, timeline, budget_note)
    values (p_tenant_id, v_contact, v_call, p_conversation_id, v_scope, v_site, v_timeline, v_budget)
    on conflict (tenant_id, source_conversation_id) where source_conversation_id is not null do nothing
    returning id into v_lead_id;
    if v_lead_id is not null then
      v_created := true;
      perform private.add_event(p_tenant_id, v_contact, v_lead_id, 'job_created', null,
        jsonb_build_object('lead_id', v_lead_id), null);
    else
      select l.id into v_lead_id from public.leads l
      where l.tenant_id = p_tenant_id and l.source_conversation_id = p_conversation_id;
    end if;
  end if;

  v_lead := private.lock_lead(p_tenant_id, v_lead_id);
  if v_lead.id is null then
    raise exception 'job moved, retry' using errcode = '40001';
  end if;
  if not v_created then
    update public.leads
    set scope = coalesce(v_scope, scope), site_address = coalesce(v_site, site_address),
        timeline = coalesce(v_timeline, timeline), budget_note = coalesce(v_budget, budget_note)
    where id = v_lead_id and tenant_id = p_tenant_id;
  end if;
  -- What the caller told us fills blanks on the customer; it never replaces what a person typed.
  update public.contacts
  set name = coalesce(name, v_name), email = coalesce(email, v_email), address = coalesce(address, v_address)
  where id = v_lead.contact_id and tenant_id = p_tenant_id
    and ((name is null and v_name is not null) or (email is null and v_email is not null) or (address is null and v_address is not null));
  perform private.write_audit(p_tenant_id, null, 'service', 'lead.conversation_upserted', 'lead', v_lead_id,
    jsonb_build_object('created', v_created));
  return v_lead_id;
end;
$$;

-- ---------------------------------------------------------------- intents
-- One callback request per conversation; a later call fills what is missing. When a callback number is given the
-- job exists too, so "Call back" has somewhere to land. Returns true when the request is new.
create or replace function public.callback_request_service(
  p_tenant_id uuid, p_conversation_id text, p_reason text, p_best_time text, p_callback_e164 text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new boolean;
  v_phone text;
begin
  if p_conversation_id is null or char_length(p_conversation_id) not between 1 and 200 then
    raise exception 'invalid_intent' using errcode = '22023';
  end if;
  v_phone := case when p_callback_e164 ~ '^\+[1-9][0-9]{6,14}$' then p_callback_e164 else null end;
  insert into public.conversation_intents as i (tenant_id, provider_conversation_id, call_id, kind, reason, best_time, callback_e164)
  values (p_tenant_id, p_conversation_id,
          (select c.id from public.calls c where c.tenant_id = p_tenant_id and c.provider = 'phonic' and c.provider_conversation_id = p_conversation_id),
          'callback', private.clean_text(p_reason, 300), private.clean_text(p_best_time, 100), v_phone)
  on conflict (tenant_id, provider_conversation_id) where kind = 'callback' do update
    set reason = coalesce(excluded.reason, i.reason), best_time = coalesce(excluded.best_time, i.best_time),
        callback_e164 = coalesce(excluded.callback_e164, i.callback_e164)
  returning (xmax = 0) into v_new;
  if v_phone is not null then
    perform public.lead_upsert_for_conversation_service(p_tenant_id, p_conversation_id, null, jsonb_build_object('callback_e164', v_phone));
  end if;
  if v_new then
    perform private.write_audit(p_tenant_id, null, 'service', 'intent.callback_requested', 'conversation', null, '{}'::jsonb);
  end if;
  return v_new;
end;
$$;

-- One urgent intent per (conversation, reason). Returns true when new.
create or replace function public.urgent_intent_service(p_tenant_id uuid, p_conversation_id text, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_conversation_id is null or char_length(p_conversation_id) not between 1 and 200
     or p_reason is null or p_reason not in ('gas_smell', 'carbon_monoxide', 'caller_emergency') then
    raise exception 'invalid_intent' using errcode = '22023';
  end if;
  insert into public.conversation_intents (tenant_id, provider_conversation_id, call_id, kind, reason)
  values (p_tenant_id, p_conversation_id,
          (select c.id from public.calls c where c.tenant_id = p_tenant_id and c.provider = 'phonic' and c.provider_conversation_id = p_conversation_id),
          'urgent', p_reason)
  on conflict (tenant_id, provider_conversation_id, reason) where kind = 'urgent' do nothing
  returning id into v_id;
  if v_id is null then
    return false;
  end if;
  perform private.write_audit(p_tenant_id, null, 'service', 'intent.urgent_recorded', 'conversation', null,
    jsonb_build_object('reason', p_reason));
  return true;
end;
$$;

-- ---------------------------------------------------------------- agent_release_create_service
create or replace function public.agent_release_create_service(
  p_tenant_id uuid, p_agent_id uuid, p_knowledge_version_id uuid, p_config jsonb,
  p_fixed_lines_sha256 text, p_fixed_lines jsonb, p_spanish_coverage jsonb, p_additional_languages text[])
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.agent_releases (tenant_id, agent_id, knowledge_version_id, config, fixed_lines_sha256, fixed_lines,
    spanish_coverage, additional_languages)
  values (p_tenant_id, p_agent_id, p_knowledge_version_id, p_config, p_fixed_lines_sha256, p_fixed_lines,
    p_spanish_coverage, coalesce(p_additional_languages, '{}'))
  returning id into v_id;
  perform private.write_audit(p_tenant_id, null, 'service', 'agent_release.created', 'agent_release', v_id,
    jsonb_build_object('languages', coalesce(p_additional_languages, '{}')));
  return v_id;
end;
$$;

-- ---------------------------------------------------------------- link_conversation_artifacts_service
-- Called by the inbox worker right after link_call_contact. Everything comes from OUR rows (L-019): tool_calls,
-- intents and jobs of this tenant with this conversation id; never the model summary. Safe to run again.
--  * language: any es call -> es; else any en call -> en; none -> null.
--  * urgency: urgent once an urgent intent exists (never lowered).
--  * disposition, only while the call is unknown or transferred: callback > lead > transferred > info_only.
--    info_only needs a knowledge or pricing answer that was served (status ok), so a Spanish call that only got
--    "no translation" stays unknown.
--  * callback: follow_up needs_action (from none) and "Call back", due today in the business's time zone, on the
--    job when its next step is empty.
-- Lock order: jobs (contact, then job) before the call row, as everywhere else.
create or replace function public.link_conversation_artifacts_service(p_tenant_id uuid, p_call_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv text;
  v_call public.calls;
  v_lead_id uuid;
  v_contact uuid;
  v_tz text;
  v_today date;
  v_lang text;
  v_urgent boolean;
  v_callback boolean;
  v_has_lead boolean;
  v_answered boolean;
  v_disp text;
  v_follow text;
  v_rows integer;
  v_steps integer := 0;
begin
  select c.provider_conversation_id into v_conv from public.calls c where c.id = p_call_id and c.tenant_id = p_tenant_id;
  if not found then
    return false;
  end if;

  for v_lead_id in
    select l.id from public.leads l
    where l.tenant_id = p_tenant_id and l.source_conversation_id = v_conv order by l.id
  loop
    perform private.lock_lead(p_tenant_id, v_lead_id);
  end loop;
  select * into v_call from public.calls c where c.id = p_call_id and c.tenant_id = p_tenant_id for update;
  if not found then
    return false;
  end if;

  update public.conversation_intents set call_id = p_call_id
  where tenant_id = p_tenant_id and provider_conversation_id = v_conv and call_id is null;
  update public.leads set source_call_id = p_call_id
  where tenant_id = p_tenant_id and source_conversation_id = v_conv and source_call_id is null;

  select case when coalesce(bool_or(t.lang = 'es'), false) then 'es'
              when coalesce(bool_or(t.lang = 'en'), false) then 'en' end
  into v_lang
  from public.tool_calls t where t.tenant_id = p_tenant_id and t.provider_conversation_id = v_conv;
  select coalesce(bool_or(i.kind = 'urgent'), false), coalesce(bool_or(i.kind = 'callback'), false)
  into v_urgent, v_callback
  from public.conversation_intents i where i.tenant_id = p_tenant_id and i.provider_conversation_id = v_conv;
  v_has_lead := exists (select 1 from public.leads l where l.tenant_id = p_tenant_id and l.source_conversation_id = v_conv);
  v_answered := exists (select 1 from public.tool_calls t
                        where t.tenant_id = p_tenant_id and t.provider_conversation_id = v_conv
                          and t.tool in ('knowledge', 'pricing') and t.status = 'ok');

  v_disp := v_call.disposition;
  if v_call.disposition in ('unknown', 'transferred') then
    if v_callback then
      v_disp := 'callback_requested';
    elsif v_has_lead then
      v_disp := 'lead_captured';
    elsif v_call.disposition = 'unknown' and v_answered then
      v_disp := 'info_only';
    end if;
  end if;
  v_follow := v_call.follow_up_status;
  if v_callback and v_follow = 'none' then
    v_follow := 'needs_action';
  end if;

  update public.calls
  set language = v_lang,
      urgency = case when v_urgent then 'urgent' else urgency end,
      disposition = v_disp,
      follow_up_status = v_follow
  where id = p_call_id and tenant_id = p_tenant_id
    and (language, urgency, disposition, follow_up_status)
        is distinct from (v_lang, case when v_urgent then 'urgent' else v_call.urgency end, v_disp, v_follow);
  get diagnostics v_rows = row_count;

  if v_callback then
    select t.timezone into v_tz from public.tenants t where t.id = p_tenant_id;
    v_today := (now() at time zone coalesce(v_tz, 'UTC'))::date;
    for v_lead_id, v_contact in
      select l.id, l.contact_id from public.leads l
      where l.tenant_id = p_tenant_id and l.source_conversation_id = v_conv
        and l.closed_at is null and coalesce(btrim(l.next_step), '') = ''
      order by l.id
    loop
      update public.leads set next_step = 'Call back', next_step_due = v_today
      where id = v_lead_id and tenant_id = p_tenant_id;
      perform private.add_event(p_tenant_id, v_contact, v_lead_id, 'next_step_set', null,
        jsonb_build_object('due', v_today, 'cleared', false), null);
      v_steps := v_steps + 1;
    end loop;
  end if;

  if v_rows > 0 or v_steps > 0 then
    perform private.write_audit(p_tenant_id, null, 'service', 'call.artifacts_linked', 'call', p_call_id,
      jsonb_build_object('language', v_lang, 'disposition', v_disp, 'urgent', v_urgent, 'next_steps', v_steps));
  end if;
  return true;
end;
$$;

-- ---------------------------------------------------------------- grants
revoke all on function public.knowledge_draft_save(uuid, jsonb, integer) from public, anon;
revoke all on function public.knowledge_draft_discard(uuid) from public, anon;
revoke all on function public.knowledge_publish(uuid) from public, anon;
revoke all on function public.knowledge_restore(uuid, integer) from public, anon;
revoke all on function public.knowledge_translation_review(uuid, text, text, text) from public, anon;
revoke all on function public.pricing_rule_save(uuid, jsonb) from public, anon;
revoke all on function public.pricing_rule_approve(uuid, uuid) from public, anon;
revoke all on function public.pricing_rule_retire(uuid, uuid) from public, anon;
revoke all on function public.transfer_destination_save(uuid, text, text) from public, anon;
revoke all on function public.transfer_destination_set_active(uuid, uuid, boolean) from public, anon;
revoke all on function public.phone_number_save(uuid, text, text, text) from public, anon;
revoke all on function public.agent_release_approve(uuid, uuid) from public, anon;
grant execute on function public.knowledge_draft_save(uuid, jsonb, integer) to authenticated;
grant execute on function public.knowledge_draft_discard(uuid) to authenticated;
grant execute on function public.knowledge_publish(uuid) to authenticated;
grant execute on function public.knowledge_restore(uuid, integer) to authenticated;
grant execute on function public.knowledge_translation_review(uuid, text, text, text) to authenticated;
grant execute on function public.pricing_rule_save(uuid, jsonb) to authenticated;
grant execute on function public.pricing_rule_approve(uuid, uuid) to authenticated;
grant execute on function public.pricing_rule_retire(uuid, uuid) to authenticated;
grant execute on function public.transfer_destination_save(uuid, text, text) to authenticated;
grant execute on function public.transfer_destination_set_active(uuid, uuid, boolean) to authenticated;
grant execute on function public.phone_number_save(uuid, text, text, text) to authenticated;
grant execute on function public.agent_release_approve(uuid, uuid) to authenticated;

revoke all on function public.tool_credential_lookup_service(uuid) from public, anon, authenticated;
revoke all on function public.tool_credential_rotate_service(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.tool_call_begin_service(uuid, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.tool_call_finish_service(uuid, uuid, text, text, jsonb, integer) from public, anon, authenticated;
revoke all on function public.tool_conversation_lang_service(uuid, text) from public, anon, authenticated;
revoke all on function public.lead_upsert_for_conversation_service(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.callback_request_service(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.urgent_intent_service(uuid, text, text) from public, anon, authenticated;
revoke all on function public.agent_release_create_service(uuid, uuid, uuid, jsonb, text, jsonb, jsonb, text[]) from public, anon, authenticated;
revoke all on function public.link_conversation_artifacts_service(uuid, uuid) from public, anon, authenticated;
revoke all on function public.phone_number_set_forwarding_service(uuid, text, text) from public, anon, authenticated;
grant execute on function public.phone_number_set_forwarding_service(uuid, text, text) to service_role;
grant execute on function public.tool_credential_lookup_service(uuid) to service_role;
grant execute on function public.tool_credential_rotate_service(uuid, uuid, text, uuid) to service_role;
grant execute on function public.tool_call_begin_service(uuid, text, text, text, text, text) to service_role;
grant execute on function public.tool_call_finish_service(uuid, uuid, text, text, jsonb, integer) to service_role;
grant execute on function public.tool_conversation_lang_service(uuid, text) to service_role;
grant execute on function public.lead_upsert_for_conversation_service(uuid, text, text, jsonb) to service_role;
grant execute on function public.callback_request_service(uuid, text, text, text, text) to service_role;
grant execute on function public.urgent_intent_service(uuid, text, text) to service_role;
grant execute on function public.agent_release_create_service(uuid, uuid, uuid, jsonb, text, jsonb, jsonb, text[]) to service_role;
grant execute on function public.link_conversation_artifacts_service(uuid, uuid) to service_role;
