-- Q54: the text_consent tool can be recorded. Q172: one answer of a call is saved at a time. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(7);

insert into public.tenants (id, slug, name, status) values
  ('54545454-5454-4454-8454-545454545454', 'q54-alpha', 'Q54 Alpha (synthetic)', 'active');

select is((select is_new from public.tool_call_begin_service('54545454-5454-4454-8454-545454545454', 'conv_q54_1', 'text_consent', 'k1', 'en', null)), true,
  'text_consent can be recorded');
select throws_ok($$ select public.tool_call_begin_service('54545454-5454-4454-8454-545454545454', 'conv_q54_1', 'nope', 'k1', 'en', null) $$, '22023', 'invalid_tool_call',
  'an unknown tool is still refused');
select throws_ok($$ insert into public.tool_calls (tenant_id, provider_conversation_id, tool, request_key, lang)
  values ('54545454-5454-4454-8454-545454545454', 'conv_q54_2', 'nope', 'k1', 'en') $$, '23514', null, 'the table refuses it too');
select is(has_function_privilege('anon', 'public.tool_call_begin_service(uuid, text, text, text, text, text)', 'execute')
       or has_function_privilege('authenticated', 'public.tool_call_begin_service(uuid, text, text, text, text, text)', 'execute'), false,
  'no signed-in or anonymous caller can begin a tool call');
select is(has_function_privilege('service_role', 'public.tool_call_begin_service(uuid, text, text, text, text, text)', 'execute'), true, 'the server can');

select is(public.text_consent_record_service('54545454-5454-4454-8454-545454545454', 'conv_q54_1', '+15550154001', false, 'en', 'consent-v1') ->> 'created', 'true',
  'a no is recorded');
select is((select count(*)::int from pg_locks, (select hashtextextended('text_consent:conv_q54_1', 0) as k) x
           where locktype = 'advisory' and pid = pg_backend_pid() and granted
             and ((classid::bigint << 32) | objid::bigint) = x.k), 1,
  'and holds the lock of its call until it is stored');

select * from finish();
rollback;
