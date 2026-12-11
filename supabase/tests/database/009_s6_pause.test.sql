-- S6 B3 (migration 20261212040300_pause.sql): pause rows, the one definition of "paused at a moment", the change
-- functions, tenant isolation, routing observed state. Synthetic data only. One transaction; rolled back.
-- Note: now() is fixed inside a transaction. Moments in the past or future are passed to private.receptionist_paused_at
-- explicitly; the RPC tests use the real "now" and dates computed from it in the business's zone.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(152);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000000a1', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a2', 'manager-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a3', 'staff-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000000b1', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('c0000000-0000-4000-8000-0000000000c1', 'owner-c@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, timezone, status, voicemail_number) values
  ('11111111-1111-4111-8111-1111111111a1', 'pause-alpha', 'Pause Alpha (synthetic)', 'America/New_York', 'active', null),
  ('22222222-2222-4222-8222-2222222222b2', 'pause-bravo', 'Pause Bravo (synthetic)', 'America/Chicago', 'active', '+15550100222'),
  ('33333333-3333-4333-8333-3333333333c3', 'pause-charlie', 'Pause Charlie (synthetic)', 'America/Denver', 'suspended', '+15550100333');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a2', 'manager', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'staff', true),
  ('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b1', 'owner', true),
  ('33333333-3333-4333-8333-3333333333c3', 'c0000000-0000-4000-8000-0000000000c1', 'owner', true);

-- Helpers (run as the database owner, readable by the test roles).
create function pg_temp.n_pauses(p uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.receptionist_pauses where tenant_id = p;
$f$;
create function pg_temp.n_audit(p uuid, a text) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where tenant_id = p and action = a;
$f$;
create function pg_temp.today_a() returns date language sql security definer set search_path = '' as $f$
  select (now() at time zone 'America/New_York')::date;
$f$;
-- "paused|kind" at a moment, through the one definition.
create function pg_temp.at(p uuid, t timestamptz) returns text language sql security definer set search_path = '' as $f$
  select paused::text || '|' || coalesce(kind, '-') from private.receptionist_paused_at(p, t);
$f$;
create function pg_temp.until_at(p uuid, t timestamptz) returns timestamptz language sql security definer set search_path = '' as $f$
  select until from private.receptionist_paused_at(p, t);
$f$;
create function pg_temp.rows_at(p uuid, t timestamptz) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from private.receptionist_paused_at(p, t);
$f$;
grant execute on function pg_temp.n_pauses(uuid), pg_temp.n_audit(uuid, text), pg_temp.today_a(),
  pg_temp.at(uuid, timestamptz), pg_temp.until_at(uuid, timestamptz), pg_temp.rows_at(uuid, timestamptz) to public;

create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated, service_role;

-- ------------------------------------------------------------ structure and grants
select is((select count(*)::int from pg_class where relname in ('receptionist_pauses', 'receptionist_routing') and relnamespace = 'public'::regnamespace and relrowsecurity), 2,
  'RLS is on for both tables');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and table_name in ('receptionist_pauses', 'receptionist_routing') and grantee = 'authenticated' and privilege_type <> 'SELECT'), 0,
  'authenticated has SELECT only on both tables');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and table_name in ('receptionist_pauses', 'receptionist_routing') and grantee = 'anon'), 0,
  'anon has nothing on either table');
select is(has_function_privilege('anon', 'public.pause_now(uuid)', 'execute'), false, 'anon cannot run pause_now');
select is(has_function_privilege('authenticated', 'public.pause_now(uuid)', 'execute'), true, 'signed-in users can run pause_now');
select is(has_function_privilege('authenticated', 'public.routing_observed_record_service(uuid, text, boolean, text, boolean, boolean, text, text, boolean)', 'execute'), false,
  'members cannot record what the routing job saw');
select is(has_function_privilege('service_role', 'public.routing_observed_record_service(uuid, text, boolean, text, boolean, boolean, text, text, boolean)', 'execute'), true,
  'the service role can record what the routing job saw');
select is(has_function_privilege('authenticated', 'public.routing_desired_service(uuid)', 'execute'), false, 'members cannot list every business''s desired routing');
select is(has_function_privilege('authenticated', 'public.routing_claim_service(uuid, integer)', 'execute'), false, 'members cannot take the routing job''s turn on a business');
select is(has_function_privilege('service_role', 'public.routing_claim_service(uuid, integer)', 'execute'), true, 'the service role can take the routing job''s turn on a business');
select is(has_function_privilege('authenticated', 'private.receptionist_paused_at(uuid, timestamptz)', 'execute'), false, 'members cannot call the private definition directly');
set local role authenticated;
select throws_ok($$truncate public.receptionist_pauses$$, '42501', null, 'authenticated cannot TRUNCATE receptionist_pauses');
reset role;

