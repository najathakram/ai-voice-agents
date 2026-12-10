-- Measurement (migration 0600): call_feedback and usage_signals. Grants, tenant isolation, one live feedback row,
-- the follow-up flip, audit rows, the rate limit, members cannot read signals. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(75);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000000a1', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a2', 'staff-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000000b1', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a3', 'left-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('c0000000-0000-4000-8000-0000000000c1', 'owner-c@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status) values
  ('11111111-1111-4111-8111-1111111111a1', 'meas-alpha', 'Meas Alpha (synthetic)', 'active'),
  ('22222222-2222-4222-8222-2222222222b2', 'meas-bravo', 'Meas Bravo (synthetic)', 'active'),
  ('33333333-3333-4333-8333-3333333333c3', 'meas-charlie', 'Meas Charlie (synthetic)', 'suspended');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a2', 'staff', true),
  ('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b1', 'owner', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'staff', false),
  ('33333333-3333-4333-8333-3333333333c3', 'c0000000-0000-4000-8000-0000000000c1', 'owner', true);
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition, follow_up_status, caller_e164) values
  ('c6000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-1111111111a1', 'conv_meas-1', 'completed', 'info_only', 'none', '+15550160001'),
  ('c6000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-1111111111a1', 'conv_meas-2', 'completed', 'info_only', 'done', '+15550160002'),
  ('c6000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-1111111111a1', 'conv_meas-3', 'completed', 'info_only', 'none', '+15550160003'),
  ('c6000000-0000-4000-8000-0000000000b1', '22222222-2222-4222-8222-2222222222b2', 'conv_meas-b1', 'completed', 'info_only', 'none', '+15550160009'),
  ('c6000000-0000-4000-8000-0000000000c1', '33333333-3333-4333-8333-3333333333c3', 'conv_meas-c1', 'completed', 'info_only', 'none', '+15550160010');

-- ------------------------------------------------------------ structure and grants
select is((select count(*)::int from pg_class where relname in ('call_feedback', 'usage_signals') and relnamespace = 'public'::regnamespace and relrowsecurity), 2,
  'RLS is on for both tables');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and table_name = 'call_feedback' and grantee = 'authenticated' and privilege_type <> 'SELECT'), 0,
  'authenticated has SELECT only on call_feedback');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and table_name in ('call_feedback', 'usage_signals') and grantee = 'anon'), 0,
  'anon has nothing on either table');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and table_name = 'usage_signals' and grantee = 'authenticated'), 0,
  'authenticated has no grant at all on usage_signals');
select is((select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'usage_signals'), 0,
  'usage_signals has no policy');
select is(has_function_privilege('anon', 'public.call_feedback_set(uuid, uuid, text)', 'execute'), false, 'anon cannot run call_feedback_set');
select is(has_function_privilege('anon', 'public.record_signal(uuid, text, text, text)', 'execute'), false, 'anon cannot run record_signal');
select is(has_function_privilege('authenticated', 'public.purge_usage_signals(integer)', 'execute'), false, 'members cannot run the purge');
select is(has_function_privilege('service_role', 'public.purge_usage_signals(integer)', 'execute'), true, 'the service role can run the purge');
set local role authenticated;
select throws_ok($$truncate public.call_feedback$$, '42501', null, 'authenticated cannot TRUNCATE call_feedback');
reset role;

-- Audit state: "<count>|<newest action>" of user rows in tenant A.
create function pg_temp.audit_state() returns text language sql security definer set search_path = '' as $f$
  select (select count(*) from public.audit_log where tenant_id = '11111111-1111-4111-8111-1111111111a1' and actor_kind = 'user')::text
    || '|' || coalesce((select a.action from public.audit_log a
                        where a.tenant_id = '11111111-1111-4111-8111-1111111111a1' and a.actor_kind = 'user'
                        order by a.id desc limit 1), 'none');
$f$;
grant execute on function pg_temp.audit_state() to public;
create temp table ids (k text primary key, v uuid);
grant all on ids to authenticated;

