-- S6 B8 (migration 20261212120000_google_oauth.sql): oauth_states and its three service functions, calendar_check_now_service,
-- the "checked" stamp (through calendar_reconcile_due_service, the function the reconcile job calls), and P26-F2
-- (calendar_connection_save_service copies a person's upcoming and in-progress confirmed visits that have no calendar, clears
-- no_calendar on them, and leaves the rest alone). Synthetic data only. One transaction; rolled back. now() is fixed inside a
-- transaction, so every time here is built from now() with an interval.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(79);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000000a1', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a2', 'manager-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a3', 'removed-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000000b1', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, timezone, status) values
  ('11111111-1111-4111-8111-1111111111a1', 'goo-alpha', 'Goo Alpha (synthetic)', 'America/New_York', 'active'),
  ('22222222-2222-4222-8222-2222222222b2', 'goo-bravo', 'Goo Bravo (synthetic)', 'America/Chicago', 'active');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a2', 'manager', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'owner', false),
  ('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b1', 'owner', true);
insert into public.staff (id, tenant_id, name) values
  ('a1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-1111111111a1', 'Alice'),
  ('a1000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-1111111111a1', 'Bob'),
  ('b1000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-2222222222b2', 'Zed');
insert into public.appointment_types (id, tenant_id, name, duration_minutes) values
  ('d1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-1111111111a1', 'Estimate', 30);

-- 64 lowercase hex characters, from a short label.
create function pg_temp.h(p text) returns text language sql immutable as $f$ select encode(sha256(convert_to(p, 'UTF8')), 'hex') $f$;
grant execute on function pg_temp.h(text) to public;

-- ------------------------------------------------------------ structure and grants
select is((select relrowsecurity from pg_class where oid = 'public.oauth_states'::regclass), true, 'oauth_states has row level security on');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and table_name = 'oauth_states' and grantee in ('anon', 'authenticated')), 0,
  'oauth_states has no table grant for anon or authenticated');
select is((select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'oauth_states'), 0, 'oauth_states has no policy');
select is(has_function_privilege('authenticated', f, 'execute'), false, f || ' is not for signed-in users')
from unnest(array['public.oauth_state_create_service(uuid, uuid, uuid, text)', 'public.oauth_state_consume_service(text)',
                  'public.oauth_states_purge_service()', 'public.calendar_check_now_service(uuid, uuid)']) as f;
select is(has_function_privilege('anon', f, 'execute'), false, f || ' is not for anon')
from unnest(array['public.oauth_state_create_service(uuid, uuid, uuid, text)', 'public.oauth_state_consume_service(text)',
                  'public.oauth_states_purge_service()', 'public.calendar_check_now_service(uuid, uuid)']) as f;
select is(has_function_privilege('service_role', f, 'execute'), true, f || ' is for the service role')
from unnest(array['public.oauth_state_create_service(uuid, uuid, uuid, text)', 'public.oauth_state_consume_service(text)',
                  'public.oauth_states_purge_service()', 'public.calendar_check_now_service(uuid, uuid)']) as f;

-- ------------------------------------------------------------ nobody but the service reads the table
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select throws_ok($$select count(*) from public.oauth_states$$, '42501', null, 'a signed-in owner cannot read oauth_states');
reset role;
set local role anon;
select throws_ok($$select count(*) from public.oauth_states$$, '42501', null, 'anon cannot read oauth_states');
reset role;

-- ------------------------------------------------------------ create
create temp table res (k text primary key, j jsonb);
grant all on res to public;
insert into res select 'ok', public.oauth_state_create_service('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000001',
  'a0000000-0000-4000-8000-0000000000a1', pg_temp.h('one'));
select is((select j ->> 'ok' from res where k = 'ok'), 'true', 'an owner of this business gets a state for a person of this business');
select is((select count(*)::int from public.oauth_states where nonce_hash = pg_temp.h('one') and used_at is null
           and expires_at > now() + interval '9 minutes' and expires_at <= now() + interval '10 minutes'), 1, 'the state holds the hash, unused, for ten minutes');
select is(public.oauth_state_create_service('11111111-1111-4111-8111-1111111111a1', 'b1000000-0000-4000-8000-000000000001',
  'a0000000-0000-4000-8000-0000000000a1', pg_temp.h('cross')) ->> 'error', 'not_found', '[X] a staff id of another business is not found');
select is((select count(*)::int from public.oauth_states where nonce_hash = pg_temp.h('cross')), 0, '[X] and no state row exists for it');
select is(public.oauth_state_create_service('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000001',
  'a0000000-0000-4000-8000-0000000000a1', 'NOT-HEX') ->> 'error', 'invalid', 'a malformed hash is invalid');
