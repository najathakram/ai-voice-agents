-- Q56 deleted calls stay deleted, Q59 a dead event with no business alerts the platform admin, P58 leftovers
-- (a withheld-number call another customer's job points at is left alone; customers_export_record is closed to anon and staff).
-- Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(35);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-000000000401', 'owner-q56@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-000000000402', 'manager-q56@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-000000000403', 'staff-q56@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status) values
  ('44444444-4444-4444-8444-444444444444', 'q56-alpha', 'Q56 Alpha (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('44444444-4444-4444-8444-444444444444', 'a0000000-0000-4000-8000-000000000401', 'owner', true),
  ('44444444-4444-4444-8444-444444444444', 'a0000000-0000-4000-8000-000000000402', 'manager', true),
  ('44444444-4444-4444-8444-444444444444', 'a0000000-0000-4000-8000-000000000403', 'staff', true);

insert into public.contacts (id, tenant_id, name, phone_e164) values
  ('c0000000-0000-4000-8000-000000000401', '44444444-4444-4444-8444-444444444444', 'Del Dana', '+15550194001'),
  ('c0000000-0000-4000-8000-000000000402', '44444444-4444-4444-8444-444444444444', 'Other Omar', '+15550194002');
-- Dana's plain call, and her call that a text opt-in record points at (kept blank).
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164, summary, contact_id) values
  ('ca000000-0000-4000-8000-000000000401', '44444444-4444-4444-8444-444444444444', 'conv_q56_plain', 'completed', '+15550194001', 'Dana call', 'c0000000-0000-4000-8000-000000000401'),
  ('ca000000-0000-4000-8000-000000000402', '44444444-4444-4444-8444-444444444444', 'conv_q56_blank', 'completed', '+15550194001', 'Dana again', 'c0000000-0000-4000-8000-000000000401'),
  ('ca000000-0000-4000-8000-000000000403', '44444444-4444-4444-8444-444444444444', 'conv_q56_omar', 'completed', '+15550194002', 'Omar call', 'c0000000-0000-4000-8000-000000000402');
insert into public.text_consents (tenant_id, phone_e164, scope, granted, source, call_id, language, script_version) values
  ('44444444-4444-4444-8444-444444444444', '+15550194001', 'tenant', true, 'call_verbal', 'ca000000-0000-4000-8000-000000000402', 'en', 'v1');
-- P58 (a): one withheld-number call, a job of Dana's and a job of Omar's both point at it.
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_withheld, summary, contact_id) values
  ('ca000000-0000-4000-8000-000000000404', '44444444-4444-4444-8444-444444444444', 'conv_q56_shared', 'completed', true, 'Shared withheld call', null);
insert into public.leads (id, tenant_id, contact_id, source_call_id, source_conversation_id) values
  ('1e000000-0000-4000-8000-000000000401', '44444444-4444-4444-8444-444444444444', 'c0000000-0000-4000-8000-000000000401', 'ca000000-0000-4000-8000-000000000404', 'conv_q56_shared'),
  ('1e000000-0000-4000-8000-000000000402', '44444444-4444-4444-8444-444444444444', 'c0000000-0000-4000-8000-000000000402', 'ca000000-0000-4000-8000-000000000404', null);

create function pg_temp.as_user(p text) returns void language plpgsql as $f$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
end $f$;
grant execute on function pg_temp.as_user(text) to public;

-- ------------------------------------------------------------ P58 (b): customers_export_record
select is((select count(*)::int from information_schema.routine_privileges
           where routine_schema = 'public' and routine_name = 'customers_export_record' and grantee in ('anon', 'PUBLIC')), 0,
  'anon and public cannot run customers_export_record');
