-- P55 delete on request: contact_delete_records. Owner only, one business only, one customer (and those merged
-- into them) only, counts only in the audit row, billing/consent-linked calls kept blank. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(30);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000000a1', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a2', 'manager-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a3', 'staff-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000000b1', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status) values
  ('11111111-1111-4111-8111-111111111111', 'del-alpha', 'Del Alpha (synthetic)', 'active'),
  ('22222222-2222-4222-8222-222222222222', 'del-bravo', 'Del Bravo (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-0000000000a2', 'manager', true),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-0000000000a3', 'staff', true),
  ('22222222-2222-4222-8222-222222222222', 'b0000000-0000-4000-8000-0000000000b1', 'owner', true);

-- Alpha: customer T (the one asked about), D (merged into T), O (another customer). Bravo: X (its own customer).
insert into public.contacts (id, tenant_id, name, phone_e164, merged_into_id, merged_at) values
  ('c0000000-0000-4000-8000-0000000000d1', '11111111-1111-4111-8111-111111111111', 'Target Tess', '+15550190001', null, null),
  ('c0000000-0000-4000-8000-0000000000d2', '11111111-1111-4111-8111-111111111111', 'Dupe Tess', '+15550190002', 'c0000000-0000-4000-8000-0000000000d1', now()),
  ('c0000000-0000-4000-8000-0000000000d3', '11111111-1111-4111-8111-111111111111', 'Other Olu', '+15550190003', null, null),
  ('c0000000-0000-4000-8000-0000000000d4', '22222222-2222-4222-8222-222222222222', 'Bravo Bo', '+15550190004', null, null);
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164, summary, audio_object_key, recording_state, contact_id) values
  ('ca000000-0000-4000-8000-0000000000e1', '11111111-1111-4111-8111-111111111111', 'conv_del_1', 'completed', '+15550190001', 'Tess wants a quote',
   '11111111-1111-4111-8111-111111111111/ca000000-0000-4000-8000-0000000000e1/audio.wav', 'available', 'c0000000-0000-4000-8000-0000000000d1'),
  ('ca000000-0000-4000-8000-0000000000e2', '11111111-1111-4111-8111-111111111111', 'conv_del_2', 'completed', '+15550190002', 'Dupe call', null, 'none', 'c0000000-0000-4000-8000-0000000000d2'),
  ('ca000000-0000-4000-8000-0000000000e3', '11111111-1111-4111-8111-111111111111', 'conv_del_3', 'completed', '+15550190003', 'Olu call', null, 'none', 'c0000000-0000-4000-8000-0000000000d3'),
  ('ca000000-0000-4000-8000-0000000000e4', '22222222-2222-4222-8222-222222222222', 'conv_del_4', 'completed', '+15550190004', 'Bo call', null, 'none', 'c0000000-0000-4000-8000-0000000000d4');
insert into public.transcript_turns (tenant_id, call_id, seq, speaker, text) values
  ('11111111-1111-4111-8111-111111111111', 'ca000000-0000-4000-8000-0000000000e1', 1, 'caller', 'hello'),
  ('11111111-1111-4111-8111-111111111111', 'ca000000-0000-4000-8000-0000000000e1', 2, 'assistant', 'hi'),
  ('11111111-1111-4111-8111-111111111111', 'ca000000-0000-4000-8000-0000000000e3', 1, 'caller', 'olu here'),
  ('22222222-2222-4222-8222-222222222222', 'ca000000-0000-4000-8000-0000000000e4', 1, 'caller', 'bo here');
insert into public.call_feedback (tenant_id, call_id, reason) values
  ('11111111-1111-4111-8111-111111111111', 'ca000000-0000-4000-8000-0000000000e1', 'other');
insert into public.leads (id, tenant_id, contact_id, source_call_id) values
  ('1e000000-0000-4000-8000-0000000000f1', '11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d1', 'ca000000-0000-4000-8000-0000000000e1'),
  ('1e000000-0000-4000-8000-0000000000f3', '11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d3', 'ca000000-0000-4000-8000-0000000000e3'),
  ('1e000000-0000-4000-8000-0000000000f4', '22222222-2222-4222-8222-222222222222', 'c0000000-0000-4000-8000-0000000000d4', 'ca000000-0000-4000-8000-0000000000e4');
insert into public.contact_events (tenant_id, contact_id, lead_id, kind, body) values
  ('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d1', null, 'note', 'Tess note'),
  ('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d3', null, 'note', 'Olu note'),
  ('22222222-2222-4222-8222-222222222222', 'c0000000-0000-4000-8000-0000000000d4', null, 'note', 'Bo note');
insert into public.staff (id, tenant_id, name) values
  ('5a000000-0000-4000-8000-0000000000a1', '11111111-1111-4111-8111-111111111111', 'Del Staff (synthetic)');
insert into public.appointment_types (id, tenant_id, name, duration_minutes, min_lead_minutes, horizon_days) values
  ('7e000000-0000-4000-8000-0000000000a1', '11111111-1111-4111-8111-111111111111', 'Del Type', 60, 120, 90);
