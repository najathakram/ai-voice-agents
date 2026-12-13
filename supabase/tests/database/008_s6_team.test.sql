-- S6 B2 (migration 20261212040200_team.sql): invitations, roster, roles, removal, restore, joining a business.
-- Owner-only writes, tenant isolation [X], last-owner guard, verified-address accept, reactivation, send state.
-- Synthetic data only. One transaction; rolled back.
-- Note: now() is fixed inside a transaction, so times that must differ are set by the superuser statements below.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(116);

insert into auth.users (id, email, aud, role, raw_user_meta_data, email_confirmed_at) values
  ('a0000000-0000-4000-8000-0000000000a1', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('a0000000-0000-4000-8000-0000000000a2', 'manager-a@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('a0000000-0000-4000-8000-0000000000a3', 'staff-a@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('a0000000-0000-4000-8000-0000000000a4', 'owner2-a@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('a0000000-0000-4000-8000-0000000000a5', 'removed-a@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('b0000000-0000-4000-8000-0000000000b1', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('d0000000-0000-4000-8000-0000000000d1', 'invitee@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('e0000000-0000-4000-8000-0000000000e1', 'other@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('f0000000-0000-4000-8000-0000000000f1', 'unconfirmed@synthetic.test', 'authenticated', 'authenticated', '{}', null),
  ('aa000000-0000-4000-8000-0000000000aa', 'admin@synthetic.test', 'authenticated', 'authenticated', '{}', now());
insert into public.tenants (id, slug, name, status) values
  ('11111111-1111-4111-8111-1111111111a1', 'team-alpha', 'Team Alpha (synthetic)', 'active'),
  ('22222222-2222-4222-8222-2222222222b2', 'team-bravo', 'Team Bravo (synthetic)', 'active'),
  ('33333333-3333-4333-8333-3333333333c3', 'team-charlie', 'Team Charlie (synthetic)', 'suspended'),
  ('44444444-4444-4444-8444-4444444444d4', 'team-delta', 'Team Delta (synthetic)', 'onboarding');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a2', 'manager', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'staff', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a5', 'manager', false),
  ('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b1', 'owner', true);
insert into public.platform_admins (user_id) values ('aa000000-0000-4000-8000-0000000000aa');

-- Helpers (run as the database owner, readable by the test roles).
create function pg_temp.inv_open(p_tenant uuid, p_email text) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.invitations where tenant_id = p_tenant and email = p_email and accepted_at is null and revoked_at is null;
$f$;
create function pg_temp.inv_id(p_tenant uuid, p_email text) returns uuid language sql security definer set search_path = '' as $f$
  select id from public.invitations where tenant_id = p_tenant and email = p_email and accepted_at is null and revoked_at is null;
$f$;
create function pg_temp.inv_days(p_tenant uuid, p_email text) returns interval language sql security definer set search_path = '' as $f$
  select expires_at - created_at from public.invitations where tenant_id = p_tenant and email = p_email and revoked_at is null;
$f$;
create function pg_temp.inv_inviter_null(p_tenant uuid, p_email text) returns boolean language sql security definer set search_path = '' as $f$
  select invited_by is null from public.invitations where tenant_id = p_tenant and email = p_email and revoked_at is null;
$f$;
create function pg_temp.audit_n(p_tenant uuid, p_action text) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where tenant_id = p_tenant and action = p_action;
$f$;
create function pg_temp.audit_all(p_tenant uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where tenant_id = p_tenant;
$f$;
create function pg_temp.m_state(p_tenant uuid, p_user uuid) returns text language sql security definer set search_path = '' as $f$
  select coalesce((select role::text || '|' || active::text from public.memberships where tenant_id = p_tenant and user_id = p_user), 'none');
$f$;
create function pg_temp.owners(p_tenant uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.memberships where tenant_id = p_tenant and role = 'owner' and active;
$f$;
-- The send state of one invitation as the owner's roster reports it (call it while signed in as an owner of A).
create function pg_temp.send_state(p_email text) returns text language sql as $f$
  select e->>'send_state' from jsonb_array_elements(public.team_roster('11111111-1111-4111-8111-1111111111a1') -> 'invitations') e where e->>'email' = p_email;
$f$;
grant execute on function pg_temp.inv_open(uuid, text), pg_temp.inv_id(uuid, text), pg_temp.inv_days(uuid, text),
  pg_temp.inv_inviter_null(uuid, text), pg_temp.audit_n(uuid, text), pg_temp.audit_all(uuid), pg_temp.m_state(uuid, uuid),
  pg_temp.owners(uuid), pg_temp.send_state(text) to public;

create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated;

-- ------------------------------------------------------------ structure and grants
select has_table('public', 'invitations', 'invitations exists');
select is((select relrowsecurity from pg_class where oid = 'public.invitations'::regclass), true, 'RLS is on for invitations');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and table_name = 'invitations' and grantee in ('anon', 'authenticated')), 0,
  'clients have no grant on invitations (the roster function is the only read)');
select is((select count(*)::int from information_schema.columns
           where table_schema = 'public' and table_name = 'invitations' and column_name ~ 'token|secret|code'), 0,
  'the invitation row holds no token');
select is(has_function_privilege('anon', 'public.invitation_create(uuid, text, public.member_role)', 'execute'), false,
  'anon cannot create invitations');
select is(has_function_privilege('authenticated', 'public.invitation_send_target_service(uuid, uuid, integer)', 'execute'), false,
  'signed-in users cannot run the send target function');
select is(has_function_privilege('authenticated', 'public.invitation_send_record_service(uuid, text)', 'execute'), false,
  'signed-in users cannot record a send');
select is(has_function_privilege('service_role', 'public.invitation_send_target_service(uuid, uuid, integer)', 'execute'), true,
  'the service role can run the send target function');
select is(has_function_privilege('authenticated', 'private.active_owner_count(uuid)', 'execute'), false,
  'a signed-in user cannot count the owners of a business');
select is(has_function_privilege('authenticated', 'private.verified_email()', 'execute'), false,
  'a signed-in user cannot call the verified-address helper directly');
select throws_ok($$select public.invitation_create('11111111-1111-4111-8111-1111111111a1', 'x@synthetic.test', 'staff')$$,
  '42501', null, 'a call with no signed-in user is refused');

-- ------------------------------------------------------------ invite: who may, what is stored
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
insert into answers select 'c1', public.invitation_create('11111111-1111-4111-8111-1111111111a1', '  Invitee@Synthetic.Test ', 'manager');
select is((select v->>'ok' from answers where k = 'c1'), 'true', 'owner A invites a manager');
select is(pg_temp.inv_open('11111111-1111-4111-8111-1111111111a1', 'invitee@synthetic.test'), 1, 'the address is stored trimmed and lowercased, one open row');
select is(pg_temp.inv_days('11111111-1111-4111-8111-1111111111a1', 'invitee@synthetic.test'), interval '7 days', 'the invitation lasts 7 days');
select is(pg_temp.audit_n('11111111-1111-4111-8111-1111111111a1', 'invitation.created'), 1, 'one audit row for the invitation');
select is((select metadata from public.audit_log where action = 'invitation.created' and tenant_id = '11111111-1111-4111-8111-1111111111a1'),
  '{"role":"manager"}'::jsonb, 'audit metadata holds the role only, not the address');

insert into answers select 'c2', public.invitation_create('11111111-1111-4111-8111-1111111111a1', 'invitee@synthetic.test', 'staff');
select is((select v->>'error' from answers where k = 'c2'), 'already_invited', 'a second open invitation for the same address is refused');
insert into answers select 'c3', public.invitation_create('11111111-1111-4111-8111-1111111111a1', 'manager-a@synthetic.test', 'staff');
select is((select v->>'error' from answers where k = 'c3'), 'already_member', 'an active member cannot be invited');
insert into answers select 'c4', public.invitation_create('11111111-1111-4111-8111-1111111111a1', 'not an address', 'staff');
select is((select v->>'error' from answers where k = 'c4'), 'invalid', 'a malformed address is refused');
insert into answers select 'c5', public.invitation_create('22222222-2222-4222-8222-2222222222b2', 'x@synthetic.test', 'staff');
select is((select v->>'error' from answers where k = 'c5'), 'not_found', '[X] owner of A cannot invite into B');

set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated","email":"manager-a@synthetic.test"}';
insert into answers select 'c6', public.invitation_create('11111111-1111-4111-8111-1111111111a1', 'viamgr@synthetic.test', 'staff');
select is((select v->>'error' from answers where k = 'c6'), 'not_found', 'a manager cannot invite');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated","email":"staff-a@synthetic.test"}';
insert into answers select 'c7', public.invitation_create('11111111-1111-4111-8111-1111111111a1', 'viastaff@synthetic.test', 'staff');
select is((select v->>'error' from answers where k = 'c7'), 'not_found', 'staff cannot invite');
reset role;
select is(pg_temp.inv_open('11111111-1111-4111-8111-1111111111a1', 'viamgr@synthetic.test')
        + pg_temp.inv_open('11111111-1111-4111-8111-1111111111a1', 'viastaff@synthetic.test')
        + pg_temp.inv_open('22222222-2222-4222-8222-2222222222b2', 'x@synthetic.test'), 0, 'no row was written by any refused call');

-- An open invitation that ran out is closed and replaced when the same address is invited again.
insert into public.invitations (tenant_id, email, role, created_at, expires_at)
  values ('11111111-1111-4111-8111-1111111111a1', 'old@synthetic.test', 'staff', now() - interval '10 days', now() - interval '3 days');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
insert into answers select 'c8', public.invitation_create('11111111-1111-4111-8111-1111111111a1', 'old@synthetic.test', 'manager');
select is((select v->>'ok' from answers where k = 'c8'), 'true', 'an expired open invitation does not block a new one');
reset role;
select is((select count(*)::int from public.invitations where tenant_id = '11111111-1111-4111-8111-1111111111a1' and email = 'old@synthetic.test' and revoked_at is not null), 1,
  'the expired row was closed');
select is(pg_temp.inv_open('11111111-1111-4111-8111-1111111111a1', 'old@synthetic.test'), 1, 'exactly one open row for that address');
select is((select count(*)::int from public.audit_log where action = 'invitation.created' and metadata ? 'replaced_invitation_id'), 1,
  'closing an expired invitation is audited: the new row names the one it replaced');

-- ------------------------------------------------------------ roster
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
insert into answers select 'r1', public.team_roster('11111111-1111-4111-8111-1111111111a1');
select ok((select v->'members' from answers where k = 'r1') @> '[{"email":"staff-a@synthetic.test","role":"staff","active":true}]'::jsonb,
  'the owner sees members with emails and roles');
select ok((select v->'members' from answers where k = 'r1') @> '[{"email":"owner-a@synthetic.test","is_me":true}]'::jsonb, 'the roster marks the caller');
select ok((select v->'invitations' from answers where k = 'r1') @> '[{"email":"invitee@synthetic.test","role":"manager","send_state":"not_sent"}]'::jsonb,
  'open invitations are listed with their send state');
insert into answers select 'r2', public.team_roster('22222222-2222-4222-8222-2222222222b2');
select is((select v->>'error' from answers where k = 'r2'), 'not_found', '[X] owner of A cannot read the roster of B');
select is((select v ? 'members' from answers where k = 'r2'), false, '[X] and gets no member list or email');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated","email":"manager-a@synthetic.test"}';
insert into answers select 'r3', public.team_roster('11111111-1111-4111-8111-1111111111a1');
select ok((select v->'members' from answers where k = 'r3') @> '[{"email":"owner-a@synthetic.test"}]'::jsonb, 'a manager reads the roster with emails');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated","email":"staff-a@synthetic.test"}';
insert into answers select 'r4', public.team_roster('11111111-1111-4111-8111-1111111111a1');
select is((select v->>'error' from answers where k = 'r4'), 'not_found', 'staff get no roster and no emails');
reset role;

-- ------------------------------------------------------------ revoke
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
insert into answers select 'v0', public.invitation_create('11111111-1111-4111-8111-1111111111a1', 'revme@synthetic.test', 'staff');
insert into answers select 'v1', public.invitation_revoke('11111111-1111-4111-8111-1111111111a1', (select (v->>'invitation_id')::uuid from answers where k = 'v0'));
select is((select v->>'ok' from answers where k = 'v1'), 'true', 'the owner cancels an invitation');
select is(pg_temp.inv_open('11111111-1111-4111-8111-1111111111a1', 'revme@synthetic.test'), 0, 'it is no longer open');
select is(pg_temp.audit_n('11111111-1111-4111-8111-1111111111a1', 'invitation.revoked'), 1, 'one audit row for the cancel');
insert into answers select 'v2', public.invitation_revoke('11111111-1111-4111-8111-1111111111a1', (select (v->>'invitation_id')::uuid from answers where k = 'v0'));
select is((select v->>'error' from answers where k = 'v2'), 'not_found', 'cancelling twice answers not_found');
reset role;

insert into public.invitations (id, tenant_id, email, role)
  values ('b1000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-2222222222b2', 'bravo-invite@synthetic.test', 'staff');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
insert into answers select 'v3', public.invitation_revoke('11111111-1111-4111-8111-1111111111a1', 'b1000000-0000-4000-8000-000000000001');
insert into answers select 'v4', public.invitation_revoke('22222222-2222-4222-8222-2222222222b2', 'b1000000-0000-4000-8000-000000000001');
select is((select v->>'error' from answers where k = 'v3') || '|' || (select v->>'error' from answers where k = 'v4'), 'not_found|not_found',
  '[X] owner of A cannot cancel the invitation of B, by either tenant id');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated","email":"manager-a@synthetic.test"}';
insert into answers select 'v5', public.invitation_revoke('11111111-1111-4111-8111-1111111111a1', pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'invitee@synthetic.test'));
select is((select v->>'error' from answers where k = 'v5'), 'not_found', 'a manager cannot cancel an invitation');
reset role;
select is(pg_temp.inv_open('22222222-2222-4222-8222-2222222222b2', 'bravo-invite@synthetic.test')
        + pg_temp.inv_open('11111111-1111-4111-8111-1111111111a1', 'invitee@synthetic.test'), 2, 'those invitations are still open');

-- ------------------------------------------------------------ send: claim and record (service functions)
insert into answers select 's1', public.invitation_send_target_service(pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'invitee@synthetic.test'),
  '11111111-1111-4111-8111-1111111111a1', 30);
select is((select v->>'account_confirmed' from answers where k = 's1'), 'true', 'an address with a confirmed account is reported as such (read in SQL)');
select is((select v->>'email' from answers where k = 's1'), 'invitee@synthetic.test', 'the target is the invitation''s own address');
insert into answers select 's2', public.invitation_send_target_service(pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'invitee@synthetic.test'),
  '11111111-1111-4111-8111-1111111111a1', 30);
select is((select v->>'error' from answers where k = 's2'), 'too_soon', 'a second claim inside the gap is refused');
insert into answers select 's3', public.invitation_send_target_service(pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'old@synthetic.test'),
  '22222222-2222-4222-8222-2222222222b2', 30);