-- ------------------------------------------------------------ the one definition: scheduled pauses in the row's own zone
-- 2027-03-14 and 15 in New York: the clocks go forward on the 14th at 02:00. Local midnight is 05:00Z at the start and 04:00Z after the end.
insert into public.receptionist_pauses (tenant_id, kind, first_day, last_day, timezone) values
  ('11111111-1111-4111-8111-1111111111a1', 'scheduled', '2027-03-14', '2027-03-15', 'America/New_York');
select is(pg_temp.at('11111111-1111-4111-8111-1111111111a1', '2027-03-14T04:59:59Z'), 'false|-', 'scheduled pause in America/New_York: not paused one second before local midnight');
select is(pg_temp.at('11111111-1111-4111-8111-1111111111a1', '2027-03-14T05:00:00Z'), 'true|scheduled', 'scheduled pause in America/New_York starts at local midnight across DST (05:00Z)');
select is(pg_temp.at('11111111-1111-4111-8111-1111111111a1', '2027-03-16T03:59:59Z'), 'true|scheduled', 'still paused one second before the end');
select is(pg_temp.at('11111111-1111-4111-8111-1111111111a1', '2027-03-16T04:00:00Z'), 'false|-', 'scheduled pause ends at local midnight across DST (04:00Z)');

-- A time zone change after the pause was made keeps its end (the zone is snapshotted on the row).
insert into public.receptionist_pauses (tenant_id, kind, first_day, last_day, timezone) values
  ('11111111-1111-4111-8111-1111111111a1', 'scheduled', '2026-12-24', '2026-12-26', 'America/New_York');
update public.tenants set timezone = 'America/Los_Angeles' where id = '11111111-1111-4111-8111-1111111111a1';
select is(pg_temp.at('11111111-1111-4111-8111-1111111111a1', '2026-12-27T04:59:59Z'), 'true|scheduled', 'a time zone change keeps a scheduled pause''s end: still paused at 04:59:59Z');
select is(pg_temp.at('11111111-1111-4111-8111-1111111111a1', '2026-12-27T05:00:00Z'), 'false|-', 'a time zone change keeps a scheduled pause''s end: over at 05:00Z');
select is(pg_temp.until_at('11111111-1111-4111-8111-1111111111a1', '2026-12-25T12:00:00Z'), '2026-12-27T05:00:00Z'::timestamptz, 'the reported end is still 2026-12-27T05:00:00Z');
update public.tenants set timezone = 'America/New_York' where id = '11111111-1111-4111-8111-1111111111a1';

-- ------------------------------------------------------------ the one definition: manual pauses and both together
insert into public.receptionist_pauses (tenant_id, kind, started_at, ended_at) values
  ('11111111-1111-4111-8111-1111111111a1', 'manual', '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z');
select is(pg_temp.at('11111111-1111-4111-8111-1111111111a1', '2026-12-01T12:00:00Z'), 'true|manual', 'a manual pause covers its hours');
select is(pg_temp.at('11111111-1111-4111-8111-1111111111a1', '2026-12-02T00:00:00Z'), 'false|-', 'a manual pause is over at its end');
select is(pg_temp.at('11111111-1111-4111-8111-1111111111a1', '2026-11-30T23:59:59Z'), 'false|-', 'a manual pause has not started before it started');

insert into public.receptionist_pauses (tenant_id, kind, started_at) values
  ('11111111-1111-4111-8111-1111111111a1', 'manual', '2026-12-20T00:00:00Z');
select is(pg_temp.rows_at('11111111-1111-4111-8111-1111111111a1', '2026-12-25T12:00:00Z'), 1, 'manual plus scheduled is one answer, not two');
select is(pg_temp.at('11111111-1111-4111-8111-1111111111a1', '2026-12-25T12:00:00Z'), 'true|manual', 'manual plus scheduled is paused once, with one kind reported (manual)');
select is(pg_temp.until_at('11111111-1111-4111-8111-1111111111a1', '2026-12-25T12:00:00Z'), null::timestamptz, 'an open manual pause has no end');

-- ------------------------------------------------------------ table checks (direct inserts as the owner of the database)
select throws_ok($$insert into public.receptionist_pauses (tenant_id, kind, started_at) values ('11111111-1111-4111-8111-1111111111a1', 'manual', '2026-12-21T00:00:00Z')$$,
  '23505', null, 'one open manual pause per business');
update public.receptionist_pauses set ended_at = '2026-12-30T00:00:00Z' where tenant_id = '11111111-1111-4111-8111-1111111111a1' and kind = 'manual' and ended_at is null;
select throws_ok($$insert into public.receptionist_pauses (tenant_id, kind, first_day, last_day, timezone) values ('11111111-1111-4111-8111-1111111111a1', 'scheduled', '2030-01-01', '2030-03-02', 'America/New_York')$$,
  '23514', null, 'a scheduled pause of 61 days is refused');
select lives_ok($$insert into public.receptionist_pauses (tenant_id, kind, first_day, last_day, timezone) values ('11111111-1111-4111-8111-1111111111a1', 'scheduled', '2030-01-01', '2030-03-01', 'America/New_York')$$,
  'a scheduled pause of 60 days is accepted');
