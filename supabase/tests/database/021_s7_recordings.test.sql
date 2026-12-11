-- S7 B2 schema tests: forward-only recording_state, stored and failed functions, key folder check, failure
-- reasons hidden from members, sweep candidates. Synthetic data only. (SRS-16, UC10)
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(34);

insert into auth.users (id, email, aud, role) values
  ('a0000000-0000-4000-8000-0000000000e1', 'owner-rec@synthetic.test', 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name, status) values
  ('e1111111-1111-4111-8111-111111111111', 'rec-alpha', 'Rec Alpha (synthetic)', 'active'),
  ('e2222222-2222-4222-8222-222222222222', 'rec-bravo', 'Rec Bravo (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role) values
  ('e1111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-0000000000e1', 'owner');
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name, status) values
  ('eeeeeeee-0000-4000-8000-0000000000a1', 'e1111111-1111-4111-8111-111111111111', 'proj_rec_a', 'agent_rec_a', 'rec-alpha-receptionist', 'active');

-- ------------------------------------------------------------ forward-only recording_state
select lives_ok($$select public.apply_call_snapshot(
  'e1111111-1111-4111-8111-111111111111', 'eeeeeeee-0000-4000-8000-0000000000a1', 'conv_rec_1',
  '{"started_at":"2026-12-01T15:00:00Z","ended_at":"2026-12-01T15:02:00Z","status":"completed","recording_state":"pending"}',
  '[{"seq":0,"speaker":"caller","text":"Hello."}]', true, '2026-12-01T15:02:01Z')$$, 'ended snapshot with audio applies');
select is((select recording_state from public.calls where provider_conversation_id = 'conv_rec_1'), 'pending',
  'ended snapshot with audio is pending');

select lives_ok($$select public.apply_call_snapshot(
  'e1111111-1111-4111-8111-111111111111', null, 'conv_rec_1', '{"status":"in_progress","recording_state":"none"}',
  '[]', false, '2026-12-01T15:03:00Z')$$, 'a later analysis event applies');
select is((select recording_state from public.calls where provider_conversation_id = 'conv_rec_1'), 'pending',
  'an analysis event after ended keeps pending');

select lives_ok($$select public.apply_call_snapshot(
  'e1111111-1111-4111-8111-111111111111', null, 'conv_rec_2', '{"status":"in_progress","transferred_to_e164":"+15550100009","recording_state":"none"}',
  '[]', false, '2026-12-01T16:00:00Z')$$, 'a transfer event before the end creates a partial call');
select is((select recording_state from public.calls where provider_conversation_id = 'conv_rec_2'), 'none', 'partial call has no recording yet');
select lives_ok($$select public.apply_call_snapshot(
  'e1111111-1111-4111-8111-111111111111', 'eeeeeeee-0000-4000-8000-0000000000a1', 'conv_rec_2',
  '{"started_at":"2026-12-01T16:00:00Z","ended_at":"2026-12-01T16:02:00Z","status":"completed","recording_state":"pending"}',
  '[]', true, '2026-12-01T16:02:01Z')$$, 'the ended snapshot arrives later');
select is((select recording_state from public.calls where provider_conversation_id = 'conv_rec_2'), 'pending', 'none still moves to pending');

-- ------------------------------------------------------------ stored
select throws_ok($$select public.call_recording_stored_service(
  'e1111111-1111-4111-8111-111111111111',
  (select id from public.calls where provider_conversation_id = 'conv_rec_1'),
  'e2222222-2222-4222-8222-222222222222/' || (select id from public.calls where provider_conversation_id = 'conv_rec_1') || '/audio.wav')$$,
  '22023', 'invalid recording key', 'stored RPC rejects a key in another tenant folder');
select throws_ok($$select public.call_recording_stored_service(
  'e1111111-1111-4111-8111-111111111111',
  (select id from public.calls where provider_conversation_id = 'conv_rec_1'),
  'e1111111-1111-4111-8111-111111111111/' || (select id from public.calls where provider_conversation_id = 'conv_rec_2') || '/audio.wav')$$,
  '22023', 'invalid recording key', 'stored RPC rejects a key in another call folder of the same tenant');