select is((select v->>'error' from answers where k = 's3'), 'not_found', '[X] the target function refuses another business''s id');
insert into answers select 's4', public.invitation_send_target_service(pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'old@synthetic.test'), null, 30);
select is((select v->>'account_confirmed' from answers where k = 's4'), 'false', 'an address with no account is reported as such');
select is((select send_count from public.invitations where id = pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'old@synthetic.test')), 1,
  'a claim counts one send');

select is((public.invitation_send_record_service(pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'invitee@synthetic.test'), null))->>'ok', 'true',
  'a successful send is recorded');
select is((public.invitation_send_record_service(pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'old@synthetic.test'), 'rate_limited'))->>'ok', 'true',
  'a failed send is recorded');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
select is(pg_temp.send_state('invitee@synthetic.test') || '|' || pg_temp.send_state('old@synthetic.test'), 'sent|failed',
  'the roster shows sent and failed from the recorded outcomes');
reset role;
select is((select last_send_error from public.invitations where id = pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'old@synthetic.test')), 'rate_limited',
  'the failure code is stored');
select is((public.invitation_send_record_service(pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'old@synthetic.test'), 'something odd'))->>'ok', 'true',
  'an unknown error code is accepted');
select is((select last_send_error from public.invitations where id = pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'old@synthetic.test')), 'send_failed',
  'and is stored as send_failed');
