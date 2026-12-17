-- Q50, Q53, Q57 (migration 20261215060000): an urgent call is announced once from either door; a tool call
-- whose answer was an error can be tried again and an availability check is never replayed; "A new job" fires once when a
-- job's call is filled in. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(29);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000039a1', 'owner-q50@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status) values
  ('11111111-1111-4111-8111-111111111139', 'q50-alpha', 'Q50 Alpha (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111139', 'a0000000-0000-4000-8000-0000000039a1', 'owner', true);
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name) values
  ('aa000000-0000-4000-8000-000000003901', '11111111-1111-4111-8111-111111111139', 'q50proj', 'q50agent', 'Q50');

create function pg_temp.t() returns uuid language sql as $f$ select '11111111-1111-4111-8111-111111111139'::uuid $f$;
create function pg_temp.mkcall(p_conv text) returns uuid language sql as $f$
  select public.apply_call_snapshot(pg_temp.t(), 'aa000000-0000-4000-8000-000000003901', p_conv,
    jsonb_build_object('caller_e164', '+15550139001', 'status', 'completed', 'started_at', '2026-12-14T10:00:00Z',
                       'ended_at', '2026-12-14T10:01:00Z', 'duration_seconds', 60),
    '[]'::jsonb, true, now());
$f$;
create function pg_temp.nev(p_kind text, p_conv text default null) returns integer language sql as $f$
  select count(*)::int from public.notification_events e
  where e.tenant_id = pg_temp.t() and e.kind = p_kind and (p_conv is null or e.provider_conversation_id = p_conv);
$f$;
create temp table res (k text primary key, j jsonb);
grant all on res to public;

