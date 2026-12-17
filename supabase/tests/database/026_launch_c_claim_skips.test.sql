-- Launch blocker Q03 (migration 20261213010000): the delivery claim skips a delivery whose person is no longer an active
-- member of that business, and an email alert waits at most 24 hours. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(17);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a1000000-0000-4000-8000-0000000000a1', 'owner@launch-c.synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a1000000-0000-4000-8000-0000000000a2', 'manager@launch-c.synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a1000000-0000-4000-8000-0000000000a3', 'removed@launch-c.synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a1000000-0000-4000-8000-0000000000a4', 'owner-c@launch-c.synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a1000000-0000-4000-8000-0000000000a5', 'owner-d@launch-c.synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a1000000-0000-4000-8000-0000000000a6', 'owner-e@launch-c.synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11000000-0000-4000-8000-0000000000a1', 'launchc-a', 'Launch C Alpha (synthetic)', 'active', 'America/New_York'),
  ('22000000-0000-4000-8000-0000000000b2', 'launchc-b', 'Launch C Bravo (synthetic)', 'active', 'America/Chicago'),
  ('33000000-0000-4000-8000-0000000000c3', 'launchc-c', 'Launch C Charlie (synthetic)', 'active', 'America/Chicago'),
  ('44000000-0000-4000-8000-0000000000d4', 'launchc-d', 'Launch C Delta (synthetic)', 'active', 'America/Chicago'),
  ('55000000-0000-4000-8000-0000000000e5', 'launchc-e', 'Launch C Echo (synthetic)', 'active', 'America/Chicago');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a2', 'manager', true),
  ('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a3', 'manager', true),
  ('22000000-0000-4000-8000-0000000000b2', 'a1000000-0000-4000-8000-0000000000a3', 'owner', true),
  ('33000000-0000-4000-8000-0000000000c3', 'a1000000-0000-4000-8000-0000000000a4', 'owner', true),
  ('44000000-0000-4000-8000-0000000000d4', 'a1000000-0000-4000-8000-0000000000a5', 'owner', true),
  ('55000000-0000-4000-8000-0000000000e5', 'a1000000-0000-4000-8000-0000000000a6', 'owner', true);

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
-- An email's age is its alert's age (notifications.created_at).
update public.notifications set created_at = now() - interval '25 hours'
  where id = (pg_temp.d('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a2', 'launchc-2')).notification_id;
update public.notifications set created_at = now() - interval '23 hours'
  where id = (pg_temp.d('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a1', 'launchc-2')).notification_id;
-- The same person is still an active owner of B.
select public.notify_service('22000000-0000-4000-8000-0000000000b2', 'usage_100', 'system', null, 'launchc-3');
-- Urgent calls with a verified phone and urgent email off: only a text is queued. A skipped urgent text queues a
-- fallback email (a trigger), created now whatever the age of the alert.
insert into public.member_text_phones (tenant_id, user_id, phone_e164, state, verified_at) values
  ('33000000-0000-4000-8000-0000000000c3', 'a1000000-0000-4000-8000-0000000000a4', '+15550170031', 'verified', now()),
  ('44000000-0000-4000-8000-0000000000d4', 'a1000000-0000-4000-8000-0000000000a5', '+15550170032', 'verified', now()),
  ('55000000-0000-4000-8000-0000000000e5', 'a1000000-0000-4000-8000-0000000000a6', '+15550170033', 'verified', now());
insert into public.notification_prefs (tenant_id, user_id, kind, email) values
  ('33000000-0000-4000-8000-0000000000c3', 'a1000000-0000-4000-8000-0000000000a4', 'urgent_call', false),
  ('44000000-0000-4000-8000-0000000000d4', 'a1000000-0000-4000-8000-0000000000a5', 'urgent_call', false),
  ('55000000-0000-4000-8000-0000000000e5', 'a1000000-0000-4000-8000-0000000000a6', 'urgent_call', false);