-- Two visits: Tess's (written to the calendar once) and Olu's.
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, contact_id, lead_id, starts_at, ends_at, block_start, block_end,
                                 status, created_by_kind, sync_version, synced_version) values
  ('a9000000-0000-4000-8000-0000000000b1', '11111111-1111-4111-8111-111111111111', '5a000000-0000-4000-8000-0000000000a1', '7e000000-0000-4000-8000-0000000000a1',
   'c0000000-0000-4000-8000-0000000000d1', '1e000000-0000-4000-8000-0000000000f1', now() + interval '3 days', now() + interval '3 days 1 hour',
   now() + interval '3 days', now() + interval '3 days 1 hour', 'confirmed', 'user', 1, 1),
  ('a9000000-0000-4000-8000-0000000000b3', '11111111-1111-4111-8111-111111111111', '5a000000-0000-4000-8000-0000000000a1', '7e000000-0000-4000-8000-0000000000a1',
   'c0000000-0000-4000-8000-0000000000d3', '1e000000-0000-4000-8000-0000000000f3', now() + interval '4 days', now() + interval '4 days 1 hour',
   now() + interval '4 days', now() + interval '4 days 1 hour', 'confirmed', 'user', 1, null);
insert into public.caller_texts (id, tenant_id, kind, call_id, appointment_id, to_e164, status, template_version, dedupe_key, visit_starts_at, appointment_version) values
  ('7e000000-0000-4000-8000-0000000000c1', '11111111-1111-4111-8111-111111111111', 'caller_confirmation', 'ca000000-0000-4000-8000-0000000000e1',
   'a9000000-0000-4000-8000-0000000000b1', '+15550190001', 'sent', 'caller-v1', 'del-t1', now() + interval '3 days', 1),
  ('7e000000-0000-4000-8000-0000000000c3', '11111111-1111-4111-8111-111111111111', 'caller_confirmation', 'ca000000-0000-4000-8000-0000000000e3',
   'a9000000-0000-4000-8000-0000000000b3', '+15550190003', 'sent', 'caller-v1', 'del-t3', now() + interval '4 days', 1);
-- Tess's second call is also on a text opt-in record, which must stay whole: that call is kept blank.
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164, summary, contact_id) values
  ('ca000000-0000-4000-8000-0000000000e5', '11111111-1111-4111-8111-111111111111', 'conv_del_5', 'completed', '+15550190001', 'Tess again', 'c0000000-0000-4000-8000-0000000000d1');
insert into public.text_consents (tenant_id, phone_e164, scope, granted, source, call_id, language, script_version) values
  ('11111111-1111-4111-8111-111111111111', '+15550190001', 'tenant', true, 'call_verbal', 'ca000000-0000-4000-8000-0000000000e5', 'en', 'v1');
insert into public.conversation_intents (tenant_id, provider_conversation_id, kind, phone_e164, granted) values
  ('11111111-1111-4111-8111-111111111111', 'conv_del_1', 'text_consent', '+15550190001', true),
  ('11111111-1111-4111-8111-111111111111', 'conv_del_3', 'text_consent', '+15550190003', true);

create function pg_temp.as_user(p text) returns void language plpgsql as $f$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
end $f$;
grant execute on function pg_temp.as_user(text) to public;
create function pg_temp.tcount(p_sql text) returns int language plpgsql security definer as $f$
declare n int; begin execute 'select count(*)::int from (' || p_sql || ') q' into n; return n; end $f$;
grant execute on function pg_temp.tcount(text) to public;

-- ------------------------------------------------------------ grants
select is((select count(*)::int from information_schema.routine_privileges
           where routine_schema = 'public' and routine_name = 'contact_delete_records' and grantee in ('anon', 'PUBLIC')), 0,
  'anon and public cannot run contact_delete_records');

-- ------------------------------------------------------------ refused: staff, manager, another business, nobody
select pg_temp.as_user('a0000000-0000-4000-8000-0000000000a3');
select is(public.contact_delete_records('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d1'), null, 'staff is refused');
select pg_temp.as_user('a0000000-0000-4000-8000-0000000000a2');
select is(public.contact_delete_records('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d1'), null, 'a manager is refused');
select pg_temp.as_user('b0000000-0000-4000-8000-0000000000b1');
select is(public.contact_delete_records('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d1'), null,
  'the owner of another business is refused (own tenant id)');
select is(public.contact_delete_records('22222222-2222-4222-8222-222222222222', 'c0000000-0000-4000-8000-0000000000d1'), null,
  'an owner naming another business''s customer under their own business finds nothing');