select throws_ok($$insert into public.receptionist_pauses (tenant_id, kind, first_day, last_day, timezone) values ('11111111-1111-4111-8111-1111111111a1', 'scheduled', '2031-01-05', '2031-01-04', 'America/New_York')$$,
  '23514', null, 'the last day cannot be before the first day');
select throws_ok($$insert into public.receptionist_pauses (tenant_id, kind, first_day, last_day, timezone) values ('11111111-1111-4111-8111-1111111111a1', 'scheduled', '2030-03-01', '2030-03-05', 'America/New_York')$$,
  '23P01', null, 'two live scheduled pauses of one business cannot share a day');
select lives_ok($$insert into public.receptionist_pauses (tenant_id, kind, first_day, last_day, timezone) values ('22222222-2222-4222-8222-2222222222b2', 'scheduled', '2030-03-01', '2030-03-05', 'America/Chicago')$$,
  'another business may schedule the same days');
update public.receptionist_pauses set cancelled_at = now() where tenant_id = '11111111-1111-4111-8111-1111111111a1' and first_day = '2030-01-01';
select lives_ok($$insert into public.receptionist_pauses (tenant_id, kind, first_day, last_day, timezone) values ('11111111-1111-4111-8111-1111111111a1', 'scheduled', '2030-03-01', '2030-03-05', 'America/New_York')$$,
  'a cancelled pause no longer blocks the days');
select throws_ok($$insert into public.receptionist_pauses (tenant_id, kind, started_at, first_day) values ('11111111-1111-4111-8111-1111111111a1', 'manual', now(), '2030-05-01')$$,
  '23514', null, 'a manual pause carries no dates');
select throws_ok($$insert into public.receptionist_pauses (tenant_id, kind, first_day, last_day, timezone) values ('11111111-1111-4111-8111-1111111111a1', 'scheduled', '2030-06-01', '2030-06-02', 'Mars/Olympus')$$,
  '23514', null, 'a scheduled pause needs a real time zone');

-- Start the function tests clean.
delete from public.receptionist_pauses where tenant_id in ('11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2');

-- ------------------------------------------------------------ not signed in
set local request.jwt.claims = '';
select throws_ok($$select public.pause_now('11111111-1111-4111-8111-1111111111a1')$$, '42501', null, 'a call with no signed-in user is refused');

-- ------------------------------------------------------------ no direct client writes
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select throws_ok($$insert into public.receptionist_pauses (tenant_id, kind, started_at) values ('11111111-1111-4111-8111-1111111111a1', 'manual', now())$$,
  '42501', null, 'an owner cannot insert a pause directly');
select throws_ok($$update public.receptionist_routing set adapter_status = 'observed' where tenant_id = '11111111-1111-4111-8111-1111111111a1'$$,
  '42501', null, 'the routing row is written only by the service function: a member update is refused');
select throws_ok($$insert into public.receptionist_routing (tenant_id, adapter_status) values ('11111111-1111-4111-8111-1111111111a1', 'observed')$$,
  '42501', null, 'a member cannot insert a routing row');

-- ------------------------------------------------------------ pausing needs a voicemail number; staff cannot pause
select is(public.pause_now('11111111-1111-4111-8111-1111111111a1')->>'error', 'needs_voicemail_number', 'pause without a voicemail number is refused');
select is(public.pause_schedule('11111111-1111-4111-8111-1111111111a1', pg_temp.today_a() + 3, pg_temp.today_a() + 4)->>'error', 'needs_voicemail_number',
  'scheduling a pause without a voicemail number is refused');
select is(pg_temp.n_pauses('11111111-1111-4111-8111-1111111111a1'), 0, 'nothing was written without a number');
reset role;
update public.tenants set voicemail_number = '+15550100123' where id = '11111111-1111-4111-8111-1111111111a1';

set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
select is(public.pause_now('11111111-1111-4111-8111-1111111111a1')->>'error', 'not_found', 'staff cannot pause');
select is(public.pause_resume('11111111-1111-4111-8111-1111111111a1')->>'error', 'not_found', 'staff cannot resume');
select is(public.pause_schedule('11111111-1111-4111-8111-1111111111a1', pg_temp.today_a() + 3, pg_temp.today_a() + 4)->>'error', 'not_found', 'staff cannot schedule');
select is(public.pause_cancel('11111111-1111-4111-8111-1111111111a1', 'a1111111-1111-4111-8111-111111111111')->>'error', 'not_found', 'staff cannot cancel');
select is(public.pause_reopen('11111111-1111-4111-8111-1111111111a1', array['a1111111-1111-4111-8111-111111111111']::uuid[])->>'error', 'not_found', 'staff cannot reopen');
select is(public.pause_history('11111111-1111-4111-8111-1111111111a1'), '[]'::jsonb, 'staff see no history');
select is(pg_temp.n_pauses('11111111-1111-4111-8111-1111111111a1'), 0, 'staff wrote nothing');