-- ------------------------------------------------------------ feedback: set
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
insert into ids select 'f1', public.call_feedback_set('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000001', 'wrong_price');
select isnt((select v from ids where k = 'f1'), null, 'feedback is created');
select is((select follow_up_status from public.calls where id = 'c6000000-0000-4000-8000-000000000001'), 'needs_action', 'a none call now needs action');
select is(pg_temp.audit_state(), '2|call.follow_up_status_set', 'audit: one feedback row and one follow-up row');
select is((select count(*)::int from public.audit_log where action = 'call.feedback_set' and resource_id = 'c6000000-0000-4000-8000-000000000001'
           and metadata = jsonb_build_object('feedback_id', (select v from ids where k = 'f1'), 'reason', 'wrong_price')), 1,
  'audit metadata holds the feedback id and the reason only');
select is((select count(*)::int from public.audit_log where action = 'call.follow_up_status_set' and resource_id = 'c6000000-0000-4000-8000-000000000001'
           and metadata = '{"from":"none","to":"needs_action","via":"call_feedback"}'::jsonb), 1, 'the follow-up change has its own audit row');

-- setting the same reason again changes nothing and writes nothing
select is(public.call_feedback_set('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000001', 'wrong_price'), (select v from ids where k = 'f1'),
  'the same reason returns the same row');
select is(pg_temp.audit_state(), '2|call.follow_up_status_set', 'audit: repeating the reason wrote nothing');
-- changing the reason updates the one live row
select is(public.call_feedback_set('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000001', 'booking_problem'), (select v from ids where k = 'f1'),
  'a new reason changes the same row');
select is((select count(*)::int from public.call_feedback where call_id = 'c6000000-0000-4000-8000-000000000001'), 1, 'still one row for the call');
select is((select reason from public.call_feedback where id = (select v from ids where k = 'f1')), 'booking_problem', 'the reason changed');
select is(pg_temp.audit_state(), '3|call.feedback_set', 'audit: the change left one feedback row');
select is((select metadata->>'from' from public.audit_log where action = 'call.feedback_set' order by id desc limit 1), 'wrong_price', 'the change audit names the old reason');

-- a done call stays done
insert into ids select 'f2', public.call_feedback_set('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000002', 'other');
select is((select follow_up_status from public.calls where id = 'c6000000-0000-4000-8000-000000000002'), 'done', 'a done call is not reopened by feedback');
select is(pg_temp.audit_state(), '4|call.feedback_set', 'audit: only the feedback row for a done call');

-- refusals
select throws_ok($$select public.call_feedback_set('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000003', 'free text here')$$,
  '22023', null, 'an unknown reason is invalid input');
select is(public.call_feedback_set('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-0000000000b1', 'other'), null, 'another business''s call gives null');
select is(public.call_feedback_set('11111111-1111-4111-8111-1111111111a1', '99999999-9999-4999-8999-999999999999', 'other'), null, 'an unknown call gives the same null');
select is(public.call_feedback_set('22222222-2222-4222-8222-2222222222b2', 'c6000000-0000-4000-8000-000000000003', 'other'), null, 'a business I am not in gives null');
select is(pg_temp.audit_state(), '4|call.feedback_set', 'audit: the refusals wrote nothing');

-- one live row per call and PERSON: staff can flag the same call separately
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
insert into ids select 'f3', public.call_feedback_set('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000001', 'hard_to_understand');
select isnt((select v from ids where k = 'f3'), (select v from ids where k = 'f1'), 'a second person gets their own row');
select is((select count(*)::int from public.call_feedback where call_id = 'c6000000-0000-4000-8000-000000000001' and withdrawn_at is null), 2, 'two live rows, one per person');
reset role;
select throws_ok($$insert into public.call_feedback (tenant_id, call_id, user_id, reason) values
  ('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000a2', 'other')$$,
  '23505', null, 'the partial unique index refuses a second live row for the same person');
select throws_ok($$insert into public.call_feedback (tenant_id, call_id, user_id, reason) values
  ('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-0000000000b1', 'a0000000-0000-4000-8000-0000000000a2', 'other')$$,
  '23503', null, 'the composite call key refuses a call from another business');

