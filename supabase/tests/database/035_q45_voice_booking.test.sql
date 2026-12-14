-- Q45 voice booking (migration 20261214010000): the visit's conversation id and its live-per-conversation index, the
-- receptionist's hold and confirm (service role only), the confirm core behind the member's appointment_confirm (unchanged),
-- the tool_calls name list, and the call link. Synthetic data only. Times are built from now() in the tenant zone.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(59);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000035a1', 'owner-a-q45@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000035b1', 'owner-b-q45@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11111111-1111-4111-8111-111111111135', 'q45-alpha', 'Q45 Alpha (synthetic)', 'active', 'America/New_York'),
  ('22222222-2222-4222-8222-222222222235', 'q45-bravo', 'Q45 Bravo (synthetic)', 'active', 'America/Chicago'),
  ('33333333-3333-4333-8333-333333333335', 'q45-gone', 'Q45 Suspended (synthetic)', 'suspended', 'America/New_York');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111135', 'a0000000-0000-4000-8000-0000000035a1', 'owner', true),
  ('22222222-2222-4222-8222-222222222235', 'b0000000-0000-4000-8000-0000000035b1', 'owner', true);
insert into public.contacts (id, tenant_id, name, phone_e164) values
  ('c0000000-0000-4000-8000-000000003501', '11111111-1111-4111-8111-111111111135', 'Pat Voice', '+15550135001');
insert into public.leads (id, tenant_id, contact_id, stage) values
  ('e0000000-0000-4000-8000-000000003501', '11111111-1111-4111-8111-111111111135', 'c0000000-0000-4000-8000-000000003501', 'new');
insert into public.business_hours (tenant_id, weekday, opens, closes)
  select '11111111-1111-4111-8111-111111111135', d, '08:00', '18:00' from generate_series(0, 6) d;
insert into public.staff (id, tenant_id, name) values
  ('51000000-0000-4000-8000-000000003501', '11111111-1111-4111-8111-111111111135', 'Q45 Alex'),
  ('51000000-0000-4000-8000-000000003502', '11111111-1111-4111-8111-111111111135', 'Q45 Blair (calendar)'),
  ('51000000-0000-4000-8000-000000003503', '22222222-2222-4222-8222-222222222235', 'Q45 Bravo person');
insert into public.appointment_types (id, tenant_id, name, duration_minutes, min_lead_minutes, horizon_days) values
  ('71000000-0000-4000-8000-000000003501', '11111111-1111-4111-8111-111111111135', 'Q45 estimate', 60, 60, 30),
  ('71000000-0000-4000-8000-000000003502', '11111111-1111-4111-8111-111111111135', 'Q45 far lead', 60, 10080, 30),
  ('71000000-0000-4000-8000-000000003503', '22222222-2222-4222-8222-222222222235', 'Q45 bravo visit', 60, 60, 30);
insert into public.calendar_connections (id, tenant_id, staff_id, provider_calendar_id, status)
  values ('cd000000-0000-4000-8000-000000003501', '11111111-1111-4111-8111-111111111135', '51000000-0000-4000-8000-000000003502', 'cal-q45-blair', 'connected');

create function pg_temp.slot(p_days integer, p_hhmm text) returns timestamptz language sql stable as $f$
  select ((date_trunc('day', now() at time zone 'America/New_York') + p_days * interval '1 day' + p_hhmm::time)
          at time zone 'America/New_York');
$f$;
create temp table res (k text primary key, j jsonb);
grant all on res to public;
grant execute on function pg_temp.slot(integer, text) to public;

-- ------------------------------------------------------------ structure and grants
select has_column('public', 'appointments', 'source_conversation_id', 'appointments.source_conversation_id exists');
select is((select count(*)::int from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and p.proname in ('appointment_hold_voice_service', 'appointment_confirm_voice_service', 'appointment_link_conversation_service')
             and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))), 0,
  'the three voice functions are not executable by anon or members');
select is((select count(*)::int from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and p.proname in ('appointment_hold_voice_service', 'appointment_confirm_voice_service', 'appointment_link_conversation_service')
             and has_function_privilege('service_role', p.oid, 'execute')), 3,
  'the service role can run all three');
select is((select count(*)::int from unnest(array['anon', 'authenticated', 'service_role']) r
           where has_function_privilege(r, 'private.appointment_confirm_core(uuid, uuid, uuid, text)', 'execute')), 0,
  'appointment_confirm_core is executable by none of anon, authenticated, service_role');
