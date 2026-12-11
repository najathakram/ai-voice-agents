-- S6 B4 | Platform admin with MFA: the owner console reads and writes through audited functions.
-- Decision: factory/briefs/2026-12-11-s6/decision.md section 4. Requirements: SRS-14, docs/07-security.md:2.
--
-- Rules kept (RULES.md, L-010, L-017, L-035):
--  * `private.is_platform_admin()` is the ONE home of "is this person a platform admin right now": a platform_admins row,
--    an `aal2` session and a `totp` entry in the `amr` claim no older than 8 hours. Every existing admin policy
--    (tenants, memberships, audit_log) and every function below fails closed through it. A restrictive aal2 policy was
--    rejected: it would apply to every user of those tables;
--  * the grant is a service-only function that refuses a user with no verified TOTP factor. It is a function, not a
--    trigger, so a fixture that inserts into platform_admins directly (008) keeps working; clients cannot insert at all;
--  * every admin read and write is one SECURITY DEFINER function, audited with actor_kind platform_admin (reads too:
--    "Everything you open here is recorded."). Audit metadata holds ids and enum values only, never typed text;
--  * the tenant row is locked FIRST in the status change, then the caller is judged again and the status the screen
--    showed is compared (the tenants table has no version column; the status is the version of this write);
--  * below aal2, a stale totp, an unknown id and a caller who is not an admin all answer {error:'not_found'}.

-- ---------------------------------------------------------------- is_platform_admin
-- `amr` is an array of {method, timestamp} (Supabase JWT fields). The timestamp is read as Unix seconds and only when it
-- is 1 to 12 digits, so a millisecond value or text never passes and never raises. A timestamp more than 5 minutes in the
-- future is not trusted.
create or replace function private.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.platform_admins a where a.user_id = (select auth.uid()))
    and coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2'
    and exists (
      select 1
      from jsonb_array_elements(
        case when jsonb_typeof((select auth.jwt()) -> 'amr') = 'array' then (select auth.jwt()) -> 'amr' else '[]'::jsonb end
      ) as e
      where jsonb_typeof(e) = 'object'
        and e ->> 'method' = 'totp'
        and (case when (e ->> 'timestamp') ~ '^[0-9]{1,12}$' then to_timestamp((e ->> 'timestamp')::bigint) end)
            between now() - interval '8 hours' and now() + interval '5 minutes'
    );
$$;

-- ---------------------------------------------------------------- platform_admin_grant_service
-- Service only. Raises when the user does not exist or has no VERIFIED TOTP factor, so an admin row can never exist
-- before enrolment. Granting twice is a no-op (and is not audited twice).
create or replace function public.platform_admin_grant_service(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  if p_user_id is null or not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'unknown user' using errcode = '22023';
  end if;
  if not exists (
    select 1 from auth.mfa_factors f
    where f.user_id = p_user_id and f.factor_type = 'totp' and f.status = 'verified'
  ) then
    raise exception 'a platform admin needs a verified TOTP factor' using errcode = '23514';
  end if;
  insert into public.platform_admins (user_id) values (p_user_id) on conflict (user_id) do nothing;
  get diagnostics v_n = row_count;
  if v_n > 0 then
    perform private.write_audit(null, null, 'service', 'platform_admin.granted', 'platform_admin', p_user_id, '{}'::jsonb);
  end if;
  return jsonb_build_object('ok', true, 'granted', v_n > 0);
end;
$$;

-- ---------------------------------------------------------------- platform_access
-- What the /admin guard needs, from the one home of the rule: {admin_row, active}. Not audited (it is the guard, not a
-- page). A caller who has no admin row learns nothing else.
create or replace function public.platform_access()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'admin_row', exists (select 1 from public.platform_admins a where a.user_id = auth.uid()),
    'active', private.is_platform_admin());
end;
$$;

-- ---------------------------------------------------------------- platform_tenants_list / platform_tenant_get
-- Counts only: no member names, no emails, no call content. "answered" is the same rule the Today line and the strip use
-- (status completed and disposition not spam, started in the last 7 days).
create or replace function private.platform_tenant_row(p_tenant_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', t.id, 'name', t.name, 'slug', t.slug, 'timezone', t.timezone, 'status', t.status, 'created_at', t.created_at,
    'active_members', (select count(*)::int from public.memberships m where m.tenant_id = t.id and m.active),
    'active_owners', (select count(*)::int from public.memberships m where m.tenant_id = t.id and m.active and m.role = 'owner'),
    'open_invitations', (select count(*)::int from public.invitations i
                          where i.tenant_id = t.id and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()),
    'answered_7d', (select count(*)::int from public.calls c
                     where c.tenant_id = t.id and c.status = 'completed' and c.disposition <> 'spam'
                       and c.sort_at >= now() - interval '7 days'))
  from public.tenants t where t.id = p_tenant_id