-- ------------------------------------------------------------ feedback: RLS read
set local role authenticated;
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select is((select count(*)::int from public.call_feedback), 0, 'another business sees none of it');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select is((select count(*)::int from public.call_feedback where tenant_id = '11111111-1111-4111-8111-1111111111a1'), 3, 'a member sees the business''s feedback');
select throws_ok($$update public.call_feedback set reason = 'other'$$, '42501', null, 'members cannot update directly');
select throws_ok($$insert into public.call_feedback (tenant_id, call_id, user_id, reason) values
  ('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-0000000000a2', 'other')$$,
  '42501', null, 'members cannot insert directly');

-- ------------------------------------------------------------ feedback: withdraw (Undo)
select is(public.call_feedback_withdraw('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000001'), true, 'staff withdraws their own');
select is((select count(*)::int from public.call_feedback where call_id = 'c6000000-0000-4000-8000-000000000001' and withdrawn_at is null), 1, 'the owner''s live row is untouched');
select is(pg_temp.audit_state(), '6|call.feedback_withdrawn', 'audit: call.feedback_withdrawn');
select is(public.call_feedback_withdraw('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000001'), false, 'withdrawing again is false');
select is(public.call_feedback_withdraw('22222222-2222-4222-8222-2222222222b2', 'c6000000-0000-4000-8000-0000000000b1'), false, 'withdrawing in another business is false');
select is(pg_temp.audit_state(), '6|call.feedback_withdrawn', 'audit: the refusals wrote nothing');
select is((select follow_up_status from public.calls where id = 'c6000000-0000-4000-8000-000000000001'), 'needs_action', 'withdrawing does not undo the follow-up');
-- after a withdrawal a new live row is allowed
select isnt(public.call_feedback_set('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000001', 'other'), (select v from ids where k = 'f3'),
  'after withdrawing, a new reason makes a new row');
reset role;

-- ------------------------------------------------------------ usage signals
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.record_signal('11111111-1111-4111-8111-1111111111a1', 'undo_used', 'today', 'call.follow_up'), true, 'a member records a signal');
select throws_ok($$select public.record_signal('11111111-1111-4111-8111-1111111111a1', 'clicked', 'today', 'x')$$, '22023', null, 'unknown signal refused');
select throws_ok($$select public.record_signal('11111111-1111-4111-8111-1111111111a1', 'undo_used', 'billing', 'x')$$, '22023', null, 'unknown area refused');
select throws_ok($$select public.record_signal('11111111-1111-4111-8111-1111111111a1', 'undo_used', 'today', 'Has Spaces And Text')$$, '22023', null, 'an action with words or capitals is refused');
select throws_ok($$select public.record_signal('11111111-1111-4111-8111-1111111111a1', 'undo_used', 'today', 'jane_doe.called_twice')$$, '22023', null,
  'a well-formed but unlisted action (free text in disguise) is refused');
select is(public.record_signal('22222222-2222-4222-8222-2222222222b2', 'undo_used', 'today', 'call.undo'), false, 'a non-member is dropped quietly');
select throws_ok($$select count(*) from public.usage_signals$$, '42501', null, 'members cannot read usage_signals');
select throws_ok($$insert into public.usage_signals (tenant_id, signal, area, action) values ('11111111-1111-4111-8111-1111111111a1', 'undo_used', 'today', 'call.undo')$$,
  '42501', null, 'members cannot insert into usage_signals directly');
reset role;
select throws_ok($$insert into public.usage_signals (tenant_id, signal, area, action) values ('11111111-1111-4111-8111-1111111111a1', 'undo_used', 'today', 'jane_doe.called_twice')$$,
  '23514', null, 'the table check refuses an action outside the closed list even for the service side');
select is((select count(*)::int from public.usage_signals where tenant_id = '11111111-1111-4111-8111-1111111111a1'), 1, 'the service side reads exactly the one signal');

-- rate limit: 200 per person per hour, then silent
insert into public.usage_signals (tenant_id, user_id, signal, area, action)
  select '11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'save_failed', 'calls', 'customer.undo' from generate_series(1, 198);
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.record_signal('11111111-1111-4111-8111-1111111111a1', 'save_failed', 'calls', 'call.feedback'), true, 'the 200th is recorded');
select is(public.record_signal('11111111-1111-4111-8111-1111111111a1', 'save_failed', 'calls', 'call.feedback'), false, 'the 201st is dropped quietly');
reset role;
select is((select count(*)::int from public.usage_signals where user_id = 'a0000000-0000-4000-8000-0000000000a1'), 200, 'the table holds 200');