-- ------------------------------------------------------------ manager pauses, anyone reads the state
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
insert into answers select 'now1', public.pause_now('11111111-1111-4111-8111-1111111111a1');
select is((select v->>'already' from answers where k = 'now1'), 'false', 'a manager pauses');
select is(pg_temp.n_pauses('11111111-1111-4111-8111-1111111111a1'), 1, 'one pause row');
select is(pg_temp.n_audit('11111111-1111-4111-8111-1111111111a1', 'pause.started'), 1, 'one audit row for the pause');
select is((select metadata from public.audit_log where tenant_id = '11111111-1111-4111-8111-1111111111a1' and action = 'pause.started'),
  jsonb_build_object('pause_id', (select v->>'id' from answers where k = 'now1'), 'kind', 'manual'), 'audit metadata holds ids and enums only');
select is(public.pause_now('11111111-1111-4111-8111-1111111111a1')->>'already', 'true', 'asking again changes nothing');
select is(pg_temp.n_pauses('11111111-1111-4111-8111-1111111111a1'), 1, 'still one pause row');
select is(pg_temp.n_audit('11111111-1111-4111-8111-1111111111a1', 'pause.started'), 1, 'no second audit row');

set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
select is(public.receptionist_pause_state('11111111-1111-4111-8111-1111111111a1')->>'paused', 'true', 'staff read that the receptionist is paused');
select is(public.receptionist_pause_state('11111111-1111-4111-8111-1111111111a1')->>'voicemail_number', '+15550100123', 'staff read the number calls go to');
select is((select count(*)::int from public.receptionist_pauses), 0, 'staff cannot select pause rows');

-- ------------------------------------------------------------ [X] other businesses
-- B gets two real rows first, so the checks below can fail on the wrong value: a scheduled pause that has not started,
-- and a manual pause that A's owner (not B's) ended a few seconds ago, so only the business check stands in the way.
reset role;
insert into public.receptionist_pauses (id, tenant_id, kind, first_day, last_day, timezone) values
  ('b1111111-1111-4111-8111-1111111111f1', '22222222-2222-4222-8222-2222222222b2', 'scheduled', pg_temp.today_a() + 40, pg_temp.today_a() + 41, 'America/Chicago');
insert into public.receptionist_pauses (id, tenant_id, kind, started_at, ended_at, ended_by) values
  ('b1111111-1111-4111-8111-1111111111f2', '22222222-2222-4222-8222-2222222222b2', 'manual', now() - interval '1 hour', now() - interval '10 seconds', 'a0000000-0000-4000-8000-0000000000a1');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.pause_now('22222222-2222-4222-8222-2222222222b2')->>'error', 'not_found', '[X] owner A cannot pause B');
select is(public.pause_resume('22222222-2222-4222-8222-2222222222b2')->>'error', 'not_found', '[X] owner A cannot resume B');
select is(public.pause_schedule('22222222-2222-4222-8222-2222222222b2', pg_temp.today_a() + 3, pg_temp.today_a() + 4)->>'error', 'not_found', '[X] owner A cannot schedule for B');
select is(public.pause_cancel('22222222-2222-4222-8222-2222222222b2', 'b1111111-1111-4111-8111-1111111111f1')->>'error', 'not_found', '[X] owner A cannot cancel B''s scheduled pause');
select is(public.pause_cancel('11111111-1111-4111-8111-1111111111a1', 'b1111111-1111-4111-8111-1111111111f1')->>'error', 'not_found', '[X] owner A cannot cancel B''s pause by naming A''s own business');
select is(public.pause_reopen('22222222-2222-4222-8222-2222222222b2', array['b1111111-1111-4111-8111-1111111111f2']::uuid[])->>'error', 'not_found', '[X] owner A cannot reopen for B');
select is(public.pause_reopen('11111111-1111-4111-8111-1111111111a1', array['b1111111-1111-4111-8111-1111111111f2']::uuid[])->>'error', 'expired', '[X] owner A cannot reopen B''s pause by naming A''s own business');
select is(public.receptionist_pause_state('22222222-2222-4222-8222-2222222222b2')->>'error', 'not_found', '[X] owner A cannot read the pause state of B');
select is(public.pause_history('22222222-2222-4222-8222-2222222222b2'), '[]'::jsonb, '[X] owner A gets no history of B');
select is((select count(*)::int from public.receptionist_pauses where tenant_id = '22222222-2222-4222-8222-2222222222b2'), 0, '[X] owner A selects 0 of B''s 2 pause rows');
select is(pg_temp.n_pauses('22222222-2222-4222-8222-2222222222b2'), 2, '[X] B still has exactly its two rows after all of that');
select is(pg_temp.n_audit('22222222-2222-4222-8222-2222222222b2', 'pause.cancelled') + pg_temp.n_audit('22222222-2222-4222-8222-2222222222b2', 'pause.reopened'), 0, '[X] B has no cancel or reopen audit row');
reset role;
select is((select cancelled_at is null and ended_at is null from public.receptionist_pauses where id = 'b1111111-1111-4111-8111-1111111111f1'), true, '[X] B''s scheduled pause is unchanged');
select is((select ended_at is not null and ended_by = 'a0000000-0000-4000-8000-0000000000a1' from public.receptionist_pauses where id = 'b1111111-1111-4111-8111-1111111111f2'), true, '[X] B''s ended manual pause is still ended');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';

