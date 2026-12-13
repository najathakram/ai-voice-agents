-- S6 B4 (migration 20261213030000_platform_admin.sql): platform admin with MFA.
-- is_platform_admin needs the row, aal2 and a totp amr entry no older than 8 hours; the grant needs a verified factor;
-- tenant create and status change are audited and refused below aal2; nothing a platform admin reads is unrecorded.
-- Synthetic data only. One transaction; rolled back.
-- Note: now() is fixed inside a transaction, so token ages below are computed from it.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(81);

insert into auth.users (id, email, aud, role, raw_user_meta_data, email_confirmed_at) values
  ('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('aa000000-0000-4000-8000-0000000000a2', 'admin-member@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('aa000000-0000-4000-8000-0000000000a3', 'nofactor@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('aa000000-0000-4000-8000-0000000000a4', 'unverified@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('aa000000-0000-4000-8000-0000000000a5', 'owner-alpha@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('aa000000-0000-4000-8000-0000000000a6', 'staff-alpha@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('aa000000-0000-4000-8000-0000000000b1', 'owner-beta@synthetic.test', 'authenticated', 'authenticated', '{}', now());
insert into public.tenants (id, slug, name, status) values
  ('11111111-1111-4111-8111-1111111111a1', 'plat-alpha', 'Plat Alpha (synthetic)', 'active'),
  ('22222222-2222-4222-8222-2222222222b2', 'plat-beta', 'Plat Beta (synthetic)', 'active'),
  ('33333333-3333-4333-8333-3333333333c3', 'plat-gamma', 'Plat Gamma (synthetic)', 'onboarding');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-1111111111a1', 'aa000000-0000-4000-8000-0000000000a5', 'owner', true),
  ('11111111-1111-4111-8111-1111111111a1', 'aa000000-0000-4000-8000-0000000000a6', 'staff', true),
  ('22222222-2222-4222-8222-2222222222b2', 'aa000000-0000-4000-8000-0000000000b1', 'owner', true),
  ('22222222-2222-4222-8222-2222222222b2', 'aa000000-0000-4000-8000-0000000000a2', 'owner', true);
-- Factors: a1 and a2 are verified, a4 only started enrolment.
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('f1000000-0000-4000-8000-0000000000a1', 'aa000000-0000-4000-8000-0000000000a1', 'synthetic phone 1', 'totp', 'verified', now(), now()),
  ('f1000000-0000-4000-8000-0000000000a2', 'aa000000-0000-4000-8000-0000000000a2', 'synthetic phone 2', 'totp', 'verified', now(), now()),
  ('f1000000-0000-4000-8000-0000000000a4', 'aa000000-0000-4000-8000-0000000000a4', 'synthetic phone 4', 'totp', 'unverified', now(), now());
-- A member-admin is inserted directly (a fixture, as 008 does): the factor rule lives in the grant function, not a trigger.
insert into public.platform_admins (user_id) values ('aa000000-0000-4000-8000-0000000000a2');
-- Gamma has an old audit row so the aal1 / aal2 audit read can be told apart.
insert into public.audit_log (tenant_id, actor_kind, action, resource_type) values
  ('33333333-3333-4333-8333-3333333333c3', 'service', 'tenant.created', 'tenant');
-- Alpha: invitations (one open, one expired, one revoked) and calls (2 answered, 1 spam, 1 old, 1 in progress).
insert into public.invitations (tenant_id, email, role) values ('11111111-1111-4111-8111-1111111111a1', 'open@synthetic.test', 'staff');
insert into public.invitations (tenant_id, email, role, created_at, expires_at) values
  ('11111111-1111-4111-8111-1111111111a1', 'expired@synthetic.test', 'staff', now() - interval '10 days', now() - interval '3 days');
insert into public.invitations (tenant_id, email, role, revoked_at) values ('11111111-1111-4111-8111-1111111111a1', 'revoked@synthetic.test', 'staff', now());
insert into public.calls (tenant_id, provider_conversation_id, status, disposition, started_at) values
  ('11111111-1111-4111-8111-1111111111a1', 'conv_plat-1', 'completed', 'info_only', now() - interval '1 day'),
  ('11111111-1111-4111-8111-1111111111a1', 'conv_plat-2', 'completed', 'booked', now() - interval '2 days'),
  ('11111111-1111-4111-8111-1111111111a1', 'conv_plat-3', 'completed', 'spam', now() - interval '1 day'),
  ('11111111-1111-4111-8111-1111111111a1', 'conv_plat-4', 'completed', 'info_only', now() - interval '10 days'),
  ('11111111-1111-4111-8111-1111111111a1', 'conv_plat-5', 'in_progress', 'unknown', now() - interval '1 hour');

-- Helpers (run as the database owner, readable by the test roles).
-- A JWT claim set: aal and one amr entry of the given method, `p_age_hours` old (null: no amr claim).
create function pg_temp.claims(p_uid text, p_email text, p_aal text, p_method text, p_age_hours numeric) returns text language sql as $f$
  select json_strip_nulls(json_build_object('sub', p_uid, 'role', 'authenticated', 'email', p_email, 'iat', extract(epoch from now())::bigint, 'aal', p_aal,
    'amr', case when p_age_hours is null then null
                else json_build_array(json_build_object('method', p_method,
                       'timestamp', extract(epoch from now() - p_age_hours * interval '1 hour')::bigint)) end))::text
$f$;
create function pg_temp.tcount(p_ids uuid[]) returns integer language sql as $f$
  select count(*)::int from public.tenants where id = any (p_ids)
$f$;
create function pg_temp.audit_n(p_action text, p_actor uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where action = p_action and actor_user_id = p_actor;
$f$;
create function pg_temp.audit_tenant_n(p_action text, p_tenant uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where action = p_action and tenant_id = p_tenant;
$f$;
create function pg_temp.status_of(p_tenant uuid) returns text language sql security definer set search_path = '' as $f$
  select status::text from public.tenants where id = p_tenant;
$f$;
create function pg_temp.slug_n(p_slug text) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.tenants where slug = p_slug;
$f$;
create function pg_temp.admin_n(p_user uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.platform_admins where user_id = p_user;
$f$;
create function pg_temp.inv_n(p_tenant uuid, p_email text) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.invitations where tenant_id = p_tenant and email = p_email;
$f$;
grant execute on function pg_temp.claims(text, text, text, text, numeric), pg_temp.tcount(uuid[]), pg_temp.audit_n(text, uuid),
  pg_temp.audit_tenant_n(text, uuid), pg_temp.status_of(uuid), pg_temp.slug_n(text), pg_temp.admin_n(uuid), pg_temp.inv_n(uuid, text) to public;

create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated;

-- ------------------------------------------------------------ structure and grants
select has_function('public', 'platform_admin_grant_service', array['uuid'], 'the grant function exists');
select is(has_function_privilege('anon', 'public.platform_admin_grant_service(uuid)', 'execute'), false, 'anon cannot run the grant');
select is(has_function_privilege('authenticated', 'public.platform_admin_grant_service(uuid)', 'execute'), false, 'a signed-in user cannot run the grant');
select is(has_function_privilege('service_role', 'public.platform_admin_grant_service(uuid)', 'execute'), true, 'the service role can run the grant');
select is(has_function_privilege('anon', 'public.platform_tenant_create(text, text, text)', 'execute'), false, 'anon cannot create a tenant');
select is(has_function_privilege('anon', 'public.platform_tenants_list()', 'execute'), false, 'anon cannot list tenants');
select is(has_function_privilege('authenticated', 'public.platform_tenant_set_status(uuid, public.tenant_status, public.tenant_status)', 'execute'), true,
  'the status function is reachable by a signed-in user (the body refuses anyone who is not an admin)');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
           and p.proname in ('platform_admin_grant_service', 'platform_access', 'platform_tenants_list', 'platform_tenant_get', 'platform_tenant_create', 'platform_tenant_set_status')
           and (not p.prosecdef or p.proconfig is distinct from array['search_path=""'])), 0,
  'every platform function is SECURITY DEFINER with an empty search_path');
select is((select count(*)::int from pg_trigger where tgrelid = 'public.platform_admins'::regclass and not tgisinternal), 0,
  'no trigger on platform_admins: the factor rule lives in the grant function');

-- ------------------------------------------------------------ the grant needs a verified factor
select throws_ok($$select public.platform_admin_grant_service('aa000000-0000-4000-8000-0000000000a3')$$, '23514', null,
  'grant without any factor is refused');
select is(pg_temp.admin_n('aa000000-0000-4000-8000-0000000000a3'), 0, 'and no admin row was written');
select throws_ok($$select public.platform_admin_grant_service('aa000000-0000-4000-8000-0000000000a4')$$, '23514', null,
  'grant with an unverified factor is refused');
select is(pg_temp.admin_n('aa000000-0000-4000-8000-0000000000a4'), 0, 'and no admin row was written for it either');
select throws_ok($$select public.platform_admin_grant_service('99999999-9999-4999-8999-999999999999')$$, '22023', null,
  'grant for a user that does not exist is refused');
select is(public.platform_admin_grant_service('aa000000-0000-4000-8000-0000000000a1') ->> 'granted', 'true', 'grant with a verified factor works');
select is(pg_temp.admin_n('aa000000-0000-4000-8000-0000000000a1'), 1, 'the admin row exists');
select is(public.platform_admin_grant_service('aa000000-0000-4000-8000-0000000000a1') ->> 'granted', 'false', 'granting again changes nothing');
select is((select count(*)::int from public.audit_log where action = 'platform_admin.granted' and resource_id = 'aa000000-0000-4000-8000-0000000000a1'), 1,
  'the grant was audited once, as the service');

-- A client cannot insert into platform_admins, even a fresh aal2 admin.
set local role authenticated;
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', 0), true);
select throws_ok($$insert into public.platform_admins (user_id) values ('aa000000-0000-4000-8000-0000000000a3')$$, '42501', null,
  'a client cannot insert into platform_admins');

-- ------------------------------------------------------------ what is_platform_admin lets through (tenants visible, 3 synthetic ones)
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 3,
  '[X] aal2 with a fresh totp sees all three synthetic tenants');

select set_config('request.jwt.claims', json_build_object('sub', 'aa000000-0000-4000-8000-0000000000a1', 'role', 'authenticated')::text, true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 0,
  '[X] an admin with no aal claim sees no foreign tenant');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal1', 'totp', 0), true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 0,
  '[X] aal1 with a fresh totp entry sees none');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', 30), true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 0,
  '[X] aal2 with a totp sign-in 30 hours old sees none');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', 7), true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 3,
  'aal2 with a totp sign-in 7 hours old still sees all');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', 9), true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 0,
  'aal2 with a totp sign-in 9 hours old sees none');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'password', 0), true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 0,
  'aal2 whose only amr entry is a password sees none');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', null), true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 0,
  'aal2 with no amr claim sees none');