select is(pg_temp.audit_n('11111111-1111-4111-8111-1111111111a1', 'invitation.send_recorded'), 3, 'each recorded outcome has a service audit row');
select is((select count(*)::int from public.audit_log where action = 'invitation.send_recorded' and actor_kind = 'service' and actor_user_id is null), 3,
  'recorded by the service, not by a person');

-- A send that was started and never recorded is unknown (L-027), then sending while it is recent.
update public.invitations set send_started_at = now() - interval '10 minutes', last_sent_at = now() - interval '20 minutes', last_send_error = null
 where id = pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'old@synthetic.test');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
select is(pg_temp.send_state('old@synthetic.test'), 'unknown', 'a start with no recorded outcome is unknown, not sent');
reset role;
update public.invitations set send_started_at = now() - interval '1 minute', last_sent_at = null
 where id = pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'old@synthetic.test');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
select is(pg_temp.send_state('old@synthetic.test'), 'sending', 'a recent start is sending');
reset role;

select is((public.invitation_send_target_service((select (v->>'invitation_id')::uuid from answers where k = 'v0'), null, 30))->>'error', 'not_found',
  'a cancelled invitation cannot be sent');
insert into public.invitations (id, tenant_id, email, role, created_at, expires_at)
  values ('a1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-1111111111a1', 'gone@synthetic.test', 'staff', now() - interval '10 days', now() - interval '1 day');
