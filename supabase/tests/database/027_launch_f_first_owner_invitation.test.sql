-- Launch F Q26a (migration 20261213060000_platform_first_owner_invitation.sql): a platform admin sees, and can withdraw, an
-- open first owner invitation of a business that has no active owner.
-- platform_tenant_get lists the open owner invitations (id and address) only while there is no active owner;
-- platform_first_owner_invitation_revoke closes one, for a fresh aal2 admin only, never a team invitation, never once an owner
-- is active, never another business's. Every refusal is {error:'not_found'} and writes no audit row. The Activate button
-- (Q26b) uses the existing onboarding to active change, checked at the end.
-- Synthetic data only. One transaction; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(41);

-- Admin f0..a1 (row inserted directly, as 010 does). Alpha has an owner (u2) and staff (u3). Beta has an owner (u4).
-- Gamma has no owner (onboarding): open owner invitations to 'first@' and 'typo@', a team invitation to 'team@',
-- an expired owner invitation, and a withdrawn one.
insert into auth.users (id, email, aud, role, raw_user_meta_data, email_confirmed_at) values
  ('f0000000-0000-4000-8000-0000000000a1', 'launch-f-admin@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('f0000000-0000-4000-8000-0000000000a2', 'launch-f-owner-alpha@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('f0000000-0000-4000-8000-0000000000a3', 'launch-f-staff-alpha@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('f0000000-0000-4000-8000-0000000000a4', 'launch-f-owner-beta@synthetic.test', 'authenticated', 'authenticated', '{}', now());
insert into public.platform_admins (user_id) values ('f0000000-0000-4000-8000-0000000000a1');
insert into public.tenants (id, slug, name, status) values
  ('f1111111-1111-4111-8111-1111111111a1', 'lf-alpha', 'LF Alpha (synthetic)', 'active'),
  ('f2222222-2222-4222-8222-2222222222b2', 'lf-beta', 'LF Beta (synthetic)', 'active'),
  ('f3333333-3333-4333-8333-3333333333c3', 'lf-gamma', 'LF Gamma (synthetic)', 'onboarding');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('f1111111-1111-4111-8111-1111111111a1', 'f0000000-0000-4000-8000-0000000000a2', 'owner', true),
  ('f1111111-1111-4111-8111-1111111111a1', 'f0000000-0000-4000-8000-0000000000a3', 'staff', true),
  ('f2222222-2222-4222-8222-2222222222b2', 'f0000000-0000-4000-8000-0000000000a4', 'owner', true);
insert into public.invitations (id, tenant_id, email, role, created_at, expires_at, revoked_at) values
  ('f9000000-0000-4000-8000-0000000000a1', 'f1111111-1111-4111-8111-1111111111a1', 'alpha-second-owner@synthetic.test', 'owner', now(), now() + interval '7 days', null),
  ('f9000000-0000-4000-8000-0000000000c1', 'f3333333-3333-4333-8333-3333333333c3', 'first@synthetic.test', 'owner', now() - interval '2 hours', now() + interval '7 days', null),
  ('f9000000-0000-4000-8000-0000000000c2', 'f3333333-3333-4333-8333-3333333333c3', 'typo@synthetic.test', 'owner', now() - interval '1 hour', now() + interval '7 days', null),
  ('f9000000-0000-4000-8000-0000000000c3', 'f3333333-3333-4333-8333-3333333333c3', 'team@synthetic.test', 'staff', now(), now() + interval '7 days', null),
  ('f9000000-0000-4000-8000-0000000000c4', 'f3333333-3333-4333-8333-3333333333c3', 'old@synthetic.test', 'owner', now() - interval '10 days', now() - interval '3 days', null),
  ('f9000000-0000-4000-8000-0000000000c5', 'f3333333-3333-4333-8333-3333333333c3', 'gone@synthetic.test', 'owner', now() - interval '3 days', now() + interval '4 days', now());

create function pg_temp.claims(p_uid text, p_email text, p_aal text, p_method text, p_age_hours numeric) returns text language sql as $f$
  select json_strip_nulls(json_build_object('sub', p_uid, 'role', 'authenticated', 'email', p_email, 'iat', extract(epoch from now())::bigint, 'aal', p_aal,
    'amr', case when p_age_hours is null then null
                else json_build_array(json_build_object('method', p_method,
                       'timestamp', extract(epoch from now() - p_age_hours * interval '1 hour')::bigint)) end))::text
$f$;
create function pg_temp.revoked(p_id uuid) returns boolean language sql security definer set search_path = '' as $f$
  select revoked_at is not null from public.invitations where id = p_id;
$f$;
create function pg_temp.revoked_n(p_ids uuid[]) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.invitations where id = any (p_ids) and revoked_at is not null;
$f$;
create function pg_temp.revoke_audit_n() returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where action = 'platform.first_owner_invitation_revoked' and tenant_id in ('f1111111-1111-4111-8111-1111111111a1', 'f3333333-3333-4333-8333-3333333333c3');
$f$;
create function pg_temp.status_of(p_tenant uuid) returns text language sql security definer set search_path = '' as $f$
  select status::text from public.tenants where id = p_tenant;
$f$;
create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated;
grant execute on function pg_temp.claims(text, text, text, text, numeric), pg_temp.revoked(uuid), pg_temp.revoked_n(uuid[]), pg_temp.revoke_audit_n(), pg_temp.status_of(uuid) to public;

-- ------------------------------------------------------------ structure and grants
select has_function('public', 'platform_first_owner_invitation_revoke', array['uuid', 'uuid'], 'the revoke function exists');
select is(has_function_privilege('anon', 'public.platform_first_owner_invitation_revoke(uuid, uuid)', 'execute'), false, 'anon cannot run it');
select is(has_function_privilege('authenticated', 'public.platform_first_owner_invitation_revoke(uuid, uuid)', 'execute'), true,
  'a signed-in user can reach it (the body refuses anyone who is not an active admin)');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
           and p.proname in ('platform_first_owner_invitation_revoke', 'platform_tenant_get')
           and p.prosecdef and p.proconfig = array['search_path=""']), 2,
  'the revoke and the tenant read are SECURITY DEFINER with an empty search_path');

