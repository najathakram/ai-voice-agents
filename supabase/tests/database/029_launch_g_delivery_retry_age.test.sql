-- Launch blocker Q24 (migration 20261213070100): "Try again" refuses a delivery the claim would skip as too old: a text 6 hours
-- after its delivery, an email 24 hours after its alert. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(10);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a8000000-0000-4000-8000-0000000000a1', 'owner@launch-g-retry.synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('18000000-0000-4000-8000-0000000000a1', 'launchg-retry', 'Launch G Retry (synthetic)', 'active', 'America/New_York');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('18000000-0000-4000-8000-0000000000a1', 'a8000000-0000-4000-8000-0000000000a1', 'owner', true);

create function pg_temp.ta() returns uuid language sql immutable as $f$ select '18000000-0000-4000-8000-0000000000a1'::uuid $f$;
create function pg_temp.oa() returns uuid language sql immutable as $f$ select 'a8000000-0000-4000-8000-0000000000a1'::uuid $f$;

-- Four failed deliveries, each on its own alert.
--   1 email, alert 23 hours old, delivery new  : inside the 24 hour limit
--   2 email, alert 25 hours old, delivery new  : past it (an email is held to its ALERT: a fallback email is created late)
--   3 text,  alert and delivery 5 hours old    : inside the 6 hour limit
--   4 text,  alert and delivery 7 hours old    : past it
insert into public.notification_events (id, tenant_id, kind, subject_type, dedupe_key) values
  ('e8000000-0000-4000-8000-000000000001', pg_temp.ta(), 'payment_failed', 'system', 'g-retry-1'),
  ('e8000000-0000-4000-8000-000000000002', pg_temp.ta(), 'payment_failed', 'system', 'g-retry-2'),
  ('e8000000-0000-4000-8000-000000000003', pg_temp.ta(), 'payment_failed', 'system', 'g-retry-3'),
  ('e8000000-0000-4000-8000-000000000004', pg_temp.ta(), 'payment_failed', 'system', 'g-retry-4');
insert into public.notifications (id, tenant_id, event_id, user_id, created_at) values
  ('f8000000-0000-4000-8000-000000000001', pg_temp.ta(), 'e8000000-0000-4000-8000-000000000001', pg_temp.oa(), now() - interval '23 hours'),
  ('f8000000-0000-4000-8000-000000000002', pg_temp.ta(), 'e8000000-0000-4000-8000-000000000002', pg_temp.oa(), now() - interval '25 hours'),
  ('f8000000-0000-4000-8000-000000000003', pg_temp.ta(), 'e8000000-0000-4000-8000-000000000003', pg_temp.oa(), now() - interval '5 hours'),
  ('f8000000-0000-4000-8000-000000000004', pg_temp.ta(), 'e8000000-0000-4000-8000-000000000004', pg_temp.oa(), now() - interval '7 hours');
insert into public.notification_deliveries (id, tenant_id, notification_id, user_id, channel, status, created_at) values
  ('d8000000-0000-4000-8000-000000000001', pg_temp.ta(), 'f8000000-0000-4000-8000-000000000001', pg_temp.oa(), 'email', 'failed', now()),
  ('d8000000-0000-4000-8000-000000000002', pg_temp.ta(), 'f8000000-0000-4000-8000-000000000002', pg_temp.oa(), 'email', 'failed', now()),
  ('d8000000-0000-4000-8000-000000000003', pg_temp.ta(), 'f8000000-0000-4000-8000-000000000003', pg_temp.oa(), 'sms', 'failed', now() - interval '5 hours'),
  ('d8000000-0000-4000-8000-000000000004', pg_temp.ta(), 'f8000000-0000-4000-8000-000000000004', pg_temp.oa(), 'sms', 'failed', now() - interval '7 hours');

set local role authenticated;
set local request.jwt.claims = '{"sub":"a8000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.notification_delivery_retry(pg_temp.ta(), 'd8000000-0000-4000-8000-000000000001') ->> 'ok', 'true', 'an email whose alert is 23 hours old can be tried again');
select is(public.notification_delivery_retry(pg_temp.ta(), 'd8000000-0000-4000-8000-000000000002') ->> 'error', 'too_old', 'an email whose alert is 25 hours old is refused, though its delivery is new');
select is(public.notification_delivery_retry(pg_temp.ta(), 'd8000000-0000-4000-8000-000000000003') ->> 'ok', 'true', 'a text 5 hours old can be tried again');
select is(public.notification_delivery_retry(pg_temp.ta(), 'd8000000-0000-4000-8000-000000000004') ->> 'error', 'too_old', 'a text 7 hours old is refused');
select is(public.notification_delivery_retry(pg_temp.ta(), 'd8000000-0000-4000-8000-000000000001') ->> 'error', 'invalid_state', 'a delivery that is already waiting is still refused as before');
reset role;
set local request.jwt.claims = '';

select results_eq(
  $$select id::text, status from public.notification_deliveries where tenant_id = '18000000-0000-4000-8000-0000000000a1' order by id$$,
  $$values ('d8000000-0000-4000-8000-000000000001'::text, 'waiting'::text), ('d8000000-0000-4000-8000-000000000002', 'failed'),
           ('d8000000-0000-4000-8000-000000000003', 'waiting'), ('d8000000-0000-4000-8000-000000000004', 'failed')$$,
  'the two that were tried again wait to be sent; the two refused are left as they were');
select is((select count(*)::int from public.audit_log where action = 'notification.delivery_retried' and tenant_id = pg_temp.ta()), 2,
  'only the two accepted tries are audited, a refusal writes nothing');
select is((select attempts + coalesce(length(last_error_code), 0) from public.notification_deliveries where id = 'd8000000-0000-4000-8000-000000000002'), 0,
  'a refused delivery keeps its own counters');

-- What the claim does with them agrees: the two refused would be skipped, the two accepted are claimed.
create temp table got as select id from public.notification_deliveries_claim_service(100);
select is((select count(*)::int from got), 2, 'the claim takes exactly the two that were accepted');
select ok(has_function_privilege('authenticated', 'public.notification_delivery_retry(uuid, uuid)', 'execute')
      and not has_function_privilege('anon', 'public.notification_delivery_retry(uuid, uuid)', 'execute'),
  'Try again is still for signed-in members only');

select * from finish();
rollback;
