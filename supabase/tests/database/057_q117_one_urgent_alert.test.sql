-- Q117: the check after the call adds nothing to a flagged call; the receptionist's flag takes the check's over (one intent,
-- one alert); two reasons from the receptionist still make two; another business is untouched. The races themselves need two
-- connections: tests/integration/safety-words.test.ts. Synthetic data only.
begin;
select plan(14);

insert into public.tenants (id, slug, name, status, timezone) values
  ('57000000-0000-4000-8000-0000000000a1', 'q117-a', 'Q117 A (synthetic)', 'active', 'UTC'),
  ('57000000-0000-4000-8000-0000000000b2', 'q117-b', 'Q117 B (synthetic)', 'active', 'UTC');

create function pg_temp.a() returns uuid language sql as $f$ select '57000000-0000-4000-8000-0000000000a1'::uuid $f$;
create function pg_temp.b() returns uuid language sql as $f$ select '57000000-0000-4000-8000-0000000000b2'::uuid $f$;
create function pg_temp.reasons(p_tenant uuid, p_conv text) returns text language sql as $f$
  select coalesce(string_agg(reason, ',' order by reason), '') from public.conversation_intents
  where tenant_id = p_tenant and provider_conversation_id = p_conv and kind = 'urgent';
$f$;
create function pg_temp.alerts(p_tenant uuid, p_conv text) returns text language sql as $f$
  select coalesce(string_agg(dedupe_key, ',' order by dedupe_key), '') from public.notification_events
  where tenant_id = p_tenant and provider_conversation_id = p_conv and kind = 'urgent_call';
$f$;

select ok((select p.prosecdef and p.proconfig @> array['search_path=""']
           and not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')
           and has_function_privilege('service_role', p.oid, 'execute')
           from pg_proc p where p.oid = 'public.urgent_intent_check_service(uuid, text, text)'::regprocedure),
  'the check door is SECURITY DEFINER with an empty search_path, for the service role only');
select throws_ok($$select public.urgent_intent_check_service(pg_temp.a(), 'conv-57-x', 'because')$$, '22023', 'invalid_intent',
  'an unknown reason is refused');

-- the receptionist first
select public.urgent_intent_service(pg_temp.a(), 'conv-57-1', 'caller_emergency');
select is(public.urgent_intent_check_service(pg_temp.a(), 'conv-57-1', 'gas_smell'), false, 'a flagged call: the check writes nothing');
select is(pg_temp.reasons(pg_temp.a(), 'conv-57-1'), 'caller_emergency', 'and the receptionist''s reason stays alone');

-- the check first, its alert already raised, then the receptionist
select is(public.urgent_intent_check_service(pg_temp.a(), 'conv-57-2', 'gas_smell'), true, 'an unflagged call: the check writes');
select is(public.urgent_intent_check_service(pg_temp.a(), 'conv-57-2', 'carbon_monoxide'), false, 'a second run with other words writes nothing');
select public.notify_urgent_call_service(pg_temp.a(), 'conv-57-2', null, 'gas_smell', null);
select is(public.urgent_intent_service(pg_temp.a(), 'conv-57-2', 'caller_emergency'), true, 'the receptionist''s flag is recorded');
select public.notify_urgent_call_service(pg_temp.a(), 'conv-57-2', null, 'caller_emergency', null);
select is(pg_temp.reasons(pg_temp.a(), 'conv-57-2'), 'caller_emergency', 'it takes the check''s place: one intent');
select is(pg_temp.alerts(pg_temp.a(), 'conv-57-2'), 'urgent:conv-57-2:caller_emergency', 'one alert, now with the receptionist''s reason');

-- a second reason from the receptionist is still its own flag
select is(public.urgent_intent_service(pg_temp.a(), 'conv-57-2', 'gas_smell'), true, 'another reason from the receptionist is new');
select is(pg_temp.reasons(pg_temp.a(), 'conv-57-2'), 'caller_emergency,gas_smell', 'and both are kept');

-- another business, same conversation id
select public.urgent_intent_check_service(pg_temp.a(), 'conv-57-3', 'gas_smell');
select public.urgent_intent_service(pg_temp.b(), 'conv-57-3', 'carbon_monoxide');
select is(pg_temp.reasons(pg_temp.a(), 'conv-57-3'), 'gas_smell', 'business A keeps its own flag');
select is(pg_temp.reasons(pg_temp.b(), 'conv-57-3'), 'carbon_monoxide', 'business B has its own');
select is(public.urgent_intent_check_service(pg_temp.b(), 'conv-57-4', 'gas_smell'), true, 'and its check is not blocked by A''s calls');

select * from finish();
rollback;