select is((select count(*)::int from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname in ('appointment_hold_voice_service', 'appointment_confirm_voice_service', 'appointment_link_conversation_service')
             and p.prosecdef and p.proconfig @> array['search_path=""']), 3,
  'the three voice functions are security definer with an empty search_path');

-- ------------------------------------------------------------ the receptionist's hold
set local role service_role;
insert into res select 'h1', public.appointment_hold_voice_service('11111111-1111-4111-8111-111111111135', 'conv-q45-a',
  '51000000-0000-4000-8000-000000003501', '71000000-0000-4000-8000-000000003501', pg_temp.slot(5, '10:00'),
  'e0000000-0000-4000-8000-000000003501', '12 Test Street', 'leaking tap', 'v1:q45aaaaaaaaaaaaaaaa');
reset role;
select is((select j ->> 'status' from res where k = 'h1'), 'held', 'hold_voice holds the visit');
select is((select created_by_kind from public.appointments where id = (select (j ->> 'id')::uuid from res where k = 'h1')), 'receptionist', 'created_by_kind is receptionist');
select is((select source_conversation_id from public.appointments where id = (select (j ->> 'id')::uuid from res where k = 'h1')), 'conv-q45-a', 'source_conversation_id is set');
select is((select contact_id from public.appointments where id = (select (j ->> 'id')::uuid from res where k = 'h1')), 'c0000000-0000-4000-8000-000000003501'::uuid, 'the customer comes from the job');
select is((select actor_kind from public.audit_log where action = 'appointment.held' and resource_id = (select j ->> 'id' from res where k = 'h1')), 'service', 'audit: the hold is by the service, not a person');

select throws_ok($$update public.appointments set source_conversation_id = '' where source_conversation_id = 'conv-q45-a'$$, '23514', null, 'the conversation id cannot be empty');
select throws_ok($$update public.appointments set source_conversation_id = repeat('x', 201) where source_conversation_id = 'conv-q45-a'$$, '23514', null, 'the conversation id cannot be 201 characters');

set local role service_role;
insert into res select 'late', public.appointment_hold_voice_service('11111111-1111-4111-8111-111111111135', 'conv-q45-late',
  '51000000-0000-4000-8000-000000003501', '71000000-0000-4000-8000-000000003502', pg_temp.slot(3, '10:00'),
  null, null, null, 'v1:q45bbbbbbbbbbbbbbbb');
reset role;
select is((select j ->> 'error' from res where k = 'late'), 'too_soon', 'a start inside the lead time is too_soon (lead time is enforced)');
select is((select count(*)::int from public.appointments where source_conversation_id = 'conv-q45-late'), 0, 'nothing was written for it');

-- Same key, same staff, type and start: a replay, one row.
set local role service_role;
insert into res select 'h1r', public.appointment_hold_voice_service('11111111-1111-4111-8111-111111111135', 'conv-q45-a',
  '51000000-0000-4000-8000-000000003501', '71000000-0000-4000-8000-000000003501', pg_temp.slot(5, '10:00'),
  'e0000000-0000-4000-8000-000000003501', '12 Test Street', 'leaking tap', 'v1:q45aaaaaaaaaaaaaaaa');
reset role;
select is((select j ->> 'replayed' from res where k = 'h1r'), 'true', 'the same key and slot replays');
select is((select j ->> 'id' from res where k = 'h1r'), (select j ->> 'id' from res where k = 'h1'), 'the replay is the same visit');
select is((select count(*)::int from public.appointments where source_conversation_id = 'conv-q45-a'), 1, 'still one row for the conversation');

-- A second, different start on the same conversation.
set local role service_role;
insert into res select 'h2', public.appointment_hold_voice_service('11111111-1111-4111-8111-111111111135', 'conv-q45-a',
  '51000000-0000-4000-8000-000000003501', '71000000-0000-4000-8000-000000003501', pg_temp.slot(5, '13:00'),
  null, null, null, 'v1:q45cccccccccccccccc');
reset role;
select is((select j ->> 'error' from res where k = 'h2'), 'already_booked', 'a second live visit on one call is already_booked');
select is((select count(*)::int from public.appointments where tenant_id = '11111111-1111-4111-8111-111111111135' and source_conversation_id = 'conv-q45-a'), 1, 'the row count did not change');
select is((select count(*)::int from public.appointments where tenant_id = '11111111-1111-4111-8111-111111111135' and starts_at = pg_temp.slot(5, '13:00')), 0, 'the second hold was rolled back too, not left without a conversation id');
select is((select count(*)::int from public.audit_log where action = 'appointment.held' and metadata ->> 'staff_id' = '51000000-0000-4000-8000-000000003501'
           and tenant_id = '11111111-1111-4111-8111-111111111135'), 1, 'and its audit row was rolled back with it');

