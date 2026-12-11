-- S6 B5 (migration 20261212040500_calls_export.sql): calls_export_record.
-- Owner and manager only, tenant isolation, outcome and count validation, one audit row with the outcome and the count.
-- Synthetic data only. One transaction; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(33);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000000a1', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a2', 'manager-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a3', 'staff-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000000b1', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('c0000000-0000-4000-8000-0000000000c1', 'owner-c@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('d0000000-0000-4000-8000-0000000000d1', 'nobody@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, timezone, status) values
  ('11111111-1111-4111-8111-1111111111a1', 'exp-alpha', 'Exp Alpha (synthetic)', 'America/New_York', 'active'),
  ('22222222-2222-4222-8222-2222222222b2', 'exp-bravo', 'Exp Bravo (synthetic)', 'America/Chicago', 'active'),
  ('33333333-3333-4333-8333-3333333333c3', 'exp-charlie', 'Exp Charlie (synthetic)', 'America/Denver', 'suspended');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a2', 'manager', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'staff', true),
  ('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b1', 'owner', true),
  ('33333333-3333-4333-8333-3333333333c3', 'c0000000-0000-4000-8000-0000000000c1', 'owner', true);

-- Export audit rows of one business (run as the database owner, readable by the test roles).
create function pg_temp.exports_of(p uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where tenant_id = p and action = 'calls.exported';
$f$;
grant execute on function pg_temp.exports_of(uuid) to public;

-- ------------------------------------------------------------ grants
select is(has_function_privilege('anon', 'public.calls_export_record(uuid, text, integer, text)', 'execute'), false, 'anon cannot run calls_export_record');
select is(has_function_privilege('authenticated', 'public.calls_export_record(uuid, text, integer, text)', 'execute'), true, 'a signed-in user can run calls_export_record');

set local role authenticated;

-- ------------------------------------------------------------ nobody signed in
set local request.jwt.claims = '{"role":"authenticated"}';
select throws_ok($$select public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'all', 1)$$, '42501', 'not authenticated',
  'no signed-in user is refused');

-- ------------------------------------------------------------ owner of A
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'needs', 12), '{"ok":true}'::jsonb, 'the owner records an export');
select is(pg_temp.exports_of('11111111-1111-4111-8111-1111111111a1'), 1, 'one audit row');
select is((select metadata from public.audit_log where tenant_id = '11111111-1111-4111-8111-1111111111a1' and action = 'calls.exported' order by id desc limit 1),
  '{"outcome":"needs","count":12}'::jsonb, 'the audit row holds the outcome and the count and nothing else');
select is((select actor_user_id::text || '|' || actor_kind || '|' || resource_type || '|' || coalesce(resource_id, 'none')
           from public.audit_log where tenant_id = '11111111-1111-4111-8111-1111111111a1' and action = 'calls.exported' order by id desc limit 1),
  'a0000000-0000-4000-8000-0000000000a1|user|calls|none', 'the audit row names the person, as a user, with no resource id');

-- ------------------------------------------------------------ manager of A
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'all', 3), '{"ok":true}'::jsonb, 'a manager records an export');
select is(pg_temp.exports_of('11111111-1111-4111-8111-1111111111a1'), 2, 'two audit rows');

-- ------------------------------------------------------------ staff of A
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'all', 3), '{"error":"not_found"}'::jsonb, 'staff are refused with not_found');
select is(pg_temp.exports_of('11111111-1111-4111-8111-1111111111a1'), 2, 'staff wrote no audit row');

-- ------------------------------------------------------------ [X] other businesses
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.calls_export_record('22222222-2222-4222-8222-2222222222b2', 'all', 3), '{"error":"not_found"}'::jsonb, '[X] the owner of A cannot record an export for B');
select is(pg_temp.exports_of('22222222-2222-4222-8222-2222222222b2'), 0, '[X] B has no audit row');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'all', 3), '{"error":"not_found"}'::jsonb, '[X] the owner of B cannot record an export for A');
select is(pg_temp.exports_of('11111111-1111-4111-8111-1111111111a1'), 2, '[X] A still has two audit rows');

-- ------------------------------------------------------------ not a member, suspended business
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-0000000000d1","role":"authenticated"}';
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'all', 3), '{"error":"not_found"}'::jsonb, 'a user with no membership gets not_found');
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-0000000000c1","role":"authenticated"}';
select is(public.calls_export_record('33333333-3333-4333-8333-3333333333c3', 'all', 3), '{"error":"not_found"}'::jsonb, 'the owner of a suspended business gets not_found');
select is(pg_temp.exports_of('33333333-3333-4333-8333-3333333333c3'), 0, 'a suspended business has no audit row');

-- ------------------------------------------------------------ validation (owner of A)
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'transcript', 3), '{"error":"invalid"}'::jsonb, 'an outcome outside the list is invalid');
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', null, 3), '{"error":"invalid"}'::jsonb, 'no outcome is invalid');
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'all', -1), '{"error":"invalid"}'::jsonb, 'a negative count is invalid');
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'all', 5001), '{"error":"invalid"}'::jsonb, 'more than 5000 rows is invalid');
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'all', null), '{"error":"invalid"}'::jsonb, 'no count is invalid');
select is(pg_temp.exports_of('11111111-1111-4111-8111-1111111111a1'), 2, 'invalid calls wrote no audit row');
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'done', 5000), '{"ok":true}'::jsonb, '5000 rows is the most one export holds');
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'booked', 0), '{"ok":true}'::jsonb, 'an export of no rows is recorded too');
select is(pg_temp.exports_of('11111111-1111-4111-8111-1111111111a1'), 4, 'four audit rows in all');
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'needs', 7, '7d'), '{"ok":true}'::jsonb, 'a 7 day export is recorded');
select is((select metadata from public.audit_log where tenant_id = '11111111-1111-4111-8111-1111111111a1' and action = 'calls.exported' order by id desc limit 1),
  '{"outcome":"needs","count":7,"since":"7d"}'::jsonb, 'the audit row names the window');
select is(public.calls_export_record('11111111-1111-4111-8111-1111111111a1', 'needs', 7, '30d'), '{"error":"invalid"}'::jsonb, 'a window other than 7d is invalid');

-- ------------------------------------------------------------ unknown ids
select is(public.calls_export_record('99999999-9999-4999-8999-999999999999', 'all', 3), '{"error":"not_found"}'::jsonb, 'an unknown business gets not_found');
select is(public.calls_export_record(null, 'all', 3), '{"error":"not_found"}'::jsonb, 'no business gets not_found');

-- ------------------------------------------------------------ no free text anywhere
reset role;
select is((select count(*)::int from public.audit_log where action = 'calls.exported' and (metadata - 'outcome' - 'count' - 'since') <> '{}'::jsonb), 0,
  'no export audit row holds anything but the outcome, the count and the window');

select * from finish();
rollback;