-- ------------------------------------------------------------ resume and its Undo
insert into answers select 'res1', public.pause_resume('11111111-1111-4111-8111-1111111111a1');
select is(jsonb_array_length((select v->'ids' from answers where k = 'res1')), 1, 'resume ends the open manual pause and names it');
select is(public.receptionist_pause_state('11111111-1111-4111-8111-1111111111a1')->>'paused', 'false', 'not paused after the resume');
select is(pg_temp.n_audit('11111111-1111-4111-8111-1111111111a1', 'pause.resumed'), 1, 'one audit row for the resume');
select is(jsonb_array_length(public.pause_resume('11111111-1111-4111-8111-1111111111a1')->'ids'), 0, 'resuming when nothing is paused ends nothing');
select is(pg_temp.n_audit('11111111-1111-4111-8111-1111111111a1', 'pause.resumed'), 1, 'and writes no audit row');

-- Undo within 60 seconds by the same person
insert into answers select 'reopen1', public.pause_reopen('11111111-1111-4111-8111-1111111111a1', array[(select (v->'ids'->>0)::uuid from answers where k = 'res1')]);
select is((select v->>'ok' from answers where k = 'reopen1'), 'true', 'the Undo of a resume puts the pause back');
select is(public.receptionist_pause_state('11111111-1111-4111-8111-1111111111a1')->>'paused', 'true', 'paused again');
select is(pg_temp.n_audit('11111111-1111-4111-8111-1111111111a1', 'pause.reopened'), 1, 'one audit row for the Undo');

-- End it again, then let the 60 seconds pass: the Undo is refused.
insert into answers select 'res2', public.pause_resume('11111111-1111-4111-8111-1111111111a1');
reset role;
update public.receptionist_pauses set started_at = now() - interval '1 hour', ended_at = now() - interval '2 minutes'
  where tenant_id = '11111111-1111-4111-8111-1111111111a1' and kind = 'manual';
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.pause_reopen('11111111-1111-4111-8111-1111111111a1', array[(select (v->'ids'->>0)::uuid from answers where k = 'res2')])->>'error', 'expired',
  'the Undo of a resume is refused after 60 seconds');
reset role;
update public.receptionist_pauses set ended_at = now() where tenant_id = '11111111-1111-4111-8111-1111111111a1' and kind = 'manual';
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select is(public.pause_reopen('11111111-1111-4111-8111-1111111111a1', array[(select (v->'ids'->>0)::uuid from answers where k = 'res2')])->>'error', 'expired',
  'a different person cannot undo a resume they did not make');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';

-- ------------------------------------------------------------ scheduled pauses
select is(public.pause_schedule('11111111-1111-4111-8111-1111111111a1', pg_temp.today_a() - 1, pg_temp.today_a() + 1)->>'field', 'first_day', 'a first day in the past is refused');
select is(public.pause_schedule('11111111-1111-4111-8111-1111111111a1', pg_temp.today_a() + 366, pg_temp.today_a() + 367)->>'field', 'first_day', 'a first day more than 365 days ahead is refused');
select is(public.pause_schedule('11111111-1111-4111-8111-1111111111a1', pg_temp.today_a() + 5, pg_temp.today_a() + 4)->>'field', 'last_day', 'a last day before the first day is refused');
select is(public.pause_schedule('11111111-1111-4111-8111-1111111111a1', pg_temp.today_a() + 5, pg_temp.today_a() + 65)->>'error', 'too_long', 'a pause of 61 days is refused');
select is(public.pause_schedule('11111111-1111-4111-8111-1111111111a1', null, null)->>'error', 'invalid', 'missing days are refused');
select is(pg_temp.n_pauses('11111111-1111-4111-8111-1111111111a1'), 1, 'refused schedules wrote nothing (only the ended manual row exists)');

-- one running today (ends the day after), one later
insert into answers select 'sch1', public.pause_schedule('11111111-1111-4111-8111-1111111111a1', pg_temp.today_a(), pg_temp.today_a() + 1);
insert into answers select 'sch2', public.pause_schedule('11111111-1111-4111-8111-1111111111a1', pg_temp.today_a() + 10, pg_temp.today_a() + 12);
select is((select v->>'timezone' from answers where k = 'sch1'), 'America/New_York', 'the pause keeps the business''s zone at that moment');
select is((select (v->>'starts_at')::timestamptz from answers where k = 'sch2'),
  (pg_temp.today_a() + 10)::timestamp at time zone 'America/New_York', 'the answer carries the exact start');