select is((public.invitation_send_target_service('a1000000-0000-4000-8000-000000000001', null, 30))->>'error', 'not_found', 'an expired invitation cannot be sent');
select is(public.invitation_is_open_service('a1000000-0000-4000-8000-000000000001'), false, 'an expired invitation is not open');
select is(public.invitation_is_open_service(pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'invitee@synthetic.test')), true, 'an unused, unexpired invitation is open');

-- The gap has a floor above the hosted Auth minimum interval per address; the public path has a total cap; a suspended business is never mailed.
insert into public.invitations (id, tenant_id, email, role, send_started_at, send_count) values
  ('a2000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-1111111111a1', 'floor@synthetic.test', 'staff', now() - interval '60 seconds', 1),
  ('a3000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-1111111111a1', 'cap@synthetic.test', 'staff', null, 5),
  ('a4000000-0000-4000-8000-000000000004', '33333333-3333-4333-8333-3333333333c3', 'susp@synthetic.test', 'staff', null, 0);
select is((public.invitation_send_target_service('a2000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-1111111111a1', 5))->>'error', 'too_soon',
  'a gap shorter than 90 seconds is raised to 90: a send 60 seconds ago is refused even when 5 is asked for');
update public.invitations set send_started_at = now() - interval '100 seconds' where id = 'a2000000-0000-4000-8000-000000000002';
select is((public.invitation_send_target_service('a2000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-1111111111a1', 5))->>'ok', 'true',
  'a send 100 seconds ago may be repeated');
