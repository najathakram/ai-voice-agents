-- P58 follow-ups (migration 20261215100000): a member of business A cannot act on business B through pricing_rule_approve,
-- transfer_destination_save or customers_export_record; one approved price per service and start date; public.visits_booked.
-- Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(21);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000058a1', 'owner-a-p58@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000058b1', 'owner-b-p58@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000058b2', 'manager-b-p58@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11111111-1111-4111-8111-111111111158', 'p58-alpha', 'P58 Alpha (synthetic)', 'active', 'America/New_York'),
  ('22222222-2222-4222-8222-222222222258', 'p58-bravo', 'P58 Bravo (synthetic)', 'active', 'America/New_York');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111158', 'a0000000-0000-4000-8000-0000000058a1', 'owner', true),
  ('22222222-2222-4222-8222-222222222258', 'b0000000-0000-4000-8000-0000000058b1', 'owner', true),
  ('22222222-2222-4222-8222-222222222258', 'b0000000-0000-4000-8000-0000000058b2', 'manager', true);

-- Business A: a draft price and a live transfer number.
insert into public.pricing_rules (id, tenant_id, service_key, label, unit, min_cents, max_cents, valid_from, status) values
  ('d1000000-0000-4000-8000-000000005801', '11111111-1111-4111-8111-111111111158', 'roof-repair', 'Roof repair', 'visit', 10000, 20000, '2026-01-01', 'draft');
insert into public.transfer_destinations (id, tenant_id, label, phone_e164, active) values
  ('e1000000-0000-4000-8000-000000005801', '11111111-1111-4111-8111-111111111158', 'Front desk', '+15550158001', true);

-- ------------------------------------------------------------ grants
select is((select count(*)::int from information_schema.routine_privileges
           where routine_schema = 'public' and routine_name in ('pricing_rule_approve', 'transfer_destination_save', 'customers_export_record', 'visits_booked')
             and grantee in ('anon', 'PUBLIC')), 0, 'anon and public run none of the four');
select is((select count(*)::int from information_schema.routine_privileges
           where routine_schema = 'public' and routine_name in ('pricing_rule_approve', 'transfer_destination_save', 'customers_export_record', 'visits_booked')
             and grantee = 'authenticated' and privilege_type = 'EXECUTE'), 4, 'a signed-in member can run all four');

-- ------------------------------------------------------------ business B's owner acts on business A
set local role authenticated;
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000058b1","role":"authenticated"}';
select throws_ok($$select public.pricing_rule_approve('11111111-1111-4111-8111-111111111158', 'd1000000-0000-4000-8000-000000005801', now())$$,
  '42501', 'not_allowed', 'B owner cannot approve a price in A');
select throws_ok($$select public.pricing_rule_approve('22222222-2222-4222-8222-222222222258', 'd1000000-0000-4000-8000-000000005801', now())$$,
  'P0002', 'not_found', 'B owner cannot approve A''s rule by naming B');
select throws_ok($$select public.transfer_destination_save('11111111-1111-4111-8111-111111111158', 'Mine now', '+15550158002')$$,
  '42501', 'not_allowed', 'B owner cannot set A''s transfer number');
select is(public.visits_booked('11111111-1111-4111-8111-111111111158', now() - interval '1 day', now() + interval '1 day'), 0::bigint,
  'B owner counts none of A''s visits');
-- A save in B leaves A's number alone.
select isnt(public.transfer_destination_save('22222222-2222-4222-8222-222222222258', 'B desk', '+15550158003'), null, 'B owner saves B''s own number (control)');
reset role;
select is((select status from public.pricing_rules where id = 'd1000000-0000-4000-8000-000000005801'), 'draft', 'A''s rule is still a draft');
select is((select count(*)::int from public.transfer_destinations where tenant_id = '11111111-1111-4111-8111-111111111158' and active and phone_e164 = '+15550158001'), 1,
  'A''s transfer number is untouched');
select is((select count(*)::int from public.transfer_destinations where tenant_id = '11111111-1111-4111-8111-111111111158'), 1, 'nothing was added to A');

-- ------------------------------------------------------------ business B's manager exports A's customers
set local role authenticated;
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000058b2","role":"authenticated"}';
select is(public.customers_export_record('11111111-1111-4111-8111-111111111158', 'all', 1), '{"error": "not_found"}'::jsonb, 'B manager gets not_found for A');
select is(public.customers_export_record('22222222-2222-4222-8222-222222222258', 'all', 1), '{"ok": true}'::jsonb, 'B manager records B''s own export (control)');
reset role;
select is((select count(*)::int from public.audit_log where action = 'customers.exported' and tenant_id = '11111111-1111-4111-8111-111111111158'), 0, 'A has no export audit row');

-- ------------------------------------------------------------ one approved price per service and start date
select throws_ok($$insert into public.pricing_rules (tenant_id, service_key, label, unit, min_cents, max_cents, valid_from, status, approved_at)
  values ('11111111-1111-4111-8111-111111111158', 'gutters', 'Gutters', 'job', 100, 200, '2026-01-01', 'approved', now()),
         ('11111111-1111-4111-8111-111111111158', 'gutters', 'Gutters', 'job', 300, 400, '2026-01-01', 'approved', now())$$,
  '23505', null, 'two approved rules for one service and start date are refused');
