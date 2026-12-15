-- P55 delete on request: contact_delete_records. Owner only, one business only, one customer (and those merged
-- into them) only, counts only in the audit row, billing/consent-linked calls kept blank. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(60);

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

-- M1: Wes gave a callback number from a withheld caller id, so his call has no customer; his job and visit reach it.
insert into public.contacts (id, tenant_id, name, phone_e164) values
  ('c0000000-0000-4000-8000-0000000000d5', '11111111-1111-4111-8111-111111111111', 'Withheld Wes', '+15550190005'),
  ('c0000000-0000-4000-8000-0000000000d6', '11111111-1111-4111-8111-111111111111', 'Pat Parted', '+15550190006'),
  ('c0000000-0000-4000-8000-0000000000d7', '11111111-1111-4111-8111-111111111111', 'Quinn Quarter', '+15550190007'),
  ('c0000000-0000-4000-8000-0000000000d8', '11111111-1111-4111-8111-111111111111', 'Kay Kept', '+15550190008');
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_withheld, summary, audio_object_key, recording_state, contact_id, follow_up_status, follow_up_need, has_full_snapshot) values
  ('ca000000-0000-4000-8000-0000000000f1', '11111111-1111-4111-8111-111111111111', 'conv_del_w1', 'completed', true, 'Wes withheld call',
   '11111111-1111-4111-8111-111111111111'||'/ca000000-0000-4000-8000-0000000000f1/audio.wav', 'available', null, 'needs_action', 'callback', false),
  ('ca000000-0000-4000-8000-0000000000f2', '11111111-1111-4111-8111-111111111111', 'conv_del_w2', 'completed', false, 'Wes pending call', null, 'pending', 'c0000000-0000-4000-8000-0000000000d5', 'none', null, true);
insert into public.transcript_turns (tenant_id, call_id, seq, speaker, text) values
  ('11111111-1111-4111-8111-111111111111', 'ca000000-0000-4000-8000-0000000000f1', 1, 'caller', 'call me back');
insert into public.leads (id, tenant_id, contact_id, source_call_id, source_conversation_id) values
  ('1e000000-0000-4000-8000-0000000000f5', '11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d5', 'ca000000-0000-4000-8000-0000000000f1', 'conv_del_w1');
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, contact_id, source_call_id, source_conversation_id, starts_at, ends_at, block_start, block_end, status, created_by_kind) values
  ('a9000000-0000-4000-8000-0000000000b5', '11111111-1111-4111-8111-111111111111', '5a000000-0000-4000-8000-0000000000a1', '7e000000-0000-4000-8000-0000000000a1',
   null, 'ca000000-0000-4000-8000-0000000000f1', 'conv_del_none', now() + interval '10 days', now() + interval '10 days 1 hour', now() + interval '10 days', now() + interval '10 days 1 hour', 'confirmed', 'user');
insert into public.conversation_intents (tenant_id, provider_conversation_id, kind, phone_e164, granted) values
  ('11111111-1111-4111-8111-111111111111', 'conv_del_w1', 'text_consent', '+15550190005', true),
  ('11111111-1111-4111-8111-111111111111', 'conv_del_none', 'text_consent', '+15550190005', true);
insert into public.tool_calls (tenant_id, provider_conversation_id, tool, request_key, lang, result) values
  ('11111111-1111-4111-8111-111111111111', 'conv_del_w1', 'callback', 'rk-w1', 'en', '{"callback":"+15550190005"}'),
  ('11111111-1111-4111-8111-111111111111', 'conv_del_none', 'callback', 'rk-none', 'en', '{"callback":"+15550190005"}');
insert into public.notification_events (tenant_id, kind, subject_type, subject_id, urgent, dedupe_key, provider_conversation_id, phone_e164) values
  ('11111111-1111-4111-8111-111111111111', 'urgent_call', 'call', 'ca000000-0000-4000-8000-0000000000f1', true, 'del-urgent-w1', 'conv_del_w1', '+15550190005'),
  ('11111111-1111-4111-8111-111111111111', 'customer_replied', 'system', null, false, 'del-reply-w5', null, '+15550190005'),
  ('11111111-1111-4111-8111-111111111111', 'customer_replied', 'system', null, false, 'del-reply-o3', null, '+15550190003');

