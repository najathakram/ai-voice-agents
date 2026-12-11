-- S6 B1 (migration 20261212040100_settings.sql): tenants.voicemail_number and tenant_settings_save.
-- Owner-only save, tenant isolation, version check, E.164 and loop guard, audit rows with field names only.
-- Synthetic data only. One transaction; rolled back.
-- Note: now() is fixed inside a transaction, so a row's updated_at does not move between saves here. The stale case
-- therefore uses a version that is not the row's (the integration test proves the version moves across transactions).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(39);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000000a1', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a2', 'manager-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a3', 'staff-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000000b1', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('c0000000-0000-4000-8000-0000000000c1', 'owner-c@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, timezone, status) values
  ('11111111-1111-4111-8111-1111111111a1', 'set-alpha', 'Set Alpha (synthetic)', 'America/New_York', 'active'),
  ('22222222-2222-4222-8222-2222222222b2', 'set-bravo', 'Set Bravo (synthetic)', 'America/Chicago', 'active'),
  ('33333333-3333-4333-8333-3333333333c3', 'set-charlie', 'Set Charlie (synthetic)', 'America/Denver', 'suspended');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a2', 'manager', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'staff', true),
  ('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b1', 'owner', true),
  ('33333333-3333-4333-8333-3333333333c3', 'c0000000-0000-4000-8000-0000000000c1', 'owner', true);

-- Helpers (run as the database owner, readable by the test roles).
create function pg_temp.version_of(p uuid) returns timestamptz language sql security definer set search_path = '' as $f$
  select updated_at from public.tenants where id = p;
$f$;
create function pg_temp.audit_count(p uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where tenant_id = p and action = 'tenant.settings_saved';
$f$;
create function pg_temp.row_of(p uuid) returns text language sql security definer set search_path = '' as $f$
  select name || '|' || timezone || '|' || coalesce(voicemail_number, '-') from public.tenants where id = p;
$f$;
grant execute on function pg_temp.version_of(uuid), pg_temp.audit_count(uuid), pg_temp.row_of(uuid) to public;

-- ------------------------------------------------------------ structure and grants
select has_column('public', 'tenants', 'voicemail_number', 'tenants has voicemail_number');
select is(has_function_privilege('anon', 'public.tenant_settings_save(uuid, text, text, text, timestamptz)', 'execute'), false,
  'anon cannot run tenant_settings_save');
select is(has_function_privilege('authenticated', 'public.tenant_settings_save(uuid, text, text, text, timestamptz)', 'execute'), true,
  'signed-in users can run tenant_settings_save');
select is(pg_temp.row_of('11111111-1111-4111-8111-1111111111a1'), 'Set Alpha (synthetic)|America/New_York|-', 'tenant A starts with no voicemail number');

-- ------------------------------------------------------------ no direct client writes
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select throws_ok($$update public.tenants set name = 'Hijacked' where id = '11111111-1111-4111-8111-1111111111a1'$$, '42501', null,
  'an owner cannot update tenants directly');
reset role;

-- ------------------------------------------------------------ not signed in
-- The claims set above outlive reset role: clear them so auth.uid() is null.
set local request.jwt.claims = '';
select throws_ok($$select public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1', 'X', 'America/New_York', null, now())$$,
  '42501', null, 'a call with no signed-in user is refused');

create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated;

-- ------------------------------------------------------------ owner saves
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
insert into answers select 'save1', public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1',
  '  Alpha Roofing (synthetic)  ', 'America/Chicago', '+15550100123', pg_temp.version_of('11111111-1111-4111-8111-1111111111a1'));
select is((select v->>'ok' from answers where k = 'save1'), 'true', 'owner A saves');
select is(pg_temp.row_of('11111111-1111-4111-8111-1111111111a1'), 'Alpha Roofing (synthetic)|America/Chicago|+15550100123',
  'the row holds the trimmed name, the zone and the number');
select is((select v->'changed' from answers where k = 'save1'), '["name","timezone","voicemail_number"]'::jsonb, 'the answer names the changed fields');
select is((select v->'previous'->>'name' from answers where k = 'save1'), 'Set Alpha (synthetic)', 'the answer carries the previous name for Undo');
select is((select v->>'updated_at' from answers where k = 'save1')::timestamptz, pg_temp.version_of('11111111-1111-4111-8111-1111111111a1'),
  'the answer carries the row''s new version');
select is(pg_temp.audit_count('11111111-1111-4111-8111-1111111111a1'), 1, 'one audit row');
select is((select metadata from public.audit_log where tenant_id = '11111111-1111-4111-8111-1111111111a1' and action = 'tenant.settings_saved'),
  '{"changed":["name","timezone","voicemail_number"]}'::jsonb, 'audit metadata holds field names only, no typed values');
select is((select actor_kind from public.audit_log where tenant_id = '11111111-1111-4111-8111-1111111111a1' and action = 'tenant.settings_saved'),
  'user', 'the actor is the user');

-- a save that changes nothing writes nothing
insert into answers select 'same', public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1',
  'Alpha Roofing (synthetic)', 'America/Chicago', '+15550100123', pg_temp.version_of('11111111-1111-4111-8111-1111111111a1'));
select is((select v->'changed' from answers where k = 'same'), '[]'::jsonb, 'an unchanged save reports no changed fields');
select is(pg_temp.audit_count('11111111-1111-4111-8111-1111111111a1'), 1, 'an unchanged save writes no audit row');