set local role anon;
select throws_ok($$select public.customers_export_record('44444444-4444-4444-8444-444444444444', 'all', 1)$$, '42501', null, 'anon is refused');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000403');
select is(public.customers_export_record('44444444-4444-4444-8444-444444444444', 'all', 1), '{"error": "not_found"}'::jsonb, 'staff gets not_found');
reset role;
select is((select count(*)::int from public.audit_log where action = 'customers.exported' and tenant_id = '44444444-4444-4444-8444-444444444444'), 0, 'staff left no audit row');
set local role authenticated;
select set_config('request.jwt.claims', '{}', true);
select throws_ok($$select public.customers_export_record('44444444-4444-4444-8444-444444444444', 'all', 1)$$, '42501', 'not authenticated', 'nobody signed in is refused');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000000402');
select is(public.customers_export_record('44444444-4444-4444-8444-444444444444', 'all', 1001), '{"ok": true}'::jsonb, 'a manager records the export (control)');
reset role;
select is((select metadata from public.audit_log where action = 'customers.exported' and tenant_id = '44444444-4444-4444-8444-444444444444'), '{"view": "all", "count": 1001}'::jsonb, 'with the true count');

-- ------------------------------------------------------------ the delete
select pg_temp.as_user('a0000000-0000-4000-8000-000000000401');
select set_config('q56.res', public.contact_delete_records('44444444-4444-4444-8444-444444444444', 'c0000000-0000-4000-8000-000000000401')::text, false);
reset role;
select is((current_setting('q56.res')::jsonb - 'recording_keys') ->> 'calls', '1', 'Dana''s plain call is deleted');
select is((current_setting('q56.res')::jsonb - 'recording_keys') ->> 'calls_kept_blank', '1', 'her opt-in call is kept blank');

-- P58 (a)
select is((select summary from public.calls where id = 'ca000000-0000-4000-8000-000000000404'), 'Shared withheld call', 'the withheld call Omar''s job also points at is untouched');
select is((select count(*)::int from public.leads where id = '1e000000-0000-4000-8000-000000000402' and source_call_id = 'ca000000-0000-4000-8000-000000000404'), 1, 'Omar''s job still points at it');
select is((select count(*)::int from public.deleted_conversations where provider_conversation_id = 'conv_q56_shared'), 0, 'its conversation is not marked deleted');
select is((select summary from public.calls where id = 'ca000000-0000-4000-8000-000000000403'), 'Omar call', 'Omar''s own call is untouched');
select is((select count(*)::int from public.deleted_conversations where provider_conversation_id = 'conv_q56_omar'), 0, 'and not marked deleted');

-- the marker
select is((select count(*)::int from public.deleted_conversations where tenant_id = '44444444-4444-4444-8444-444444444444'
           and provider_conversation_id in ('conv_q56_plain', 'conv_q56_blank')), 2, 'both of Dana''s conversations are marked deleted');
select is(public.apply_call_snapshot('44444444-4444-4444-8444-444444444444', null, 'conv_q56_plain',
  '{"caller_e164":"+15550194001","status":"completed","summary":"late"}'::jsonb, '[{"seq":1,"speaker":"caller","text":"late words"}]'::jsonb, true, now()), null,
  'a late snapshot of the plain call answers null');
select is((select count(*)::int from public.calls where provider_conversation_id = 'conv_q56_plain'), 0, 'and makes no call');
select is(public.apply_call_snapshot('44444444-4444-4444-8444-444444444444', null, 'conv_q56_blank',
  '{"caller_e164":"+15550194001","status":"completed","summary":"late"}'::jsonb, '[{"seq":1,"speaker":"caller","text":"late words"}]'::jsonb, true, now()), null,
  'a late snapshot of the blank call answers null');
select ok((select caller_e164 is null and summary is null and contact_id is null and recording_state = 'deleted' from public.calls where id = 'ca000000-0000-4000-8000-000000000402'),
  'the blank call stays blank');
select is((select count(*)::int from public.transcript_turns where call_id = 'ca000000-0000-4000-8000-000000000402'), 0, 'with no transcript');
select is((select count(*)::int from public.contacts where tenant_id = '44444444-4444-4444-8444-444444444444' and phone_e164 = '+15550194001'), 0, 'and no customer with her number');

-- the backstop
select throws_ok($$insert into public.calls (tenant_id, provider_conversation_id, status) values ('44444444-4444-4444-8444-444444444444', 'conv_q56_plain', 'completed')$$,
  'P0005', 'conversation_deleted', 'a call row for a deleted conversation is refused');
select throws_ok($$insert into public.tool_calls (tenant_id, provider_conversation_id, tool, request_key, lang) values ('44444444-4444-4444-8444-444444444444', 'conv_q56_plain', 'callback', 'late', 'en')$$,
  'P0005', 'conversation_deleted', 'a tool record is refused');
