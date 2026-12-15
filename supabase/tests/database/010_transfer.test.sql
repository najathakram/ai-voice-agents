-- Transfer (migration 20261212010100): one active destination per tenant, never one of our numbers, the
-- calls.follow_up_need column, and call_transfer_checks_service (transfer follow-up and loop alert).
-- Synthetic data only (555-01xx numbers).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(35);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-000000000a11', 'owner-a@transfer.synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('33333333-3333-4333-8333-333333333333', 'xfer-alpha', 'Xfer Alpha (synthetic)', 'active', 'America/Los_Angeles'),
  ('44444444-4444-4444-8444-444444444444', 'xfer-bravo', 'Xfer Bravo (synthetic)', 'active', 'America/New_York');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('33333333-3333-4333-8333-333333333333', 'a0000000-0000-4000-8000-000000000a11', 'owner', true);
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name, status) values
  ('aaaaaaaa-0000-4000-8000-0000000009b1', '33333333-3333-4333-8333-333333333333', 'proj_xfer_a', 'agent_xfer_a', 'alpha-receptionist', 'active');
-- Alpha's business line and our DID; bravo's business line and DID.
insert into public.phone_numbers (tenant_id, public_number, forwarding_did) values
  ('33333333-3333-4333-8333-333333333333', '+15550180010', '+15550180011'),
  ('44444444-4444-4444-8444-444444444444', '+15550180020', '+15550180021');

create temp table ids (k text primary key, v uuid not null);
grant select, insert on ids to authenticated;

set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a11","role":"authenticated"}';
select throws_ok($$select public.transfer_destination_save('33333333-3333-4333-8333-333333333333', 'Loop', '+15550180010')$$,
  '22023', 'number_unavailable', 'the tenant business line is refused as a destination');
select throws_ok($$select public.transfer_destination_save('33333333-3333-4333-8333-333333333333', 'Loop', '+15550180011')$$,
  '22023', 'number_unavailable', 'our own DID is refused as a destination');
select throws_ok($$select public.transfer_destination_save('33333333-3333-4333-8333-333333333333', 'Other', '+15550180020')$$,
  '22023', 'number_unavailable', 'another tenant phone number is refused as a destination');
select throws_ok($$select public.transfer_destination_save('33333333-3333-4333-8333-333333333333', 'Short', '+1234567')$$,
  '22023', 'invalid_destination', 'a seven digit number is not accepted (same E.164 rule as the TypeScript side)');
insert into ids select 'y1', public.transfer_destination_save('33333333-3333-4333-8333-333333333333', 'Front desk', '+15550180100');
select isnt((select v from ids where k = 'y1'), null, 'the owner saves one destination');
insert into ids select 'y3', public.transfer_destination_save('33333333-3333-4333-8333-333333333333', 'Second', '+15550180101');
select is((select array_agg(id) from public.transfer_destinations where tenant_id = '33333333-3333-4333-8333-333333333333' and active),
  array[(select v from ids where k = 'y3')], 'saving a different number switches the old one off: exactly one active (P49)');
select is(public.transfer_destination_save('33333333-3333-4333-8333-333333333333', 'Front desk 2', '+15550180100'),
  (select v from ids where k = 'y1'), 'saving the same number again updates it');
select is(public.transfer_destination_set_active('33333333-3333-4333-8333-333333333333', (select v from ids where k = 'y1'), false), true,
  'the owner turns it off');
insert into ids select 'y2', public.transfer_destination_save('33333333-3333-4333-8333-333333333333', 'Second', '+15550180101');
select isnt((select v from ids where k = 'y2'), null, 'with none active a different destination is saved');
select throws_ok($$select public.transfer_destination_set_active('33333333-3333-4333-8333-333333333333', (select v from ids where k = 'y1'), true)$$,
  '23505', 'one_active_destination', 'turning a second one on is refused');
select is(public.transfer_destination_set_active('33333333-3333-4333-8333-333333333333', (select v from ids where k = 'y2'), false), true,
  'the second is turned off');
select is(public.transfer_destination_set_active('33333333-3333-4333-8333-333333333333', (select v from ids where k = 'y1'), true), true,
  'the first is turned back on');