select throws_ok($$select public.call_recording_stored_service(
  'e1111111-1111-4111-8111-111111111111',
  (select id from public.calls where provider_conversation_id = 'conv_rec_1'),
  'e1111111-1111-4111-8111-111111111111/' || (select id from public.calls where provider_conversation_id = 'conv_rec_1') || '/../x/audio.wav')$$,
  '22023', 'invalid recording key', 'stored RPC rejects a dot segment');
select is((select recording_state || ':' || coalesce(audio_object_key, 'null') from public.calls where provider_conversation_id = 'conv_rec_1'),
  'pending:null', 'stored RPC rejects a key outside the call''s own folder and leaves the state unchanged');

select is(public.call_recording_stored_service(
  'e1111111-1111-4111-8111-111111111111',
  (select id from public.calls where provider_conversation_id = 'conv_rec_1'),
  'e1111111-1111-4111-8111-111111111111/' || (select id from public.calls where provider_conversation_id = 'conv_rec_1') || '/audio.wav'),
  'stored', 'stored RPC accepts the call''s own key');
select is((select recording_state from public.calls where provider_conversation_id = 'conv_rec_1'), 'available', 'the call reads available');
select is((select audio_object_key from public.calls where provider_conversation_id = 'conv_rec_1'),
  'e1111111-1111-4111-8111-111111111111/' || (select id from public.calls where provider_conversation_id = 'conv_rec_1') || '/audio.wav',
  'the fixed key is stored');
select is((select count(*)::int from public.audit_log where action = 'call.recording_stored'
  and resource_id = (select id::text from public.calls where provider_conversation_id = 'conv_rec_1')), 1, 'one audit row');
select is(public.call_recording_stored_service(
  'e1111111-1111-4111-8111-111111111111',
  (select id from public.calls where provider_conversation_id = 'conv_rec_1'),
  'e1111111-1111-4111-8111-111111111111/' || (select id from public.calls where provider_conversation_id = 'conv_rec_1') || '/audio.wav'),
  'stored', 'a repeat is idempotent');

select is(public.call_recording_stored_service('e1111111-1111-4111-8111-111111111111', 'e9999999-9999-4999-8999-999999999999',
  'e1111111-1111-4111-8111-111111111111/e9999999-9999-4999-8999-999999999999/audio.wav'), 'discard',
  'a call that is gone gets discard');

-- ------------------------------------------------------------ failed, then a late copy
select is(public.call_recording_failed_service('e1111111-1111-4111-8111-111111111111',
  (select id from public.calls where provider_conversation_id = 'conv_rec_1'), 'expired'), false,
  'a landed recording is never marked failed');
select throws_ok($$select public.call_recording_failed_service('e1111111-1111-4111-8111-111111111111',
  (select id from public.calls where provider_conversation_id = 'conv_rec_2'), 'because the phone service said no')$$,
  '22023', 'invalid recording failure', 'a reason outside the list is refused (no free text)');
select is(public.call_recording_failed_service('e1111111-1111-4111-8111-111111111111',
  (select id from public.calls where provider_conversation_id = 'conv_rec_2'), 'expired'), true, 'pending becomes failed');
select is((select reason from public.call_recording_outcomes where call_id = (select id from public.calls where provider_conversation_id = 'conv_rec_2')),
  'expired', 'the reason is kept apart from calls');
select is(public.call_recording_stored_service('e1111111-1111-4111-8111-111111111111',
  (select id from public.calls where provider_conversation_id = 'conv_rec_2'),
  'e1111111-1111-4111-8111-111111111111/' || (select id from public.calls where provider_conversation_id = 'conv_rec_2') || '/audio.wav'),
  'stored', 'a late copy moves failed back to available');
select is((select count(*)::int from public.call_recording_outcomes where call_id = (select id from public.calls where provider_conversation_id = 'conv_rec_2')),
  0, 'the failure reason is cleared once the copy lands');

-- consent refused after the copy was made: discard, state untouched
select public.apply_call_snapshot('e1111111-1111-4111-8111-111111111111', 'eeeeeeee-0000-4000-8000-0000000000a1', 'conv_rec_3',
  '{"started_at":"2020-01-01T10:00:00Z","ended_at":"2020-01-01T10:02:00Z","status":"completed","recording_state":"pending"}', '[]', true, '2020-01-01T10:02:01Z');