select is(pg_temp.n_audit('11111111-1111-4111-8111-1111111111a1', 'pause.scheduled'), 2, 'one audit row per scheduled pause');
select is(public.receptionist_pause_state('11111111-1111-4111-8111-1111111111a1')->>'kind', 'scheduled', 'a pause that started at local midnight today is running');
select is(public.receptionist_pause_state('11111111-1111-4111-8111-1111111111a1')->'next'->>'id', (select v->>'id' from answers where k = 'sch2'), 'the state names the next pause that has not started');
select is(public.pause_schedule('11111111-1111-4111-8111-1111111111a1', pg_temp.today_a() + 11, pg_temp.today_a() + 13)->>'error', 'overlaps', 'overlapping scheduled pauses are refused');
select is(public.pause_schedule('11111111-1111-4111-8111-1111111111a1', pg_temp.today_a() + 13, pg_temp.today_a() + 14)->>'ok', 'true', 'an adjacent pause is accepted');

-- a running pause cannot be cancelled; a future one can
select is(public.pause_cancel('11111111-1111-4111-8111-1111111111a1', (select (v->>'id')::uuid from answers where k = 'sch1'))->>'error', 'in_progress',
  'a pause in progress is ended through resume, not cancelled');

-- resume during a scheduled pause ends it; later ones stay
insert into answers select 'res3', public.pause_resume('11111111-1111-4111-8111-1111111111a1');
select is(jsonb_array_length((select v->'ids' from answers where k = 'res3')), 1, 'resume during a scheduled pause ends it');
select is(public.receptionist_pause_state('11111111-1111-4111-8111-1111111111a1')->>'paused', 'false', 'resume during a scheduled pause: not paused any more');
select is(pg_temp.n_audit('11111111-1111-4111-8111-1111111111a1', 'pause.resumed'), 3, 'resume during a scheduled pause: one more audit row');
select is((select count(*)::int from public.receptionist_pauses where tenant_id = '11111111-1111-4111-8111-1111111111a1'
           and first_day >= pg_temp.today_a() + 10 and ended_at is null and cancelled_at is null), 2, 'future scheduled pauses stay untouched');
-- Undo brings the running one back, because its window is still current
select is(public.pause_reopen('11111111-1111-4111-8111-1111111111a1', array[(select (v->'ids'->>0)::uuid from answers where k = 'res3')])->>'ok', 'true', 'Undo of the resume puts the scheduled pause back');
select is(public.receptionist_pause_state('11111111-1111-4111-8111-1111111111a1')->>'paused', 'true', 'paused by the schedule again');
select is(jsonb_array_length(public.pause_resume('11111111-1111-4111-8111-1111111111a1')->'ids'), 1, 'resume ends it once more');

-- The Undo of "pause now" ends only the pause it made, not a scheduled pause that is running
insert into answers select 'now2', public.pause_now('11111111-1111-4111-8111-1111111111a1');
insert into answers select 'sch3', public.pause_schedule('11111111-1111-4111-8111-1111111111a1', pg_temp.today_a(), pg_temp.today_a());
select is(jsonb_array_length(public.pause_resume('11111111-1111-4111-8111-1111111111a1', array[(select (v->>'id')::uuid from answers where k = 'now2')])->'ids'), 1,
  'resume with a list ends the listed pause');
select is(public.receptionist_pause_state('11111111-1111-4111-8111-1111111111a1')->>'kind', 'scheduled', 'the scheduled pause that is running is untouched by it');
select is(jsonb_array_length(public.pause_resume('11111111-1111-4111-8111-1111111111a1')->'ids'), 1, 'resume without a list ends the scheduled pause that is running');

-- cancel a future one
insert into answers select 'cancel1', public.pause_cancel('11111111-1111-4111-8111-1111111111a1', (select (v->>'id')::uuid from answers where k = 'sch2'));
select is((select v->>'ok' from answers where k = 'cancel1'), 'true', 'a future scheduled pause can be cancelled');
select is(pg_temp.n_audit('11111111-1111-4111-8111-1111111111a1', 'pause.cancelled'), 1, 'one audit row for the cancel');
select is(public.pause_cancel('11111111-1111-4111-8111-1111111111a1', (select (v->>'id')::uuid from answers where k = 'sch2'))->>'error', 'not_found', 'cancelling twice answers not_found');

-- at most 12 upcoming (the adjacent pause is the only one left: add 11 more, then the 13th is refused)
select is((select count(*)::int from generate_series(1, 11) g,
           lateral public.pause_schedule('11111111-1111-4111-8111-1111111111a1', pg_temp.today_a() + 20 + g * 2, pg_temp.today_a() + 20 + g * 2) as r(res)
           where res->>'ok' = 'true'), 11, 'eleven more single day pauses are accepted');
select is(public.pause_schedule('11111111-1111-4111-8111-1111111111a1', pg_temp.today_a() + 60, pg_temp.today_a() + 60)->>'error', 'too_many', 'a thirteenth upcoming pause is refused');

-- history
select is(jsonb_array_length(public.pause_history('11111111-1111-4111-8111-1111111111a1')) > 0, true, 'the owner reads the history');
select is((public.pause_history('11111111-1111-4111-8111-1111111111a1')->0->>'action') like 'pause.%', true, 'the newest history entry is a pause change');
select is((select count(*)::int from jsonb_array_elements(public.pause_history('11111111-1111-4111-8111-1111111111a1')) e where e->>'action' = 'pause.started'
           and e->>'actor_email' = 'manager-a@synthetic.test'), 1, 'history says who paused');
