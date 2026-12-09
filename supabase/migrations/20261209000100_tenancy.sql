-- A04 | Tenancy foundation: tenants, memberships, roles, platform admins, audit log,
-- private recordings bucket. Requirements: SRS-11, SRS-16. Design: docs/03-data.md, docs/14-sds.md.
--
-- Invariants:
--  * Every business row carries tenant_id; children reference parents by (tenant_id, id)
--    so a row can never point at another tenant's record.
--  * RLS decides access from auth.uid() + active membership, never from request bodies.
--  * Membership and tenant writes go through server code (service role) after an explicit
--    role check and an audit entry; clients get read access only.
--  * Helper functions live in schema "private" (not exposed by the Data API).

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- ---------------------------------------------------------------- types
create type public.member_role as enum ('owner', 'manager', 'staff');
create type public.tenant_status as enum ('onboarding', 'active', 'suspended');

-- ---------------------------------------------------------------- helpers
create or replace function private.is_valid_timezone(tz text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from pg_catalog.pg_timezone_names where name = tz);
$$;

create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------- tenants
create table public.tenants (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{2,47}$'),
  name text not null check (char_length(name) between 1 and 200),
  timezone text not null default 'America/New_York'
    check (private.is_valid_timezone(timezone)),
  status public.tenant_status not null default 'onboarding',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger tenants_updated_at before update on public.tenants
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- memberships
create table public.memberships (
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.member_role not null,
  active boolean not null default true,
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, user_id)
);
create index memberships_user_idx on public.memberships (user_id) where active;
create trigger memberships_updated_at before update on public.memberships
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- platform admins
-- Separate permission boundary (SRS-14). Granting is an operator action, never self-service.
create table public.platform_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- access helpers
create or replace function private.is_member(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    join public.tenants t on t.id = m.tenant_id
    where m.tenant_id = p_tenant_id
      and m.user_id = (select auth.uid())
      and m.active
      and t.status <> 'suspended'
  );
$$;

create or replace function private.has_role(p_tenant_id uuid, p_roles public.member_role[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    join public.tenants t on t.id = m.tenant_id
    where m.tenant_id = p_tenant_id
      and m.user_id = (select auth.uid())
      and m.active
      and m.role = any (p_roles)
      and t.status <> 'suspended'
  );
$$;

create or replace function private.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.platform_admins a where a.user_id = (select auth.uid())
  );
$$;

-- Parses the first path segment of a storage object as a tenant uuid; null if malformed.
create or replace function private.object_tenant_id(p_name text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
declare
  seg text := split_part(p_name, '/', 1);
begin
  if seg ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return seg::uuid;
  end if;
  return null;
end;
$$;

revoke all on all functions in schema private from public;
grant execute on function private.is_member(uuid) to authenticated, service_role;
grant execute on function private.has_role(uuid, public.member_role[]) to authenticated, service_role;
grant execute on function private.is_platform_admin() to authenticated, service_role;
grant execute on function private.object_tenant_id(text) to authenticated, service_role;
grant execute on function private.is_valid_timezone(text) to authenticated, service_role;

-- ---------------------------------------------------------------- audit log (append-only)
create table public.audit_log (
  id bigint generated always as identity primary key,
  tenant_id uuid references public.tenants (id) on delete cascade,
  actor_user_id uuid references auth.users (id) on delete set null,
  actor_kind text not null check (actor_kind in ('user', 'platform_admin', 'service', 'provider')),
  action text not null check (char_length(action) between 1 and 100),
  resource_type text not null check (char_length(resource_type) between 1 and 60),
  resource_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_log_tenant_created_idx on public.audit_log (tenant_id, created_at desc);

create or replace function private.audit_log_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'audit_log is append-only';
end;
$$;
create trigger audit_log_no_update before update or delete on public.audit_log
  for each row execute function private.audit_log_immutable();

-- ---------------------------------------------------------------- RLS
alter table public.tenants enable row level security;
alter table public.memberships enable row level security;
alter table public.platform_admins enable row level security;
alter table public.audit_log enable row level security;

-- Clients read; they never write these tables directly.
revoke insert, update, delete on public.tenants, public.memberships, public.platform_admins,
  public.audit_log from anon, authenticated;
revoke all on public.tenants, public.memberships, public.platform_admins, public.audit_log from anon;

create policy tenants_select on public.tenants for select to authenticated
  using ((select private.is_member(id)) or (select private.is_platform_admin()));

-- A user sees their own memberships; owners and managers see their tenant's roster.
create policy memberships_select on public.memberships for select to authenticated
  using (
    user_id = (select auth.uid())
    or (select private.has_role(tenant_id, array['owner', 'manager']::public.member_role[]))
    or (select private.is_platform_admin())
  );

create policy platform_admins_select_self on public.platform_admins for select to authenticated
  using (user_id = (select auth.uid()));

create policy audit_log_select on public.audit_log for select to authenticated
  using (
    (tenant_id is not null
      and (select private.has_role(tenant_id, array['owner', 'manager']::public.member_role[])))
    or (select private.is_platform_admin())
  );

-- ---------------------------------------------------------------- recordings bucket
-- Private; object names are "<tenant_id>/<call_id>/<file>". Reads are granted to active
-- members of that tenant so the server can mint short-lived signed URLs with the USER's
-- client (RLS-checked). Writes are service-role only (no client policies).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recordings', 'recordings', false, 104857600,
        array['audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/ogg', 'audio/webm'])
on conflict (id) do update set public = false;

create policy recordings_member_read on storage.objects for select to authenticated
  using (
    bucket_id = 'recordings'
    and (select private.is_member(private.object_tenant_id(name)))
  );
