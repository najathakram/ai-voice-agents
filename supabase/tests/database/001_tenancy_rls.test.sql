-- A04 RLS isolation tests (SRS-11, SRS-16). Synthetic tenants and users only.
-- Runs inside one transaction and rolls back. Executed by `pnpm test:rls` (supabase test db).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(31);

-- ------------------------------------------------------------ fixtures (as postgres)
insert into auth.users (id, email, aud, role)
values
  ('a0000000-0000-4000-8000-00000000000a', 'owner-a@synthetic.test', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-00000000000b', 'staff-a@synthetic.test', 'authenticated', 'authenticated'),
  ('b0000000-0000-4000-8000-00000000000a', 'owner-b@synthetic.test', 'authenticated', 'authenticated'),
  ('c0000000-0000-4000-8000-00000000000c', 'outsider@synthetic.test', 'authenticated', 'authenticated'),
  ('d0000000-0000-4000-8000-00000000000d', 'admin@synthetic.test', 'authenticated', 'authenticated'),
  ('e0000000-0000-4000-8000-00000000000e', 'revoked-a@synthetic.test', 'authenticated', 'authenticated');

insert into public.tenants (id, slug, name, timezone, status) values
  ('11111111-1111-4111-8111-111111111111', 'alpha-builders', 'Alpha Builders (synthetic)', 'America/New_York', 'active'),
  ('22222222-2222-4222-8222-222222222222', 'bravo-roofing', 'Bravo Roofing (synthetic)', 'America/Chicago', 'active');

insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000a', 'owner', true),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000b', 'staff', true),
  ('11111111-1111-4111-8111-111111111111', 'e0000000-0000-4000-8000-00000000000e', 'manager', false),
  ('22222222-2222-4222-8222-222222222222', 'b0000000-0000-4000-8000-00000000000a', 'owner', true);

insert into public.platform_admins (user_id) values ('d0000000-0000-4000-8000-00000000000d');

insert into public.audit_log (tenant_id, actor_kind, action, resource_type) values
  ('11111111-1111-4111-8111-111111111111', 'service', 'tenant.created', 'tenant'),
  ('22222222-2222-4222-8222-222222222222', 'service', 'tenant.created', 'tenant');

insert into storage.objects (bucket_id, name, owner) values
  ('recordings', '11111111-1111-4111-8111-111111111111/call-1/audio.wav', null),
  ('recordings', '22222222-2222-4222-8222-222222222222/call-2/audio.wav', null),
  ('recordings', 'not-a-uuid/call-3/audio.wav', null);

-- ------------------------------------------------------------ schema-level guarantees
select ok((select relrowsecurity from pg_class where oid = 'public.tenants'::regclass), 'RLS on tenants');
select ok((select relrowsecurity from pg_class where oid = 'public.memberships'::regclass), 'RLS on memberships');
select ok((select relrowsecurity from pg_class where oid = 'public.audit_log'::regclass), 'RLS on audit_log');
select ok((select relrowsecurity from pg_class where oid = 'public.platform_admins'::regclass), 'RLS on platform_admins');
select is((select public from storage.buckets where id = 'recordings'), false, 'recordings bucket is private');
select ok(not exists (
  select 1 from pg_namespace n where n.nspname = 'private'
    and has_schema_privilege('anon', n.oid, 'USAGE')), 'anon cannot use private schema');

-- ------------------------------------------------------------ owner of tenant A
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';

select results_eq('select slug from public.tenants order by slug', array['alpha-builders'],
  'owner A sees only tenant A');
select is((select count(*)::int from public.memberships), 3, 'owner A sees A roster (incl. inactive) only');
select is((select count(*)::int from public.memberships
  where tenant_id = '22222222-2222-4222-8222-222222222222'), 0, 'owner A cannot see B memberships');
select is((select count(*)::int from public.audit_log), 1, 'owner A sees only A audit rows');
select results_eq('select name from storage.objects where bucket_id = ''recordings'' order by name',
  array['11111111-1111-4111-8111-111111111111/call-1/audio.wav'], 'owner A reads only A recordings');

select throws_ok(
  $$insert into public.memberships (tenant_id, user_id, role)
    values ('22222222-2222-4222-8222-222222222222', 'a0000000-0000-4000-8000-00000000000a', 'owner')$$,
  '42501', null, 'owner A cannot grant self membership in B');
select throws_ok(
  $$insert into public.memberships (tenant_id, user_id, role)
    values ('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-00000000000c', 'staff')$$,
  '42501', null, 'owner A cannot write memberships directly (server-only)');
select throws_ok($$update public.tenants set name = 'x'$$, '42501', null, 'clients cannot update tenants');
select throws_ok($$insert into public.platform_admins (user_id) values ('a0000000-0000-4000-8000-00000000000a')$$,
  '42501', null, 'owner A cannot make self platform admin');
select throws_ok($$delete from public.audit_log$$, '42501', null, 'clients cannot delete audit rows');

-- ------------------------------------------------------------ staff of tenant A
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
select is((select count(*)::int from public.tenants), 1, 'staff A sees tenant A');
select is((select count(*)::int from public.memberships), 1, 'staff A sees only own membership');
select is((select count(*)::int from public.audit_log), 0, 'staff A cannot read audit log');

-- ------------------------------------------------------------ revoked member of tenant A
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000e","role":"authenticated"}';
select is((select count(*)::int from public.tenants), 0, 'revoked member sees no tenant');
select is((select count(*)::int from storage.objects where bucket_id = 'recordings'), 0,
  'revoked member reads no recordings');

-- ------------------------------------------------------------ owner of tenant B
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select results_eq('select slug from public.tenants', array['bravo-roofing'], 'owner B sees only tenant B');
select results_eq('select name from storage.objects where bucket_id = ''recordings''',
  array['22222222-2222-4222-8222-222222222222/call-2/audio.wav'], 'owner B reads only B recordings');

-- ------------------------------------------------------------ outsider (no membership)
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is((select count(*)::int from public.tenants), 0, 'outsider sees no tenants');
select is((select count(*)::int from public.memberships), 0, 'outsider sees no memberships');
select is((select count(*)::int from storage.objects where bucket_id = 'recordings'), 0,
  'outsider reads no recordings (malformed path included)');

-- ------------------------------------------------------------ platform admin
-- S6 B4: a platform admin counts only with an aal2 session and a totp sign-in no older than 8 hours (see 010_s6_platform_admin).
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-00000000000d', 'role', 'authenticated', 'iat', extract(epoch from now())::bigint, 'aal', 'aal2',
  'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
select is((select count(*)::int from public.tenants where id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')), 2,
  'platform admin at aal2 with a fresh totp sees both synthetic tenants (scoped so other local data cannot skew it)');
select is((select count(*)::int from storage.objects where bucket_id = 'recordings'), 0,
  'platform admin has no default recording access');

-- ------------------------------------------------------------ anon
reset role;
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok('select count(*) from public.tenants', '42501', null, 'anon cannot read tenants');

-- ------------------------------------------------------------ suspension and audit immutability
reset role;
update public.tenants set status = 'suspended' where slug = 'alpha-builders';
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is((select count(*)::int from public.tenants), 0, 'suspended tenant hidden from its owner');
reset role;
select throws_ok($$update public.audit_log set action = 'tampered'$$, 'P0001', 'audit_log is append-only',
  'audit log rejects updates even for the table owner');

select * from finish();
rollback;