select lives_ok($$insert into public.pricing_rules (tenant_id, service_key, label, unit, min_cents, max_cents, valid_from, status, approved_at)
  values ('11111111-1111-4111-8111-111111111158', 'gutters', 'Gutters', 'job', 100, 200, '2026-01-01', 'approved', now()),
         ('11111111-1111-4111-8111-111111111158', 'gutters', 'Gutters', 'job', 300, 400, '2026-02-01', 'approved', now()),
         ('22222222-2222-4222-8222-222222222258', 'gutters', 'Gutters', 'job', 300, 400, '2026-01-01', 'approved', now()),
         ('11111111-1111-4111-8111-111111111158', 'gutters', 'Gutters', 'job', 500, 600, '2026-01-01', 'retired', now())$$,
  'another start date, another business, or a retired rule is fine');
select lives_ok($$update public.pricing_rules set status = 'retired' where tenant_id = '11111111-1111-4111-8111-111111111158' and service_key = 'gutters' and valid_from = '2026-01-01' and status = 'approved'$$,
  'the approved rule retires');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000058a1","role":"authenticated"}';
select is(public.pricing_rule_approve('11111111-1111-4111-8111-111111111158', 'd1000000-0000-4000-8000-000000005801',
  (select updated_at from public.pricing_rules where id = 'd1000000-0000-4000-8000-000000005801')), true, 'the owner of A approves A''s rule');
reset role;
select is((select status from public.pricing_rules where id = 'd1000000-0000-4000-8000-000000005801'), 'approved', 'it is approved');

-- ------------------------------------------------------------ visits_booked: ever confirmed by the receptionist, in the window
insert into public.staff (id, tenant_id, name) values ('51000000-0000-4000-8000-000000005801', '11111111-1111-4111-8111-111111111158', 'P58 Alex');
insert into public.appointment_types (id, tenant_id, name, duration_minutes, min_lead_minutes, horizon_days) values
  ('71000000-0000-4000-8000-000000005801', '11111111-1111-4111-8111-111111111158', 'P58 visit', 30, 60, 30);
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, created_by_kind) values
  ('cc000000-0000-4000-8000-000000005801', '11111111-1111-4111-8111-111111111158', '51000000-0000-4000-8000-000000005801', '71000000-0000-4000-8000-000000005801',
   now() + interval '3 days', now() + interval '3 days' + interval '30 minutes', now() + interval '3 days', now() + interval '3 days' + interval '30 minutes', 'cancelled', 'receptionist'),
  ('cc000000-0000-4000-8000-000000005802', '11111111-1111-4111-8111-111111111158', '51000000-0000-4000-8000-000000005801', '71000000-0000-4000-8000-000000005801',
   now() + interval '4 days', now() + interval '4 days' + interval '30 minutes', now() + interval '4 days', now() + interval '4 days' + interval '30 minutes', 'confirmed', 'receptionist'),
  ('cc000000-0000-4000-8000-000000005803', '11111111-1111-4111-8111-111111111158', '51000000-0000-4000-8000-000000005801', '71000000-0000-4000-8000-000000005801',
   now() + interval '5 days', now() + interval '5 days' + interval '30 minutes', now() + interval '5 days', now() + interval '5 days' + interval '30 minutes', 'confirmed', 'user'),
  ('cc000000-0000-4000-8000-000000005804', '11111111-1111-4111-8111-111111111158', '51000000-0000-4000-8000-000000005801', '71000000-0000-4000-8000-000000005801',
   now() + interval '6 days', now() + interval '6 days' + interval '30 minutes', now() + interval '6 days', now() + interval '6 days' + interval '30 minutes', 'cancelled', 'receptionist');
-- 01: booked then cancelled (counts); 02: confirmed (counts); 03: made by a person (no); 04: cancelled, never confirmed, no audit row (no).
insert into public.audit_log (tenant_id, actor_kind, action, resource_type, resource_id) values
  ('11111111-1111-4111-8111-111111111158', 'service', 'appointment.confirmed', 'appointment', 'cc000000-0000-4000-8000-000000005801'),
  ('11111111-1111-4111-8111-111111111158', 'service', 'appointment.confirmed', 'appointment', 'cc000000-0000-4000-8000-000000005802'),
  ('11111111-1111-4111-8111-111111111158', 'user', 'appointment.confirmed', 'appointment', 'cc000000-0000-4000-8000-000000005803');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000058a1","role":"authenticated"}';
select is(public.visits_booked('11111111-1111-4111-8111-111111111158', now() - interval '1 day', now() + interval '1 day'), 2::bigint,
  'two visits were booked by the receptionist: the confirmed one and the one cancelled after it was confirmed');
select is(public.visits_booked('11111111-1111-4111-8111-111111111158', now() - interval '3 days', now() - interval '2 days'), 0::bigint, 'none created in an earlier window');
reset role;
select is((select count(*)::int from public.audit_log where action = 'customers.exported' and tenant_id = '11111111-1111-4111-8111-111111111158'), 0, 'reading the count wrote nothing');

select * from finish();
rollback;