select is((public.invitation_send_target_service('a3000000-0000-4000-8000-000000000003', null, 90))->>'error', 'too_soon',
  'the public path stops after 5 sends over the invitation''s life');
select is((public.invitation_send_target_service('a3000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-1111111111a1', 90))->>'ok', 'true',
  'the owner path is not held to that cap');
select is((public.invitation_send_target_service('a4000000-0000-4000-8000-000000000004', null, 90))->>'error', 'not_found',
  'a suspended business''s invitation is never mailed');
select is(public.invitation_is_open_service('a4000000-0000-4000-8000-000000000004'), false, 'and is not offered a new link');

-- ------------------------------------------------------------ accept: only the verified address
set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-0000000000d1","role":"authenticated","email":"invitee@synthetic.test"}';
insert into answers select 'm1', public.my_open_invitations();
select ok((select v from answers where k = 'm1') @> '[{"tenant_name":"Team Alpha (synthetic)","role":"manager","expired":false}]'::jsonb,
  'the invited person sees their open invitation with the business name');

set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-0000000000e1","role":"authenticated","email":"other@synthetic.test"}';
insert into answers select 'a1', public.invitation_accept(pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'invitee@synthetic.test'));
select is((select v->>'error' from answers where k = 'a1'), 'not_found', 'a different signed-in user cannot accept it');
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-0000000000d1","role":"authenticated","email":"other@synthetic.test"}';
insert into answers select 'a2', public.invitation_accept(pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'invitee@synthetic.test'));
select is((select v->>'error' from answers where k = 'a2'), 'not_found', 'a token whose email claim is not the account''s email is refused');
reset role;
select is(pg_temp.inv_open('11111111-1111-4111-8111-1111111111a1', 'invitee@synthetic.test'), 1, 'the invitation is still open after both refusals');