select is(public.oauth_state_create_service('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000001',
  'a0000000-0000-4000-8000-0000000000a2', pg_temp.h('mgr')) ->> 'error', 'forbidden', 'a manager cannot start a connection');
select is(public.oauth_state_create_service('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000001',
  'a0000000-0000-4000-8000-0000000000a3', pg_temp.h('gone')) ->> 'error', 'forbidden', 'a removed owner cannot start a connection');
select is(public.oauth_state_create_service('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000001',
  'b0000000-0000-4000-8000-0000000000b1', pg_temp.h('other')) ->> 'error', 'forbidden', 'an owner of another business cannot start one here');
select is(public.oauth_state_create_service('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000001',
  'a0000000-0000-4000-8000-0000000000a1', pg_temp.h('one')) ->> 'error', 'invalid', 'a hash that is already stored is refused');

-- ------------------------------------------------------------ consume
insert into res select 'c1', public.oauth_state_consume_service(pg_temp.h('one'));
select is((select j ->> 'staff_id' from res where k = 'c1'), 'a1000000-0000-4000-8000-000000000001', 'the first consume answers the person');
select is((select j ->> 'user_id' from res where k = 'c1'), 'a0000000-0000-4000-8000-0000000000a1', 'and the user who started it');
select is(public.oauth_state_consume_service(pg_temp.h('one')) ->> 'error', 'state_used', 'the second consume is refused: state_used');
select is((select count(*)::int from public.oauth_states where nonce_hash = pg_temp.h('one') and used_at is not null), 1, 'the state is marked used');
select is(public.oauth_state_consume_service(pg_temp.h('never-made')) ->> 'error', 'state_unknown', 'an unknown hash is state_unknown');
select is(public.oauth_state_consume_service('xyz') ->> 'error', 'state_unknown', 'a malformed hash is state_unknown');
insert into public.oauth_states (tenant_id, staff_id, user_id, nonce_hash, expires_at)
values ('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a1', pg_temp.h('late'), now() - interval '1 second');
select is(public.oauth_state_consume_service(pg_temp.h('late')) ->> 'error', 'state_expired', 'an expired state is refused: state_expired');
select is((select count(*)::int from public.oauth_states where nonce_hash = pg_temp.h('late') and used_at is null), 1, 'and an expired state is not marked used');

-- ------------------------------------------------------------ purge: only old rows
insert into public.oauth_states (tenant_id, staff_id, user_id, nonce_hash, created_at, expires_at, used_at) values
  ('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a1', pg_temp.h('old-unused'), now() - interval '3 days', now() - interval '2 days', null),
  ('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a1', pg_temp.h('old-used'), now() - interval '4 days', now() - interval '3 days', now() - interval '3 days'),
  ('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a1', pg_temp.h('recent'), now() - interval '2 hours', now() - interval '1 hour', null),
  ('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a1', pg_temp.h('live'), now(), now() + interval '10 minutes', null);
select is(public.oauth_states_purge_service(), 2, 'the purge removes the two rows that expired more than a day ago');
select is((select count(*)::int from public.oauth_states where nonce_hash in (pg_temp.h('old-unused'), pg_temp.h('old-used'))), 0, 'the old rows are gone');
select is((select count(*)::int from public.oauth_states where nonce_hash in (pg_temp.h('recent'), pg_temp.h('live'), pg_temp.h('one'), pg_temp.h('late'))), 4, 'recent, live, used-today and expired-today rows stay');

-- ------------------------------------------------------------ P26-F2: first connect copies upcoming confirmed visits with no calendar
create function pg_temp.visit(p_id text, p_staff text, p_status text, p_start timestamptz) returns void language sql as $f$
  insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, hold_expires_at, created_by_kind)
  values (p_id::uuid, '11111111-1111-4111-8111-1111111111a1', p_staff::uuid, 'd1000000-0000-4000-8000-000000000001', p_start, p_start + interval '30 minutes',
          p_start, p_start + interval '30 minutes', p_status, case when p_status = 'held' then now() + interval '1 hour' end, 'user');