$$;
revoke all on function private.platform_tenant_row(uuid) from public, anon, authenticated;
grant execute on function private.platform_tenant_row(uuid) to service_role;

create or replace function public.platform_tenants_list()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_rows jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  select coalesce(jsonb_agg(private.platform_tenant_row(t.id) order by t.created_at desc, t.id), '[]'::jsonb)
    into v_rows from public.tenants t;
  perform private.write_audit(null, v_uid, 'platform_admin', 'platform.tenants_listed', 'platform', null,
    jsonb_build_object('count', jsonb_array_length(v_rows)));
  return jsonb_build_object('ok', true, 'tenants', v_rows);
end;
$$;

create or replace function public.platform_tenant_get(p_tenant_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null or not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_row := private.platform_tenant_row(p_tenant_id);
  if v_row is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform private.write_audit(p_tenant_id, v_uid, 'platform_admin', 'platform.tenant_viewed', 'tenant', p_tenant_id, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'tenant', v_row);
end;
$$;

-- ---------------------------------------------------------------- platform_tenant_create
-- Answers {ok, tenant_id} or {error: not_found | invalid (+field) | slug_taken}. A new business starts as `onboarding`.
-- The first owner is invited afterwards through `invitation_create` (its platform branch).
create or replace function public.platform_tenant_create(p_name text, p_slug text, p_timezone text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_slug text := lower(btrim(coalesce(p_slug, '')));
  v_tz text := btrim(coalesce(p_timezone, ''));
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  if char_length(v_name) not between 1 and 200 then
    return jsonb_build_object('error', 'invalid', 'field', 'name');
  end if;
  if v_slug !~ '^[a-z0-9][a-z0-9-]{2,47}$' then
    return jsonb_build_object('error', 'invalid', 'field', 'slug');
  end if;
  if not private.is_valid_timezone(v_tz) then
    return jsonb_build_object('error', 'invalid', 'field', 'timezone');
  end if;
  begin
    insert into public.tenants (slug, name, timezone, status)
    values (v_slug, v_name, v_tz, 'onboarding')
    returning id into v_id;
  exception when unique_violation then
    return jsonb_build_object('error', 'slug_taken');
  end;
  perform private.write_audit(v_id, v_uid, 'platform_admin', 'platform.tenant_created', 'tenant', v_id,
    jsonb_build_object('status', 'onboarding'));
  return jsonb_build_object('ok', true, 'tenant_id', v_id);
end;
$$;

-- ---------------------------------------------------------------- platform_tenant_set_status
-- Suspend (to `suspended`) or resume (to `active`). `p_expected_status` is the status the screen showed: if the row has
-- moved on the answer is {error:'stale', status}. Answers {ok, status, previous_status} on success.
create or replace function public.platform_tenant_set_status(p_tenant_id uuid, p_status public.tenant_status, p_expected_status public.tenant_status)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_cur public.tenant_status;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null or p_status is null or p_expected_status is null or not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  -- Lock the tenant row first (L-017), then judge the caller again: the session may have aged while we waited.
  select t.status into v_cur from public.tenants t where t.id = p_tenant_id for update;
  if not found or not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_status not in ('suspended', 'active') then
    return jsonb_build_object('error', 'invalid');
  end if;
  if v_cur <> p_expected_status then
    return jsonb_build_object('error', 'stale', 'status', v_cur);
  end if;
  if v_cur = p_status then
    return jsonb_build_object('error', 'invalid');
  end if;
  update public.tenants set status = p_status where id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'platform_admin', 'platform.tenant_status_changed', 'tenant', p_tenant_id,
    jsonb_build_object('from', v_cur, 'to', p_status));
  return jsonb_build_object('ok', true, 'status', p_status, 'previous_status', v_cur);
end;
$$;

-- ---------------------------------------------------------------- grants
revoke all on function public.platform_admin_grant_service(uuid) from public, anon, authenticated;
grant execute on function public.platform_admin_grant_service(uuid) to service_role;

revoke all on function public.platform_access() from public, anon;
revoke all on function public.platform_tenants_list() from public, anon;
revoke all on function public.platform_tenant_get(uuid) from public, anon;
revoke all on function public.platform_tenant_create(text, text, text) from public, anon;
revoke all on function public.platform_tenant_set_status(uuid, public.tenant_status, public.tenant_status) from public, anon;
grant execute on function public.platform_access() to authenticated;
grant execute on function public.platform_tenants_list() to authenticated;
grant execute on function public.platform_tenant_get(uuid) to authenticated;
grant execute on function public.platform_tenant_create(text, text, text) to authenticated;
grant execute on function public.platform_tenant_set_status(uuid, public.tenant_status, public.tenant_status) to authenticated;
