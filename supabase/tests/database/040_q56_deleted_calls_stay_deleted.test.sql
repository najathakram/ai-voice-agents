-- Q56 deleted calls stay deleted, Q59 a dead event with no business alerts the platform admin, P58 leftovers
-- (a withheld-number call another customer's job points at is left alone; customers_export_record is closed to anon and staff).
-- Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(48);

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

-- Q56 item 2: a call that exists but is not linked to a customer yet, with Dana's number (and one with another number, and one
-- of another business with her number). Item 3: two visits, one that names a conversation.
insert into public.tenants (id, slug, name, status) values
  ('55555555-5555-4555-8555-555555555555', 'q56-beta', 'Q56 Beta (synthetic)', 'active');
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164, caller_withheld, summary, contact_id) values
  ('ca000000-0000-4000-8000-000000000405', '44444444-4444-4444-8444-444444444444', 'conv_q56_unlinked', 'in_progress', '+15550194001', false, 'Unlinked call', null),
  ('ca000000-0000-4000-8000-000000000406', '44444444-4444-4444-8444-444444444444', 'conv_q56_stranger', 'in_progress', '+15550194077', false, 'Someone else, unlinked', null),
  ('ca000000-0000-4000-8000-000000000407', '55555555-5555-4555-8555-555555555555', 'conv_q56_beta', 'in_progress', '+15550194001', false, 'Beta call, same number', null);
insert into public.staff (id, tenant_id, name) values ('5a000000-0000-4000-8000-000000000401', '44444444-4444-4444-8444-444444444444', 'Q56 Staff (synthetic)');
insert into public.appointment_types (id, tenant_id, name, duration_minutes, min_lead_minutes, horizon_days) values
  ('7e000000-0000-4000-8000-000000000401', '44444444-4444-4444-8444-444444444444', 'Q56 Type', 60, 120, 90);
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, contact_id, source_conversation_id, starts_at, ends_at, block_start, block_end, status, created_by_kind) values
  ('a9000000-0000-4000-8000-000000000401', '44444444-4444-4444-8444-444444444444', '5a000000-0000-4000-8000-000000000401', '7e000000-0000-4000-8000-000000000401',
   'c0000000-0000-4000-8000-000000000402', 'conv_q56_old', now() + interval '3 days', now() + interval '3 days 1 hour', now() + interval '3 days', now() + interval '3 days 1 hour', 'confirmed', 'user'),
  ('a9000000-0000-4000-8000-000000000402', '44444444-4444-4444-8444-444444444444', '5a000000-0000-4000-8000-000000000401', '7e000000-0000-4000-8000-000000000401',
   'c0000000-0000-4000-8000-000000000402', null, now() + interval '4 days', now() + interval '4 days 1 hour', now() + interval '4 days', now() + interval '4 days 1 hour', 'confirmed', 'user');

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
select is((current_setting('q56.res')::jsonb - 'recording_keys') ->> 'calls', '2', 'Dana''s plain call and her not yet linked call are deleted');
select is((current_setting('q56.res')::jsonb - 'recording_keys') ->> 'calls_kept_blank', '1', 'her opt-in call is kept blank');

-- item 2: the unlinked call with her number goes with her, the others stay
select is((select count(*)::int from public.calls where id = 'ca000000-0000-4000-8000-000000000405'), 0, 'a call not yet linked to her, with her number, is deleted too');
select is((select count(*)::int from public.deleted_conversations where tenant_id = '44444444-4444-4444-8444-444444444444' and provider_conversation_id = 'conv_q56_unlinked'), 1, 'and its conversation is marked');
select is((select count(*)::int from public.calls where id in ('ca000000-0000-4000-8000-000000000406', 'ca000000-0000-4000-8000-000000000407')), 2,
  'an unlinked call with another number, and another business''s call with her number, stay');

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
select throws_ok($$insert into public.notification_events (tenant_id, kind, subject_type, subject_id, urgent, dedupe_key, provider_conversation_id) values ('44444444-4444-4444-8444-444444444444', 'customer_replied', 'call', 'ca000000-0000-4000-8000-000000000402', false, 'late-q56', 'conv_q56_blank')$$,
  'P0005', 'conversation_deleted', 'an ordinary alert is refused');
-- A gas smell from a caller whose customer was deleted while they were on the phone is still told to the business: the alert
-- is queued, but without the number or the call link (the reason is a code word).
select lives_ok($$insert into public.notification_events (tenant_id, kind, subject_type, subject_id, urgent, dedupe_key, provider_conversation_id, phone_e164, reason) values ('44444444-4444-4444-8444-444444444444', 'urgent_call', 'call', 'ca000000-0000-4000-8000-000000000402', true, 'urgent-q56', 'conv_q56_blank', '+15550194001', 'gas_smell')$$,
  'an urgent alert is queued');