select is(jsonb_array_length(public.pause_history('11111111-1111-4111-8111-1111111111a1')) <= 50, true, 'history is capped at 50');
reset role;
select is((select count(*)::int from public.audit_log where tenant_id = '11111111-1111-4111-8111-1111111111a1' and action like 'pause.%' and metadata::text like '%+1555%'), 0,
  'no audit row holds a phone number');

-- ------------------------------------------------------------ suspended business
set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-0000000000c1","role":"authenticated"}';
select is(public.pause_now('33333333-3333-4333-8333-3333333333c3')->>'error', 'not_found', 'a suspended business cannot pause');
select is(public.receptionist_pause_state('33333333-3333-4333-8333-3333333333c3')->>'error', 'not_found', 'a suspended business has no pause state');
reset role;

-- ------------------------------------------------------------ routing: only the service function writes, members read their own
-- Put A back to paused (manual) so the desired list has something to show.
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.pause_now('11111111-1111-4111-8111-1111111111a1')->>'ok', 'true', 'owner A pauses again');
select throws_ok($$select public.routing_observed_record_service('11111111-1111-4111-8111-1111111111a1', 'observed', true, '+15550100123', true, true, null, 'routing.applied', true)$$,
  '42501', null, 'a member cannot call the service function');
select throws_ok($$select public.routing_claim_service('11111111-1111-4111-8111-1111111111a1', 30)$$, '42501', null, 'a member cannot take the job''s turn');
reset role;

set local role service_role;
select is((select count(*)::int from public.routing_desired_service() d where d.tenant_id in
  ('11111111-1111-4111-8111-1111111111a1', '22222222-2222-4222-8222-2222222222b2', '33333333-3333-4333-8333-3333333333c3')), 3,
  'the desired list holds active and suspended businesses');
select is((select d.status from public.routing_desired_service() d where d.tenant_id = '33333333-3333-4333-8333-3333333333c3'), 'suspended', 'the suspended one says so, so the job only reads it');
select is((select count(*)::int from public.routing_desired_service('11111111-1111-4111-8111-1111111111a1')), 1, 'one business can be asked for alone');
select is((select d.paused::text || '|' || d.voicemail_number from public.routing_desired_service() d where d.tenant_id = '11111111-1111-4111-8111-1111111111a1'),
  'true|+15550100123', 'A should be paused, with its voicemail number');
select is((select d.paused from public.routing_desired_service() d where d.tenant_id = '22222222-2222-4222-8222-2222222222b2'), false, 'B should be answering');

insert into answers select 'rec1', public.routing_observed_record_service('11111111-1111-4111-8111-1111111111a1', 'observed', true, '+15550100123', true, true, null, 'routing.applied', true);
select is((select v->>'ok' from answers where k = 'rec1'), 'true', 'the service records what it saw');
select is((select adapter_status || '|' || observed_paused::text || '|' || observed_forward_to || '|' || attempts::text || '|' || (mismatch_since is null)::text
           from public.receptionist_routing where tenant_id = '11111111-1111-4111-8111-1111111111a1'), 'observed|true|+15550100123|0|true', 'the routing row holds the observed state, in sync');
select is((select count(*)::int from public.audit_log where tenant_id = '11111111-1111-4111-8111-1111111111a1' and action = 'routing.applied' and actor_kind = 'service' and actor_user_id is null), 1,
  'one routing.applied audit row from the service');
select is((select metadata from public.audit_log where tenant_id = '11111111-1111-4111-8111-1111111111a1' and action = 'routing.applied'), '{"paused": true}'::jsonb, 'its metadata holds no number');

select public.routing_observed_record_service('11111111-1111-4111-8111-1111111111a1', 'observed', false, null, false, true, 'provider_rejected', null, true);
select is((select attempts from public.receptionist_routing where tenant_id = '11111111-1111-4111-8111-1111111111a1'), 1, 'a failed apply counts an attempt');
select is((select mismatch_since is not null from public.receptionist_routing where tenant_id = '11111111-1111-4111-8111-1111111111a1'), true, 'the first difference is timed');
select public.routing_observed_record_service('11111111-1111-4111-8111-1111111111a1', 'unknown', null, null, false, false, 'provider_unavailable', null, true);
select is((select adapter_status || '|' || observed_paused::text from public.receptionist_routing where tenant_id = '11111111-1111-4111-8111-1111111111a1'), 'unknown|false',
  'an unreadable provider keeps the last reading and says unknown');
