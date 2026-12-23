-- Q165: merging two customers moves the hidden one's visits to the kept one, and undoing it moves exactly those back.
-- Visits are booked through appointment_hold and appointment_confirm. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(19);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000058a1', 'owner-a-q165@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000058a2', 'staff-a-q165@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000058b1', 'owner-b-q165@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11111111-1111-4111-8111-111111111158', 'q165-alpha', 'Q165 Alpha (synthetic)', 'active', 'America/New_York'),
  ('22222222-2222-4222-8222-222222222258', 'q165-bravo', 'Q165 Bravo (synthetic)', 'active', 'America/New_York');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111158', 'a0000000-0000-4000-8000-0000000058a1', 'owner', true),
  ('11111111-1111-4111-8111-111111111158', 'a0000000-0000-4000-8000-0000000058a2', 'staff', true),
  ('22222222-2222-4222-8222-222222222258', 'b0000000-0000-4000-8000-0000000058b1', 'owner', true);
insert into public.staff (id, tenant_id, name) values
  ('51000000-0000-4000-8000-000000005801', '11111111-1111-4111-8111-111111111158', 'Q165 Alex'),
  ('51000000-0000-4000-8000-000000005802', '11111111-1111-4111-8111-111111111158', 'Q165 Blair');
insert into public.appointment_types (id, tenant_id, name, duration_minutes, min_lead_minutes, horizon_days) values
  ('71000000-0000-4000-8000-000000005801', '11111111-1111-4111-8111-111111111158', 'Q165 visit', 30, 0, 30);
insert into public.business_hours (tenant_id, weekday, opens, closes)
  select '11111111-1111-4111-8111-111111111158', d, '08:00', '18:00' from generate_series(0, 6) d;
insert into public.contacts (id, tenant_id, name) values
  ('c0000000-0000-4000-8000-000000005801', '11111111-1111-4111-8111-111111111158', 'Hidden'),
  ('c0000000-0000-4000-8000-000000005802', '11111111-1111-4111-8111-111111111158', 'Kept'),
  ('c0000000-0000-4000-8000-000000005803', '11111111-1111-4111-8111-111111111158', 'Someone else'),
  ('c0000000-0000-4000-8000-000000005804', '11111111-1111-4111-8111-111111111158', 'Old record hidden'),
  ('c0000000-0000-4000-8000-000000005805', '11111111-1111-4111-8111-111111111158', 'Old record kept'),
  ('c0000000-0000-4000-8000-0000000058b1', '22222222-2222-4222-8222-222222222258', 'Other business');
insert into public.leads (id, tenant_id, contact_id, stage) values
  ('e1000000-0000-4000-8000-000000005801', '11111111-1111-4111-8111-111111111158', 'c0000000-0000-4000-8000-000000005801', 'new');
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition, contact_id) values
  ('ca000000-0000-4000-8000-000000005801', '11111111-1111-4111-8111-111111111158', 'conv-q165', 'completed', 'info_only', 'c0000000-0000-4000-8000-000000005801');

create function pg_temp.ta() returns uuid language sql immutable as $f$ select '11111111-1111-4111-8111-111111111158'::uuid $f$;
-- A contact of this file by the last digit of its id.
create function pg_temp.c(p_n integer) returns uuid language sql immutable as $f$ select ('c0000000-0000-4000-8000-00000000580' || p_n)::uuid $f$;
create temp table ids (k text primary key, v uuid);
grant all on ids to authenticated;
create function pg_temp.id(p_k text) returns uuid language sql stable as $f$ select v from ids where k = p_k $f$;
-- Holds and confirms a visit N days from now; answers the status it ends in.
create function pg_temp.book(p_k text, p_staff integer, p_hhmm text, p_contact uuid, p_lead uuid default null, p_call uuid default null)
  returns text language plpgsql as $f$
declare
  v_res jsonb;
begin
  v_res := public.appointment_hold(pg_temp.ta(), ('51000000-0000-4000-8000-00000000580' || p_staff)::uuid,
    '71000000-0000-4000-8000-000000005801',
    (date_trunc('day', now() at time zone 'America/New_York') + interval '3 days' + p_hhmm::time) at time zone 'America/New_York',
    p_contact, p_lead, p_call);
  insert into ids values (p_k, (v_res ->> 'id')::uuid);
  return public.appointment_confirm(pg_temp.ta(), (v_res ->> 'id')::uuid) ->> 'status';
end;
$f$;
-- "visit=customer" for every visit of the business, by visit key.
create function pg_temp.who() returns text language sql stable as $f$
  select string_agg(i.k || '=' || right(a.contact_id::text, 1), ' ' order by i.k)
  from ids i join public.appointments a on a.id = i.v $f$;
grant execute on function pg_temp.ta(), pg_temp.c(integer), pg_temp.id(text), pg_temp.book(text, integer, text, uuid, uuid, uuid), pg_temp.who() to authenticated;

set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000058a1","role":"authenticated"}';
-- v1 and v2 (on a job, from a call) and v5 are the hidden customer's; v3 is the kept one's from before the merge.
select is(concat_ws(' ',
    pg_temp.book('v1', 1, '09:00', pg_temp.c(1)),
    pg_temp.book('v2', 2, '09:00', pg_temp.c(1), 'e1000000-0000-4000-8000-000000005801', 'ca000000-0000-4000-8000-000000005801'),
    pg_temp.book('v3', 1, '10:00', pg_temp.c(2)),
    pg_temp.book('v5', 1, '11:00', pg_temp.c(1))),
  'confirmed confirmed confirmed confirmed', 'four visits are booked');