-- ------------------------------------------------------------ the ingest door raises the alert, once
select is(public.urgent_intent_service(pg_temp.t(), 'conv-39-a', 'gas_smell'), true, 'an urgent intent is recorded');
select is(pg_temp.nev('urgent_call', 'conv-39-a'), 0, 'recording the intent alone raises nothing (the tool does that)');
insert into res select 'callA', to_jsonb(pg_temp.mkcall('conv-39-a'));
select is(public.link_conversation_artifacts_service(pg_temp.t(), (select (j #>> '{}')::uuid from res where k = 'callA')), true, 'link runs');
select is(pg_temp.nev('urgent_call', 'conv-39-a'), 1, 'ingest raised the alert the tool never did');
select is((select e.subject_id from public.notification_events e where e.tenant_id = pg_temp.t() and e.dedupe_key = 'urgent:conv-39-a:gas_smell'),
  (select (j #>> '{}')::uuid from res where k = 'callA'), 'it is attached to the call');
select is((select e.phone_e164 from public.notification_events e where e.tenant_id = pg_temp.t() and e.dedupe_key = 'urgent:conv-39-a:gas_smell'),
  '+15550139001', 'and carries the caller number');
select public.link_conversation_artifacts_service(pg_temp.t(), (select (j #>> '{}')::uuid from res where k = 'callA'));
select is(pg_temp.nev('urgent_call', 'conv-39-a'), 1, 'a second link run adds nothing');
select is((select urgency from public.calls where id = (select (j #>> '{}')::uuid from res where k = 'callA')), 'urgent', 'the call is urgent');

-- ------------------------------------------------------------ the tool door first, then ingest
insert into res select 'toolB', public.notify_urgent_call_service(pg_temp.t(), 'conv-39-b', null, 'carbon_monoxide', '+15550139002');
select is((select j ->> 'created' from res where k = 'toolB'), 'true', 'the tool raised it mid-call');
select public.urgent_intent_service(pg_temp.t(), 'conv-39-b', 'carbon_monoxide');
insert into res select 'callB', to_jsonb(pg_temp.mkcall('conv-39-b'));
select public.link_conversation_artifacts_service(pg_temp.t(), (select (j #>> '{}')::uuid from res where k = 'callB'));
select is(pg_temp.nev('urgent_call', 'conv-39-b'), 1, 'tool then ingest: still one alert');
select is((select e.subject_id from public.notification_events e where e.tenant_id = pg_temp.t() and e.dedupe_key = 'urgent:conv-39-b:carbon_monoxide'),
  (select (j #>> '{}')::uuid from res where k = 'callB'), 'ingest attached the call to it');

-- ------------------------------------------------------------ tool calls: reopen an error, never replay availability
select is((select is_new from public.tool_call_begin_service(pg_temp.t(), 'conv-39-c', 'callback', 'k1', 'en', null)), true, 'first begin is new');
insert into res select 'tc1', to_jsonb((select id from public.tool_calls where tenant_id = pg_temp.t() and provider_conversation_id = 'conv-39-c' and tool = 'callback'));
select public.tool_call_finish_service(pg_temp.t(), (select (j #>> '{}')::uuid from res where k = 'tc1'), 'error', null, '{"status":"error","say":"x"}'::jsonb, 5);
select results_eq($$select is_new, existing_result is null from public.tool_call_begin_service(pg_temp.t(), 'conv-39-c', 'callback', 'k1', 'en', null)$$,
  $$values (true, true)$$, 'a stored error is reopened: new, no stored answer');
select results_eq($$select is_new, existing_result is null from public.tool_call_begin_service(pg_temp.t(), 'conv-39-c', 'callback', 'k1', 'en', null)$$,
  $$values (false, true)$$, 'a second begin while it is open is pending, not a second run');
select public.tool_call_finish_service(pg_temp.t(), (select (j #>> '{}')::uuid from res where k = 'tc1'), 'ok', null, '{"status":"ok","say":"y"}'::jsonb, 5);
select results_eq($$select is_new, existing_result ->> 'say' from public.tool_call_begin_service(pg_temp.t(), 'conv-39-c', 'callback', 'k1', 'en', null)$$,
  $$values (false, 'y')$$, 'a success is replayed as before');
select is((select count(*)::int from public.tool_calls where tenant_id = pg_temp.t() and provider_conversation_id = 'conv-39-c'), 1, 'one row throughout');

select is((select is_new from public.tool_call_begin_service(pg_temp.t(), 'conv-39-d', 'check_availability', 'k1', 'en', null)), true, 'availability: first begin is new');
select public.tool_call_finish_service(pg_temp.t(), (select id from public.tool_calls where tenant_id = pg_temp.t() and provider_conversation_id = 'conv-39-d'), 'ok', null, '{"status":"ok","say":"old times"}'::jsonb, 5);
select results_eq($$select is_new, existing_result ->> 'say' from public.tool_call_begin_service(pg_temp.t(), 'conv-39-d', 'check_availability', 'k1', 'en', null)$$,
  $$values (false, 'old times')$$, 'availability asked again within a minute gets the stored answer (a doubled call)');
update public.tool_calls set completed_at = now() - interval '2 minutes' where tenant_id = pg_temp.t() and provider_conversation_id = 'conv-39-d';
select results_eq($$select is_new, existing_result is null from public.tool_call_begin_service(pg_temp.t(), 'conv-39-d', 'check_availability', 'k1', 'en', null)$$,
  $$values (true, true)$$, 'availability asked again after a minute is run again, never replayed');

select is((select is_new from public.tool_call_begin_service(pg_temp.t(), 'conv-39-e', 'book_visit', 'k1', 'en', null)), true, 'book_visit: first begin is new');
select public.tool_call_finish_service(pg_temp.t(), (select id from public.tool_calls where tenant_id = pg_temp.t() and provider_conversation_id = 'conv-39-e'), 'ok', null, '{"status":"ok","say":"x"}'::jsonb, 5);
select results_eq($$select is_new, existing_result ->> 'status' from public.tool_call_begin_service(pg_temp.t(), 'conv-39-e', 'book_visit', 'k1', 'en', null)$$,
  $$values (false, 'ok')$$, 'book_visit keeps its own rule: a confirmed booking is replayed (a refusal or an error runs again: 045)');

-- ------------------------------------------------------------ "A new job" when the call is filled in
insert into public.contacts (id, tenant_id, name, phone_e164) values
  ('c0000000-0000-4000-8000-000000003901', pg_temp.t(), 'Pat Job', '+15550139003');
insert into public.leads (id, tenant_id, contact_id, stage, source_conversation_id) values
  ('e0000000-0000-4000-8000-000000003901', pg_temp.t(), 'c0000000-0000-4000-8000-000000003901', 'new', 'conv-39-f');
select is(pg_temp.nev('new_job'), 0, 'a job made before its call exists raises nothing yet');
update public.leads set source_call_id = (select (j #>> '{}')::uuid from res where k = 'callA') where id = 'e0000000-0000-4000-8000-000000003901';
select is(pg_temp.nev('new_job'), 1, 'the call filled in: one alert');
update public.leads set source_call_id = (select (j #>> '{}')::uuid from res where k = 'callB') where id = 'e0000000-0000-4000-8000-000000003901';
select is(pg_temp.nev('new_job'), 1, 'a relink to another call raises nothing');
update public.leads set scope = 'Gutters' where id = 'e0000000-0000-4000-8000-000000003901';
select is(pg_temp.nev('new_job'), 1, 'an ordinary edit raises nothing');

-- ------------------------------------------------------------ an alert that fails is not swallowed
select public.urgent_intent_service(pg_temp.t(), 'conv-39-g', 'gas_smell');
insert into res select 'callG', to_jsonb(pg_temp.mkcall('conv-39-g'));
savepoint before_failure;
create or replace function private.notify_urgent_call(p_tenant_id uuid, p_provider_conversation_id text, p_call_id uuid, p_reason text, p_callback_e164 text)
returns jsonb language plpgsql set search_path = '' as $f$ begin raise exception 'alert failed' using errcode = 'XX000'; end $f$;
select throws_ok($$select public.link_conversation_artifacts_service(pg_temp.t(), (select (j #>> '{}')::uuid from res where k = 'callG'))$$,
  'XX000', 'alert failed', 'a failing alert makes the link fail, so the inbox row is retried');
rollback to savepoint before_failure;
select is(pg_temp.nev('urgent_call', 'conv-39-g'), 0, 'the failed run raised nothing');
select public.link_conversation_artifacts_service(pg_temp.t(), (select (j #>> '{}')::uuid from res where k = 'callG'));
select is(pg_temp.nev('urgent_call', 'conv-39-g'), 1, 'the retry raises it once');
select public.link_conversation_artifacts_service(pg_temp.t(), (select (j #>> '{}')::uuid from res where k = 'callG'));
select is(pg_temp.nev('urgent_call', 'conv-39-g'), 1, 'and a third run adds nothing');

select * from finish();
rollback;