-- Once the first visit is cancelled, the call may book again (the index covers live statuses only).
select lives_ok($$select private.appointment_transition('11111111-1111-4111-8111-111111111135', (select (j ->> 'id')::uuid from res where k = 'h1'), 'cancelled')$$, 'the first visit is cancelled');
set local role service_role;
insert into res select 'h3', public.appointment_hold_voice_service('11111111-1111-4111-8111-111111111135', 'conv-q45-a',
  '51000000-0000-4000-8000-000000003501', '71000000-0000-4000-8000-000000003501', pg_temp.slot(5, '13:00'),
  'e0000000-0000-4000-8000-000000003501', null, null, 'v1:q45cccccccccccccccc');
reset role;
select is((select j ->> 'status' from res where k = 'h3'), 'held', 'after a cancel a new hold on the same conversation succeeds');
select is((select count(*)::int from public.appointments where tenant_id = '11111111-1111-4111-8111-111111111135' and source_conversation_id = 'conv-q45-a'), 2, 'the cancelled visit keeps its conversation id');

-- A suspended business, and a business that does not own the staff or the type.
set local role service_role;
insert into res select 'susp', public.appointment_hold_voice_service('33333333-3333-4333-8333-333333333335', 'conv-q45-s',
  '51000000-0000-4000-8000-000000003501', '71000000-0000-4000-8000-000000003501', pg_temp.slot(5, '10:00'), null, null, null, 'v1:q45dddddddddddddddd');
insert into res select 'xt', public.appointment_hold_voice_service('22222222-2222-4222-8222-222222222235', 'conv-q45-x',
  '51000000-0000-4000-8000-000000003501', '71000000-0000-4000-8000-000000003501', pg_temp.slot(6, '10:00'), null, null, null, 'v1:q45eeeeeeeeeeeeeeee');
insert into res select 'noconv', public.appointment_hold_voice_service('11111111-1111-4111-8111-111111111135', '',
  '51000000-0000-4000-8000-000000003501', '71000000-0000-4000-8000-000000003501', pg_temp.slot(6, '10:00'), null, null, null, 'v1:q45ffffffffffffffff');
reset role;
select is((select j ->> 'error' from res where k = 'susp'), 'not_found', 'a suspended business: not_found');
select is((select j ->> 'error' from res where k = 'xt'), 'invalid', 'another business''s staff and type: invalid (nothing crosses a tenant)');
select is((select j ->> 'error' from res where k = 'noconv'), 'invalid', 'no conversation id: invalid');

-- ------------------------------------------------------------ the receptionist's confirm
-- No calendar: confirmed at once.
set local role service_role;
insert into res select 'c1', public.appointment_confirm_voice_service('11111111-1111-4111-8111-111111111135', 'conv-q45-a', (select (j ->> 'id')::uuid from res where k = 'h3'));
reset role;
select is((select j ->> 'status' from res where k = 'c1'), 'confirmed', 'no calendar: confirm_voice confirms at once');
select is((select j ->> 'needs_external' from res where k = 'c1'), null, 'and nothing waits on a calendar');
select is((select actor_kind || '/' || coalesce(actor_user_id::text, '-') from public.audit_log where action = 'appointment.confirmed' and resource_id = (select j ->> 'id' from res where k = 'h3')), 'service/-', 'audit: confirmed by the service, no person named');
select is((select stage from public.leads where id = 'e0000000-0000-4000-8000-000000003501'), 'visit_booked', 'the job moved to visit_booked, as for a member''s confirm');

-- A connected calendar: the visit waits.
set local role service_role;
insert into res select 'h4', public.appointment_hold_voice_service('11111111-1111-4111-8111-111111111135', 'conv-q45-b',
  '51000000-0000-4000-8000-000000003502', '71000000-0000-4000-8000-000000003501', pg_temp.slot(6, '10:00'), null, null, null, 'v1:q45gggggggggggggggg');