set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
insert into answers select 'a3', public.invitation_create('11111111-1111-4111-8111-1111111111a1', 'unconfirmed@synthetic.test', 'staff');
set local request.jwt.claims = '{"sub":"f0000000-0000-4000-8000-0000000000f1","role":"authenticated","email":"unconfirmed@synthetic.test"}';
insert into answers select 'a4', public.invitation_accept((select (v->>'invitation_id')::uuid from answers where k = 'a3'));
select is((select v->>'error' from answers where k = 'a4'), 'not_found', 'an address that is not confirmed cannot accept');

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-0000000000d1","role":"authenticated","email":"invitee@synthetic.test"}';
insert into answers select 'a5', public.invitation_accept(pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'invitee@synthetic.test'));
select is((select v->>'ok' from answers where k = 'a5'), 'true', 'the invited person accepts');
select is((select v->>'tenant_id' from answers where k = 'a5'), '11111111-1111-4111-8111-1111111111a1', 'the answer names the business');
select is(pg_temp.m_state('11111111-1111-4111-8111-1111111111a1', 'd0000000-0000-4000-8000-0000000000d1'), 'manager|true', 'they are an active manager');
select is((select count(*)::int from public.memberships where user_id = 'd0000000-0000-4000-8000-0000000000d1'), 1, '[X] one membership only, in A, none in B');
select is(pg_temp.audit_n('11111111-1111-4111-8111-1111111111a1', 'invitation.accepted'), 1, 'one audit row for joining');
insert into answers select 'a6', public.invitation_accept((select (v->>'invitation_id')::uuid from answers where k = 'c1'));
select is((select v->>'error' from answers where k = 'a6'), 'not_found', 'an invitation is single use');

-- a removed member invited again comes back with the INVITED role, with no duplicate-key error
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
insert into answers select 'a7', public.invitation_create('11111111-1111-4111-8111-1111111111a1', 'removed-a@synthetic.test', 'staff');
select is((select v->>'ok' from answers where k = 'a7'), 'true', 'a removed person can be invited again');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a5","role":"authenticated","email":"removed-a@synthetic.test"}';
select lives_ok($$select public.invitation_accept((select (v->>'invitation_id')::uuid from answers where k = 'a7'))$$, 'accepting reactivates the old membership with no key error');
reset role;
select is(pg_temp.m_state('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a5'), 'staff|true', 'active again, with the invited role (staff), not the old one (manager)');
select is((select count(*)::int from public.audit_log where action = 'invitation.accepted' and metadata->>'reactivated' = 'true'), 1, 'the audit row says it was a reactivation');

-- expired and suspended
insert into public.invitations (tenant_id, email, role, created_at, expires_at)
  values ('11111111-1111-4111-8111-1111111111a1', 'other@synthetic.test', 'staff', now() - interval '10 days', now() - interval '1 day');
insert into public.invitations (id, tenant_id, email, role)
  values ('c3000000-0000-4000-8000-000000000001', '33333333-3333-4333-8333-3333333333c3', 'other@synthetic.test', 'staff');
set local role authenticated;
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-0000000000e1","role":"authenticated","email":"other@synthetic.test"}';
insert into answers select 'a8', public.invitation_accept(pg_temp.inv_id('11111111-1111-4111-8111-1111111111a1', 'other@synthetic.test'));
select is((select v->>'error' from answers where k = 'a8'), 'expired', 'an invitation past its seven days answers expired to its own address');
insert into answers select 'a9', public.invitation_accept('c3000000-0000-4000-8000-000000000001');
select is((select v->>'error' from answers where k = 'a9'), 'not_found', 'an invitation to a suspended business cannot be accepted');
insert into answers select 'm2', public.my_open_invitations();
select ok((select v from answers where k = 'm2') @> '[{"expired":true}]'::jsonb and jsonb_array_length((select v from answers where k = 'm2')) = 1,
  'the list marks the expired one and leaves out the suspended business');
reset role;