select public.routing_observed_record_service('11111111-1111-4111-8111-1111111111a1', 'observed', true, '+15550100123', true, true, null, 'routing.reapplied', true);
select is((select attempts::text || '|' || (mismatch_since is null)::text from public.receptionist_routing where tenant_id = '11111111-1111-4111-8111-1111111111a1'), '0|true', 'matching again clears the attempts and the clock');
select is((select count(*)::int from public.audit_log where tenant_id = '11111111-1111-4111-8111-1111111111a1' and action = 'routing.reapplied'), 1, 'one routing.reapplied audit row');
select public.routing_observed_record_service('11111111-1111-4111-8111-1111111111a1', 'not_connected', null, null, null, false, null, null, true);
select is((select adapter_status || '|' || coalesce(observed_paused::text, 'null') from public.receptionist_routing where tenant_id = '11111111-1111-4111-8111-1111111111a1'), 'not_connected|null',
  'no provider lever: nothing observed');
select is(public.routing_observed_record_service('99999999-9999-4999-8999-999999999999', 'observed', true, null, true, false, null, null, true)->>'error', 'not_found', 'an unknown business is not_found');
select throws_ok($$select public.routing_observed_record_service('11111111-1111-4111-8111-1111111111a1', 'maybe', null, null, null, false, null, null, null)$$, '22023', null, 'an unknown adapter status is refused');
select throws_ok($$select public.routing_observed_record_service('11111111-1111-4111-8111-1111111111a1', 'observed', true, null, true, false, null, 'routing.deleted', true)$$, '22023', null, 'an unknown audit action is refused');
select throws_ok($$select public.routing_observed_record_service('11111111-1111-4111-8111-1111111111a1', 'observed', true, null, true, false, 'Bad Code!', null, true)$$, '23514', null, 'an error code must be short snake case');

-- each business takes its turn
select is(public.routing_claim_service('11111111-1111-4111-8111-1111111111a1', 30), true, 'a tick can take a business''s turn');
select is(public.routing_claim_service('11111111-1111-4111-8111-1111111111a1', 30), false, 'a second tick finds the turn taken and leaves the business alone');
select public.routing_observed_record_service('11111111-1111-4111-8111-1111111111a1', 'observed', true, '+15550100123', true, false, null, null, true);
select is(public.routing_claim_service('11111111-1111-4111-8111-1111111111a1', 30), true, 'recording what it saw ends the turn');
select is(public.routing_claim_service('99999999-9999-4999-8999-999999999999', 30), false, 'an unknown business cannot be claimed');
select throws_ok($$select public.routing_claim_service('11111111-1111-4111-8111-1111111111a1', 0)$$, '22023', null, 'a lease must be 1 to 300 seconds');
reset role;

-- members read their own routing row, nobody else's
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
select is((select count(*)::int from public.receptionist_routing), 1, 'staff A read their own routing row (for the banner)');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select is((select count(*)::int from public.receptionist_routing where tenant_id = '11111111-1111-4111-8111-1111111111a1'), 0, '[X] owner B reads no routing row of A');
reset role;

-- A change that waited for the business lock uses the time it got the lock, not the time its transaction began (L-017).
-- Another writer that started later and committed first is modelled by rows timed after this transaction began.
insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('d0000000-0000-4000-8000-0000000000d1', 'owner-d@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, timezone, status, voicemail_number) values
  ('44444444-4444-4444-8444-4444444444d4', 'pause-delta', 'Pause Delta (synthetic)', 'America/New_York', 'active', '+15550100444');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('44444444-4444-4444-8444-4444444444d4', 'd0000000-0000-4000-8000-0000000000d1', 'owner', true);
insert into public.receptionist_pauses (id, tenant_id, kind, started_at, created_by) values
  ('dddddddd-dddd-4ddd-8ddd-dddddddddd01', '44444444-4444-4444-8444-4444444444d4', 'manual', now() + interval '200 milliseconds', 'd0000000-0000-4000-8000-0000000000d1');
select pg_sleep(0.4);
set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-0000000000d1","role":"authenticated"}';
select lives_ok($$select public.pause_resume('44444444-4444-4444-8444-4444444444d4')$$, 'resuming a pause that started after this call began does not fail');
reset role;
select is((select count(*)::int from public.receptionist_pauses where tenant_id = '44444444-4444-4444-8444-4444444444d4' and ended_at is null), 0, 'that pause is ended');
select ok((select ended_at >= started_at from public.receptionist_pauses where id = 'dddddddd-dddd-4ddd-8ddd-dddddddddd01'), 'it ends no earlier than it started');
update public.receptionist_pauses set ended_at = clock_timestamp() where id = 'dddddddd-dddd-4ddd-8ddd-dddddddddd01';
select pg_sleep(0.05);
set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-0000000000d1","role":"authenticated"}';
select is(public.pause_now('44444444-4444-4444-8444-4444444444d4')->>'already', 'false', 'pausing again opens a new pause');
reset role;
select ok((select n.started_at >= o.ended_at from public.receptionist_pauses n, public.receptionist_pauses o
  where n.tenant_id = o.tenant_id and n.tenant_id = '44444444-4444-4444-8444-4444444444d4' and n.ended_at is null and o.id = 'dddddddd-dddd-4ddd-8ddd-dddddddddd01'),
  'a new pause starts no earlier than the one before it ended');

select * from finish();
rollback;
