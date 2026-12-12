-- Launch blocker Q03 (migration 20261213010000): the delivery claim skips a delivery whose person is no longer an active
-- member of that business, and an email alert waits at most 24 hours. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(12);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a1000000-0000-4000-8000-0000000000a1', 'owner@launch-c.synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a1000000-0000-4000-8000-0000000000a2', 'manager@launch-c.synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a1000000-0000-4000-8000-0000000000a3', 'removed@launch-c.synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11000000-0000-4000-8000-0000000000a1', 'launchc-a', 'Launch C Alpha (synthetic)', 'active', 'America/New_York'),
  ('22000000-0000-4000-8000-0000000000b2', 'launchc-b', 'Launch C Bravo (synthetic)', 'active', 'America/Chicago');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a2', 'manager', true),
  ('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a3', 'manager', true),
  ('22000000-0000-4000-8000-0000000000b2', 'a1000000-0000-4000-8000-0000000000a3', 'owner', true);

-- A delivery by business, person and event key.
create function pg_temp.d(p_tenant uuid, p_user uuid, p_key text) returns public.notification_deliveries language sql stable as $f$
  select d.* from public.notification_deliveries d
  join public.notifications n on n.tenant_id = d.tenant_id and n.id = d.notification_id
  join public.notification_events e on e.tenant_id = n.tenant_id and e.id = n.event_id
  where d.tenant_id = p_tenant and d.user_id = p_user and e.dedupe_key = p_key and d.channel = 'email';
$f$;

-- Three people in A hold an email alert; the third is then removed (inactive). Alpha: two more alerts, one old.
select public.notify_service('11000000-0000-4000-8000-0000000000a1', 'usage_100', 'system', null, 'launchc-1');
update public.memberships set active = false
  where tenant_id = '11000000-0000-4000-8000-0000000000a1' and user_id = 'a1000000-0000-4000-8000-0000000000a3';
select public.notify_service('11000000-0000-4000-8000-0000000000a1', 'usage_100', 'system', null, 'launchc-2');
update public.notification_deliveries set created_at = now() - interval '25 hours'
  where id = (pg_temp.d('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a2', 'launchc-2')).id;
update public.notification_deliveries set created_at = now() - interval '23 hours'
  where id = (pg_temp.d('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a1', 'launchc-2')).id;
-- The same person is still an active owner of B.
select public.notify_service('22000000-0000-4000-8000-0000000000b2', 'usage_100', 'system', null, 'launchc-3');
-- A verify code waiting for the removed person.
insert into public.notification_deliveries (tenant_id, user_id, kind, channel, verify_code)
values ('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a3', 'verify_code', 'sms', '123456');

select is((pg_temp.d('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a3', 'launchc-1')).status, 'waiting',
  'setup: the removed person still holds a waiting alert');

create temp table got as select id from public.notification_deliveries_claim_service(100);

select is((pg_temp.d('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a3', 'launchc-1')).status, 'skipped',
  'an alert for a person who is no longer an active member is skipped');
select is((pg_temp.d('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a3', 'launchc-1')).skip_reason, 'not_a_member',
  'with the reason not_a_member');
select is((select count(*)::int from got where id = (pg_temp.d('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a3', 'launchc-1')).id), 0,
  'and it is never claimed');
select results_eq(
  $$select status, skip_reason, verify_code from public.notification_deliveries
     where tenant_id = '11000000-0000-4000-8000-0000000000a1' and kind = 'verify_code'$$,
  $$values ('skipped'::text, 'not_a_member'::text, null::text)$$,
  'a verify code for a person who is no longer a member is skipped and its code is cleared');
select is((pg_temp.d('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a2', 'launchc-2')).skip_reason, 'too_late',
  'an email alert older than 24 hours is skipped as too_late');
select is((select count(*)::int from got where id = (pg_temp.d('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a2', 'launchc-2')).id), 0,
  'and it is never claimed');
select is((pg_temp.d('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a1', 'launchc-2')).status, 'sending',
  'an email alert 23 hours old for an active member is still claimed');
select is((pg_temp.d('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a2', 'launchc-1')).status, 'sending',
  'a fresh alert for an active member is claimed');
select is((pg_temp.d('22000000-0000-4000-8000-0000000000b2', 'a1000000-0000-4000-8000-0000000000a3', 'launchc-3')).status, 'sending',
  'the same person, active in another business, still gets that business''s alert');
select ok(has_function_privilege('service_role', 'public.notification_deliveries_claim_service(integer)', 'execute')
      and not has_function_privilege('authenticated', 'public.notification_deliveries_claim_service(integer)', 'execute')
      and not has_function_privilege('anon', 'public.notification_deliveries_claim_service(integer)', 'execute'),
  'only the service role can still run the claim');
select ok((select prosecdef and 'search_path=""' = any(proconfig) from pg_proc
            where oid = 'public.notification_deliveries_claim_service(integer)'::regprocedure),
  'the claim is still security definer with an empty search_path');

select * from finish();
rollback;