$f$;
select pg_temp.visit('e1000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', 'confirmed', now() + interval '3 days');
select pg_temp.visit('e1000000-0000-4000-8000-000000000002', 'a1000000-0000-4000-8000-000000000001', 'confirmed', now() - interval '2 days');
select pg_temp.visit('e1000000-0000-4000-8000-000000000003', 'a1000000-0000-4000-8000-000000000001', 'held', now() + interval '4 days');
select pg_temp.visit('e1000000-0000-4000-8000-000000000004', 'a1000000-0000-4000-8000-000000000001', 'cancelled', now() + interval '5 days');
select pg_temp.visit('e1000000-0000-4000-8000-000000000005', 'a1000000-0000-4000-8000-000000000002', 'confirmed', now() + interval '3 days');
-- Bob's second upcoming visit (it carries no_calendar later), and one that is waiting on a person (reconciliation_required, no calendar).
select pg_temp.visit('e1000000-0000-4000-8000-000000000006', 'a1000000-0000-4000-8000-000000000002', 'confirmed', now() + interval '6 days');
-- A visit in progress: it started ten minutes ago and (the helper adds 30 minutes) ends in twenty, so it is copied.
select pg_temp.visit('e1000000-0000-4000-8000-000000000007', 'a1000000-0000-4000-8000-000000000001', 'confirmed', now() - interval '10 minutes');
select pg_temp.visit('e1000000-0000-4000-8000-000000000008', 'a1000000-0000-4000-8000-000000000001', 'reconciliation_required', now() + interval '8 days');
select pg_temp.visit('e1000000-0000-4000-8000-000000000009', 'a1000000-0000-4000-8000-000000000002', 'reconciliation_required', now() + interval '7 days');
select ok((select status = 'confirmed' and starts_at < now() and ends_at > now() and calendar_connection_id is null from public.appointments where id = 'e1000000-0000-4000-8000-000000000007'),
  'fixture: the in-progress visit is confirmed, started, not ended, and has no calendar');
create temp table pre (id uuid primary key, v integer, g integer);
grant all on pre to public;
insert into pre select id, sync_version, calendar_event_gen from public.appointments where id::text like 'e1000000-%';

select is(public.calendar_connection_save_service('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000001',
  'c1000000-0000-4000-8000-000000000001', 'alice@example.com', 'alice@example.com', 'CIPHER-1', 'IV-1', 'TAG-1', now() + interval '1 hour') ->> 'status',
  'connected', 'Alice connects for the first time');
select is((select calendar_connection_id from public.appointments where id = 'e1000000-0000-4000-8000-000000000001'), 'c1000000-0000-4000-8000-000000000001'::uuid,
  'F2: her upcoming confirmed visit with no calendar now points at the new connection');
select is((select calendar_connection_id from public.appointments where id = 'e1000000-0000-4000-8000-000000000007'), 'c1000000-0000-4000-8000-000000000001'::uuid,
  'F2: a visit in progress (started, not ended) is copied too');
select ok((select a.sync_version > b.v from public.appointments a join pre b on b.id = a.id where a.id = 'e1000000-0000-4000-8000-000000000001'),
  'F2: its sync_version went up');
select ok((select a.calendar_event_gen > b.g from public.appointments a join pre b on b.id = a.id where a.id = 'e1000000-0000-4000-8000-000000000001'),
  'F2: it takes the next generation');
select is((select calendar_connection_id from public.appointments where id = 'e1000000-0000-4000-8000-000000000002'), null, 'F2: a past visit is not touched');
select is((select calendar_connection_id from public.appointments where id = 'e1000000-0000-4000-8000-000000000003'), null, 'F2: a held visit is not touched');
select is((select calendar_connection_id from public.appointments where id = 'e1000000-0000-4000-8000-000000000004'), null, 'F2: a cancelled visit is not touched');
select is((select calendar_connection_id from public.appointments where id = 'e1000000-0000-4000-8000-000000000005'), null, 'F2: another person''s visit is not touched');
select is((select calendar_connection_id from public.appointments where id = 'e1000000-0000-4000-8000-000000000008'), null,
  'F2: a reconciliation_required visit with no calendar is not touched (it stays waiting on a person)');
select is((select count(*)::int from public.appointments a join pre b on b.id = a.id
           where a.id::text in ('e1000000-0000-4000-8000-000000000002', 'e1000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000004', 'e1000000-0000-4000-8000-000000000005', 'e1000000-0000-4000-8000-000000000008')
             and (a.sync_version <> b.v or a.calendar_event_gen <> b.g)), 0, 'F2: the visits that are left alone kept their sync_version and generation');
select is((select metadata ->> 'visits_copied' from public.audit_log where resource_id = 'c1000000-0000-4000-8000-000000000001' and action = 'calendar.connected'), '2',
  'F2: the audit row counts the two visits copied (upcoming and in progress)');

-- Q11: a past confirmed visit that is still on the first connection (nobody marked it finished) must not follow a reconnect.
select private.appointment_write_on();
update public.appointments set calendar_connection_id = 'c1000000-0000-4000-8000-000000000001' where id = 'e1000000-0000-4000-8000-000000000002';
select private.appointment_write_off();
create temp table pre_past as select sync_version as v, calendar_event_gen as g from public.appointments where id = 'e1000000-0000-4000-8000-000000000002';
grant all on pre_past to public;