reset role;
select throws_ok($$update public.transfer_destinations set active = true where id = (select v from ids where k = 'y2')$$,
  '23505', null, 'the database allows at most one active destination per tenant, even for a direct write');

-- A destination that later becomes one of our numbers cannot be turned on.
insert into public.phone_numbers (tenant_id, public_number) values ('33333333-3333-4333-8333-333333333333', '+15550180101');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a11","role":"authenticated"}';
select is(public.transfer_destination_set_active('33333333-3333-4333-8333-333333333333', (select v from ids where k = 'y1'), false), true,
  'the first is turned off again');
select throws_ok($$select public.transfer_destination_set_active('33333333-3333-4333-8333-333333333333', (select v from ids where k = 'y2'), true)$$,
  '22023', 'number_unavailable', 'a destination that is now one of our numbers cannot be turned on');
reset role;

select is((select count(*)::int from pg_indexes where schemaname = 'public' and indexname = 'transfer_destinations_one_active_idx'), 1,
  'the one-active index exists');

-- ------------------------------------------------------------ follow-up need and ingest helper
insert into public.calls (id, tenant_id, agent_id, provider_conversation_id, status, caller_e164, transferred_to_e164, disposition) values
  ('c1000000-0000-4000-8000-000000000001', '33333333-3333-4333-8333-333333333333', 'aaaaaaaa-0000-4000-8000-0000000009b1', 'conv_xfer_1', 'completed', '+15550180200', '+15550180100', 'transferred'),
  ('c1000000-0000-4000-8000-000000000002', '33333333-3333-4333-8333-333333333333', 'aaaaaaaa-0000-4000-8000-0000000009b1', 'conv_xfer_2', 'completed', '+15550180011', null, 'unknown'),
  ('c1000000-0000-4000-8000-000000000003', '33333333-3333-4333-8333-333333333333', 'aaaaaaaa-0000-4000-8000-0000000009b1', 'conv_xfer_3', 'completed', '+15550180201', null, 'unknown');

insert into public.calls (id, tenant_id, agent_id, provider_conversation_id, status, caller_e164, transferred_to_e164, disposition, follow_up_status) values
  ('c1000000-0000-4000-8000-000000000004', '33333333-3333-4333-8333-333333333333', 'aaaaaaaa-0000-4000-8000-0000000009b1', 'conv_xfer_4', 'completed', '+15550180202', '+15550180100', 'callback_requested', 'needs_action'),
  ('c1000000-0000-4000-8000-000000000005', '33333333-3333-4333-8333-333333333333', 'aaaaaaaa-0000-4000-8000-0000000009b1', 'conv_xfer_5', 'completed', '+15550180203', null, 'callback_requested', 'needs_action'),
  ('c1000000-0000-4000-8000-000000000006', '33333333-3333-4333-8333-333333333333', 'aaaaaaaa-0000-4000-8000-0000000009b1', 'conv_xfer_6', 'completed', '+15550180204', '+15550180100', 'transferred', 'done');
insert into public.calls (id, tenant_id, agent_id, provider_conversation_id, status, caller_e164, transferred_to_e164, disposition, follow_up_status, follow_up_need) values
  ('c1000000-0000-4000-8000-000000000007', '33333333-3333-4333-8333-333333333333', 'aaaaaaaa-0000-4000-8000-0000000009b1', 'conv_xfer_7', 'completed', '+15550180205', '+15550180100', 'callback_requested', 'needs_action', 'callback');
insert into public.conversation_intents (tenant_id, provider_conversation_id, kind, reason) values
  ('33333333-3333-4333-8333-333333333333', 'conv_xfer_4', 'callback', 'synthetic'),
  ('33333333-3333-4333-8333-333333333333', 'conv_xfer_5', 'callback', 'synthetic');

select throws_ok($$update public.calls set follow_up_need = 'bogus' where id = 'c1000000-0000-4000-8000-000000000003'$$,
  '23514', null, 'follow_up_need accepts only the five known values');

select is(public.call_transfer_checks_service('33333333-3333-4333-8333-333333333333', 'c1000000-0000-4000-8000-000000000001'), true,
  'the helper runs for a transferred call');
select is((select follow_up_status || '/' || coalesce(follow_up_need, '-') from public.calls where id = 'c1000000-0000-4000-8000-000000000001'),
  'needs_action/transfer_check', 'a transferred call with no outcome needs a transfer check');