insert into res select 'c2', public.appointment_confirm_voice_service('11111111-1111-4111-8111-111111111135', 'conv-q45-b', (select (j ->> 'id')::uuid from res where k = 'h4'));
reset role;
select is((select j ->> 'status' from res where k = 'c2'), 'pending_external', 'a calendar is connected: pending_external, not confirmed');
select is((select j ->> 'needs_external' from res where k = 'c2'), 'true', 'and the caller of the function is told to write the event');
select is((select calendar_connection_id from public.appointments where id = (select (j ->> 'id')::uuid from res where k = 'h4')), 'cd000000-0000-4000-8000-000000003501'::uuid, 'the visit points at the person''s connection');

-- Refusals: another conversation, a person's visit, another business.
set local role service_role;
insert into res select 'h5', public.appointment_hold_voice_service('11111111-1111-4111-8111-111111111135', 'conv-q45-c',
  '51000000-0000-4000-8000-000000003501', '71000000-0000-4000-8000-000000003501', pg_temp.slot(7, '10:00'), null, null, null, 'v1:q45hhhhhhhhhhhhhhhh');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000035a1","role":"authenticated"}';
insert into res select 'u1', public.appointment_hold(p_tenant_id => '11111111-1111-4111-8111-111111111135', p_staff_id => '51000000-0000-4000-8000-000000003501',
  p_appointment_type_id => '71000000-0000-4000-8000-000000003501', p_starts_at => pg_temp.slot(8, '10:00'));
reset role;
-- Even with a conversation id forced onto a person's visit, the receptionist's confirm refuses it.
update public.appointments set source_conversation_id = 'conv-q45-user' where id = (select (j ->> 'id')::uuid from res where k = 'u1');
set local role service_role;
insert into res select 'r1', public.appointment_confirm_voice_service('11111111-1111-4111-8111-111111111135', 'conv-q45-other', (select (j ->> 'id')::uuid from res where k = 'h5'));
insert into res select 'r2', public.appointment_confirm_voice_service('11111111-1111-4111-8111-111111111135', 'conv-q45-user', (select (j ->> 'id')::uuid from res where k = 'u1'));
insert into res select 'r3', public.appointment_confirm_voice_service('22222222-2222-4222-8222-222222222235', 'conv-q45-c', (select (j ->> 'id')::uuid from res where k = 'h5'));
insert into res select 'r4', public.appointment_confirm_voice_service('33333333-3333-4333-8333-333333333335', 'conv-q45-c', (select (j ->> 'id')::uuid from res where k = 'h5'));
reset role;
select is((select j ->> 'error' from res where k = 'r1'), 'not_found', 'a visit from another conversation is not_found');
select is((select j ->> 'error' from res where k = 'r2'), 'not_found', 'a visit a person made is not_found, whatever its conversation id');
select is((select j ->> 'error' from res where k = 'r3'), 'not_found', 'cross-tenant: another business''s id with this conversation is not_found');
select is((select j ->> 'error' from res where k = 'r4'), 'not_found', 'a suspended business is not_found');
select is((select status from public.appointments where id = (select (j ->> 'id')::uuid from res where k = 'h5')), 'held', 'none of the refusals changed the visit');
select is((select status from public.appointments where id = (select (j ->> 'id')::uuid from res where k = 'u1')), 'held', 'nor the person''s visit');

-- ------------------------------------------------------------ appointment_confirm is the same for a member
set local role authenticated;
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000035b1","role":"authenticated"}';
select is(public.appointment_confirm('11111111-1111-4111-8111-111111111135', (select (j ->> 'id')::uuid from res where k = 'u1')), '{"error": "not_found"}'::jsonb, 'a member of another business: not_found');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000035a1","role":"authenticated"}';
select is(public.appointment_confirm('11111111-1111-4111-8111-111111111135', (select (j ->> 'id')::uuid from res where k = 'u1')) ->> 'status', 'confirmed', 'a member confirms a held visit');
select is(public.appointment_confirm('11111111-1111-4111-8111-111111111135', (select (j ->> 'id')::uuid from res where k = 'u1')) ->> 'replayed', 'true', 'and a second confirm is a replay');
reset role;
select is((select actor_kind || '/' || actor_user_id::text from public.audit_log where action = 'appointment.confirmed' and resource_id = (select j ->> 'id' from res where k = 'u1')),
  'user/a0000000-0000-4000-8000-0000000035a1', 'audit: the member is named, as before');
set local role anon;
select throws_ok($$select public.appointment_confirm('11111111-1111-4111-8111-111111111135', gen_random_uuid())$$, '42501', null, 'anon cannot call appointment_confirm');
reset role;