-- ------------------------------------------------------------ roles and removal
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a4', 'owner', true);
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
insert into answers select 'p1', public.membership_set_role('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'manager', 'staff');
select is((select v->>'changed' from answers where k = 'p1') || '|' || (select v->>'previous_role' from answers where k = 'p1'), 'true|staff', 'the owner changes a role and gets the old one back for Undo');
select is(pg_temp.m_state('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3'), 'manager|true', 'the role changed');
select is((select metadata from public.audit_log where action = 'membership.role_set' and tenant_id = '11111111-1111-4111-8111-1111111111a1'),
  '{"from":"staff","to":"manager"}'::jsonb, 'one audit row with from and to');
insert into answers select 'p2', public.membership_set_role('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'staff', 'staff');
select is((select v->>'error' from answers where k = 'p2') || '|' || (select v->>'role' from answers where k = 'p2'), 'stale|manager',
  'a screen that showed an old role does not overwrite the newer one');
insert into answers select 'p3', public.membership_set_role('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'manager', 'manager');
select is((select v->>'changed' from answers where k = 'p3'), 'false', 'setting the role a person already has changes nothing');
select is(pg_temp.audit_n('11111111-1111-4111-8111-1111111111a1', 'membership.role_set'), 1, 'and writes no second audit row');

set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated","email":"manager-a@synthetic.test"}';
insert into answers select 'p4', public.membership_set_role('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'staff', 'manager');
insert into answers select 'p5', public.membership_remove('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a5');
select is((select v->>'error' from answers where k = 'p4') || '|' || (select v->>'error' from answers where k = 'p5'), 'not_found|not_found',
  'a manager can neither change a role nor remove anyone');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated","email":"staff-a@synthetic.test"}';
insert into answers select 'p6', public.membership_remove('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a2');
select is((select v->>'error' from answers where k = 'p6'), 'not_found', 'staff cannot remove anyone');

set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
insert into answers select 'x1', public.membership_set_role('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b1', 'staff', 'owner');
insert into answers select 'x2', public.membership_remove('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b1');
select is((select v->>'error' from answers where k = 'x1') || '|' || (select v->>'error' from answers where k = 'x2'), 'not_found|not_found',
  '[X] owner of A cannot set the role of, or remove, the owner of B');
insert into answers select 'x3', public.membership_remove('11111111-1111-4111-8111-1111111111a1', 'b0000000-0000-4000-8000-0000000000b1');
select is((select v->>'error' from answers where k = 'x3'), 'not_found', '[X] nor reach B''s owner by naming tenant A');
reset role;
select is(pg_temp.m_state('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b1'), 'owner|true', '[X] B''s owner is unchanged');

-- last active owner: make a1 the only owner of A
update public.memberships set active = false where tenant_id = '11111111-1111-4111-8111-1111111111a1' and user_id = 'a0000000-0000-4000-8000-0000000000a4';
insert into answers values ('audit_before', to_jsonb(pg_temp.audit_all('11111111-1111-4111-8111-1111111111a1')));
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
insert into answers select 'l1', public.membership_set_role('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'manager', 'owner');
insert into answers select 'l2', public.membership_remove('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1');
select is((select v->>'error' from answers where k = 'l1') || '|' || (select v->>'error' from answers where k = 'l2'), 'last_owner|last_owner',
  'the last owner can neither demote nor remove themselves');
reset role;
select is(pg_temp.m_state('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1'), 'owner|true', 'the owner is kept');
select is(pg_temp.audit_all('11111111-1111-4111-8111-1111111111a1'), (select (v)::text::int from answers where k = 'audit_before'), 'and nothing was audited');

-- two owners: one steps down, the other removes them
update public.memberships set active = true where tenant_id = '11111111-1111-4111-8111-1111111111a1' and user_id = 'a0000000-0000-4000-8000-0000000000a4';
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
insert into answers select 'l3', public.membership_set_role('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'manager', 'owner');
select is((select v->>'ok' from answers where k = 'l3'), 'true', 'with a second owner, an owner may step down');
reset role;
select is(pg_temp.owners('11111111-1111-4111-8111-1111111111a1'), 1, 'one owner is left');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a4","role":"authenticated","email":"owner2-a@synthetic.test"}';
insert into answers select 'l4', public.membership_remove('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1');
select is((select v->>'ok' from answers where k = 'l4') || '|' || (select v->>'role' from answers where k = 'l4'), 'true|manager', 'the owner removes the former owner and gets the role for Undo');
select is(pg_temp.audit_n('11111111-1111-4111-8111-1111111111a1', 'membership.removed'), 1, 'one audit row for the removal');
insert into answers select 'l5', public.membership_remove('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a4');
select is((select v->>'error' from answers where k = 'l5'), 'last_owner', 'the remaining owner cannot remove themselves');

-- a removed member is out at once
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"owner-a@synthetic.test"}';
select is((select private.is_member('11111111-1111-4111-8111-1111111111a1')), false, 'a removed member is no longer a member');
select is(public.team_roster('11111111-1111-4111-8111-1111111111a1')->>'error', 'not_found', 'and reads no roster');

-- restore (Undo)
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a4","role":"authenticated","email":"owner2-a@synthetic.test"}';
insert into answers select 'u1', public.membership_restore('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'manager');
select is((select v->>'ok' from answers where k = 'u1'), 'true', 'Undo restores a removal');
select is(pg_temp.m_state('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1'), 'manager|true', 'active again with the role it had');
insert into answers select 'u2', public.membership_restore('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'manager');
select is((select v->>'error' from answers where k = 'u2'), 'stale', 'restoring someone who is active is a no-op answer');
insert into answers select 'u3', public.membership_remove('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3');
reset role;
alter table public.memberships disable trigger memberships_updated_at;
update public.memberships set updated_at = now() - interval '1 hour'
 where tenant_id = '11111111-1111-4111-8111-1111111111a1' and user_id = 'a0000000-0000-4000-8000-0000000000a3';
alter table public.memberships enable trigger memberships_updated_at;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a4","role":"authenticated","email":"owner2-a@synthetic.test"}';
insert into answers select 'u4', public.membership_restore('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'manager');
select is((select v->>'error' from answers where k = 'u4'), 'not_found', 'a removal older than 2 minutes cannot be undone this way (it needs a new invitation and Join)');
reset role;
select is(pg_temp.m_state('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3'), 'manager|false', 'that person stays removed');

-- ------------------------------------------------------------ platform branch: no owner yet, owner role, not the admin's own address
select set_config('request.jwt.claims', json_build_object('sub', 'aa000000-0000-4000-8000-0000000000aa', 'role', 'authenticated',
  'email', 'admin@synthetic.test', 'iat', extract(epoch from now())::bigint, 'aal', 'aal2',
  'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
set local role authenticated;
insert into answers select 'z1', public.invitation_create('44444444-4444-4444-8444-4444444444d4', 'firstowner@synthetic.test', 'owner');
select is((select v->>'ok' from answers where k = 'z1'), 'true', 'a platform admin invites the first owner of a business that has none');
select is((select actor_kind from public.audit_log where action = 'invitation.created' and tenant_id = '44444444-4444-4444-8444-4444444444d4'), 'platform_admin',
  'recorded as the platform admin');
select is(pg_temp.inv_inviter_null('44444444-4444-4444-8444-4444444444d4', 'firstowner@synthetic.test'), true, 'the invitation has no member as inviter');
insert into answers select 'z2', public.invitation_create('44444444-4444-4444-8444-4444444444d4', 'second@synthetic.test', 'manager');
insert into answers select 'z3', public.invitation_create('44444444-4444-4444-8444-4444444444d4', 'admin@synthetic.test', 'owner');
insert into answers select 'z4', public.invitation_create('11111111-1111-4111-8111-1111111111a1', 'sneaky@synthetic.test', 'owner');
select is((select v->>'error' from answers where k = 'z2') || '|' || (select v->>'error' from answers where k = 'z3') || '|' || (select v->>'error' from answers where k = 'z4'),
  'not_found|not_found|not_found', 'the admin cannot invite a non-owner, invite themselves, or invite into a business that has an owner');
reset role;
select is(pg_temp.inv_open('44444444-4444-4444-8444-4444444444d4', 'admin@synthetic.test') + pg_temp.inv_open('11111111-1111-4111-8111-1111111111a1', 'sneaky@synthetic.test'), 0,
  'none of those wrote a row');

select * from finish();
rollback;