-- ------------------------------------------------------------ no session
set local role authenticated;
select set_config('request.jwt.claims', '', true);
select throws_ok($$select public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', 'f9000000-0000-4000-8000-0000000000c2')$$,
  '42501', null, 'with no session the call is refused');
select is(pg_temp.revoked('f9000000-0000-4000-8000-0000000000c2'), false, 'and the invitation is still open');

-- ------------------------------------------------------------ what the admin sees on the business page
select set_config('request.jwt.claims', pg_temp.claims('f0000000-0000-4000-8000-0000000000a1', 'launch-f-admin@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'g1', public.platform_tenant_get('f3333333-3333-4333-8333-3333333333c3');
select is((select array_agg(e ->> 'email' order by e ->> 'email') from answers, jsonb_array_elements(v #> '{tenant,first_owner_invitations}') e where k = 'g1'),
  array['first@synthetic.test', 'typo@synthetic.test'],
  'a business with no owner lists its open owner invitations, and not the team, expired or withdrawn ones');
select is((select (e ->> 'id')::uuid from answers, jsonb_array_elements(v #> '{tenant,first_owner_invitations}') e where k = 'g1' and e ->> 'email' = 'typo@synthetic.test'),
  'f9000000-0000-4000-8000-0000000000c2'::uuid, 'each carries the invitation id the revoke needs');
insert into answers select 'g2', public.platform_tenant_get('f1111111-1111-4111-8111-1111111111a1');
select is((select jsonb_array_length(v #> '{tenant,first_owner_invitations}') from answers where k = 'g2'), 0,
  'a business with an active owner lists none, even with an open owner invitation');
insert into answers select 'l1', public.platform_tenants_list();
select is((select v::text ~ '@' from answers where k = 'l1'), false, 'the list of businesses still carries no address');

-- ------------------------------------------------------------ [X] refused: not a fresh admin (the typo invitation stays open)
select set_config('request.jwt.claims', pg_temp.claims('f0000000-0000-4000-8000-0000000000a1', 'launch-f-admin@synthetic.test', 'aal1', 'password', 0), true);
insert into answers select 'r1', public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', 'f9000000-0000-4000-8000-0000000000c2');
select set_config('request.jwt.claims', pg_temp.claims('f0000000-0000-4000-8000-0000000000a1', 'launch-f-admin@synthetic.test', 'aal2', 'totp', 30), true);
insert into answers select 'r2', public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', 'f9000000-0000-4000-8000-0000000000c2');
select set_config('request.jwt.claims', pg_temp.claims('f0000000-0000-4000-8000-0000000000a1', 'launch-f-admin@synthetic.test', 'aal2', 'password', 0), true);
insert into answers select 'r3', public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', 'f9000000-0000-4000-8000-0000000000c2');
select is((select v ->> 'error' from answers where k = 'r1'), 'not_found', '[X] an admin with the password only (aal1) is refused');
select is((select v ->> 'error' from answers where k = 'r2'), 'not_found', '[X] an admin whose code is 30 hours old is refused');
select is((select v ->> 'error' from answers where k = 'r3'), 'not_found', '[X] an admin whose only amr entry is a password is refused');

-- ------------------------------------------------------------ [X] refused: not an admin at all
select set_config('request.jwt.claims', pg_temp.claims('f0000000-0000-4000-8000-0000000000a2', 'launch-f-owner-alpha@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'o1', public.platform_first_owner_invitation_revoke('f1111111-1111-4111-8111-1111111111a1', 'f9000000-0000-4000-8000-0000000000a1');
insert into answers select 'o2', public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', 'f9000000-0000-4000-8000-0000000000c2');
select set_config('request.jwt.claims', pg_temp.claims('f0000000-0000-4000-8000-0000000000a3', 'launch-f-staff-alpha@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 's1', public.platform_first_owner_invitation_revoke('f1111111-1111-4111-8111-1111111111a1', 'f9000000-0000-4000-8000-0000000000a1');
select set_config('request.jwt.claims', pg_temp.claims('f0000000-0000-4000-8000-0000000000a4', 'launch-f-owner-beta@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'b1', public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', 'f9000000-0000-4000-8000-0000000000c2');
select is((select v ->> 'error' from answers where k = 'o1'), 'not_found', '[X] an owner cannot use it on their own business''s invitation');
select is((select v ->> 'error' from answers where k = 'o2'), 'not_found', '[X] an owner of another business cannot use it on this one');
select is((select v ->> 'error' from answers where k = 's1'), 'not_found', '[X] staff are refused');
select is((select v ->> 'error' from answers where k = 'b1'), 'not_found', '[X] the owner of a third business is refused');

-- ------------------------------------------------------------ a fresh admin, but the rule refuses (no audit row, nothing closed)
select set_config('request.jwt.claims', pg_temp.claims('f0000000-0000-4000-8000-0000000000a1', 'launch-f-admin@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'x1', public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', 'f9000000-0000-4000-8000-0000000000c3');
insert into answers select 'x2', public.platform_first_owner_invitation_revoke('f1111111-1111-4111-8111-1111111111a1', 'f9000000-0000-4000-8000-0000000000a1');
insert into answers select 'x3', public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', 'f9000000-0000-4000-8000-0000000000a1');
insert into answers select 'x4', public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', 'f9000000-0000-4000-8000-0000000000c5');
insert into answers select 'x5', public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', '99999999-9999-4999-8999-999999999999');
insert into answers select 'x6', public.platform_first_owner_invitation_revoke(null, 'f9000000-0000-4000-8000-0000000000c2');
insert into answers select 'x7', public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', null);
insert into answers select 'x8', public.platform_first_owner_invitation_revoke('99999999-9999-4999-8999-999999999999', 'f9000000-0000-4000-8000-0000000000c2');
select is((select v ->> 'error' from answers where k = 'x1'), 'not_found', '[X] a team invitation (staff) is refused');
select is((select v ->> 'error' from answers where k = 'x2'), 'not_found', '[X] once the business has an active owner, even an owner invitation is refused');
select is((select v ->> 'error' from answers where k = 'x3'), 'not_found', '[X] another business''s invitation under this business''s id is refused');
select is((select v ->> 'error' from answers where k = 'x4'), 'not_found', 'an invitation already withdrawn is not_found');
select is((select v ->> 'error' from answers where k = 'x5'), 'not_found', 'an unknown invitation id is not_found');
select is((select v ->> 'error' from answers where k = 'x6') || '|' || (select v ->> 'error' from answers where k = 'x7') || '|' || (select v ->> 'error' from answers where k = 'x8'),
  'not_found|not_found|not_found', 'a null business, a null invitation and an unknown business are not_found');
select is(pg_temp.revoked_n(array['f9000000-0000-4000-8000-0000000000a1', 'f9000000-0000-4000-8000-0000000000c1',
            'f9000000-0000-4000-8000-0000000000c2', 'f9000000-0000-4000-8000-0000000000c3']::uuid[]), 0,
  'after every refusal above, the four open invitations are all still open');
select is(pg_temp.revoke_audit_n(), 0, 'and no refusal wrote an audit row');

-- ------------------------------------------------------------ the revoke itself
insert into answers select 'v1', public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', 'f9000000-0000-4000-8000-0000000000c2');
select is((select v ->> 'ok' from answers where k = 'v1'), 'true', 'a fresh admin withdraws the mistyped first owner invitation');
select is(pg_temp.revoked('f9000000-0000-4000-8000-0000000000c2'), true, 'it is closed');
select is(pg_temp.revoked('f9000000-0000-4000-8000-0000000000c1'), false, 'the other first owner invitation is untouched');
select is((select actor_kind || '|' || tenant_id::text || '|' || resource_type || '|' || resource_id || '|' || metadata::text from public.audit_log
           where action = 'platform.first_owner_invitation_revoked' and tenant_id = 'f3333333-3333-4333-8333-3333333333c3'),
  'platform_admin|f3333333-3333-4333-8333-3333333333c3|invitation|f9000000-0000-4000-8000-0000000000c2|{}',
  'audited once as the platform admin with ids only, no address');
select is((select actor_user_id from public.audit_log where action = 'platform.first_owner_invitation_revoked' and tenant_id = 'f3333333-3333-4333-8333-3333333333c3'), 'f0000000-0000-4000-8000-0000000000a1'::uuid, 'against the admin''s id');
insert into answers select 'v2', public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', 'f9000000-0000-4000-8000-0000000000c2');
select is((select v ->> 'error' from answers where k = 'v2') || '|' || pg_temp.revoke_audit_n(), 'not_found|1', 'withdrawing it twice is not_found and writes nothing');
insert into answers select 'g3', public.platform_tenant_get('f3333333-3333-4333-8333-3333333333c3');
select is((select array_agg(e ->> 'email') from answers, jsonb_array_elements(v #> '{tenant,first_owner_invitations}') e where k = 'g3'),
  array['first@synthetic.test'], 'the page now lists only the address that was right');

-- ------------------------------------------------------------ an owner has joined: nothing can be withdrawn any more
reset role;
insert into public.memberships (tenant_id, user_id, role, active) values ('f3333333-3333-4333-8333-3333333333c3', 'f0000000-0000-4000-8000-0000000000a4', 'owner', true);
set local role authenticated;
select set_config('request.jwt.claims', pg_temp.claims('f0000000-0000-4000-8000-0000000000a1', 'launch-f-admin@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'w1', public.platform_first_owner_invitation_revoke('f3333333-3333-4333-8333-3333333333c3', 'f9000000-0000-4000-8000-0000000000c1');
select is((select v ->> 'error' from answers where k = 'w1'), 'not_found', '[X] once the business has an active owner, the first owner invitation cannot be withdrawn');
select is(pg_temp.revoked('f9000000-0000-4000-8000-0000000000c1'), false, 'and it is still open');
insert into answers select 'g4', public.platform_tenant_get('f3333333-3333-4333-8333-3333333333c3');
select is((select jsonb_array_length(v #> '{tenant,first_owner_invitations}') from answers where k = 'g4'), 0, 'and the page lists none');
select is(pg_temp.revoke_audit_n(), 1, 'the audit log still holds only the one real withdrawal');

-- ------------------------------------------------------------ Q26b: Activate is the existing onboarding to active change
select set_config('request.jwt.claims', pg_temp.claims('f0000000-0000-4000-8000-0000000000a1', 'launch-f-admin@synthetic.test', 'aal1', 'password', 0), true);
insert into answers select 'a1', public.platform_tenant_set_status('f3333333-3333-4333-8333-3333333333c3', 'active', 'onboarding');
select set_config('request.jwt.claims', pg_temp.claims('f0000000-0000-4000-8000-0000000000a2', 'launch-f-owner-alpha@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'a2', public.platform_tenant_set_status('f3333333-3333-4333-8333-3333333333c3', 'active', 'onboarding');
select is((select v ->> 'error' from answers where k = 'a1') || '|' || (select v ->> 'error' from answers where k = 'a2') || '|' || pg_temp.status_of('f3333333-3333-4333-8333-3333333333c3'),
  'not_found|not_found|onboarding', '[X] activating needs a fresh admin: aal1 and an owner of another business are refused, the status stays');
select set_config('request.jwt.claims', pg_temp.claims('f0000000-0000-4000-8000-0000000000a1', 'launch-f-admin@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'a3', public.platform_tenant_set_status('f3333333-3333-4333-8333-3333333333c3', 'active', 'onboarding');
select is((select v ->> 'ok' || '|' || (v ->> 'status') || '|' || (v ->> 'previous_status') from answers where k = 'a3'), 'true|active|onboarding', 'a fresh admin activates a business that is setting up');
select is(pg_temp.status_of('f3333333-3333-4333-8333-3333333333c3'), 'active', 'the status changed');
select is((select actor_kind || '|' || (metadata ->> 'from') || '|' || (metadata ->> 'to') from public.audit_log
           where action = 'platform.tenant_status_changed' and tenant_id = 'f3333333-3333-4333-8333-3333333333c3'),
  'platform_admin|onboarding|active', 'audited with the old and new status only');
insert into answers select 'a4', public.platform_tenant_set_status('f3333333-3333-4333-8333-3333333333c3', 'active', 'onboarding');
select is((select v ->> 'error' || '|' || (v ->> 'status') from answers where k = 'a4'), 'stale|active', 'a second Activate from a stale screen is stale and names the real status');

reset role;
select * from finish();
rollback;