reset role;
create temp table before_merge as
  select (select count(*) from public.notification_events where tenant_id = pg_temp.ta()) as alerts,
         (select count(*) from public.caller_texts where tenant_id = pg_temp.ta()) as texts,
         (select count(*) from public.contact_events where tenant_id = pg_temp.ta()) as lines,
         (select jsonb_agg(to_jsonb(a) - 'contact_id' - 'updated_at' order by a.id) from public.appointments a
          where a.tenant_id = pg_temp.ta()) as visits;

-- ------------------------------------------------------------ who may not merge
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000058a2","role":"authenticated"}';
select is(public.contact_merge(pg_temp.ta(), pg_temp.c(1), pg_temp.c(2)), false, 'staff role cannot merge');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000058b1","role":"authenticated"}';
select is(public.contact_merge(pg_temp.ta(), pg_temp.c(1), pg_temp.c(2)), false, 'another business cannot merge');
reset role;
select is(pg_temp.who(), 'v1=1 v2=1 v3=2 v5=1', 'the refused merges moved no visit');

-- ------------------------------------------------------------ merge
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000058a1","role":"authenticated"}';
select is(public.contact_merge(pg_temp.ta(), pg_temp.c(1), pg_temp.c(2)), true, 'owner merges');
select throws_ok($$select public.contact_merge(pg_temp.ta(), pg_temp.c(1), pg_temp.c(2))$$, '22023', null,
  'a customer already merged is refused');
reset role;
select is(pg_temp.who(), 'v1=2 v2=2 v3=2 v5=2', 'the visits moved to the kept customer');
select is((select meta -> 'appointment_ids' from public.contact_events where tenant_id = pg_temp.ta() and kind = 'merged'),
  (select to_jsonb(array_agg(v order by v)) from ids where k in ('v1', 'v2', 'v5')), 'the merge record holds the ids of the moved visits');
select results_eq(
  $$select (select count(*) from public.notification_events where tenant_id = pg_temp.ta()),
           (select count(*) from public.caller_texts where tenant_id = pg_temp.ta()),
           (select count(*) from public.contact_events where tenant_id = pg_temp.ta()),
           (select jsonb_agg(to_jsonb(a) - 'contact_id' - 'updated_at' order by a.id) from public.appointments a
            where a.tenant_id = pg_temp.ta())$$,
  $$select alerts, texts, lines + 1, visits from before_merge$$,
  'no alert, no text, no history line but the merge, and nothing else on a visit changed (so nothing to send to Google)');
select throws_ok($$update public.appointments set contact_id = 'c0000000-0000-4000-8000-0000000058b1' where id = pg_temp.id('v1')$$,
  '23503', null, 'a visit cannot name a customer of another business');

-- ------------------------------------------------------------ after the merge: cancel, book, move away
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000058a1","role":"authenticated"}';
select public.appointment_cancel(pg_temp.ta(), pg_temp.id('v1'), null);
select pg_temp.book('v4', 1, '12:00', pg_temp.c(2));
reset role;
select is((select contact_id from public.contact_events where tenant_id = pg_temp.ta() and kind = 'visit_cancelled'), pg_temp.c(2),
  'the cancellation is written on the kept customer');
update public.appointments set contact_id = pg_temp.c(3) where id = pg_temp.id('v5');

-- ------------------------------------------------------------ undo
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000058a2","role":"authenticated"}';
select is(public.contact_unmerge(pg_temp.ta(), pg_temp.c(1)), false, 'staff role cannot unmerge');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000058b1","role":"authenticated"}';
select is(public.contact_unmerge(pg_temp.ta(), pg_temp.c(1)), false, 'another business cannot unmerge');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000058a1","role":"authenticated"}';
select is(public.contact_unmerge(pg_temp.ta(), pg_temp.c(1)), true, 'owner unmerges');
reset role;
select is(pg_temp.who(), 'v1=1 v2=1 v3=2 v4=2 v5=3',
  'only the moved visits still on the kept customer went back');
select is((select contact_id from public.contact_events where tenant_id = pg_temp.ta() and kind = 'visit_cancelled'), pg_temp.c(1),
  'the cancellation written after the merge went back with its visit');
select is((select count(*)::int from public.contact_events where tenant_id = pg_temp.ta() and contact_id = pg_temp.c(2)
    and meta ->> 'appointment_id' in (pg_temp.id('v3')::text, pg_temp.id('v4')::text)), 2,
  'the lines of the visits booked on the kept customer stayed there');

-- ------------------------------------------------------------ a merge record from before visits moved
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000058a1","role":"authenticated"}';
select pg_temp.book('v6', 2, '10:00', pg_temp.c(4));
select public.contact_merge(pg_temp.ta(), pg_temp.c(4), pg_temp.c(5));
reset role;
update public.contact_events set meta = meta - 'appointment_ids' where tenant_id = pg_temp.ta() and meta ->> 'from_id' = pg_temp.c(4)::text;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000058a1","role":"authenticated"}';
select is(public.contact_unmerge(pg_temp.ta(), pg_temp.c(4)), true, 'a record with no visit ids undoes without error');
reset role;
select is((select contact_id from public.appointments where id = pg_temp.id('v6')), pg_temp.c(5), 'and leaves the visit where it is');

select * from finish();
rollback;