select ok((select phone_e164 is null and subject_id is null and urgent and reason = 'gas_smell' from public.notification_events where dedupe_key = 'urgent-q56'),
  'with no number and no call link');
select lives_ok($$update public.notification_events set phone_e164 = '+15550194001', subject_id = 'ca000000-0000-4000-8000-000000000402' where dedupe_key = 'urgent-q56'$$,
  'its later fill-in step is not refused');
select ok((select phone_e164 is null and subject_id is null from public.notification_events where dedupe_key = 'urgent-q56'), 'and still carries neither');
select lives_ok($$insert into public.conversation_intents (tenant_id, provider_conversation_id, call_id, kind, reason) values ('44444444-4444-4444-8444-444444444444', 'conv_q56_blank', 'ca000000-0000-4000-8000-000000000402', 'urgent', 'gas_smell')$$,
  'the urgent intent of the tool is recorded');
select is((select call_id from public.conversation_intents where provider_conversation_id = 'conv_q56_blank' and kind = 'urgent'), null, 'with no call link');
select lives_ok($$insert into public.tool_calls (tenant_id, provider_conversation_id, tool, request_key, lang) values ('44444444-4444-4444-8444-444444444444', 'conv_q56_omar', 'callback', 'ok', 'en')$$,
  'another conversation is still written');

-- item 3: a visit is refused when it is given a deleted conversation later (the hold sets it by update), and ordinary updates are not
insert into public.deleted_conversations (tenant_id, provider_conversation_id) values ('44444444-4444-4444-8444-444444444444', 'conv_q56_old');
select throws_ok($$update public.appointments set source_conversation_id = 'conv_q56_blank' where id = 'a9000000-0000-4000-8000-000000000402'$$,
  'P0005', 'conversation_deleted', 'a visit given a deleted conversation by update is refused');
select set_config('app.appointment_write', 'on', true);
select lives_ok($$update public.appointments set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour', block_start = block_start + interval '1 hour', block_end = block_end + interval '1 hour' where id = 'a9000000-0000-4000-8000-000000000401'$$,
  'an ordinary update of an old visit of a deleted conversation is not refused');
select lives_ok($$update public.appointments set source_conversation_id = source_conversation_id where id = 'a9000000-0000-4000-8000-000000000401'$$,
  'and neither is one that names the same conversation again');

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
-- One alert per provider, code and day: the second dead row of the day raises nothing (codes here are unique to this test).
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, state, tenant_id, last_error) values
  ('phonic', 'q59-nobody', 'conversation.ended', '{"scrubbed": true}', 'dead', null, 'q59_unmapped'),
  ('twilio', 'q59-text', 'sms.inbound', '{"scrubbed": true}', 'dead', null, 'Some free text with spaces and a +15550194001'),
  ('stripe', 'q59-stripe', 'invoice.paid', '{"scrubbed": true}', 'dead', null, 'q59_stripe'),
  ('phonic', 'q59-tenant', 'conversation.ended', '{"scrubbed": true}', 'dead', '44444444-4444-4444-8444-444444444444', 'q59_tenant');
select public.ops_status_refresh_service();
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, state, tenant_id, last_error) values
  ('phonic', 'q59-nobody-2', 'conversation.ended', '{"scrubbed": true}', 'dead', null, 'q59_unmapped');
select public.ops_status_refresh_service();
select is((select count(*)::int from public.billing_alerts where dedupe_key like 'inbox_dead:phonic:q59_unmapped:%'), 1,
  'two dead rows with no business, same provider and code, raise one alert, across two refreshes');
select is((select result from public.billing_alerts where dedupe_key like 'inbox_dead:phonic:q59_unmapped:%'), 'q59_unmapped', 'the alert carries the code');
select is((select count(*)::int from public.billing_alerts where kind = 'billing_attention' and (result like '%+1555%' or result like '% %')), 0,
  'free text (a number, words) is never copied into an alert');
select is((select count(*)::int from public.billing_alerts where dedupe_key like 'inbox_dead:%q59_stripe%'), 0, 'a Stripe row (its own alert) raises none here');
select is((select count(*)::int from public.billing_alerts where dedupe_key like 'inbox_dead:phonic:q59_tenant:%' and tenant_id = '44444444-4444-4444-8444-444444444444'), 1,
  'a row that has a business tells staff once, naming it');

select * from finish();
rollback;