-- M2: Pat's call p1 and job are tied to Quinn's visit and job after a merge, a booking and an unmerge.
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164, summary, contact_id) values
  ('ca000000-0000-4000-8000-0000000000f3', '11111111-1111-4111-8111-111111111111', 'conv_del_p1', 'completed', '+15550190006', 'Pat call 1', 'c0000000-0000-4000-8000-0000000000d6'),
  ('ca000000-0000-4000-8000-0000000000f4', '11111111-1111-4111-8111-111111111111', 'conv_del_p2', 'completed', '+15550190006', 'Pat call 2', 'c0000000-0000-4000-8000-0000000000d6');
insert into public.leads (id, tenant_id, contact_id, source_call_id) values
  ('1e000000-0000-4000-8000-0000000000f6', '11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d6', 'ca000000-0000-4000-8000-0000000000f4'),
  ('1e000000-0000-4000-8000-0000000000f7', '11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d7', 'ca000000-0000-4000-8000-0000000000f4');
-- K: calls that billing points at.
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164, summary, contact_id, follow_up_status, has_full_snapshot) values
  ('ca000000-0000-4000-8000-0000000000f5', '11111111-1111-4111-8111-111111111111', 'conv_del_k1', 'completed', '+15550190008', 'Kay usage call', 'c0000000-0000-4000-8000-0000000000d8', 'needs_action', false),
  ('ca000000-0000-4000-8000-0000000000f6', '11111111-1111-4111-8111-111111111111', 'conv_del_k2', 'completed', '+15550190008', 'Kay setup call', 'c0000000-0000-4000-8000-0000000000d8', 'none', true),
  ('ca000000-0000-4000-8000-0000000000f7', '11111111-1111-4111-8111-111111111111', 'conv_del_k3', 'completed', '+15550190008', 'Kay plain call', 'c0000000-0000-4000-8000-0000000000d8', 'none', true);
