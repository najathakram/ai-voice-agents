-- Q104 (migration 20261221110000): held calls are counted once and keep nothing else; the hold mark keeps its first date.
-- Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(15);

insert into public.tenants (id, slug, name, status, timezone) values
  ('a6550000-0000-4000-8000-0000000000a1', 'q104-a', 'Q104 Alpha (synthetic)', 'suspended', 'America/New_York'),
  ('a6550000-0000-4000-8000-0000000000a2', 'q104-b', 'Q104 Bravo (synthetic)', 'active', 'America/New_York');
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name, status) values
  ('a6550000-0000-4000-8000-0000000000b1', 'a6550000-0000-4000-8000-0000000000a1', 'proj_q104', 'agent_q104', 'q104-receptionist', 'active');
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload) values
  ('phonic', 'conversation.analysis:conv-q104-new', 'conversation.analysis', '{"data":{"call_info":{"from_phone_number":"+15550100001"}}}'),
  ('phonic', 'conversation.ended:conv-q104-taken', 'conversation.ended', '{}');
insert into public.tool_calls (tenant_id, provider_conversation_id, tool, request_key, lang) values
  ('a6550000-0000-4000-8000-0000000000a1', 'conv-q104-tool', 'lead', 'q104-1', 'en'),
  ('a6550000-0000-4000-8000-0000000000a2', 'conv-q104-other', 'lead', 'q104-2', 'en');

select ok(not has_table_privilege('authenticated', 'public.service_held_calls', 'select'), 'members cannot read held calls');
select ok(not has_table_privilege('anon', 'public.service_held_calls', 'insert'), 'anonymous cannot write held calls');
select ok(not has_function_privilege('authenticated', 'public.service_held_call_record_service(uuid, text)', 'execute'), 'members cannot record');
select ok(not has_function_privilege('anon', 'public.agent_service_hold_service(uuid, uuid, boolean)', 'execute'), 'anonymous cannot mark');
select ok(has_function_privilege('service_role', 'public.service_held_call_record_service(uuid, text)', 'execute')
  and has_function_privilege('service_role', 'public.agent_service_hold_service(uuid, uuid, boolean)', 'execute'), 'the server can');

select ok(public.service_held_call_record_service('a6550000-0000-4000-8000-0000000000a1', 'conv-q104-new'), 'a new call is counted');
select ok(public.service_held_call_record_service('a6550000-0000-4000-8000-0000000000a1', 'conv-q104-new'), 'a replay is still held');
select is((select count(*)::int from public.service_held_calls where tenant_id = 'a6550000-0000-4000-8000-0000000000a1'), 1, 'and counted once');
select results_eq(
  $$select payload::text, state::text from public.webhook_inbox where dedupe_key = 'conversation.analysis:conv-q104-new'$$,
  $$values ('{}'::text, 'processed'::text)$$,
  'an earlier event of the call is emptied');
select ok(not public.service_held_call_record_service('a6550000-0000-4000-8000-0000000000a1', 'conv-q104-taken'), 'a call taken while in service is not held');
select ok(not public.service_held_call_record_service('a6550000-0000-4000-8000-0000000000a1', 'conv-q104-tool'), 'a call whose tools already ran is not held');
select ok(public.service_held_call_record_service('a6550000-0000-4000-8000-0000000000a1', 'conv-q104-other'), 'another business''s tool call does not make the call an ordinary one');

select is(
  public.agent_service_hold_service('a6550000-0000-4000-8000-0000000000a1', 'a6550000-0000-4000-8000-0000000000b1', true),
  public.agent_service_hold_service('a6550000-0000-4000-8000-0000000000a1', 'a6550000-0000-4000-8000-0000000000b1', true),
  'the hold keeps its first date');
select is(public.agent_service_hold_service('a6550000-0000-4000-8000-0000000000a1', 'a6550000-0000-4000-8000-0000000000b1', false), null, 'and is cleared');
select is((select count(*)::int from public.audit_log where tenant_id = 'a6550000-0000-4000-8000-0000000000a1' and action like 'agent.service_hold%'), 2, 'one audit row per change');

select * from finish();
rollback;