-- ------------------------------------------------------------ the tool name list
set local role service_role;
select is((select count(*)::int from public.tool_call_begin_service('11111111-1111-4111-8111-111111111135', 'conv-q45-t', 'check_availability', 'k1', 'en', null)), 1, 'tool_call_begin accepts check_availability');
select is((select count(*)::int from public.tool_call_begin_service('11111111-1111-4111-8111-111111111135', 'conv-q45-t', 'book_visit', 'k1', 'en', null)), 1, 'tool_call_begin accepts book_visit');
select throws_ok($$select * from public.tool_call_begin_service('11111111-1111-4111-8111-111111111135', 'conv-q45-t', 'nope', 'k1', 'en', null)$$, '22023', 'invalid_tool_call', 'and still refuses an unknown tool');
reset role;
select throws_ok($$insert into public.tool_calls (tenant_id, provider_conversation_id, tool, request_key, lang) values ('11111111-1111-4111-8111-111111111135', 'c', 'nope', 'k', 'en')$$, '23514', null, 'the table check refuses an unknown tool too');

-- ------------------------------------------------------------ the call row learns about its visits
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition) values
  ('ca000000-0000-4000-8000-000000003501', '11111111-1111-4111-8111-111111111135', 'conv-q45-a', 'completed', 'lead_captured'),
  ('ca000000-0000-4000-8000-000000003502', '11111111-1111-4111-8111-111111111135', 'conv-q45-b', 'completed', 'lead_captured');
set local role service_role;
insert into res select 'l1', to_jsonb(public.appointment_link_conversation_service('11111111-1111-4111-8111-111111111135', 'ca000000-0000-4000-8000-000000003501'));
insert into res select 'l2', to_jsonb(public.appointment_link_conversation_service('11111111-1111-4111-8111-111111111135', 'ca000000-0000-4000-8000-000000003502'));
reset role;
select is((select j from res where k = 'l1'), 'true'::jsonb, 'link answers true for a call of this business');
select is((select source_call_id from public.appointments where id = (select (j ->> 'id')::uuid from res where k = 'h3')), 'ca000000-0000-4000-8000-000000003501'::uuid, 'the confirmed visit points at its call');
select is((select disposition from public.calls where id = 'ca000000-0000-4000-8000-000000003501'), 'booked', 'a confirmed voice visit makes the call booked (over lead_captured)');
select is((select disposition from public.calls where id = 'ca000000-0000-4000-8000-000000003502'), 'booking_pending', 'a visit waiting for its calendar makes the call booking_pending');
select is((select count(*)::int from public.appointments where source_conversation_id = 'conv-q45-a' and source_call_id is null), 0, 'every visit of the conversation points at the call, the cancelled one too');
set local role service_role;
insert into res select 'l3', to_jsonb(public.appointment_link_conversation_service('11111111-1111-4111-8111-111111111135', 'ca000000-0000-4000-8000-000000003501'));
insert into res select 'l4', to_jsonb(public.appointment_link_conversation_service('22222222-2222-4222-8222-222222222235', 'ca000000-0000-4000-8000-000000003501'));
reset role;
select is((select disposition from public.calls where id = 'ca000000-0000-4000-8000-000000003501'), 'booked', 'a second run changes nothing');
select is((select j from res where k = 'l4'), 'false'::jsonb, 'cross-tenant: another business cannot link this call');

select lives_ok($$update public.appointments set source_conversation_id = repeat('x', 200) where id = (select (j ->> 'id')::uuid from res where k = 'h1')$$, 'a 200 character conversation id is the limit and is accepted');

-- A call row that exists before the hold (the call-ended event was processed first): the hold links the visit to it at once.
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition) values
  ('ca000000-0000-4000-8000-000000003503', '11111111-1111-4111-8111-111111111135', 'conv-q45-early', 'completed', 'lead_captured');
set local role service_role;
insert into res select 'early', public.appointment_hold_voice_service('11111111-1111-4111-8111-111111111135', 'conv-q45-early',
  '51000000-0000-4000-8000-000000003501', '71000000-0000-4000-8000-000000003501', pg_temp.slot(9, '10:00'), null, null, null, 'v1:q45zzzzzzzzzzzzzzzz');
reset role;
select is((select j ->> 'status' from res where k = 'early'), 'held', 'a hold on a conversation whose call row already exists succeeds');
select is((select source_call_id from public.appointments where id = (select (j ->> 'id')::uuid from res where k = 'early')), 'ca000000-0000-4000-8000-000000003503'::uuid, 'the hold links the visit to its call at once');

select * from finish();
rollback;