insert into public.billing_customers (id, tenant_id, stripe_customer_id) values ('b1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'cus_del1');
insert into public.billing_subscriptions (id, tenant_id, customer_id, stripe_subscription_id, plan_code, status, stripe_updated_at) values
  ('b1000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'b1000000-0000-4000-8000-000000000001', 'sub_del1', 'standard', 'active', now());
insert into public.usage_periods (id, tenant_id, subscription_id, period_start, period_end, plan_code, allowance_minutes, overage_cents_per_minute, rounding) values
  ('b1000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'b1000000-0000-4000-8000-000000000002', now() - interval '10 days', now() + interval '20 days', 'standard', 100, 10, 'period_ceil');
insert into public.usage_entries (id, tenant_id, period_id, call_id, kind, billable_seconds) values
  ('b1000000-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 'b1000000-0000-4000-8000-000000000003', 'ca000000-0000-4000-8000-0000000000f5', 'call', 60);
insert into public.billing_payments (id, tenant_id, subscription_id, stripe_invoice_id, currency, amount_captured_cents, paid_at) values
  ('b1000000-0000-4000-8000-000000000005', '11111111-1111-4111-8111-111111111111', 'b1000000-0000-4000-8000-000000000002', 'in_del1', 'usd', 1000, now());
insert into public.setup_fee_refunds (id, tenant_id, payment_id, state, window_ends_at, first_real_call_id, amount_cents, idempotency_key) values
  ('b1000000-0000-4000-8000-000000000006', '11111111-1111-4111-8111-111111111111', 'b1000000-0000-4000-8000-000000000005', 'eligible', now() + interval '5 days', 'ca000000-0000-4000-8000-0000000000f6', 500, 'del-refund-1');

-- Rae and Sol: the same shape, but Sol is the one deleted. Rae's call, conversation records, note and bell entry must stay.
insert into public.contacts (id, tenant_id, name, phone_e164) values
  ('c0000000-0000-4000-8000-0000000000d9', '11111111-1111-4111-8111-111111111111', 'Rae Rowan', '+15550190009'),
  ('c0000000-0000-4000-8000-0000000000da', '11111111-1111-4111-8111-111111111111', 'Sol Sorrel', '+15550190010');
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164, summary, contact_id) values
  ('ca000000-0000-4000-8000-0000000000f8', '11111111-1111-4111-8111-111111111111', 'conv_del_r1', 'completed', '+15550190009', 'Rae call', 'c0000000-0000-4000-8000-0000000000d9');
insert into public.conversation_intents (tenant_id, provider_conversation_id, kind, phone_e164, granted) values ('11111111-1111-4111-8111-111111111111', 'conv_del_r1', 'text_consent', '+15550190009', true);
insert into public.tool_calls (tenant_id, provider_conversation_id, tool, request_key, lang, result) values ('11111111-1111-4111-8111-111111111111', 'conv_del_r1', 'callback', 'rk-r1', 'en', '{"callback":"+15550190009"}');
insert into public.notification_events (tenant_id, kind, subject_type, subject_id, urgent, dedupe_key, provider_conversation_id, phone_e164) values
  ('11111111-1111-4111-8111-111111111111', 'urgent_call', 'call', 'ca000000-0000-4000-8000-0000000000f8', true, 'del-urgent-r1', 'conv_del_r1', '+15550190009');
insert into public.contact_events (id, tenant_id, contact_id, kind, body) values
  ('ce000000-0000-4000-8000-0000000000a1', '11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d9', 'note', 'Rae note');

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
select is((select count(*)::int from public.contacts where tenant_id = '11111111-1111-4111-8111-111111111111'), 9, 'after the refusals every Alpha customer is still there');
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

select is((select count(*)::int from public.contacts where tenant_id = '11111111-1111-4111-8111-111111111111'), 7, 'Alpha keeps the other customers (Olu and the six of the later scenarios)');
select is((select count(*)::int from public.contacts where id = 'c0000000-0000-4000-8000-0000000000d4'), 1, 'the other business''s customer survives');
select is((select count(*)::int from public.calls where id in ('ca000000-0000-4000-8000-0000000000e1', 'ca000000-0000-4000-8000-0000000000e2')), 0, 'the plain calls are gone');
select is((select count(*)::int from public.calls where id in ('ca000000-0000-4000-8000-0000000000e3', 'ca000000-0000-4000-8000-0000000000e4') and summary is not null), 2,
  'the other customers'' calls survive untouched');
select ok((select caller_e164 is null and summary is null and contact_id is null and audio_object_key is null and recording_state = 'deleted'
           from public.calls where id = 'ca000000-0000-4000-8000-0000000000e5'),
  'the call a text opt-in record points at is kept as an empty entry');
select is((select count(*)::int from public.transcript_turns where tenant_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')), 3, 'only the other customers'' transcripts survive (Wes''s is the third, deleted later)');
select is((select count(*)::int from public.leads where id in ('1e000000-0000-4000-8000-0000000000f3', '1e000000-0000-4000-8000-0000000000f4')), 2, 'the other customers'' jobs survive');
select is((select count(*)::int from public.appointments where id in ('a9000000-0000-4000-8000-0000000000b1', 'a9000000-0000-4000-8000-0000000000b3')), 1, 'her visit is gone, the other customer''s visit stays');
select is((select array_agg(id)::text[] from public.caller_texts where tenant_id = '11111111-1111-4111-8111-111111111111'), array['7e000000-0000-4000-8000-0000000000c3'],
  'her texts are gone, the other customer''s text stays');
select is((select count(*)::int from public.contact_events where tenant_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')), 3, 'only the other customers'' notes survive (Rae''s is the third)');
select is((select array_agg(provider_conversation_id order by provider_conversation_id) from public.conversation_intents where tenant_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')), array['conv_del_3', 'conv_del_none', 'conv_del_r1', 'conv_del_w1'], 'her call-time records are gone, the other customer''s stay');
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

-- ------------------------------------------------------------ review fixes: M1 (call with no customer), M2, m1, m3, m4, m5, m7
select pg_temp.as_user('a0000000-0000-4000-8000-0000000000a1');
select set_config('p55.w', public.contact_delete_records('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d5')::text, false);
reset role;
select is((current_setting('p55.w')::jsonb)->'recording_keys',
  '["11111111-1111-4111-8111-111111111111/ca000000-0000-4000-8000-0000000000f1/audio.wav", "11111111-1111-4111-8111-111111111111/ca000000-0000-4000-8000-0000000000f2/audio.wav"]'::jsonb,
  'M1, m5: the withheld call''s recording and the pending call''s fixed key both come back');
select is((select count(*)::int from public.calls where id in ('ca000000-0000-4000-8000-0000000000f1', 'ca000000-0000-4000-8000-0000000000f2')), 0,
  'M1: the call with no customer, reached through his job, is deleted with the rest');
select is((select count(*)::int from public.transcript_turns where call_id = 'ca000000-0000-4000-8000-0000000000f1'), 0, 'M1: and its transcript');
select is((select count(*)::int from public.conversation_intents where provider_conversation_id in ('conv_del_w1', 'conv_del_none'))
        + (select count(*)::int from public.tool_calls where provider_conversation_id in ('conv_del_w1', 'conv_del_none')), 0,
  'M1: callback numbers and tool results of his conversations (also one with no call row, named by his visit) are gone');
select is((select count(*)::int from public.appointments where id = 'a9000000-0000-4000-8000-0000000000b5'), 0, 'M1: the visit made by his job is gone');
select is((select count(*)::int from public.notification_events where dedupe_key in ('del-urgent-w1', 'del-reply-w5')), 0,
  'M1, m1: the urgent bell entry and the "customer replied" entry known only by his number are gone');
select is((select count(*)::int from public.notification_events where dedupe_key = 'del-reply-o3'), 1, 'm1: another number''s "customer replied" entry stays');

-- M2: merge, book, unmerge, then delete Pat.
select pg_temp.as_user('a0000000-0000-4000-8000-0000000000a1');
select is(public.contact_merge('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d6', 'c0000000-0000-4000-8000-0000000000d7'), true, 'Pat is merged into Quinn');
reset role;
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, contact_id, lead_id, source_call_id, source_conversation_id, starts_at, ends_at, block_start, block_end, status, created_by_kind) values
  ('a9000000-0000-4000-8000-0000000000b6', '11111111-1111-4111-8111-111111111111', '5a000000-0000-4000-8000-0000000000a1', '7e000000-0000-4000-8000-0000000000a1',
   'c0000000-0000-4000-8000-0000000000d7', '1e000000-0000-4000-8000-0000000000f7', 'ca000000-0000-4000-8000-0000000000f3', 'conv_del_p1', now() + interval '11 days', now() + interval '11 days 1 hour', now() + interval '11 days', now() + interval '11 days 1 hour', 'confirmed', 'user'),
  ('a9000000-0000-4000-8000-0000000000b7', '11111111-1111-4111-8111-111111111111', '5a000000-0000-4000-8000-0000000000a1', '7e000000-0000-4000-8000-0000000000a1',
   'c0000000-0000-4000-8000-0000000000d7', '1e000000-0000-4000-8000-0000000000f6', null, null, now() + interval '12 days', now() + interval '12 days 1 hour', now() + interval '12 days', now() + interval '12 days 1 hour', 'confirmed', 'user');
select pg_temp.as_user('a0000000-0000-4000-8000-0000000000a1');
select is(public.contact_unmerge('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d6'), true, 'Pat is unmerged: her calls go back, Quinn''s visit stays on Quinn');
select ok((public.appointment_cancel('11111111-1111-4111-8111-111111111111', 'a9000000-0000-4000-8000-0000000000b7', 'changed mind') ->> 'error') is null,
  'Quinn''s visit, booked under Pat''s job, is cancelled through the real function');
select set_config('p55.p', public.contact_delete_records('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d6')::text, false);
reset role;
select is((select count(*)::int from public.appointments where id in ('a9000000-0000-4000-8000-0000000000b6', 'a9000000-0000-4000-8000-0000000000b7')), 2,
  'M2: Quinn''s visits survive Pat''s deletion (no rollback, nothing of Quinn''s taken)');
select is((select lead_id::text from public.appointments where id = 'a9000000-0000-4000-8000-0000000000b7'), null, 'M2: the visit that named Pat''s job keeps its place and loses only that link');
select is((select source_call_id::text from public.appointments where id = 'a9000000-0000-4000-8000-0000000000b6'), 'ca000000-0000-4000-8000-0000000000f3',
  'M2: the visit''s own call link is untouched');
select is((select count(*)::int from public.contacts where id = 'c0000000-0000-4000-8000-0000000000d7'), 1, 'M2: Quinn is still there');
select ok((select count(*) >= 1 and bool_and(lead_id is null) from public.contact_events
           where contact_id = 'c0000000-0000-4000-8000-0000000000d7' and kind = 'visit_cancelled'),
  'Quinn''s cancel note names Pat''s job; deleting Pat succeeded and the note stayed, with that link cleared');
select ok((select caller_e164 is null and summary is null and contact_id is null from public.calls where id in ('ca000000-0000-4000-8000-0000000000f3')),
  'M2: the call Quinn''s visit points at is kept as an empty entry');
select ok((select count(*) = 1 and bool_and(caller_e164 is null and summary is null) from public.calls where id = 'ca000000-0000-4000-8000-0000000000f4'),
  'M2: the call Quinn''s job points at is kept as an empty entry (no rollback)');
select is((select count(*)::int from public.leads where id = '1e000000-0000-4000-8000-0000000000f7' and source_call_id = 'ca000000-0000-4000-8000-0000000000f4'), 1,
  'M2: Quinn''s job keeps its own call link');

-- m7, m3, m4: calls that usage and a setup-fee refund point at.
select pg_temp.as_user('a0000000-0000-4000-8000-0000000000a1');
select set_config('p55.k', public.contact_delete_records('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d8')::text, false);
reset role;
select is(((current_setting('p55.k')::jsonb) - 'recording_keys') - 'transcript_turns' - 'customers' - 'texts' - 'jobs' - 'visits' - 'notes' - 'calendar_events_left',
  '{"calls": 1, "calls_kept_blank": 2}'::jsonb, 'm7: the plain call is deleted, the usage call and the setup-fee call are kept');
select is((select count(*)::int from public.usage_entries where id = 'b1000000-0000-4000-8000-000000000004')
        + (select count(*)::int from public.setup_fee_refunds where id = 'b1000000-0000-4000-8000-000000000006'), 2, 'm7: the usage entry and the setup-fee refund stay');
select ok((select bool_and(caller_e164 is null and summary is null and contact_id is null and recording_state = 'deleted'
                           and follow_up_status = 'done' and follow_up_need is null and has_full_snapshot)
           from public.calls where id in ('ca000000-0000-4000-8000-0000000000f5', 'ca000000-0000-4000-8000-0000000000f6')),
  'm3, m4: kept calls are blank, handled (out of the needs-you queue) and marked complete so a repair pass leaves them');
select is((select count(*)::int from public.calls where id = 'ca000000-0000-4000-8000-0000000000f7'), 0, 'm7: the plain call is gone');

-- Delete Sol (merged Rae in, booked on Rae's call and conversation, unmerged Rae): Rae's things stay.
select pg_temp.as_user('a0000000-0000-4000-8000-0000000000a1');
select is(public.contact_merge('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d9', 'c0000000-0000-4000-8000-0000000000da'), true, 'Rae is merged into Sol');
reset role;
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, contact_id, source_call_id, source_conversation_id, starts_at, ends_at, block_start, block_end, status, created_by_kind) values
  ('a9000000-0000-4000-8000-0000000000b8', '11111111-1111-4111-8111-111111111111', '5a000000-0000-4000-8000-0000000000a1', '7e000000-0000-4000-8000-0000000000a1',
   'c0000000-0000-4000-8000-0000000000da', 'ca000000-0000-4000-8000-0000000000f8', 'conv_del_r1', now() + interval '13 days', now() + interval '13 days 1 hour', now() + interval '13 days', now() + interval '13 days 1 hour', 'confirmed', 'user');
select pg_temp.as_user('a0000000-0000-4000-8000-0000000000a1');
select is(public.contact_unmerge('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000d9'), true, 'Rae is unmerged');
select ok(public.contact_delete_records('11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-0000000000da') is not null, 'Sol''s records are deleted');
reset role;
select is((select count(*)::int from public.contacts where id = 'c0000000-0000-4000-8000-0000000000da')
        + (select count(*)::int from public.appointments where id = 'a9000000-0000-4000-8000-0000000000b8'), 0, 'Sol and the visit booked for Sol are gone');
select is((select summary from public.calls where id = 'ca000000-0000-4000-8000-0000000000f8'), 'Rae call', 'Rae''s call stays whole');
select is((select count(*)::int from public.conversation_intents where provider_conversation_id = 'conv_del_r1')
        + (select count(*)::int from public.tool_calls where provider_conversation_id = 'conv_del_r1'), 2, 'Rae''s conversation records stay');
select is((select count(*)::int from public.notification_events where dedupe_key = 'del-urgent-r1'), 1, 'Rae''s urgent bell entry stays');
select is((select count(*)::int from public.contact_events where id = 'ce000000-0000-4000-8000-0000000000a1'), 1, 'Rae''s note stays');

select * from finish();
rollback;
