-- customer_list view (migration 0400, security_invoker): tenant isolation and the "current job" ordering rule of
-- ADR-004. Synthetic data only (555-01xx numbers).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(20);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-00000000000a', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-00000000000a', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('d0000000-0000-4000-8000-00000000000a', 'nobody@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11111111-1111-4111-8111-111111111111', 'alpha-builders', 'Alpha Builders (synthetic)', 'active', 'America/New_York'),
  ('22222222-2222-4222-8222-222222222222', 'bravo-roofing', 'Bravo Roofing (synthetic)', 'active', 'America/New_York');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000a', 'owner', true),
  ('22222222-2222-4222-8222-222222222222', 'b0000000-0000-4000-8000-00000000000a', 'owner', true);

insert into public.contacts (id, tenant_id, name, phone_e164, merged_into_id, merged_at) values
  ('c1000000-0000-4000-8000-0000000000a1', '11111111-1111-4111-8111-111111111111', 'Alpha Several Jobs', '+15550120001', null, null),
  ('c1000000-0000-4000-8000-0000000000a2', '11111111-1111-4111-8111-111111111111', 'Alpha No Jobs', '+15550120002', null, null),
  ('c1000000-0000-4000-8000-0000000000a3', '11111111-1111-4111-8111-111111111111', 'Alpha Merged Away', '+15550120003', 'c1000000-0000-4000-8000-0000000000a2', now()),
  ('c2000000-0000-4000-8000-0000000000b1', '22222222-2222-4222-8222-222222222222', 'Bravo One Job', '+15550120004', null, null);

