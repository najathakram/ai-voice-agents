-- Q88: the refusal function and its triggers. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(25);

insert into public.tenants (id, slug, name, status) values
  ('88888888-8888-4888-8888-888888888888', 'q88-alpha', 'Q88 Alpha (synthetic)', 'active');
insert into public.agents (id, tenant_id, provider_agent_id, provider_project_id, name) values
  ('88000000-0000-4000-8000-0000000000a1', '88888888-8888-4888-8888-888888888888', 'agent_q88_synthetic', 'proj_q88_synthetic', 'q88-receptionist');

-- ------------------------------------------------------------ grants and hardening
select is(has_function_privilege('anon', 'public.recording_refuse_service(uuid, text, text)', 'execute')
       or has_function_privilege('authenticated', 'public.recording_refuse_service(uuid, text, text)', 'execute'), false,
  'no signed-in or anonymous caller can set a refusal');
select is(has_function_privilege('service_role', 'public.recording_refuse_service(uuid, text, text)', 'execute'), true, 'the server can');
select is((select count(*)::int from pg_proc p where p.proname in
    ('recording_refuse_service', 'calls_keep_refusal', 'refused_call_has_no_transcript', 'forget_refused_call')
    and p.prosecdef and p.proconfig @> array['search_path=""']), 4, 'all four are definer functions with an empty search path');
select is((select count(*)::int from pg_proc p
    where p.proname in ('calls_keep_refusal', 'refused_call_has_no_transcript', 'forget_refused_call')
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))), 0,
  'the trigger functions are closed');

-- ------------------------------------------------------------ before the calls row exists
select lives_ok($$ select public.recording_refuse_service('88888888-8888-4888-8888-888888888888', 'conv_q88_1') $$, 'a refusal needs no call row');
select lives_ok($$ select public.recording_refuse_service('88888888-8888-4888-8888-888888888888', 'conv_q88_1') $$, 'and repeats');
select is((select count(*)::int from public.audit_log where tenant_id = '88888888-8888-4888-8888-888888888888' and action = 'call.recording_refused'), 1,
  'one audit row');
select public.apply_call_snapshot('88888888-8888-4888-8888-888888888888', '88000000-0000-4000-8000-0000000000a1', 'conv_q88_1',
  '{"started_at":"2020-01-01T10:00:00Z","ended_at":"2020-01-01T10:02:00Z","status":"completed","summary":"synthetic","recording_state":"pending"}',
  '[{"seq":0,"speaker":"caller","text":"synthetic words"}]', true, '2020-01-01T10:02:01Z');
select is((select consent_state || '/' || recording_state || '/' || coalesce(summary, 'no summary') from public.calls where provider_conversation_id = 'conv_q88_1'),
  'refused/withheld/no summary', 'the call lands refused, withheld, with no summary');
select is((select count(*)::int from public.transcript_turns where tenant_id = '88888888-8888-4888-8888-888888888888'), 0, 'and no transcript');
select is((select payload ->> 'forget' from public.webhook_inbox where dedupe_key = 'recording.forget:conv_q88_1'), 'true',
  'one job is queued to delete it at the phone service');
select is((select count(*)::int from public.webhook_inbox where dedupe_key = 'recording.copy:conv_q88_1'), 0, 'and no copy job');

-- ------------------------------------------------------------ final
update public.calls set consent_state = 'granted', summary = 'synthetic' where provider_conversation_id = 'conv_q88_1';
select is((select consent_state || '/' || coalesce(summary, 'no summary') from public.calls where provider_conversation_id = 'conv_q88_1'),
  'refused/no summary', 'nothing turns it back');
update public.calls set consent_state = 'unknown' where provider_conversation_id = 'conv_q88_1';
select is((select consent_state from public.calls where provider_conversation_id = 'conv_q88_1'), 'refused', 'not even to unknown');

-- ------------------------------------------------------------ silence is not a yes
select public.apply_call_snapshot('88888888-8888-4888-8888-888888888888', '88000000-0000-4000-8000-0000000000a1', 'conv_q88_2',
  '{"status":"completed","summary":"synthetic","recording_state":"pending"}',
  '[{"seq":0,"speaker":"caller","text":"synthetic words"}]', true, now());
select is((select consent_state || '/' || recording_state from public.calls where provider_conversation_id = 'conv_q88_2'), 'unknown/pending',
  'a call with no refusal stays unknown and keeps its recording');
select is((select count(*)::int from public.webhook_inbox where dedupe_key = 'recording.forget:conv_q88_2'), 0, 'and is not deleted anywhere');

-- ------------------------------------------------------------ a partial record
select public.recording_refuse_service('88888888-8888-4888-8888-888888888888', 'conv_q88_3');
select public.recording_refuse_service('88888888-8888-4888-8888-888888888888', 'conv_q88_4');
select public.apply_call_snapshot('88888888-8888-4888-8888-888888888888', '88000000-0000-4000-8000-0000000000a1', 'conv_q88_3',
  '{"started_at":"2020-01-01T10:00:00Z","ended_at":"2020-01-01T10:02:00Z","status":"completed","recording_state":"pending"}',
  '[]', false, '2020-01-01T10:02:01Z');