-- A reconnect still follows: the visit goes to the new connection, and nothing is "copied" a second time.
select is(public.calendar_connection_save_service('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000001',
  'c1000000-0000-4000-8000-000000000002', 'alice@example.com', 'alice@example.com', 'CIPHER-2', 'IV-2', 'TAG-2', now() + interval '1 hour') ->> 'status',
  'connected', 'Alice reconnects');
select is((select calendar_connection_id from public.appointments where id = 'e1000000-0000-4000-8000-000000000001'), 'c1000000-0000-4000-8000-000000000002'::uuid,
  'the reconnect re-points her visit to the new connection');
select is((select calendar_connection_id from public.appointments where id = 'e1000000-0000-4000-8000-000000000007'), 'c1000000-0000-4000-8000-000000000002'::uuid,
  'and her in-progress visit follows too');
select is((select calendar_connection_id from public.appointments where id = 'e1000000-0000-4000-8000-000000000002'), 'c1000000-0000-4000-8000-000000000001'::uuid,
  'Q11: a past confirmed visit stays on the replaced connection');
select ok((select a.sync_version = p.v and a.calendar_event_gen = p.g from public.appointments a, pre_past p where a.id = 'e1000000-0000-4000-8000-000000000002'),
  'Q11: and keeps its sync_version and generation (nothing is written to the new calendar)');
select is((select metadata ->> 'visits_followed' || '/' || (metadata ->> 'visits_copied') from public.audit_log
           where resource_id = 'c1000000-0000-4000-8000-000000000002' and action = 'calendar.connected'), '2/0', 'followed 2 (the upcoming and the in-progress visit), copied 0 on a reconnect');
select is((select status from public.calendar_connections where id = 'c1000000-0000-4000-8000-000000000001'), 'replaced', 'the old connection is replaced, never lost silently');

-- ------------------------------------------------------------ P26-F2 for Bob: the no_calendar problem is cleared, the waiting visit is not touched
-- Bob has two upcoming confirmed visits and one waiting on a person (reconciliation_required, no calendar).
select is(public.calendar_connection_save_service('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000002',
  'c1000000-0000-4000-8000-000000000003', 'bob@example.com', 'bob@example.com', 'CIPHER-3', 'IV-3', 'TAG-3', now() + interval '1 hour') ->> 'status',
  'connected', 'Bob connects for the first time');
select is((select metadata ->> 'visits_copied' from public.audit_log where resource_id = 'c1000000-0000-4000-8000-000000000003' and action = 'calendar.connected'), '2',
  'F2: his two upcoming confirmed visits are copied');
select is((select calendar_connection_id from public.appointments where id = 'e1000000-0000-4000-8000-000000000009'), null,
  'F2: his reconciliation_required visit with no calendar is not touched');
-- The real write path for no_calendar: the connection dies (set_status_service flags the visits that were on it).
select is(public.calendar_connection_set_status_service('11111111-1111-4111-8111-1111111111a1', 'c1000000-0000-4000-8000-000000000003', 'revoked', 'disconnected') ->> 'status',
  'revoked', 'Bob''s connection is withdrawn');
select is((select count(*)::int from public.appointments where id::text in ('e1000000-0000-4000-8000-000000000005', 'e1000000-0000-4000-8000-000000000006')
           and sync_problem = 'no_calendar'), 2, 'the withdrawal flagged both of his confirmed visits no_calendar');
-- One of them then loses its calendar altogether (a move to a person with no calendar leaves calendar_connection_id null).
select private.appointment_write_on();
update public.appointments set calendar_connection_id = null where id = 'e1000000-0000-4000-8000-000000000006';
select private.appointment_write_off();
select is((select coalesce(calendar_connection_id::text, 'none') || '/' || sync_problem from public.appointments where id = 'e1000000-0000-4000-8000-000000000006'), 'none/no_calendar',
  'fixture: one visit has no calendar and still carries no_calendar');
select is(public.calendar_connection_save_service('11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000002',
  'c1000000-0000-4000-8000-000000000004', 'bob@example.com', 'bob@example.com', 'CIPHER-4', 'IV-4', 'TAG-4', now() + interval '1 hour') ->> 'status',
  'connected', 'Bob connects again');
select is((select calendar_connection_id from public.appointments where id = 'e1000000-0000-4000-8000-000000000006'), 'c1000000-0000-4000-8000-000000000004'::uuid,
  'F2: the visit with no calendar is copied to the new connection');