update public.calls set consent_state = 'refused' where provider_conversation_id = 'conv_rec_3';
select is(public.call_recording_stored_service('e1111111-1111-4111-8111-111111111111',
  (select id from public.calls where provider_conversation_id = 'conv_rec_3'),
  'e1111111-1111-4111-8111-111111111111/' || (select id from public.calls where provider_conversation_id = 'conv_rec_3') || '/audio.wav'),
  'discard', 'consent refused gets discard');
select is((select recording_state from public.calls where provider_conversation_id = 'conv_rec_3'), 'pending', 'and the state is untouched');

-- A landed copy is never discarded by a stale worker, even if consent is refused afterwards
update public.calls set consent_state = 'refused' where provider_conversation_id = 'conv_rec_1';
select is(public.call_recording_stored_service('e1111111-1111-4111-8111-111111111111',
  (select id from public.calls where provider_conversation_id = 'conv_rec_1'),
  'e1111111-1111-4111-8111-111111111111/' || (select id from public.calls where provider_conversation_id = 'conv_rec_1') || '/audio.wav'),
  'stored', 'available with the same key answers stored even when consent is now refused');
select is((select recording_state from public.calls where provider_conversation_id = 'conv_rec_1'), 'available',
  'and the call stays available');

-- ------------------------------------------------------------ sweep candidates
select public.apply_call_snapshot('e1111111-1111-4111-8111-111111111111', 'eeeeeeee-0000-4000-8000-0000000000a1', 'conv_rec_4',
  '{"started_at":"2020-01-01T11:00:00Z","ended_at":"2020-01-01T11:02:00Z","status":"completed","recording_state":"pending"}', '[]', true, '2020-01-01T11:02:01Z');
select public.apply_call_snapshot('e1111111-1111-4111-8111-111111111111', 'eeeeeeee-0000-4000-8000-0000000000a1', 'conv_rec_5',
  '{"started_at":"2020-01-01T12:00:00Z","ended_at":"2020-01-01T12:02:00Z","status":"completed","recording_state":"pending"}', '[]', true, '2020-01-01T12:02:01Z');
select public.apply_call_snapshot('e1111111-1111-4111-8111-111111111111', 'eeeeeeee-0000-4000-8000-0000000000a1', 'conv_rec_6',
  jsonb_build_object('started_at', now() - interval '3 minutes', 'ended_at', now() - interval '1 minute', 'status', 'completed', 'recording_state', 'pending'),
  '[]', true, now());
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, lane, state, locked_until, attempts)
values ('phonic', 'recording.copy:conv_rec_5', 'recording.copy', '{}', 'job', 'processing', now() + interval '5 minutes', 1);

select is((select count(*)::int from public.call_recording_sweep_candidates_service(26, 330, 50)
  where call_id = (select id from public.calls where provider_conversation_id = 'conv_rec_4')), 1,
  'an old pending call with no live job is a candidate');
select is((select count(*)::int from public.call_recording_sweep_candidates_service(26, 330, 50)
  where call_id = (select id from public.calls where provider_conversation_id = 'conv_rec_5')), 0,
  'a call whose copy job is processing is not a candidate');
select is((select count(*)::int from public.call_recording_sweep_candidates_service(26, 330, 50)
  where call_id = (select id from public.calls where provider_conversation_id = 'conv_rec_6')), 0,
  'a fresh pending call is not a candidate');

-- ------------------------------------------------------------ members cannot see reasons or call the functions
select public.call_recording_failed_service('e1111111-1111-4111-8111-111111111111',
  (select id from public.calls where provider_conversation_id = 'conv_rec_4'), 'provider_deleted');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000e1","role":"authenticated"}';
select throws_ok('select count(*) from public.call_recording_outcomes', '42501', null, 'a member cannot read recording failure reasons');
select throws_ok($$select public.call_recording_stored_service('e1111111-1111-4111-8111-111111111111', 'e9999999-9999-4999-8999-999999999999',
  'e1111111-1111-4111-8111-111111111111/e9999999-9999-4999-8999-999999999999/audio.wav')$$, '42501', null, 'a member cannot call the stored function');
reset role;
select is((select count(*)::int from information_schema.columns where table_schema = 'public' and table_name = 'calls'
  and (column_name like '%error%' or column_name like '%reason%' or column_name like '%failure%')), 0,
  'calls carries no error or reason column');

select * from finish();
rollback;