select throws_ok($$insert into public.conversation_intents (tenant_id, provider_conversation_id, kind, phone_e164, granted) values ('44444444-4444-4444-8444-444444444444', 'conv_q56_plain', 'text_consent', '+15550194001', true)$$,
  'P0005', 'conversation_deleted', 'an intent is refused');
select throws_ok($$insert into public.leads (tenant_id, contact_id, source_conversation_id) values ('44444444-4444-4444-8444-444444444444', 'c0000000-0000-4000-8000-000000000402', 'conv_q56_blank')$$,
  'P0005', 'conversation_deleted', 'a job is refused');
select throws_ok($$insert into public.notification_events (tenant_id, kind, subject_type, subject_id, urgent, dedupe_key, provider_conversation_id) values ('44444444-4444-4444-8444-444444444444', 'urgent_call', 'call', 'ca000000-0000-4000-8000-000000000402', true, 'late-q56', 'conv_q56_blank')$$,
  'P0005', 'conversation_deleted', 'an alert is refused');
select lives_ok($$insert into public.tool_calls (tenant_id, provider_conversation_id, tool, request_key, lang) values ('44444444-4444-4444-8444-444444444444', 'conv_q56_omar', 'callback', 'ok', 'en')$$,
  'another conversation is still written');

-- a blank call is not a call the business can see
select pg_temp.as_user('a0000000-0000-4000-8000-000000000401');
select is((select count(*)::int from public.calls where id = 'ca000000-0000-4000-8000-000000000402'), 0, 'the owner does not see the blank call');
select is((select count(*)::int from public.calls where id = 'ca000000-0000-4000-8000-000000000403'), 1, 'but sees Omar''s call');
reset role;
select is((select count(*)::int from public.calls where id = 'ca000000-0000-4000-8000-000000000402'), 1, 'the row is still there for billing');
-- the marker is not readable by members or anon
select pg_temp.as_user('a0000000-0000-4000-8000-000000000401');
select throws_ok($$select count(*) from public.deleted_conversations$$, '42501', null, 'members cannot read the marker');
reset role;

-- ------------------------------------------------------------ Q59: a dead row with no business
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, state, tenant_id, last_error) values
  ('phonic', 'q59-nobody', 'conversation.ended', '{"scrubbed": true}', 'dead', null, 'unmapped_agent'),
  ('twilio', 'q59-text', 'sms.inbound', '{"scrubbed": true}', 'dead', null, 'Some free text with spaces and a +15550194001'),
  ('stripe', 'q59-stripe', 'invoice.paid', '{"scrubbed": true}', 'dead', null, 'x'),
  ('phonic', 'q59-tenant', 'conversation.ended', '{"scrubbed": true}', 'dead', '44444444-4444-4444-8444-444444444444', 'snapshot_rejected_23514');
select public.ops_status_refresh_service();
select public.ops_status_refresh_service();
select is((select count(*)::int from public.billing_alerts where dedupe_key in (
  (select 'inbox_dead:phonic:' || id from public.webhook_inbox where dedupe_key = 'q59-nobody'),
  (select 'inbox_dead:twilio:' || id from public.webhook_inbox where dedupe_key = 'q59-text'))), 2, 'two dead rows with no business raise one alert each, in two refreshes');
select is((select result from public.billing_alerts where dedupe_key = (select 'inbox_dead:phonic:' || id from public.webhook_inbox where dedupe_key = 'q59-nobody')),
  'unmapped_agent', 'the alert carries the code');
select is((select result from public.billing_alerts where dedupe_key = (select 'inbox_dead:twilio:' || id from public.webhook_inbox where dedupe_key = 'q59-text')),
  'dead', 'free text (a number, words) is never copied: a plain "dead"');
select is((select count(*)::int from public.billing_alerts where dedupe_key in (
  (select 'inbox_dead:stripe:' || id from public.webhook_inbox where dedupe_key = 'q59-stripe'),
  (select 'inbox_dead:phonic:' || id from public.webhook_inbox where dedupe_key = 'q59-tenant'))), 0,
  'a Stripe row (its own alert) and a row that has a business (it delays that business) raise none here');

select * from finish();
rollback;
