-- Launch blocker Q20 (migration 20261213050100): a call that ended without a lead and is booked later (a visit from it is
-- confirmed after the call was ingested) still gets its customer job. Set up through the real writes: link_call_contact
-- (the inbox worker) and appointment_hold / appointment_confirm (what turns the call "booked"). Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(6);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a2000000-0000-4000-8000-0000000000a1', 'owner@launch-e.synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('12000000-0000-4000-8000-0000000000a1', 'launche-a', 'Launch E Alpha (synthetic)', 'active', 'America/New_York');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('12000000-0000-4000-8000-0000000000a1', 'a2000000-0000-4000-8000-0000000000a1', 'owner', true);
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name, status) values
  ('a3000000-0000-4000-8000-0000000000a1', '12000000-0000-4000-8000-0000000000a1', 'proj_e', 'agent_e', 'launche-receptionist', 'active');
-- The call as ingested: nothing was captured, so its disposition is unknown and no job is opened for it.
insert into public.calls (id, tenant_id, agent_id, provider_conversation_id, status, disposition, follow_up_status, caller_e164) values
  ('c3000000-0000-4000-8000-0000000000a1', '12000000-0000-4000-8000-0000000000a1', 'a3000000-0000-4000-8000-0000000000a1',
   'conv_launche-1', 'completed', 'unknown', 'none', '+15550190001'),
  ('c3000000-0000-4000-8000-0000000000a2', '12000000-0000-4000-8000-0000000000a1', 'a3000000-0000-4000-8000-0000000000a1',
   'conv_launche-2', 'completed', 'unknown', 'none', '+15550190002');

set local role service_role;
select public.link_call_contact('12000000-0000-4000-8000-0000000000a1', 'c3000000-0000-4000-8000-0000000000a1');
select public.link_call_contact('12000000-0000-4000-8000-0000000000a1', 'c3000000-0000-4000-8000-0000000000a2');
reset role;
select is((select count(*)::int from public.leads where tenant_id = '12000000-0000-4000-8000-0000000000a1'), 0,
  'an unknown call opens no job when it is ingested');

set local role authenticated;
set local request.jwt.claims = '{"sub":"a2000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select public.business_hours_set('12000000-0000-4000-8000-0000000000a1',
  '[{"weekday":0,"opens":"08:00","closes":"18:00"},{"weekday":1,"opens":"08:00","closes":"18:00"},{"weekday":2,"opens":"08:00","closes":"18:00"},
    {"weekday":3,"opens":"08:00","closes":"18:00"},{"weekday":4,"opens":"08:00","closes":"18:00"},{"weekday":5,"opens":"08:00","closes":"18:00"},
    {"weekday":6,"opens":"08:00","closes":"18:00"}]');
create temp table res (k text primary key, j jsonb);
grant all on res to public;
insert into res select 's', public.staff_save('12000000-0000-4000-8000-0000000000a1', null, 'Alex Lead', null, 'blue', null);
insert into res select 't', public.appointment_type_save('12000000-0000-4000-8000-0000000000a1', null, 'Quick look', 30, 0, 0, 0, 30);
-- Visits from the two calls, a few days out (a time in the tenant's zone, so the file does not age).
insert into res select 'h1', public.appointment_hold(p_tenant_id => '12000000-0000-4000-8000-0000000000a1',
  p_staff_id => (select (j ->> 'id')::uuid from res where k = 's'), p_appointment_type_id => (select (j ->> 'id')::uuid from res where k = 't'),
  p_starts_at => (date_trunc('day', now() at time zone 'America/New_York') + interval '3 days' + time '10:00') at time zone 'America/New_York',
  p_contact_id => (select contact_id from public.calls where id = 'c3000000-0000-4000-8000-0000000000a1'),
  p_source_call_id => 'c3000000-0000-4000-8000-0000000000a1');
insert into res select 'h2', public.appointment_hold(p_tenant_id => '12000000-0000-4000-8000-0000000000a1',
  p_staff_id => (select (j ->> 'id')::uuid from res where k = 's'), p_appointment_type_id => (select (j ->> 'id')::uuid from res where k = 't'),
  p_starts_at => (date_trunc('day', now() at time zone 'America/New_York') + interval '3 days' + time '13:00') at time zone 'America/New_York',
  p_contact_id => (select contact_id from public.calls where id = 'c3000000-0000-4000-8000-0000000000a2'),
  p_source_call_id => 'c3000000-0000-4000-8000-0000000000a2');
select is((select count(*)::int from public.leads where tenant_id = '12000000-0000-4000-8000-0000000000a1'), 0, 'a visit held but not confirmed opens no job');
select is(public.appointment_confirm('12000000-0000-4000-8000-0000000000a1', (select (j ->> 'id')::uuid from res where k = 'h1')) ->> 'status', 'confirmed',
  'the visit is confirmed');
reset role;
select is((select disposition from public.calls where id = 'c3000000-0000-4000-8000-0000000000a1'), 'booked', 'and the call is booked');
select is((select count(*)::int from public.leads where tenant_id = '12000000-0000-4000-8000-0000000000a1'
           and source_call_id = 'c3000000-0000-4000-8000-0000000000a1'), 1, 'a booked call has its customer job');
select is((select count(*)::int from public.leads where tenant_id = '12000000-0000-4000-8000-0000000000a1'), 1, 'and the other call, not booked, has none');

select * from finish();
rollback;