-- only the number changes; clearing it with an empty string sets null
insert into answers select 'clear', public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1',
  'Alpha Roofing (synthetic)', 'America/Chicago', '', pg_temp.version_of('11111111-1111-4111-8111-1111111111a1'));
select is((select v->'changed' from answers where k = 'clear'), '["voicemail_number"]'::jsonb, 'clearing the number changes only that field');
select is(pg_temp.row_of('11111111-1111-4111-8111-1111111111a1'), 'Alpha Roofing (synthetic)|America/Chicago|-', 'the number is null again');

-- ------------------------------------------------------------ stale version
select is(public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1', 'Stale Name', 'America/Chicago', null,
  pg_temp.version_of('11111111-1111-4111-8111-1111111111a1') - interval '1 hour')->>'error', 'stale', 'a stale version is refused');
select is(public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1', 'Stale Name', 'America/Chicago', null, null)->>'error', 'stale',
  'no version at all is refused as stale');
select is(pg_temp.row_of('11111111-1111-4111-8111-1111111111a1'), 'Alpha Roofing (synthetic)|America/Chicago|-', 'the row is unchanged after stale saves');
select is(pg_temp.audit_count('11111111-1111-4111-8111-1111111111a1'), 2, 'stale saves wrote no audit rows');

-- ------------------------------------------------------------ validation
select is(public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1', 'Alpha', 'America/Chicago', '555-0100',
  pg_temp.version_of('11111111-1111-4111-8111-1111111111a1'))->>'error', 'invalid', '555-0100 is not E.164');
select is(public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1', 'Alpha', 'America/Chicago', '+0555010012',
  pg_temp.version_of('11111111-1111-4111-8111-1111111111a1'))->>'error', 'invalid', 'a number starting +0 is refused');
select is(public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1', 'Alpha', 'America/Chicago', '+1555',
  pg_temp.version_of('11111111-1111-4111-8111-1111111111a1'))->>'field', 'voicemail_number', 'a too short number names the field');
select is(public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1', '   ', 'America/Chicago', null,
  pg_temp.version_of('11111111-1111-4111-8111-1111111111a1'))->>'field', 'name', 'an empty name is refused');
select is(public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1', 'Alpha', 'Mars/Olympus', null,
  pg_temp.version_of('11111111-1111-4111-8111-1111111111a1'))->>'field', 'timezone', 'an unknown time zone is refused');

-- the loop guard: a number the business is called on is refused (the function is replaced for this test only)
reset role;
create or replace function private.tenant_own_numbers(p_tenant_id uuid) returns setof text language sql stable security definer set search_path = ''
  as $f$ select '+15550100999'::text $f$;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1', 'Alpha', 'America/Chicago', '+15550100999',
  pg_temp.version_of('11111111-1111-4111-8111-1111111111a1'))->>'error', 'invalid', 'one of the business''s own numbers is refused');
select is(public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1', 'Alpha', 'America/Chicago', '+15550100998',
  pg_temp.version_of('11111111-1111-4111-8111-1111111111a1'))->>'ok', 'true', 'a different number is still accepted');
select is(pg_temp.audit_count('11111111-1111-4111-8111-1111111111a1'), 3, 'only the accepted changes were audited');

-- ------------------------------------------------------------ other tenants and roles
-- [X] owner of A cannot save the settings of B
select is(public.tenant_settings_save('22222222-2222-4222-8222-2222222222b2', 'Hijacked', 'America/Chicago', null,
  pg_temp.version_of('22222222-2222-4222-8222-2222222222b2'))->>'error', 'not_found', '[X] owner A gets not_found for tenant B');
select is(pg_temp.row_of('22222222-2222-4222-8222-2222222222b2'), 'Set Bravo (synthetic)|America/Chicago|-', '[X] tenant B is unchanged');
select is(pg_temp.audit_count('22222222-2222-4222-8222-2222222222b2'), 0, '[X] tenant B has no audit rows');
select is(public.tenant_settings_save('99999999-9999-4999-8999-999999999999', 'X', 'America/Chicago', null, now())->>'error', 'not_found',
  'an unknown tenant gets the same answer');
select is(public.tenant_settings_save(null, 'X', 'America/Chicago', null, now())->>'error', 'not_found', 'a null tenant gets the same answer');

-- manager and staff of A cannot save A
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select is(public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1', 'Mgr', 'America/Chicago', null,
  pg_temp.version_of('11111111-1111-4111-8111-1111111111a1'))->>'error', 'not_found', 'a manager gets not_found');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
select is(public.tenant_settings_save('11111111-1111-4111-8111-1111111111a1', 'Staff', 'America/Chicago', null,
  pg_temp.version_of('11111111-1111-4111-8111-1111111111a1'))->>'error', 'not_found', 'staff gets not_found');
select is(pg_temp.row_of('11111111-1111-4111-8111-1111111111a1'), 'Alpha|America/Chicago|+15550100998', 'tenant A holds the owner''s last save');

-- an owner of a suspended tenant is refused (is_member and has_role both stop at suspended tenants)
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-0000000000c1","role":"authenticated"}';
select is(public.tenant_settings_save('33333333-3333-4333-8333-3333333333c3', 'Back', 'America/Denver', null,
  pg_temp.version_of('33333333-3333-4333-8333-3333333333c3'))->>'error', 'not_found', 'an owner of a suspended tenant gets not_found');

reset role;
select * from finish();
rollback;