reset role;
select is((select count(*)::int from public.contacts where tenant_id = '11111111-1111-4111-8111-111111111111'), 3, 'after the refusals every Alpha customer is still there');
select is((select count(*)::int from public.audit_log where action = 'contact.records_deleted' and tenant_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')), 0, 'a refusal writes no audit row');
set local role anon;
select throws_ok($$select public.contact_delete_records('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d1')$$,
  '42501', null, 'anon cannot call it');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{}', true);
select throws_ok($$select public.contact_delete_records('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d1')$$,
  '42501', 'not authenticated', 'no signed-in person is refused');
reset role;

-- ------------------------------------------------------------ the owner of Alpha
select pg_temp.as_user('a0000000-0000-4000-8000-0000000000a1');
select is(public.contact_delete_records('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d4'), null,
  'the owner cannot delete another business''s customer');
select is(public.contact_delete_records('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d2'), null,
  'a customer merged into another is not deleted on its own (open the live one)');
select set_config('p55.res',
  public.contact_delete_records('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d1')::text, false);
reset role;
select is(current_setting('p55.res')::jsonb - 'recording_keys',
  jsonb_build_object('customers', 2, 'calls', 2, 'calls_kept_blank', 1, 'transcript_turns', 2, 'texts', 1, 'jobs', 1, 'visits', 1, 'notes', 1, 'calendar_events_left', 1),
  'the owner gets the counts (Tess and the customer merged into her, one call kept blank, one calendar event left)');
select is(current_setting('p55.res')::jsonb -> 'recording_keys',
  '["11111111-1111-4111-8111-111111111111/ca000000-0000-4000-8000-0000000000e1/audio.wav"]'::jsonb,
  'the recording keys of the deleted calls come back for the file removal');

select is((select count(*)::int from public.contacts where tenant_id = '11111111-1111-4111-8111-111111111111'), 1, 'Alpha keeps only the other customer');
select is((select count(*)::int from public.contacts where id = 'c0000000-0000-4000-8000-0000000000d4'), 1, 'the other business''s customer survives');
select is((select count(*)::int from public.calls where id in ('ca000000-0000-4000-8000-0000000000e1', 'ca000000-0000-4000-8000-0000000000e2')), 0, 'the plain calls are gone');
select is((select count(*)::int from public.calls where id in ('ca000000-0000-4000-8000-0000000000e3', 'ca000000-0000-4000-8000-0000000000e4') and summary is not null), 2,
  'the other customers'' calls survive untouched');
select ok((select caller_e164 is null and summary is null and contact_id is null and audio_object_key is null and recording_state = 'deleted'
           from public.calls where id = 'ca000000-0000-4000-8000-0000000000e5'),
  'the call a text opt-in record points at is kept as an empty entry');
select is((select count(*)::int from public.transcript_turns where tenant_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')), 2, 'only the other customers'' transcripts survive');
select is((select count(*)::int from public.leads where id in ('1e000000-0000-4000-8000-0000000000f3', '1e000000-0000-4000-8000-0000000000f4')), 2, 'the other customers'' jobs survive');
select is((select count(*)::int from public.appointments where id in ('a9000000-0000-4000-8000-0000000000b1', 'a9000000-0000-4000-8000-0000000000b3')), 1, 'her visit is gone, the other customer''s visit stays');
select is((select array_agg(id)::text[] from public.caller_texts where tenant_id = '11111111-1111-4111-8111-111111111111'), array['7e000000-0000-4000-8000-0000000000c3'],
  'her texts are gone, the other customer''s text stays');
select is((select count(*)::int from public.contact_events where tenant_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')), 2, 'only the other customers'' notes survive');
select is((select array_agg(provider_conversation_id) from public.conversation_intents where tenant_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')), array['conv_del_3'], 'her call-time records are gone, the other customer''s stay');
select is((select count(*)::int from public.call_feedback where call_id = 'ca000000-0000-4000-8000-0000000000e1'), 0, 'her call feedback is gone');
select is((select count(*)::int from public.text_consents where phone_e164 = '+15550190001'), 1, 'the text opt-in record is kept (consent evidence)');

select is((select count(*)::int from public.audit_log where action = 'contact.records_deleted' and resource_id = 'c0000000-0000-4000-8000-0000000000d1'
           and tenant_id = '11111111-1111-4111-8111-111111111111' and actor_user_id = 'a0000000-0000-4000-8000-0000000000a1'
           and metadata = current_setting('p55.res')::jsonb - 'recording_keys'), 1, 'one audit row with the counts');
select is((select count(*)::int from public.audit_log where action = 'contact.records_deleted' and tenant_id = '11111111-1111-4111-8111-111111111111' and (metadata::text ~ 'Tess|\+1555|conv_del|audio')), 0,
  'the audit row holds counts only, no name, number or key');

select pg_temp.as_user('a0000000-0000-4000-8000-0000000000a1');
select is(public.contact_delete_records('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d1'), null, 'asking again finds nothing');
reset role;
select is((select count(*)::int from public.audit_log where action = 'contact.records_deleted' and tenant_id = '11111111-1111-4111-8111-111111111111'), 1, '''and writes no second audit row');

select * from finish();
rollback;