select set_config('request.jwt.claims', '{"sub":"aa000000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal2","iat":' || extract(epoch from now())::bigint || ',"amr":[{"method":"totp","timestamp":' ||
  (extract(epoch from now())::bigint * 1000)::text || '}]}', true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 0,
  'a millisecond timestamp is never accepted');
select set_config('request.jwt.claims', '{"sub":"aa000000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal2","iat":' || extract(epoch from now())::bigint || ',"amr":"totp"}', true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 0,
  'an amr that is not an array fails closed and does not raise');
select set_config('request.jwt.claims', '{"sub":"aa000000-0000-4000-8000-0000000000a1","role":"authenticated","aal":"aal2","iat":' || extract(epoch from now())::bigint || ',"amr":[{"method":"totp","timestamp":"soon"},"totp",null]}', true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 0,
  'junk amr entries fail closed and do not raise');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', -1), true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 0,
  'a totp timestamp an hour in the future is not trusted');

-- A person with a fresh aal2 session who has no admin row sees only their own business.
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a5', 'owner-alpha@synthetic.test', 'aal2', 'totp', 0), true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 1,
  'aal2 does not make a plain owner an admin');

-- An admin who is also a member: aal1 sees own business only, aal2 with a fresh totp sees all.
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a2', 'admin-member@synthetic.test', 'aal1', 'password', 0), true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 1,
  '[X] a platform admin who is a member, at aal1, sees only their own business');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a2', 'admin-member@synthetic.test', 'aal2', 'totp', 1), true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3']::uuid[]), 3,
  'the same admin at aal2 with a fresh totp sees all three');