select public.call_transfer_checks_service('33333333-3333-4333-8333-333333333333', 'c1000000-0000-4000-8000-000000000001');
select is((select count(*)::int from public.audit_log where action = 'call.transfer_check_opened' and resource_id = 'c1000000-0000-4000-8000-000000000001'), 1,
  'running it again opens nothing new');

select is(public.call_transfer_checks_service('33333333-3333-4333-8333-333333333333', 'c1000000-0000-4000-8000-000000000002'), true,
  'the helper runs for a call from our own DID');
select public.call_transfer_checks_service('33333333-3333-4333-8333-333333333333', 'c1000000-0000-4000-8000-000000000002');
select is((select count(*)::int from public.audit_log where action = 'call.loop_suspected' and resource_id = 'c1000000-0000-4000-8000-000000000002'), 1,
  'one platform alert, however many times it runs');
select is((select tenant_id from public.audit_log where action = 'call.loop_suspected' and resource_id = 'c1000000-0000-4000-8000-000000000002'), null::uuid,
  'the alert is platform scope');
select is((select follow_up_status || '/' || coalesce(follow_up_need, '-') from public.calls where id = 'c1000000-0000-4000-8000-000000000002'),
  'none/-', 'a loop call with no transfer opens no follow-up');

select public.call_transfer_checks_service('33333333-3333-4333-8333-333333333333', 'c1000000-0000-4000-8000-000000000004');
select is((select follow_up_status || '/' || coalesce(follow_up_need, '-') from public.calls where id = 'c1000000-0000-4000-8000-000000000004'),
  'needs_action/transfer_check', 'a transferred call that then asked for a callback keeps transfer_check');
select public.call_transfer_checks_service('33333333-3333-4333-8333-333333333333', 'c1000000-0000-4000-8000-000000000007');
select is((select follow_up_status || '/' || coalesce(follow_up_need, '-') from public.calls where id = 'c1000000-0000-4000-8000-000000000007'),
  'needs_action/transfer_check', 'a transfer that arrives after an earlier callback upgrades callback to transfer_check');
select public.call_transfer_checks_service('33333333-3333-4333-8333-333333333333', 'c1000000-0000-4000-8000-000000000005');
select is((select follow_up_status || '/' || coalesce(follow_up_need, '-') from public.calls where id = 'c1000000-0000-4000-8000-000000000005'),
  'needs_action/callback', 'a callback request with no transfer gets follow_up_need callback');
select public.call_transfer_checks_service('33333333-3333-4333-8333-333333333333', 'c1000000-0000-4000-8000-000000000006');
select is((select follow_up_status || '/' || coalesce(follow_up_need, '-') from public.calls where id = 'c1000000-0000-4000-8000-000000000006'),
  'done/-', 'a call a person closed is not reopened');

select public.call_transfer_checks_service('33333333-3333-4333-8333-333333333333', 'c1000000-0000-4000-8000-000000000003');
select is((select follow_up_status || '/' || coalesce(follow_up_need, '-') from public.calls where id = 'c1000000-0000-4000-8000-000000000003'),
  'none/-', 'an ordinary call is untouched');
select is((select count(*)::int from public.audit_log where resource_id = 'c1000000-0000-4000-8000-000000000003' and action like 'call.%'), 0,
  'an ordinary call raises no alert');
select is(public.call_transfer_checks_service('33333333-3333-4333-8333-333333333333', '99999999-9999-4999-8999-999999999999'), false,
  'an unknown call id returns false');
select is(public.call_transfer_checks_service('44444444-4444-4444-8444-444444444444', 'c1000000-0000-4000-8000-000000000003'), false,
  'another tenant cannot touch the call');

select ok(has_function_privilege('service_role', 'public.call_transfer_checks_service(uuid, uuid)', 'execute'), 'the service role can run it');
select ok(not has_function_privilege('authenticated', 'public.call_transfer_checks_service(uuid, uuid)', 'execute'), 'members cannot run it');
select ok(not has_function_privilege('anon', 'public.call_transfer_checks_service(uuid, uuid)', 'execute'), 'anon cannot run it');

select * from finish();
rollback;
