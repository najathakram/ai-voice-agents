-- Self sign-up, database half (migration 20261216220000_self_signup.sql): public.signup_create_business(),
-- tenants.signed_up_by, private.tenant_may_spend() and its refusal inside member_text_phone_start and
-- invitation_send_target_service. Synthetic data only. One transaction; rolled back (L-044: run after applying the migration).
-- Migration 20261218110000_signup_gate.sql: a business is made only for a caller with a fresh row in public.signup_allowed (written by public.signup_allow_service, which /welcome calls only while SITE_SIGNUP_OPEN is on).
-- The business is always made through the real RPC (L-038). Isolation counts are global under RLS roles (L-008).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(99);

insert into auth.users (id, email, aud, role, raw_user_meta_data, email_confirmed_at) values
  ('5e1f0000-0000-4000-8000-000000000001', 'new1@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"  Maple Plumbing & Heating  ","time_zone":"America/Chicago"}', now()),
  ('5e1f0000-0000-4000-8000-000000000002', 'unconfirmed@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Unconfirmed Co"}', null),
  ('5e1f0000-0000-4000-8000-000000000003', 'owner-a@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Owner A Second Try"}', now()),
  ('5e1f0000-0000-4000-8000-000000000004', 'admin@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Admin Business"}', now()),
  ('5e1f0000-0000-4000-8000-000000000005', 'invitee@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Invitee Business"}', now()),
  ('5e1f0000-0000-4000-8000-000000000006', 'staff-a@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Staff Side Business"}', now()),
  ('5e1f0000-0000-4000-8000-000000000007', 'nometa@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('5e1f0000-0000-4000-8000-000000000008', 'blank@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"   "}', now()),
  ('5e1f0000-0000-4000-8000-000000000009', 'toolong@synthetic.test', 'authenticated', 'authenticated',
    json_build_object('business_name', repeat('x', 201))::jsonb, now()),
  ('5e1f0000-0000-4000-8000-00000000000a', 'badtz@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Bad Zone Co","time_zone":"Mars/Olympus"}', now()),
  ('5e1f0000-0000-4000-8000-00000000000b', 'nonlatin@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"水道工事"}', now()),
  ('5e1f0000-0000-4000-8000-00000000000c', 'longname@synthetic.test', 'authenticated', 'authenticated',
    json_build_object('business_name', repeat('a', 200))::jsonb, now()),
  ('5e1f0000-0000-4000-8000-00000000000d', 'expired-inv@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Expired Invite Co"}', now()),
  ('5e1f0000-0000-4000-8000-00000000000e', 'inactive-owner@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Inactive Owner Co"}', now()),
  ('5e1f0000-0000-4000-8000-00000000000f', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('5e1f0000-0000-4000-8000-000000000010', 'outsider@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('5e1f0000-0000-4000-8000-000000000011', 'probe-a@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Probe A"}', now()),
  ('5e1f0000-0000-4000-8000-000000000012', 'probe-b@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Probe B"}', now()),
  ('5e1f0000-0000-4000-8000-000000000013', 'probe-c@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Probe C"}', now()),
  ('5e1f0000-0000-4000-8000-000000000014', 'manager-a@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('5e1f0000-0000-4000-8000-000000000015', 'susp-inv@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Suspended Invite Co"}', now()),
  ('5e1f0000-0000-4000-8000-000000000016', 'mismatch@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Mismatch Co"}', now()),
  ('5e1f0000-0000-4000-8000-000000000017', 'accepted-inv@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Accepted Invite Co"}', now()),
  ('5e1f0000-0000-4000-8000-000000000018', 'revoked-inv@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Revoked Invite Co"}', now()),
  ('5e1f0000-0000-4000-8000-000000000019', 'no-ticket@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"No Ticket Co"}', now()),
  ('5e1f0000-0000-4000-8000-00000000001a', 'stale-ticket@synthetic.test', 'authenticated', 'authenticated',
    '{"business_name":"Stale Ticket Co"}', now());
-- Sign-up is open for everyone in this file except: the invitee (05: an invitation needs no ticket), no-ticket (19) and
-- stale-ticket (1a, whose row is two hours old). Rows are written as the database owner; clients have no grant on the table.
insert into public.signup_allowed (user_id)
  select id from auth.users where id::text like '5e1f0000-%' and id not in ('5e1f0000-0000-4000-8000-000000000005', '5e1f0000-0000-4000-8000-000000000019', '5e1f0000-0000-4000-8000-00000000001a');
insert into public.signup_allowed (user_id, allowed_at) values ('5e1f0000-0000-4000-8000-00000000001a', now() - interval '2 hours');
insert into public.tenants (id, slug, name, status) values
  ('5e1f1111-1111-4111-8111-111111111111', 'signup-alpha', 'Signup Alpha (synthetic)', 'active'),
  ('5e1f2222-2222-4222-8222-222222222222', 'signup-bravo', 'Signup Bravo (synthetic)', 'active'),
  ('5e1f3333-3333-4333-8333-333333333333', 'signup-gone', 'Signup Gone (synthetic)', 'suspended');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('5e1f1111-1111-4111-8111-111111111111', '5e1f0000-0000-4000-8000-000000000003', 'owner', true),
  ('5e1f1111-1111-4111-8111-111111111111', '5e1f0000-0000-4000-8000-000000000006', 'staff', true),
  ('5e1f1111-1111-4111-8111-111111111111', '5e1f0000-0000-4000-8000-000000000014', 'manager', true),
  ('5e1f1111-1111-4111-8111-111111111111', '5e1f0000-0000-4000-8000-00000000000e', 'owner', false),
  ('5e1f2222-2222-4222-8222-222222222222', '5e1f0000-0000-4000-8000-00000000000f', 'owner', true);
insert into public.platform_admins (user_id) values ('5e1f0000-0000-4000-8000-000000000004');
-- An open invitation for invitee@, an expired one for expired-inv@, and an open one inside a suspended business for susp-inv@.
insert into public.invitations (tenant_id, email, role, created_at, expires_at) values
  ('5e1f1111-1111-4111-8111-111111111111', 'invitee@synthetic.test', 'staff', now(), now() + interval '7 days'),
  ('5e1f1111-1111-4111-8111-111111111111', 'expired-inv@synthetic.test', 'staff', now() - interval '10 days', now() - interval '1 day'),
  ('5e1f3333-3333-4333-8333-333333333333', 'susp-inv@synthetic.test', 'staff', now(), now() + interval '7 days');
insert into public.invitations (tenant_id, email, role, created_at, expires_at, accepted_at) values
  ('5e1f1111-1111-4111-8111-111111111111', 'accepted-inv@synthetic.test', 'staff', now(), now() + interval '7 days', now());
insert into public.invitations (tenant_id, email, role, created_at, expires_at, revoked_at) values
  ('5e1f1111-1111-4111-8111-111111111111', 'revoked-inv@synthetic.test', 'staff', now(), now() + interval '7 days', now());

-- Helpers (run as the database owner, readable by the test roles).
create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated, service_role;
create function pg_temp.as_user(p_uid uuid, p_email text) returns void language sql as $f$
  select set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'email', p_email)::text, true);
$f$;
create function pg_temp.n_self(p_uid uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.tenants where signed_up_by = p_uid;
$f$;
create function pg_temp.tenant_of(p_uid uuid) returns uuid language sql security definer set search_path = '' as $f$
  select id from public.tenants where signed_up_by = p_uid;
$f$;
create function pg_temp.n_audit(p_action text) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where action = p_action;
$f$;
create function pg_temp.n_self_total() returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.tenants where signed_up_by is not null;
$f$;
create function pg_temp.n_members(p_tenant uuid, p_role text) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.memberships where tenant_id = p_tenant and role::text = p_role and active and invited_by is null;
$f$;
create function pg_temp.n_phone_rows(p_tenant uuid) returns integer language sql security definer set search_path = '' as $f$
  select (select count(*) from public.member_text_phones where tenant_id = p_tenant)::int
       + (select count(*) from public.notification_deliveries where tenant_id = p_tenant)::int
       + (select count(*) from public.audit_log where tenant_id = p_tenant and action = 'member_text_phone.verify_started')::int;
$f$;
create function pg_temp.inv_id(p_tenant uuid, p_email text) returns uuid language sql security definer set search_path = '' as $f$
  select id from public.invitations where tenant_id = p_tenant and email = p_email and accepted_at is null and revoked_at is null;
$f$;
create function pg_temp.inv_sends(p_id uuid) returns integer language sql security definer set search_path = '' as $f$
  select send_count from public.invitations where id = p_id;
$f$;
create function pg_temp.tenant_row(p_id uuid) returns text language sql security definer set search_path = '' as $f$
  select status::text || '|' || timezone || '|' || name || '|' || (signed_up_by is not null)::text from public.tenants where id = p_id;
$f$;
create function pg_temp.slug_of(p_id uuid) returns text language sql security definer set search_path = '' as $f$
  select slug from public.tenants where id = p_id;
$f$;

-- ------------------------------------------------------------ structure and grants
select col_is_null('public', 'tenants', 'signed_up_by', 'signed_up_by is nullable');
select is((select count(*)::int from pg_constraint c
           where c.conrelid = 'public.tenants'::regclass and c.contype = 'u'
             and c.conkey = array[(select attnum from pg_attribute where attrelid = 'public.tenants'::regclass and attname = 'signed_up_by')]),
  1, 'signed_up_by is unique');
select is((select c.confdeltype::text from pg_constraint c
           where c.conrelid = 'public.tenants'::regclass and c.contype = 'f' and c.confrelid = 'auth.users'::regclass),
  'n', 'signed_up_by references auth.users, on delete set null');
select is(has_function_privilege('anon', 'public.signup_create_business()', 'execute'), false, 'anon cannot run signup_create_business');
select is(has_function_privilege('authenticated', 'public.signup_create_business()', 'execute'), true, 'a signed-in user can run signup_create_business');
select is(has_function_privilege('anon', 'public.signup_allow_service(uuid)', 'execute'), false, 'anon cannot run signup_allow_service');
select is(has_function_privilege('authenticated', 'public.signup_allow_service(uuid)', 'execute'), false, 'a signed-in user cannot write their own sign-up ticket');
select is(has_function_privilege('service_role', 'public.signup_allow_service(uuid)', 'execute'), true, 'the service role can run signup_allow_service');
select is(has_table_privilege('authenticated', 'public.signup_allowed', 'select,insert,update,delete'), false, 'a signed-in user has no grant on the ticket table');
select is(has_function_privilege('authenticated', 'private.tenant_may_spend(uuid)', 'execute'), false, 'a signed-in user cannot run tenant_may_spend');
select is(has_function_privilege('anon', 'private.tenant_may_spend(uuid)', 'execute'), false, 'anon cannot run tenant_may_spend');
select is(has_function_privilege('service_role', 'public.tenant_may_spend_service(uuid)', 'execute'), true, 'the service role can run tenant_may_spend_service');
select is(has_function_privilege('anon', 'public.tenant_may_spend_service(uuid)', 'execute'), false, 'anon cannot run tenant_may_spend_service');
select is(has_function_privilege('authenticated', 'public.tenant_may_spend_service(uuid)', 'execute'), false, 'a signed-in user cannot run tenant_may_spend_service');
select is(has_function_privilege('authenticated', 'public.member_text_phone_start(uuid, text)', 'execute'), true,
  'member_text_phone_start is still callable by a signed-in user');
select is(has_function_privilege('authenticated', 'public.invitation_send_target_service(uuid, uuid, integer)', 'execute'), false,
  'invitation_send_target_service is still service only');
select is(has_function_privilege('service_role', 'public.invitation_send_target_service(uuid, uuid, integer)', 'execute'), true,
  'invitation_send_target_service still runs for the service role');
select is((select p.prosecdef and p.proconfig = array['search_path=""'] from pg_proc p where p.oid = 'public.signup_create_business()'::regprocedure),
  true, 'signup_create_business is SECURITY DEFINER with an empty search_path');

-- ------------------------------------------------------------ no signed-in user
reset request.jwt.claims;
set local role authenticated;
select throws_ok($$select public.signup_create_business()$$, '42501', null, 'a call with no signed-in user is refused');
reset role;

-- ------------------------------------------------------------ a confirmed person gets one onboarding business
select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000001', 'new1@synthetic.test');
set local role authenticated;
insert into answers select 'n1', public.signup_create_business();
select is((select v->>'ok' from answers where k = 'n1'), 'true', 'a confirmed caller gets ok');
select is((select v->>'created' from answers where k = 'n1'), 'true', 'created is true the first time');
reset role;
select is(pg_temp.n_self('5e1f0000-0000-4000-8000-000000000001'), 1, 'exactly one tenant carries signed_up_by = the caller');
select is((select (v->>'tenant_id')::uuid from answers where k = 'n1'), pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'),
  'the answer names that tenant');
select is(pg_temp.tenant_row(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001')),
  'onboarding|America/Chicago|Maple Plumbing & Heating|true', 'status onboarding, time zone and trimmed name from the metadata');
select matches(pg_temp.slug_of(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001')), '^maple-plumbing-heating-[0-9a-f]{6}$',
  'the slug is the name with dashes and 6 hex characters');
select is(pg_temp.n_members(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), 'owner'), 1,
  'one active owner membership, with no inviter');
select is((select count(*)::int from public.audit_log where tenant_id = pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001')
           and action = 'tenant.self_created' and actor_user_id = '5e1f0000-0000-4000-8000-000000000001' and actor_kind = 'user'), 1,
  'one audit row tenant.self_created by that user');
select is((select count(*)::int from public.billing_alerts where tenant_id = pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001')), 0,
  'no staff alert row is made at sign-up');

-- ------------------------------------------------------------ the second call (a second tab) returns the same business
delete from public.signup_allowed where user_id = '5e1f0000-0000-4000-8000-000000000001';
select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000001', 'new1@synthetic.test');
set local role authenticated;
insert into answers select 'n2', public.signup_create_business();
reset role;
select is((select v->>'tenant_id' from answers where k = 'n2'), (select v->>'tenant_id' from answers where k = 'n1'), 'the second call returns the same tenant');
select is((select v->>'created' from answers where k = 'n2'), 'false', 'created is false the second time');
select is(pg_temp.n_self('5e1f0000-0000-4000-8000-000000000001'), 1, 'still exactly one business for that person');

-- ------------------------------------------------------------ refusals: neutral, and nothing is written
-- Each refused caller gets the same answer; the global audit count and the self-created count must not move.
create temp table before_counts as select pg_temp.n_audit('tenant.self_created') as audits, pg_temp.n_self_total() as selfs;
grant all on before_counts to authenticated;

select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000002', 'unconfirmed@synthetic.test');
set local role authenticated;
insert into answers select 'r1', public.signup_create_business();
reset role;
select is((select v::text from answers where k = 'r1'), '{"error": "not_found"}', 'an unconfirmed address is refused');

select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000016', 'someone-else@synthetic.test');
set local role authenticated;
insert into answers select 'r1b', public.signup_create_business();
reset role;
select is((select v::text from answers where k = 'r1b'), '{"error": "not_found"}', 'a token email that is not the account email is refused');

select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000003', 'owner-a@synthetic.test');
set local role authenticated;
insert into answers select 'r2', public.signup_create_business();
reset role;
select is((select v::text from answers where k = 'r2'), '{"error": "not_found"}', 'the owner of another business is refused');

select pg_temp.as_user('5e1f0000-0000-4000-8000-00000000000e', 'inactive-owner@synthetic.test');
set local role authenticated;
insert into answers select 'r2b', public.signup_create_business();
reset role;
select is((select v::text from answers where k = 'r2b'), '{"error": "not_found"}', 'a removed owner is refused too (any owner row, active or not)');

select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000004', 'admin@synthetic.test');
set local role authenticated;
insert into answers select 'r3', public.signup_create_business();
reset role;
select is((select v::text from answers where k = 'r3'), '{"error": "not_found"}', 'a platform admin is refused');

select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000005', 'invitee@synthetic.test');
set local role authenticated;
insert into answers select 'r4', public.signup_create_business();
reset role;
select is((select v::text from answers where k = 'r4'), '{"error": "invited"}', 'a caller with an open invitation is told they are invited');

select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000007', 'nometa@synthetic.test');
set local role authenticated;
insert into answers select 'r5', public.signup_create_business();
reset role;
select is((select v::text from answers where k = 'r5'), '{"error": "not_found"}', 'no business_name in the metadata is refused');

select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000008', 'blank@synthetic.test');
set local role authenticated;
insert into answers select 'r6', public.signup_create_business();
reset role;
select is((select v::text from answers where k = 'r6'), '{"error": "not_found"}', 'a blank business_name is refused');

select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000009', 'toolong@synthetic.test');
set local role authenticated;
insert into answers select 'r7', public.signup_create_business();
reset role;
select is((select v::text from answers where k = 'r7'), '{"error": "not_found"}', 'a 201 character business_name is refused');

select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000019', 'no-ticket@synthetic.test');
set local role authenticated;
insert into answers select 'r8', public.signup_create_business();
reset role;
select is((select v::text from answers where k = 'r8'), '{"error": "not_found"}', 'sign-up closed: a confirmed person with no ticket is refused');

select pg_temp.as_user('5e1f0000-0000-4000-8000-00000000001a', 'stale-ticket@synthetic.test');
set local role authenticated;
insert into answers select 'r9', public.signup_create_business();
reset role;
select is((select v::text from answers where k = 'r9'), '{"error": "not_found"}', 'a ticket older than an hour is refused');

select is(pg_temp.n_audit('tenant.self_created'), (select audits from before_counts), 'no refusal wrote an audit row');
select is(pg_temp.n_self_total(), (select selfs from before_counts), 'no refusal made a business');

-- ------------------------------------------------------------ the server writes a ticket and the same caller is let in
set local role service_role;
select public.signup_allow_service('5e1f0000-0000-4000-8000-00000000001a');
select public.signup_allow_service('5e1f0000-0000-4000-8000-00000000001a');
reset role;
select is((select count(*)::int from public.signup_allowed where user_id = '5e1f0000-0000-4000-8000-00000000001a'), 1, 'a ticket written twice is one row');
select pg_temp.as_user('5e1f0000-0000-4000-8000-00000000001a', 'stale-ticket@synthetic.test');
set local role authenticated;
insert into answers select 'r10', public.signup_create_business();
reset role;
select is((select v->>'created' from answers where k = 'r10'), 'true', 'after the server refreshes the ticket the same caller gets a business');

-- ------------------------------------------------------------ allowed variations
select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000006', 'staff-a@synthetic.test');
set local role authenticated;
insert into answers select 'v1', public.signup_create_business();
reset role;
select is((select v->>'created' from answers where k = 'v1'), 'true', 'staff of another business may sign up');
select is((select count(*)::int from public.memberships where user_id = '5e1f0000-0000-4000-8000-000000000006'
           and tenant_id = '5e1f1111-1111-4111-8111-111111111111' and role = 'staff' and active), 1, 'and stays staff there');

select pg_temp.as_user('5e1f0000-0000-4000-8000-00000000000a', 'badtz@synthetic.test');
set local role authenticated;
insert into answers select 'v2', public.signup_create_business();
reset role;
select is(pg_temp.tenant_row((select (v->>'tenant_id')::uuid from answers where k = 'v2')),
  'onboarding|America/New_York|Bad Zone Co|true', 'an invalid time zone falls back to America/New_York');

select pg_temp.as_user('5e1f0000-0000-4000-8000-00000000000b', 'nonlatin@synthetic.test');
set local role authenticated;
insert into answers select 'v3', public.signup_create_business();
reset role;
select matches(pg_temp.slug_of((select (v->>'tenant_id')::uuid from answers where k = 'v3')), '^biz-[0-9a-f]{6}$',
  'a name with no latin letters gets the slug biz-xxxxxx');

select pg_temp.as_user('5e1f0000-0000-4000-8000-00000000000c', 'longname@synthetic.test');
set local role authenticated;
insert into answers select 'v4', public.signup_create_business();
reset role;
select matches(pg_temp.slug_of((select (v->>'tenant_id')::uuid from answers where k = 'v4')), '^[a-z0-9][a-z0-9-]{2,47}$',
  'a 200 character name still gets a valid slug');
select is(char_length(pg_temp.slug_of((select (v->>'tenant_id')::uuid from answers where k = 'v4'))), 48, 'cut to exactly 48 characters');

select pg_temp.as_user('5e1f0000-0000-4000-8000-00000000000d', 'expired-inv@synthetic.test');
set local role authenticated;
insert into answers select 'v5', public.signup_create_business();
reset role;
select is((select v->>'created' from answers where k = 'v5'), 'true', 'an expired invitation does not block sign-up');

select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000015', 'susp-inv@synthetic.test');
set local role authenticated;
insert into answers select 'v6', public.signup_create_business();
reset role;
select is((select v->>'created' from answers where k = 'v6'), 'true', 'an invitation into a suspended business does not block sign-up');

select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000017', 'accepted-inv@synthetic.test');
set local role authenticated;
insert into answers select 'v7', public.signup_create_business();
reset role;
select is((select v->>'created' from answers where k = 'v7'), 'true', 'an accepted invitation does not block sign-up');

select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000018', 'revoked-inv@synthetic.test');
set local role authenticated;
insert into answers select 'v8', public.signup_create_business();
reset role;
select is((select v->>'created' from answers where k = 'v8'), 'true', 'a revoked invitation does not block sign-up');

-- ------------------------------------------------------------ slug retry: only a taken slug is retried
-- A probe trigger raises a unique violation on the chosen constraint; a sequence counts the tries (it is not rolled back).
create sequence public.zz_signup_probe_seq;
create function public.zz_signup_probe() returns trigger language plpgsql as $f$
begin
  if nextval('public.zz_signup_probe_seq') <= current_setting('zz.fail_first')::int then
    raise exception 'probe' using errcode = '23505', constraint = current_setting('zz.constraint');
  end if;
  return new;
end;
$f$;
create trigger zz_signup_probe before insert on public.tenants for each row execute function public.zz_signup_probe();

select set_config('zz.fail_first', '2', false);
select set_config('zz.constraint', 'tenants_slug_key', false);
select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000011', 'probe-a@synthetic.test');
set local role authenticated;
insert into answers select 'p1', public.signup_create_business();
reset role;
select is((select v->>'created' from answers where k = 'p1'), 'true', 'two taken slugs are retried and the third try succeeds');
select is(nextval('public.zz_signup_probe_seq')::int, 4, 'it took exactly three inserts (the next number is 4)');

select setval('public.zz_signup_probe_seq', 1, false);
select set_config('zz.fail_first', '99', false);
select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000012', 'probe-b@synthetic.test');
set local role authenticated;
select throws_ok($$select public.signup_create_business()$$, '23505', 'probe', 'a slug that stays taken stops after three tries with the error');
reset role;
select is(nextval('public.zz_signup_probe_seq')::int, 4, 'exactly three inserts were tried');
select is(pg_temp.n_self('5e1f0000-0000-4000-8000-000000000012'), 0, 'and nothing was left behind');

select setval('public.zz_signup_probe_seq', 1, false);
select set_config('zz.constraint', 'tenants_signed_up_by_key', false);
select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000013', 'probe-c@synthetic.test');
set local role authenticated;
select throws_ok($$select public.signup_create_business()$$, '23505', 'probe', 'a unique violation on another constraint is not retried');
reset role;
select is(nextval('public.zz_signup_probe_seq')::int, 2, 'exactly one insert was tried');
drop trigger zz_signup_probe on public.tenants;

-- ------------------------------------------------------------ the new businesses are invisible to other businesses
select pg_temp.as_user('5e1f0000-0000-4000-8000-00000000000f', 'owner-b@synthetic.test');
set local role authenticated;
select is((select count(*)::int from public.tenants where signed_up_by is not null), 0, 'owner B sees no self-created tenant');
select is((select count(*)::int from public.tenants), 1, 'owner B sees only business B');
select is((select count(*)::int from public.audit_log where action = 'tenant.self_created'), 0, 'owner B sees no self_created audit row');
select is((select count(*)::int from public.memberships where role = 'owner' and tenant_id <> '5e1f2222-2222-4222-8222-222222222222'), 0,
  'owner B sees no other business owner');
reset role;
select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000010', 'outsider@synthetic.test');
set local role authenticated;
select is((select count(*)::int from public.tenants), 0, 'a person with no business sees no tenant');
select is((select count(*)::int from public.memberships), 0, 'and no membership');
select is((select count(*)::int from public.audit_log), 0, 'and no audit row');
reset role;

-- ------------------------------------------------------------ an admin can still create two businesses; both stay null
select set_config('request.jwt.claims', json_build_object('sub', '5e1f0000-0000-4000-8000-000000000004', 'role', 'authenticated',
  'email', 'admin@synthetic.test', 'iat', extract(epoch from now())::bigint, 'aal', 'aal2',
  'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
set local role authenticated;
insert into answers select 'a1', public.platform_tenant_create('Admin Made One (synthetic)', 'signup-admin-one', 'America/New_York');
insert into answers select 'a2', public.platform_tenant_create('Admin Made Two (synthetic)', 'signup-admin-two', 'America/New_York');
reset role;
select is((select v->>'ok' from answers where k = 'a1') || '|' || (select v->>'ok' from answers where k = 'a2'), 'true|true',
  'one admin creates two businesses');
select is((select count(*)::int from public.tenants where slug in ('signup-admin-one', 'signup-admin-two') and signed_up_by is null), 2,
  'both have signed_up_by null');

-- ------------------------------------------------------------ the spend gate: unpaid self-created business
-- new1 owns a self-created business that has not paid. Making an invitation is allowed; sending one is not.
select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000001', 'new1@synthetic.test');
set local role authenticated;
insert into answers select 's1', public.member_text_phone_start(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), '+15550142001');
insert into answers select 's2', public.invitation_create(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), 'helper@synthetic.test', 'staff');
reset role;
select is((select v::text from answers where k = 's1'), '{"error": "payment_required"}', 'an unpaid self-created owner cannot start a phone check');
select is(pg_temp.n_phone_rows(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001')), 0,
  'it wrote no phone row, no delivery row and no audit row');
select is((select v->>'ok' from answers where k = 's2'), 'true', 'making an invitation still works before payment');
set local role service_role;
insert into answers select 's3', public.invitation_send_target_service(
  pg_temp.inv_id(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), 'helper@synthetic.test'));
reset role;
select is((select v::text from answers where k = 's3'), '{"error": "payment_required"}', 'the send target refuses an unpaid self-created business');
select is(pg_temp.inv_sends(pg_temp.inv_id(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), 'helper@synthetic.test')), 0,
  'and the send was not claimed');
set local role service_role;
insert into answers select 's3b', public.invitation_send_target_service(
  pg_temp.inv_id(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), 'helper@synthetic.test'),
  pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'));
reset role;
select is((select v::text from answers where k = 's3b'), '{"error": "payment_required"}', 'the owner path refuses the same way');

set local role service_role;
select is(public.tenant_may_spend_service(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001')), false, 'may_spend is false for an unpaid self-created business');
select is(public.tenant_may_spend_service('5e1f1111-1111-4111-8111-111111111111'), true, 'may_spend is true for an admin-created (older) business');
select is(public.tenant_may_spend_service('5e1f9999-9999-4999-8999-999999999999'), false, 'may_spend is false for a business that does not exist');
reset role;

-- A forged tenant id is still a plain not_found, never a different answer.
set local role service_role;
insert into answers select 's3c', public.invitation_send_target_service(
  pg_temp.inv_id(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), 'helper@synthetic.test'), '5e1f2222-2222-4222-8222-222222222222');
reset role;
select is((select v::text from answers where k = 's3c'), '{"error": "not_found"}', 'another business id is not_found, not payment_required');

-- ------------------------------------------------------------ the spend gate: paid self-created business
insert into public.billing_customers (id, tenant_id, stripe_customer_id) values
  ('5e1f0b00-0000-4000-8000-000000000001', pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), 'cus_signup1');
insert into public.billing_subscriptions (id, tenant_id, customer_id, stripe_subscription_id, plan_code, status, stripe_updated_at) values
  ('5e1f0b00-0000-4000-8000-000000000002', pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), '5e1f0b00-0000-4000-8000-000000000001',
   'sub_signup1', 'standard', 'active', now());
insert into public.billing_payments (id, tenant_id, subscription_id, stripe_invoice_id, charge_id, currency, amount_captured_cents, paid_at) values
  ('5e1f0b00-0000-4000-8000-000000000003', pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), '5e1f0b00-0000-4000-8000-000000000002',
   'in_signup1', 'ch_signup1', 'usd', 89800, now());
select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000001', 'new1@synthetic.test');
set local role authenticated;
insert into answers select 'g1', public.member_text_phone_start(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), '+15550142001');
reset role;
set local role service_role;
select is(public.tenant_may_spend_service(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001')), true, 'may_spend is true once the first payment is recorded');
reset role;
select is((select v->>'ok' from answers where k = 'g1'), 'true', 'after the first payment the phone check starts');
select is(pg_temp.n_phone_rows(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001')), 3, 'with its phone row, delivery row and audit row');
set local role service_role;
insert into answers select 'g2', public.invitation_send_target_service(
  pg_temp.inv_id(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), 'helper@synthetic.test'));
reset role;
select is((select v->>'ok' from answers where k = 'g2'), 'true', 'after the first payment the invitation send is claimed');
select is(pg_temp.inv_sends(pg_temp.inv_id(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), 'helper@synthetic.test')), 1, 'one send is recorded');

-- ------------------------------------------------------------ the spend gate: a first payment refunded in full (Q98)
-- Owner ruling 2026-12-18: refunded in full means never paid; a partial refund keeps it paid. The refunded figure is written
-- through the real refund event (L-038), not by a direct update.
set local role service_role;
select is((public.billing_record_refund_event('cus_signup1', 'ch_signup1', 're_signup1', 'succeeded', 1000))->>'applied', 'true', 'the refund event records a partial refund');
select is(public.tenant_may_spend_service(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001')), true, 'a partly refunded first payment still counts as paid');
select is((public.billing_record_refund_event('cus_signup1', 'ch_signup1', 're_signup2', 'succeeded', 89800))->>'applied', 'true', 'the refund event records the full refund');
select is(public.tenant_may_spend_service(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001')), false, 'a first payment refunded in full counts as never paid');
reset role;
select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000001', 'new1@synthetic.test');
set local role authenticated;
insert into answers select 'g1r', public.member_text_phone_start(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), '+15550142009');
reset role;
select is((select v::text from answers where k = 'g1r'), '{"error": "payment_required"}', 'and the phone check is refused again, as before any payment');
select is((select count(*)::int from public.billing_payments where tenant_id = pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001')), 1,
  'the payment row is kept (refund bookkeeping still reads it)');
update public.billing_payments set amount_refunded_cents = 0 where id = '5e1f0b00-0000-4000-8000-000000000003';

-- ------------------------------------------------------------ the spend gate: admin-created businesses are unchanged
select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000003', 'owner-a@synthetic.test');
set local role authenticated;
insert into answers select 'g3', public.member_text_phone_start('5e1f1111-1111-4111-8111-111111111111', '+15550142002');
insert into answers select 'g4', public.invitation_create('5e1f1111-1111-4111-8111-111111111111', 'helper-a@synthetic.test', 'staff');
reset role;
select is((select v->>'ok' from answers where k = 'g3'), 'true', 'an unpaid admin-created business may still start a phone check');
set local role service_role;
insert into answers select 'g5', public.invitation_send_target_service(
  pg_temp.inv_id('5e1f1111-1111-4111-8111-111111111111', 'helper-a@synthetic.test'));
reset role;
select is((select v->>'ok' from answers where k = 'g5'), 'true', 'and may still send an invitation');

-- The old refusals come first and are unchanged: a non-member still gets forbidden, not payment_required.
select pg_temp.as_user('5e1f0000-0000-4000-8000-000000000010', 'outsider@synthetic.test');
set local role authenticated;
insert into answers select 'g6', public.member_text_phone_start(pg_temp.tenant_of('5e1f0000-0000-4000-8000-000000000001'), '+15550142003');
reset role;
select is((select v::text from answers where k = 'g6'), '{"error": "forbidden"}', 'a non-member still gets forbidden, nothing about payment');
select is(pg_temp.tenant_row('5e1f1111-1111-4111-8111-111111111111'), 'active|America/New_York|Signup Alpha (synthetic)|false',
  'an existing business keeps signed_up_by null');

-- ------------------------------------------------------------ Q101: deleting the person who signed up is refused
-- signed_up_by would turn null and an unpaid business would pass the spend gate. The append-only audit row stops both
-- deletes. If a change makes one of these fail, read the Q101 ruling in docs/09-operations.md before editing the test.
select throws_ok($$delete from auth.users where id = '5e1f0000-0000-4000-8000-00000000000b'$$, 'P0001', 'audit_log is append-only',
  'the person who signed up a business cannot be deleted');
select throws_ok($$delete from public.tenants where signed_up_by = '5e1f0000-0000-4000-8000-00000000000b'$$, 'P0001', 'audit_log is append-only',
  'nor can the business they signed up');

select * from finish();
rollback;