select is((select coalesce(sync_problem, 'none') || '/' || coalesce(sync_problem_at::text, 'none') from public.appointments where id = 'e1000000-0000-4000-8000-000000000006'), 'none/none',
  'F2: and its no_calendar problem is cleared');
select is((select coalesce(sync_problem, 'none') || '/' || calendar_connection_id::text from public.appointments where id = 'e1000000-0000-4000-8000-000000000005'),
  'none/c1000000-0000-4000-8000-000000000004', 'the visit that was still on the withdrawn connection followed to the new one and is cleared');
select is((select metadata ->> 'visits_followed' || '/' || (metadata ->> 'visits_copied') from public.audit_log
           where resource_id = 'c1000000-0000-4000-8000-000000000004' and action = 'calendar.connected'), '1/1', 'followed 1, copied 1');
select is((select calendar_connection_id from public.appointments where id = 'e1000000-0000-4000-8000-000000000009'), null,
  'F2: his waiting visit is still not touched after the second connect');
-- A pending_external visit cannot exist without a calendar (the database refuses it), so F2 has none of those to leave alone.
select throws_ok($q$insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, created_by_kind)
  values ('e1000000-0000-4000-8000-0000000000ff', '11111111-1111-4111-8111-1111111111a1', 'a1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001',
          now() + interval '9 days', now() + interval '9 days 30 minutes', now() + interval '9 days', now() + interval '9 days 30 minutes', 'pending_external', 'user')$q$,
  '23514', null, 'a pending_external visit with no calendar is refused by the database');

-- ------------------------------------------------------------ Check now
update public.calendar_connections set next_reconcile_at = now() + interval '5 minutes' where id = 'c1000000-0000-4000-8000-000000000002';
select is(public.calendar_check_now_service('11111111-1111-4111-8111-1111111111a1', 'c1000000-0000-4000-8000-000000000002') ->> 'ok', 'true', 'Check now on a connected calendar');
select ok((select next_reconcile_at <= now() from public.calendar_connections where id = 'c1000000-0000-4000-8000-000000000002'), 'it asks for the next reconcile now');
select is(public.calendar_check_now_service('11111111-1111-4111-8111-1111111111a1', 'c1000000-0000-4000-8000-000000000001') ->> 'error', 'not_found', 'a replaced connection is not found');
select is(public.calendar_check_now_service('22222222-2222-4222-8222-2222222222b2', 'c1000000-0000-4000-8000-000000000002') ->> 'error', 'not_found', '[X] another business cannot check this connection');

-- ------------------------------------------------------------ "checked" stamp, through the real write path
-- The stamp is made when the reconcile CLAIMS a calendar to list (calendar_reconcile_due_service, which the job calls). It means
-- "last looked at": nothing P26 writes after a listing says it worked. Bob's calendar is not due: it must not be stamped.
update public.calendar_connections set next_reconcile_at = now() + interval '3 minutes' where id = 'c1000000-0000-4000-8000-000000000004';
update public.calendar_connections set last_checked_at = now() - interval '1 hour' where id in ('c1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000004');
-- Check now moves the due time backward: that is not a check.
update public.calendar_connections set next_reconcile_at = now() + interval '5 minutes' where id = 'c1000000-0000-4000-8000-000000000002';
update public.calendar_connections set last_checked_at = now() - interval '1 hour' where id = 'c1000000-0000-4000-8000-000000000002';
select is(public.calendar_check_now_service('11111111-1111-4111-8111-1111111111a1', 'c1000000-0000-4000-8000-000000000002') ->> 'ok', 'true', 'Check now (again) on Alice''s calendar');
select ok((select last_checked_at < now() - interval '59 minutes' from public.calendar_connections where id = 'c1000000-0000-4000-8000-000000000002'),
  'Check now moves the due time backward and does not count as a check');
-- The reconcile job's claim: the due calendar is listed and stamped; the one that is not due is not.
insert into res select 'due', public.calendar_reconcile_due_service(1000);
select ok((select exists (select 1 from jsonb_array_elements((select j from res where k = 'due')) e where e ->> 'connection_id' = 'c1000000-0000-4000-8000-000000000002')),
  'the claim returns Alice''s calendar to be listed');
select is((select last_checked_at from public.calendar_connections where id = 'c1000000-0000-4000-8000-000000000002'), now(),
  'a claim by calendar_reconcile_due_service stamps last_checked_at');
select ok((select last_checked_at < now() - interval '59 minutes' from public.calendar_connections where id = 'c1000000-0000-4000-8000-000000000004'),
  'a calendar that was not due is not claimed and not stamped');

select * from finish();
rollback;
