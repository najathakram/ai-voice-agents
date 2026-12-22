-- Q88: the refusal function and its triggers. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(17);

insert into public.tenants (id, slug, name, status) values
  ('88888888-8888-4888-8888-888888888888', 'q88-alpha', 'Q88 Alpha (synthetic)', 'active');
insert into public.agents (id, tenant_id, provider_agent_id, provider_project_id, name) values
  ('88000000-0000-4000-8000-0000000000a1', '88888888-8888-4888-8888-888888888888', 'agent_q88_synthetic', 'proj_q88_synthetic', 'q88-receptionist');

-- ------------------------------------------------------------ grants and hardening
select is(has_function_privilege('anon', 'public.recording_refuse_service(uuid, text)', 'execute')
       or has_function_privilege('authenticated', 'public.recording_refuse_service(uuid, text)', 'execute'), false,
  'no signed-in or anonymous caller can set a refusal');
select is(has_function_privilege('service_role', 'public.recording_refuse_service(uuid, text)', 'execute'), true, 'the server can');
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

-- ------------------------------------------------------------ the tool
select is((select is_new from public.tool_call_begin_service('88888888-8888-4888-8888-888888888888', 'conv_q88_2', 'decline_recording', 'k1', 'en', null)), true,
  'the tool can be recorded');
select throws_ok($$ select public.recording_refuse_service('88888888-8888-4888-8888-888888888888', '') $$, '22023', 'invalid_refusal', 'an empty id is refused');

select * from finish();
rollback;