-- Four jobs for the first contact. created_at: won oldest ... over newest.
-- today is the date in the tenant's zone, the way the view computes it.
create temp table t_today as select (now() at time zone 'America/New_York')::date as d;
grant select on t_today to public;
insert into public.leads (id, tenant_id, contact_id, stage, next_step, next_step_due, created_at)
select v.id::uuid, '11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-0000000000a1', v.stage, v.next_step, t.d + v.due, now() - v.age
from t_today t, (values
  ('e1000000-0000-4000-8000-000000000001', 'won',       'Closed, overdue',   -9, interval '4 days'),
  ('e1000000-0000-4000-8000-000000000002', 'contacted', 'Due later',          5, interval '3 days'),
  ('e1000000-0000-4000-8000-000000000003', 'new',       null,              null, interval '2 days'),
  ('e1000000-0000-4000-8000-000000000004', 'quoted',    'Overdue',          -3, interval '1 day')
) as v(id, stage, next_step, due, age);
insert into public.leads (id, tenant_id, contact_id, stage) values
  ('e2000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'c2000000-0000-4000-8000-0000000000b1', 'new');

-- ------------------------------------------------------------ anon
set local role anon;
select throws_ok($$select count(*) from public.customer_list$$, '42501', null, 'anon cannot read customer_list');
reset role;

-- ------------------------------------------------------------ a member of tenant A
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is((select count(*)::int from public.customer_list), 2, 'tenant A member sees two live tenant A customers');
select is((select count(*)::int from public.customer_list where tenant_id <> '11111111-1111-4111-8111-111111111111'), 0, 'tenant A member sees no other tenant rows');
select is((select count(*)::int from public.customer_list where name = 'Alpha Merged Away'), 0, 'a merged customer is not listed');
select is((select count(*)::int from public.customer_list where name = 'Bravo One Job'), 0, 'tenant B customer is invisible to tenant A');
select is((select lead_id from public.customer_list where name = 'Alpha No Jobs'), null, 'a customer with no job is listed with no current job');

-- Ordering rule. 1: an overdue open job beats a no-next-step job and a later one; closed jobs never count.
select is((select lead_id from public.customer_list where name = 'Alpha Several Jobs'), 'e1000000-0000-4000-8000-000000000004'::uuid, 'overdue open job is the current job');

-- 2: close the overdue one; a job with no next step beats one due later.
reset role;
update public.leads set stage = 'won' where id = 'e1000000-0000-4000-8000-000000000004';
set local role authenticated;
select is((select lead_id from public.customer_list where name = 'Alpha Several Jobs'), 'e1000000-0000-4000-8000-000000000003'::uuid, 'no next step beats a next step due later');

-- 3: with both having a next step, the one due soonest wins.
reset role;
update public.leads set next_step = 'Soon', next_step_due = (select d + 2 from t_today) where id = 'e1000000-0000-4000-8000-000000000003';
set local role authenticated;
select is((select lead_id from public.customer_list where name = 'Alpha Several Jobs'), 'e1000000-0000-4000-8000-000000000003'::uuid, 'next step due soonest wins');

-- 4: two overdue jobs: the one overdue longest wins.
reset role;
update public.leads set next_step_due = (select d - 2 from t_today) where id = 'e1000000-0000-4000-8000-000000000003';
update public.leads set next_step_due = (select d - 10 from t_today) where id = 'e1000000-0000-4000-8000-000000000002';
set local role authenticated;
select is((select lead_id from public.customer_list where name = 'Alpha Several Jobs'), 'e1000000-0000-4000-8000-000000000002'::uuid, 'the job overdue longest wins');

-- 5: a closed job never beats an open one, even with a next step overdue.
select is((select stage from public.customer_list where name = 'Alpha Several Jobs'), 'contacted', 'the current job is open');

-- 6: every job closed: the newest job.
reset role;
update public.leads set stage = 'lost' where contact_id = 'c1000000-0000-4000-8000-0000000000a1';
set local role authenticated;
select is((select lead_id from public.customer_list where name = 'Alpha Several Jobs'), 'e1000000-0000-4000-8000-000000000004'::uuid, 'with every job closed the newest job is current, whatever stale next steps they carry');

-- Mirror cases. 7: closed jobs with stale next steps never make a customer rank as overdue: the open job wins
-- even when it is planned for later and a closed job has an overdue step.
reset role;
update public.leads set stage = 'contacted', next_step = 'Planned', next_step_due = (select d + 7 from t_today)
  where id = 'e1000000-0000-4000-8000-000000000001';
set local role authenticated;
select is((select lead_id from public.customer_list where name = 'Alpha Several Jobs'), 'e1000000-0000-4000-8000-000000000001'::uuid, 'the only open job wins over closed jobs with overdue next steps');
-- 8: the stored next steps on closed jobs are kept, not cleared.
reset role;
select is((select count(*)::int from public.leads where contact_id = 'c1000000-0000-4000-8000-0000000000a1' and stage in ('won','lost') and next_step is not null), 3, 'closed jobs keep their stored next steps');
-- 9: every job closed again, newest job has no next step, an older one is overdue: the newest still wins.
update public.leads set stage = 'lost' where id = 'e1000000-0000-4000-8000-000000000001';
update public.leads set next_step = null, next_step_due = null where id = 'e1000000-0000-4000-8000-000000000004';
set local role authenticated;
select is((select lead_id from public.customer_list where name = 'Alpha Several Jobs'), 'e1000000-0000-4000-8000-000000000004'::uuid, 'every job closed, newest has no next step: newest still current');

-- ------------------------------------------------------------ a member of tenant B
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is((select count(*)::int from public.customer_list), 1, 'tenant B member sees exactly one customer');
select is((select name from public.customer_list), 'Bravo One Job', 'tenant B member sees only the tenant B customer');

-- ------------------------------------------------------------ a user with no membership
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is((select count(*)::int from public.customer_list), 0, 'a non-member sees no customers');
reset role;

select is((select reloptions::text from pg_class where oid = 'public.customer_list'::regclass), '{security_invoker=true}', 'the view is security_invoker');

select is((select indexdef from pg_indexes where schemaname = 'public' and tablename = 'contacts' and indexname = 'contacts_merged_into_idx'),
  'CREATE INDEX contacts_merged_into_idx ON public.contacts USING btree (tenant_id, merged_into_id) WHERE (merged_into_id IS NOT NULL)',
  'C2: merged-away numbers are found by an index on (tenant_id, merged_into_id), not a tenant-wide scan per row');

select * from finish();
rollback;