select public.notify_urgent_call_service('33000000-0000-4000-8000-0000000000c3', 'conv-lc-c', null, 'gas_smell', null);
select public.notify_urgent_call_service('44000000-0000-4000-8000-0000000000d4', 'conv-lc-d', null, 'gas_smell', null);
select public.notify_urgent_call_service('55000000-0000-4000-8000-0000000000e5', 'conv-lc-e', null, 'gas_smell', null);
-- C: the person is removed after the alert was raised. D: an active member, and the alert is two weeks old.
update public.memberships set active = false
  where tenant_id = '33000000-0000-4000-8000-0000000000c3' and user_id = 'a1000000-0000-4000-8000-0000000000a4';
update public.notifications set created_at = now() - interval '14 days' where tenant_id = '44000000-0000-4000-8000-0000000000d4';
update public.notification_deliveries set created_at = now() - interval '14 days' where tenant_id = '44000000-0000-4000-8000-0000000000d4';
-- E: an active member, and the alert is 7 hours old: past the 6 hour text limit, inside the 24 hour email limit.
update public.notifications set created_at = now() - interval '7 hours' where tenant_id = '55000000-0000-4000-8000-0000000000e5';
update public.notification_deliveries set created_at = now() - interval '7 hours' where tenant_id = '55000000-0000-4000-8000-0000000000e5';
-- A verify code waiting for the removed person.
insert into public.notification_deliveries (tenant_id, user_id, kind, channel, verify_code)
values ('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a3', 'verify_code', 'sms', '123456');

select is((pg_temp.d('11000000-0000-4000-8000-0000000000a1', 'a1000000-0000-4000-8000-0000000000a3', 'launchc-1')).status, 'waiting',
  'setup: the removed person still holds a waiting alert');

create temp table got as select id from public.notification_deliveries_claim_service(100);
create temp table got2 as select id from public.notification_deliveries_claim_service(100);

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
select is((select count(*)::int from (select id from got union all select id from got2) g
            join public.notification_deliveries d on d.id = g.id where d.tenant_id = '33000000-0000-4000-8000-0000000000c3'), 0,
  'an urgent alert for a person removed since: nothing is claimed for them, now or on the next claim, by text or email');
select results_eq(
  $$select channel, status, skip_reason from public.notification_deliveries
     where tenant_id = '33000000-0000-4000-8000-0000000000c3' order by channel$$,
  $$values ('email'::text, 'skipped'::text, 'not_a_member'::text), ('sms'::text, 'skipped'::text, 'not_a_member'::text)$$,
  'the text and the fallback email queued for the removed person are both skipped as not_a_member');
select is((select count(*)::int from (select id from got union all select id from got2) g
            join public.notification_deliveries d on d.id = g.id where d.tenant_id = '44000000-0000-4000-8000-0000000000d4'), 0,
  'a two-week-old urgent text for an active member sends nothing, now or on the next claim');
select results_eq(
  $$select channel, status, skip_reason from public.notification_deliveries
     where tenant_id = '44000000-0000-4000-8000-0000000000d4' order by channel$$,
  $$values ('email'::text, 'skipped'::text, 'too_late'::text), ('sms'::text, 'skipped'::text, 'too_late'::text)$$,
  'the old text and the fallback email it queued both end skipped as too_late, none left waiting');
select results_eq(
  $$select channel, status, skip_reason from public.notification_deliveries
     where tenant_id = '55000000-0000-4000-8000-0000000000e5' order by channel$$,
  $$values ('email'::text, 'sending'::text, null::text), ('sms'::text, 'skipped'::text, 'too_late'::text)$$,
  'a 7-hour-old urgent text for an active member is skipped, and the fallback email it queued is claimed (24 hour limit, by the alert''s age)');
select ok(has_function_privilege('service_role', 'public.notification_deliveries_claim_service(integer, text[])', 'execute')
      and not has_function_privilege('authenticated', 'public.notification_deliveries_claim_service(integer, text[])', 'execute')
      and not has_function_privilege('anon', 'public.notification_deliveries_claim_service(integer, text[])', 'execute'),
  'only the service role can still run the claim');
select ok((select prosecdef and 'search_path=""' = any(proconfig) from pg_proc
            where oid = 'public.notification_deliveries_claim_service(integer, text[])'::regprocedure),
  'the claim is still security definer with an empty search_path');

select * from finish();
rollback;