-- ------------------------------------------------------------ column privacy: who flagged a call is not visible
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select throws_ok($$select user_id from public.call_feedback$$, '42501', null, 'a staff member cannot select user_id (who flagged a call)');
select throws_ok($$select * from public.call_feedback$$, '42501', null, 'select * is refused too, so no one can read the flagger');
select is((select count(*)::int from public.call_feedback_mine('11111111-1111-4111-8111-1111111111a1',
  array['c6000000-0000-4000-8000-000000000001'::uuid]) where reason = 'other'), 1, 'call_feedback_mine returns only the caller''s own live feedback');
reset role;

-- ------------------------------------------------------------ left the business, and a suspended business
-- Pre-existing live feedback by the person who left, and by a member of the suspended business, so a withdrawal
-- would really change something if the membership check were missing.
insert into public.call_feedback (tenant_id, call_id, user_id, reason) values
  ('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-0000000000a3', 'other'),
  ('33333333-3333-4333-8333-3333333333c3', 'c6000000-0000-4000-8000-0000000000c1', 'c0000000-0000-4000-8000-0000000000c1', 'other');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
select is(public.call_feedback_set('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000002', 'wrong_price'), null, 'a deactivated member cannot set feedback');
select is(public.call_feedback_withdraw('11111111-1111-4111-8111-1111111111a1', 'c6000000-0000-4000-8000-000000000003'), false, 'a deactivated member cannot withdraw');
select is(public.record_signal('11111111-1111-4111-8111-1111111111a1', 'undo_used', 'today', 'call.undo'), false, 'a deactivated member cannot record a signal');
select is((select count(*)::int from public.call_feedback_mine('11111111-1111-4111-8111-1111111111a1',
  array['c6000000-0000-4000-8000-000000000003'::uuid])), 0, 'a deactivated member reads nothing through call_feedback_mine');
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-0000000000c1","role":"authenticated"}';
select is(public.call_feedback_set('33333333-3333-4333-8333-3333333333c3', 'c6000000-0000-4000-8000-0000000000c1', 'wrong_price'), null, 'a member of a suspended business cannot set feedback');
select is(public.call_feedback_withdraw('33333333-3333-4333-8333-3333333333c3', 'c6000000-0000-4000-8000-0000000000c1'), false, 'a member of a suspended business cannot withdraw');
select is(public.record_signal('33333333-3333-4333-8333-3333333333c3', 'undo_used', 'today', 'call.undo'), false, 'a member of a suspended business cannot record a signal');
reset role;
select is((select count(*)::int from public.call_feedback
           where call_id in ('c6000000-0000-4000-8000-000000000003', 'c6000000-0000-4000-8000-0000000000c1', 'c6000000-0000-4000-8000-000000000002')
             and withdrawn_at is null and reason = 'other'), 3,
  'nothing was changed or withdrawn by those refusals (done call 2 still has the owner''s row, the two seeded rows are live)');
select is((select count(*)::int from public.usage_signals where tenant_id = '33333333-3333-4333-8333-3333333333c3'
           or user_id = 'a0000000-0000-4000-8000-0000000000a3'), 0, 'no signal was written for them');
select is((select follow_up_status from public.calls where id = 'c6000000-0000-4000-8000-0000000000c1'), 'none', 'the suspended business''s call is untouched');

-- the append-only trigger fires even for a role that holds TRUNCATE (the test runs as the superuser)
select throws_ok($$truncate public.usage_signals$$, '42501', 'usage_signals is append-only', 'TRUNCATE usage_signals is refused for the owner role');
select throws_ok($$truncate public.call_feedback$$, '42501', 'call_feedback is append-only', 'TRUNCATE call_feedback is refused for the owner role');

-- purge
update public.usage_signals set created_at = now() - interval '181 days'
  where tenant_id = '11111111-1111-4111-8111-1111111111a1' and action = 'customer.undo';
select cmp_ok(public.purge_usage_signals(180), '>=', 198, 'purge removes rows older than 180 days');
select is((select count(*)::int from public.usage_signals where tenant_id = '11111111-1111-4111-8111-1111111111a1'), 2, 'newer rows stay');

select * from finish();
rollback;