-- The audit log: an old gamma row is visible to a fresh aal2 admin only.
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', 0), true);
select is((select count(*)::int from public.audit_log where tenant_id = '33333333-3333-4333-8333-3333333333c3'), 1, 'a fresh aal2 admin reads the audit rows of a business');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal1', 'totp', 0), true);
select is((select count(*)::int from public.audit_log where tenant_id = '33333333-3333-4333-8333-3333333333c3'), 0, 'an aal1 admin reads none');

-- ------------------------------------------------------------ platform_access (the guard reads the one home)
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a5', 'owner-alpha@synthetic.test', 'aal2', 'totp', 0), true);
select is((public.platform_access() ->> 'admin_row') || '|' || (public.platform_access() ->> 'active'), 'false|false', 'a plain owner is not an admin, whatever the session');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal1', 'password', 0), true);
select is((public.platform_access() ->> 'admin_row') || '|' || (public.platform_access() ->> 'active'), 'true|false', 'an admin at aal1 has the row and is not active (code check)');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', 0), true);
select is((public.platform_access() ->> 'admin_row') || '|' || (public.platform_access() ->> 'active'), 'true|true', 'an admin at aal2 with a fresh totp is active');

-- ------------------------------------------------------------ reads are audited, counts only
insert into answers select 'l1', public.platform_tenants_list();
select is((select v ->> 'ok' from answers where k = 'l1'), 'true', 'the list answers for a fresh aal2 admin');
select is((select count(*)::int from answers, jsonb_array_elements(v -> 'tenants') e
           where k = 'l1' and e ->> 'id' in ('11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3')), 3,
  'it lists the three synthetic tenants');
