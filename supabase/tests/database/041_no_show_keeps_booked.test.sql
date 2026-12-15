-- Migration 20261215080000: a visit marked no show still counts as booked for its call; undoing keeps it; a cancelled visit does not.
-- Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(5);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000041a1', 'owner-a-ns@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11111111-1111-4111-8111-111111111141', 'ns-alpha', 'NS Alpha (synthetic)', 'active', 'America/New_York');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111141', 'a0000000-0000-4000-8000-0000000041a1', 'owner', true);
insert into public.staff (id, tenant_id, name) values
  ('51000000-0000-4000-8000-000000004101', '11111111-1111-4111-8111-111111111141', 'NS Alex');
insert into public.appointment_types (id, tenant_id, name, duration_minutes, min_lead_minutes, horizon_days) values
  ('71000000-0000-4000-8000-000000004101', '11111111-1111-4111-8111-111111111141', 'NS visit', 30, 60, 30);
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition) values
  ('ca000000-0000-4000-8000-000000004101', '11111111-1111-4111-8111-111111111141', 'conv-ns-a', 'completed', 'booked'),
  ('ca000000-0000-4000-8000-000000004102', '11111111-1111-4111-8111-111111111141', 'conv-ns-b', 'completed', 'booked');
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, created_by_kind, source_call_id) values
  ('cc000000-0000-4000-8000-000000004101', '11111111-1111-4111-8111-111111111141', '51000000-0000-4000-8000-000000004101', '71000000-0000-4000-8000-000000004101',
   now() - interval '1 day', now() - interval '1 day' + interval '30 minutes', now() - interval '1 day', now() - interval '1 day' + interval '30 minutes',
   'confirmed', 'user', 'ca000000-0000-4000-8000-000000004101'),
  ('cc000000-0000-4000-8000-000000004102', '11111111-1111-4111-8111-111111111141', '51000000-0000-4000-8000-000000004101', '71000000-0000-4000-8000-000000004101',
   now() + interval '3 days', now() + interval '3 days' + interval '30 minutes', now() + interval '3 days', now() + interval '3 days' + interval '30 minutes',
   'confirmed', 'user', 'ca000000-0000-4000-8000-000000004102');

set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000041a1","role":"authenticated"}';
select is(public.appointment_finish('11111111-1111-4111-8111-111111111141', 'cc000000-0000-4000-8000-000000004101', 'no_show') ->> 'status', 'no_show', 'the visit is marked no show');
reset role;
select is((select disposition from public.calls where id = 'ca000000-0000-4000-8000-000000004101'), 'booked', 'no show keeps the call booked');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000041a1","role":"authenticated"}';
select is(public.appointment_finish('11111111-1111-4111-8111-111111111141', 'cc000000-0000-4000-8000-000000004101', 'confirmed') ->> 'status', 'confirmed', 'the no show is undone');
reset role;
select is((select disposition from public.calls where id = 'ca000000-0000-4000-8000-000000004101'), 'booked', 'undo keeps the call booked');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000041a1","role":"authenticated"}';
select public.appointment_cancel('11111111-1111-4111-8111-111111111141', 'cc000000-0000-4000-8000-000000004102', null);
reset role;
select is((select disposition from public.calls where id = 'ca000000-0000-4000-8000-000000004102'), 'unknown', 'a cancelled visit still does not count');

select * from finish();
rollback;