select public.apply_call_snapshot('88888888-8888-4888-8888-888888888888', '88000000-0000-4000-8000-0000000000a1', 'conv_q88_4',
  '{"started_at":"2020-01-01T10:00:00Z","status":"in_progress"}', '[]', false, '2020-01-01T10:00:01Z');
select is((select count(*)::int from public.webhook_inbox where dedupe_key = 'recording.forget:conv_q88_3'), 1,
  'a refused call that only has a partial record, and has ended, queues one delete');
select is((select count(*)::int from public.webhook_inbox where dedupe_key = 'recording.forget:conv_q88_4'), 0,
  'a call still in progress queues none yet');

-- ------------------------------------------------------------ a refusal after the audio was copied
select public.apply_call_snapshot('88888888-8888-4888-8888-888888888888', '88000000-0000-4000-8000-0000000000a1', 'conv_q88_5',
  '{"status":"completed","recording_state":"pending"}', '[]', true, now());
select public.call_recording_stored_service(c.tenant_id, c.id, c.tenant_id || '/' || c.id || '/audio.wav')
  from public.calls c where c.provider_conversation_id = 'conv_q88_5';
select public.recording_refuse_service('88888888-8888-4888-8888-888888888888', 'conv_q88_5');
select is((select recording_state || '/' || coalesce(audio_object_key, 'no key') from public.calls where provider_conversation_id = 'conv_q88_5'),
  'withheld/no key', 'the stored copy can no longer be played');
select is((select count(*)::int from public.webhook_inbox where dedupe_key = 'recording.forget:conv_q88_5'), 1, 'and one delete is queued');

-- ------------------------------------------------------------ who decided, as a fixed code
select lives_ok($$ select public.recording_refuse_service('88888888-8888-4888-8888-888888888888', 'conv_q88_6', 'words') $$,
  'the word check says it decided');
select is((select string_agg(a.metadata ->> 'source', ',' order by i.provider_conversation_id)
           from public.audit_log a join public.conversation_intents i on i.id::text = a.resource_id
           where a.action = 'call.recording_refused' and i.provider_conversation_id in ('conv_q88_1', 'conv_q88_6')),
  'manual,words', 'the audit row carries the code and nothing else the caller said');
select throws_ok($$ select public.recording_refuse_service('88888888-8888-4888-8888-888888888888', 'conv_q88_7', 'the caller said no') $$,
  '22023', 'invalid_refusal', 'only fixed codes are taken');

-- ------------------------------------------------------------ the pilot count of finished calls with no transcript
insert into public.tenants (id, slug, name, status, timezone) values
  ('88888888-8888-4888-8888-888888888889', 'q88-pilot', 'Q88 Pilot (synthetic)', 'active', 'America/New_York');
insert into auth.users (id, email, aud, role, raw_user_meta_data, email_confirmed_at) values
  ('88000000-0000-4000-8000-0000000000b1', 'q88-admin@synthetic.test', 'authenticated', 'authenticated', '{}', now());
insert into public.platform_admins (user_id) values ('88000000-0000-4000-8000-0000000000b1');
insert into public.calls (tenant_id, provider_conversation_id, status, started_at, ended_at, consent_state) values
  ('88888888-8888-4888-8888-888888888889', 'conv_q88_p1', 'completed', now() - interval '2 hours', now() - interval '2 hours', 'refused'),
  ('88888888-8888-4888-8888-888888888889', 'conv_q88_p2', 'completed', now() - interval '2 hours', now() - interval '2 hours', 'unknown');
select set_config('request.jwt.claims', json_build_object('sub', '88000000-0000-4000-8000-0000000000b1', 'role', 'authenticated',
  'email', 'q88-admin@synthetic.test', 'aal', 'aal2', 'iat', extract(epoch from now())::bigint,
  'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
select is((select (e -> 'value')::text || ' of ' || (e -> 'n')::text
           from jsonb_array_elements(public.platform_pilot_review('88888888-8888-4888-8888-888888888889',
                  date_trunc('week', (now() - interval '2 hours') at time zone 'America/New_York')::date) -> 'metrics') e
           where e ->> 'key' = 'calls_no_transcript'),
  '1 of 1', 'a refused call is not counted as missing its transcript');

-- ------------------------------------------------------------ the tool
select is((select is_new from public.tool_call_begin_service('88888888-8888-4888-8888-888888888888', 'conv_q88_2', 'decline_recording', 'k1', 'en', null)), true,
  'the tool can be recorded');
select throws_ok($$ select public.recording_refuse_service('88888888-8888-4888-8888-888888888888', '') $$, '22023', 'invalid_refusal', 'an empty id is refused');

select * from finish();
rollback;