select is((select e ->> 'active_members' || '|' || (e ->> 'active_owners') || '|' || (e ->> 'open_invitations') || '|' || (e ->> 'answered_7d')
           from answers, jsonb_array_elements(v -> 'tenants') e where k = 'l1' and e ->> 'id' = '11111111-1111-4111-8111-1111111111a1'),
  '2|1|1|2', 'alpha: 2 active members, 1 owner, 1 open invitation (expired and revoked are not open), 2 answered calls in 7 days (spam, old and in progress are not)');
select is((select v::text ~ '@' from answers where k = 'l1'), false, 'the list carries no email address');
select is(pg_temp.audit_n('platform.tenants_listed', 'aa000000-0000-4000-8000-0000000000a1'), 1, 'the list was recorded');
select is((select actor_kind from public.audit_log where action = 'platform.tenants_listed' order by id desc limit 1), 'platform_admin', 'recorded as the platform admin');

insert into answers select 'g1', public.platform_tenant_get('11111111-1111-4111-8111-1111111111a1');
select is((select v #>> '{tenant,slug}' from answers where k = 'g1'), 'plat-alpha', 'one tenant page answers');
select is(pg_temp.audit_tenant_n('platform.tenant_viewed', '11111111-1111-4111-8111-1111111111a1'), 1, 'opening a tenant is recorded against that tenant');
insert into answers select 'g2', public.platform_tenant_get('99999999-9999-4999-8999-999999999999');
select is((select v ->> 'error' from answers where k = 'g2'), 'not_found', 'an unknown tenant id is not_found');
select is(pg_temp.audit_tenant_n('platform.tenant_viewed', '99999999-9999-4999-8999-999999999999'), 0, 'and writes nothing');

-- Below aal2 (no fresh totp) the same calls answer not_found and write nothing.
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal1', 'password', 0), true);
insert into answers select 'l2', public.platform_tenants_list();
insert into answers select 'g3', public.platform_tenant_get('11111111-1111-4111-8111-1111111111a1');
select is((select v ->> 'error' from answers where k = 'l2') || '|' || (select v ->> 'error' from answers where k = 'g3'), 'not_found|not_found',
  '[X] list and tenant page are refused at aal1');
select is(pg_temp.audit_n('platform.tenants_listed', 'aa000000-0000-4000-8000-0000000000a1'), 1, 'and the refusals wrote no audit row');

-- ------------------------------------------------------------ tenant create
insert into answers select 'c1', public.platform_tenant_create('Below Aal2 (synthetic)', 'plat-below', 'America/New_York');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', 30), true);
insert into answers select 'c2', public.platform_tenant_create('Stale Totp (synthetic)', 'plat-stale', 'America/New_York');
select is((select v ->> 'error' from answers where k = 'c1') || '|' || (select v ->> 'error' from answers where k = 'c2'), 'not_found|not_found',
  '[X] tenant create is refused at aal1 and with a 30 hour old totp');
select is(pg_temp.slug_n('plat-below') + pg_temp.slug_n('plat-stale'), 0, 'no tenant row was written');
select is(pg_temp.audit_n('platform.tenant_created', 'aa000000-0000-4000-8000-0000000000a1'), 0, 'and no audit row');

select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a5', 'owner-alpha@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'c3', public.platform_tenant_create('Plain Owner (synthetic)', 'plat-owner', 'America/New_York');
select is((select v ->> 'error' from answers where k = 'c3'), 'not_found', 'a plain owner cannot create a tenant, even at aal2');
select is(pg_temp.slug_n('plat-owner'), 0, 'no row');

select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'c4', public.platform_tenant_create('  New Roofing (synthetic)  ', 'Plat-New', 'America/Chicago');
select is((select v ->> 'ok' from answers where k = 'c4'), 'true', 'a fresh aal2 admin creates a tenant');
select is((select name || '|' || slug || '|' || timezone || '|' || status::text from public.tenants where slug = 'plat-new'),
  'New Roofing (synthetic)|plat-new|America/Chicago|onboarding', 'trimmed, lower-cased slug, starts onboarding');
select is((select actor_kind || '|' || (metadata ->> 'status') from public.audit_log
           where action = 'platform.tenant_created' and tenant_id = (select (v ->> 'tenant_id')::uuid from answers where k = 'c4')),
  'platform_admin|onboarding', 'audited as the platform admin, with ids and enums only');
insert into answers select 'c5', public.platform_tenant_create('Same Slug (synthetic)', 'plat-new', 'America/Chicago');
select is((select v ->> 'error' from answers where k = 'c5'), 'slug_taken', 'a slug already in use is slug_taken');
select is(pg_temp.slug_n('plat-new'), 1, 'and still one row');
insert into answers select 'c6', public.platform_tenant_create('', 'plat-x1', 'America/Chicago');
insert into answers select 'c7', public.platform_tenant_create('Bad Slug (synthetic)', 'A!', 'America/Chicago');
insert into answers select 'c8', public.platform_tenant_create('Bad Zone (synthetic)', 'plat-x3', 'Mars/Base');
select is((select v ->> 'field' from answers where k = 'c6') || '|' || (select v ->> 'field' from answers where k = 'c7') || '|' || (select v ->> 'field' from answers where k = 'c8'),
  'name|slug|timezone', 'a bad name, slug or time zone names the field');

-- ------------------------------------------------------------ first owner invitation (platform branch of invitation_create)
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'i1', public.invitation_create((select (v ->> 'tenant_id')::uuid from answers where k = 'c4'), 'firstowner@synthetic.test', 'owner');
select is((select v ->> 'ok' from answers where k = 'i1'), 'true', 'the admin invites the first owner of the new tenant');
insert into answers select 'i2', public.invitation_create((select (v ->> 'tenant_id')::uuid from answers where k = 'c4'), 'admin1@synthetic.test', 'owner');
insert into answers select 'i3', public.invitation_create('11111111-1111-4111-8111-1111111111a1', 'sneaky@synthetic.test', 'owner');
select is((select v ->> 'error' from answers where k = 'i2') || '|' || (select v ->> 'error' from answers where k = 'i3'), 'not_found|not_found',
  'the admin cannot invite their own address, or invite into a tenant that has an owner');
select is(pg_temp.inv_n((select (v ->> 'tenant_id')::uuid from answers where k = 'c4'), 'admin1@synthetic.test') + pg_temp.inv_n('11111111-1111-4111-8111-1111111111a1', 'sneaky@synthetic.test'), 0,
  'neither wrote a row');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', 30), true);
insert into answers select 'i4', public.invitation_create('33333333-3333-4333-8333-3333333333c3', 'late@synthetic.test', 'owner');
select is((select v ->> 'error' from answers where k = 'i4'), 'not_found', 'with a 30 hour old totp the invitation is refused');
select is(pg_temp.inv_n('33333333-3333-4333-8333-3333333333c3', 'late@synthetic.test'), 0, 'no row');

-- ------------------------------------------------------------ suspend and resume
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal1', 'password', 0), true);
insert into answers select 's1', public.platform_tenant_set_status('11111111-1111-4111-8111-1111111111a1', 'suspended', 'active');
select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', 30), true);
insert into answers select 's2', public.platform_tenant_set_status('11111111-1111-4111-8111-1111111111a1', 'suspended', 'active');
select is((select v ->> 'error' from answers where k = 's1') || '|' || (select v ->> 'error' from answers where k = 's2'), 'not_found|not_found',
  '[X] a status change is refused at aal1 and with a stale totp');
select is(pg_temp.status_of('11111111-1111-4111-8111-1111111111a1') || '|' || pg_temp.audit_tenant_n('platform.tenant_status_changed', '11111111-1111-4111-8111-1111111111a1'),
  'active|0', 'status unchanged and no audit row');

select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a5', 'owner-alpha@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 's3', public.platform_tenant_set_status('11111111-1111-4111-8111-1111111111a1', 'suspended', 'active');
select is((select v ->> 'error' from answers where k = 's3'), 'not_found', 'a business owner cannot suspend their own business');

select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 's4', public.platform_tenant_set_status('99999999-9999-4999-8999-999999999999', 'suspended', 'active');
select is((select v ->> 'error' from answers where k = 's4'), 'not_found', 'an unknown tenant id is not_found');
insert into answers select 's5', public.platform_tenant_set_status('11111111-1111-4111-8111-1111111111a1', 'suspended', 'active');
select is((select v ->> 'ok' || '|' || (v ->> 'status') || '|' || (v ->> 'previous_status') from answers where k = 's5'), 'true|suspended|active', 'a fresh aal2 admin suspends');
select is(pg_temp.status_of('11111111-1111-4111-8111-1111111111a1'), 'suspended', 'the status changed');
select is((select actor_kind || '|' || (metadata ->> 'from') || '|' || (metadata ->> 'to') from public.audit_log
           where action = 'platform.tenant_status_changed' and tenant_id = '11111111-1111-4111-8111-1111111111a1'),
  'platform_admin|active|suspended', 'audited with the old and new status only');
insert into answers select 's6', public.platform_tenant_set_status('11111111-1111-4111-8111-1111111111a1', 'suspended', 'active');
select is((select v ->> 'error' || '|' || (v ->> 'status') from answers where k = 's6'), 'stale|suspended', 'a second suspend from a stale screen is stale and names the real status');
insert into answers select 's7', public.platform_tenant_set_status('11111111-1111-4111-8111-1111111111a1', 'suspended', 'suspended');
select is((select v ->> 'error' from answers where k = 's7'), 'invalid', 'suspending a suspended tenant is invalid');
insert into answers select 's8', public.platform_tenant_set_status('33333333-3333-4333-8333-3333333333c3', 'onboarding', 'onboarding');
select is((select v ->> 'error' from answers where k = 's8'), 'invalid', 'onboarding is not a target');
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1']::uuid[]), 1, 'the admin still sees the suspended tenant');

select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a5', 'owner-alpha@synthetic.test', 'aal1', 'password', 0), true);
select is(pg_temp.tcount(array['11111111-1111-4111-8111-1111111111a1']::uuid[]), 0, 'its own owner no longer sees a suspended business');

select set_config('request.jwt.claims', pg_temp.claims('aa000000-0000-4000-8000-0000000000a1', 'admin1@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 's9', public.platform_tenant_set_status('11111111-1111-4111-8111-1111111111a1', 'active', 'suspended');
select is((select v ->> 'ok' || '|' || (v ->> 'status') from answers where k = 's9'), 'true|active', 'resume works');
select is(pg_temp.audit_tenant_n('platform.tenant_status_changed', '11111111-1111-4111-8111-1111111111a1'), 2, 'both changes are in the audit log');

reset role;
select * from finish();
rollback;
