-- P61 web push (migration 20261216200000_p61_push.sql): the per-device subscription table, its three RPCs, the fan-out
-- trigger that queues a `push` delivery, the claim's channel filter and the VAPID platform secret. Rows are written only
-- through the RPCs and the real notify path (L-038). One case per role (owner, manager, staff) plus cross-business
-- attempts (L-062). Synthetic data only. One transaction; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(58);

insert into auth.users (id, email, aud, role, raw_user_meta_data, email_confirmed_at) values
  ('f1000000-0000-4000-8000-0000000000a1', 'push-multi@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('f1000000-0000-4000-8000-0000000000a2', 'push-owner-x@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('f1000000-0000-4000-8000-0000000000a3', 'push-two-biz@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('f1000000-0000-4000-8000-0000000000a4', 'push-staff@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('f1000000-0000-4000-8000-0000000000a5', 'push-manager-nosub@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('f1000000-0000-4000-8000-0000000000a6', 'push-owner-d@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('f1000000-0000-4000-8000-0000000000a7', 'push-owner-e@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('f1000000-0000-4000-8000-0000000000a8', 'push-admin@synthetic.test', 'authenticated', 'authenticated', '{}', now());
insert into public.platform_admins (user_id) values ('f1000000-0000-4000-8000-0000000000a8');
insert into public.tenants (id, slug, name, status) values
  ('f2000000-0000-4000-8000-0000000000a1', 'push-a', 'Push Alpha (synthetic)', 'active'),
  ('f2000000-0000-4000-8000-0000000000b2', 'push-b', 'Push Bravo (synthetic)', 'active'),
  ('f2000000-0000-4000-8000-0000000000c3', 'push-c', 'Push Charlie (synthetic)', 'active'),
  ('f2000000-0000-4000-8000-0000000000d4', 'push-d', 'Push Delta (synthetic)', 'active'),
  ('f2000000-0000-4000-8000-0000000000e5', 'push-e', 'Push Echo (synthetic)', 'active'),
  ('f2000000-0000-4000-8000-0000000000f6', 'push-x', 'Push Xray (synthetic)', 'active'),
  ('f2000000-0000-4000-8000-0000000000a7', 'push-y', 'Push Yankee (synthetic)', 'active');
-- a1: owner of A, manager of B, staff of C. a2: owner of X. a3: owner of A... no: owner of Y and Z-like (B2 below).
insert into public.memberships (tenant_id, user_id, role, active) values
  ('f2000000-0000-4000-8000-0000000000a1', 'f1000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('f2000000-0000-4000-8000-0000000000b2', 'f1000000-0000-4000-8000-0000000000a1', 'manager', true),
  ('f2000000-0000-4000-8000-0000000000c3', 'f1000000-0000-4000-8000-0000000000a1', 'staff', true),
  ('f2000000-0000-4000-8000-0000000000f6', 'f1000000-0000-4000-8000-0000000000a2', 'owner', true),
  ('f2000000-0000-4000-8000-0000000000a7', 'f1000000-0000-4000-8000-0000000000a3', 'owner', true),
  ('f2000000-0000-4000-8000-0000000000c3', 'f1000000-0000-4000-8000-0000000000a3', 'manager', true),
  ('f2000000-0000-4000-8000-0000000000a1', 'f1000000-0000-4000-8000-0000000000a4', 'staff', true),
  ('f2000000-0000-4000-8000-0000000000a1', 'f1000000-0000-4000-8000-0000000000a5', 'manager', true),
  ('f2000000-0000-4000-8000-0000000000d4', 'f1000000-0000-4000-8000-0000000000a6', 'owner', true),
  ('f2000000-0000-4000-8000-0000000000e5', 'f1000000-0000-4000-8000-0000000000a7', 'owner', true);

create function pg_temp.ta() returns uuid language sql immutable as $f$ select 'f2000000-0000-4000-8000-0000000000a1'::uuid $f$;
create function pg_temp.tb() returns uuid language sql immutable as $f$ select 'f2000000-0000-4000-8000-0000000000b2'::uuid $f$;
create function pg_temp.tc() returns uuid language sql immutable as $f$ select 'f2000000-0000-4000-8000-0000000000c3'::uuid $f$;
create function pg_temp.td() returns uuid language sql immutable as $f$ select 'f2000000-0000-4000-8000-0000000000d4'::uuid $f$;
create function pg_temp.te() returns uuid language sql immutable as $f$ select 'f2000000-0000-4000-8000-0000000000e5'::uuid $f$;
create function pg_temp.tx() returns uuid language sql immutable as $f$ select 'f2000000-0000-4000-8000-0000000000f6'::uuid $f$;
create function pg_temp.ty() returns uuid language sql immutable as $f$ select 'f2000000-0000-4000-8000-0000000000a7'::uuid $f$;
create function pg_temp.u(n int) returns uuid language sql immutable as $f$ select ('f1000000-0000-4000-8000-0000000000a' || n)::uuid $f$;
create function pg_temp.as_user(n int) returns void language sql as $f$
  select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u(n), 'role', 'authenticated')::text, true)
$f$;
create function pg_temp.ep(n text) returns text language sql immutable as $f$ select 'https://fcm.googleapis.com/fcm/send/synthetic-' || n $f$;
-- Reads as the database owner.
create function pg_temp.subs(p_user uuid, p_tenant uuid default null) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.push_subscriptions where user_id = p_user and (p_tenant is null or tenant_id = p_tenant);
$f$;
create function pg_temp.subs_ep(p_endpoint text) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.push_subscriptions where endpoint = p_endpoint;
$f$;
create function pg_temp.audit_n(p_action text, p_user uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where action = p_action and actor_user_id = p_user;
$f$;
-- Deliveries of one channel for one business and person.
create function pg_temp.dn(p_channel text, p_tenant uuid, p_user uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.notification_deliveries where channel = p_channel and tenant_id = p_tenant and user_id = p_user;
$f$;
create function pg_temp.dstate(p_channel text, p_tenant uuid) returns text language sql security definer set search_path = '' as $f$
  select coalesce(status || '/' || coalesce(skip_reason, '-'), 'none') from public.notification_deliveries where channel = p_channel and tenant_id = p_tenant;
$f$;
grant execute on function pg_temp.as_user(int), pg_temp.ep(text), pg_temp.u(int), pg_temp.subs(uuid, uuid), pg_temp.subs_ep(text),
  pg_temp.audit_n(text, uuid), pg_temp.dn(text, uuid, uuid), pg_temp.dstate(text, uuid),
  pg_temp.ta(), pg_temp.tb(), pg_temp.tc(), pg_temp.td(), pg_temp.te(), pg_temp.tx(), pg_temp.ty() to public;
create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated;

-- ------------------------------------------------------------ shape and privileges
select is((select relrowsecurity from pg_class where oid = 'public.push_subscriptions'::regclass), true, 'push_subscriptions has RLS on');
select is(has_table_privilege('authenticated', 'public.push_subscriptions', 'select') or has_table_privilege('anon', 'public.push_subscriptions', 'select')
          or has_table_privilege('authenticated', 'public.push_subscriptions', 'insert') or has_table_privilege('authenticated', 'public.push_subscriptions', 'delete'),
          false, 'neither anon nor a signed-in user has any grant on the table (endpoint and keys are bearer capabilities)');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
           and p.proname in ('push_subscription_set', 'push_subscription_delete', 'push_subscription_detail_set')
           and p.prosecdef and p.proconfig = array['search_path=""']), 3, 'the three RPCs are SECURITY DEFINER with an empty search_path');
select is(has_function_privilege('anon', 'public.push_subscription_set(text, text, text)', 'execute')
          or has_function_privilege('anon', 'public.push_subscription_delete(text)', 'execute')
          or has_function_privilege('anon', 'public.push_subscription_detail_set(text, boolean)', 'execute'), false, 'anon can run none of them');
select is(has_function_privilege('authenticated', 'private.notifications_push_row()', 'execute'), false, 'the trigger function is not callable by members');
select is((select count(*)::int from pg_policies where tablename = 'push_subscriptions'), 0, 'and the table has no policy');

set local role authenticated;
select pg_temp.as_user(1);
select throws_ok($$select count(*) from public.push_subscriptions$$, '42501', null, 'authenticated cannot select the table');
select set_config('request.jwt.claims', '', true);
select throws_ok($$select public.push_subscription_set('https://fcm.googleapis.com/fcm/send/x', 'AAAA', 'BBBB')$$, '42501', null, 'with no session the set is refused');
select throws_ok($$select public.push_subscription_delete('https://fcm.googleapis.com/fcm/send/x')$$, '42501', null, 'and so is the delete');

-- ------------------------------------------------------------ set: owner of A, manager of B, staff of C
select pg_temp.as_user(1);
select is(public.push_subscription_set(pg_temp.ep('e1'), 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', 'tBHItJI5svbpez7KI4CCXg') ->> 'ok',
  'true', 'set by someone who leads two businesses succeeds');
reset role;
select is(pg_temp.subs(pg_temp.u(1)), 2, 'set writes one row per active owner or manager membership (A and B)');
select is(pg_temp.subs(pg_temp.u(1), pg_temp.tc()), 0, 'and none for the business where the person is staff (C)');
select is(pg_temp.audit_n('notification.push_on', pg_temp.u(1)), 2, 'audit: one push_on per new row');

-- the same call again (page load): no second audit row, no second row
set local role authenticated;
select pg_temp.as_user(1);
select public.push_subscription_set(pg_temp.ep('e1'), 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', 'tBHItJI5svbpez7KI4CCXg');
reset role;
select is(pg_temp.audit_n('notification.push_on', pg_temp.u(1)), 2, 're-calling set with the same endpoint writes no second audit row');
select is(pg_temp.subs(pg_temp.u(1)), 2, 'and no second row');

-- staff only
set local role authenticated;
select pg_temp.as_user(4);
select is(public.push_subscription_set(pg_temp.ep('s1'), 'AAAA', 'BBBB') ->> 'error', 'forbidden', 'set by a staff-only member is forbidden');
reset role;
select is(pg_temp.subs(pg_temp.u(4)) + pg_temp.audit_n('notification.push_on', pg_temp.u(4)), 0, 'with no row and no audit row');

-- invalid endpoints and keys
set local role authenticated;
select pg_temp.as_user(1);
select is((select count(*)::int from unnest(array[
    'http://fcm.googleapis.com/fcm/send/x',
    'https://user:pw@fcm.googleapis.com/fcm/send/x',
    'https://fcm.googleapis.com.evil.example/fcm/send/x',
    'https://fcm.googleapis.com:8443/fcm/send/x',
    'https://127.0.0.1/fcm/send/x',
    'https://push.evil.example/fcm/send/x']) e
  where public.push_subscription_set(e, 'AAAA', 'BBBB') ->> 'error' = 'invalid'), 6,
  'set refuses http, userinfo, suffix, port, IP-literal and unknown-host endpoints');
select is(public.push_subscription_set(pg_temp.ep('bad-key'), 'not base64!', 'BBBB') ->> 'error', 'invalid', 'a malformed key is refused');
select is(public.push_subscription_set(null, 'AAAA', 'BBBB') ->> 'error', 'invalid', 'a null endpoint is refused');
reset role;
select is(pg_temp.subs_ep(pg_temp.ep('bad-key')), 0, 'a refused set leaves nothing behind');
select throws_ok($$insert into public.push_subscriptions (tenant_id, user_id, endpoint, p256dh, auth)
  values ('f2000000-0000-4000-8000-0000000000a1', 'f1000000-0000-4000-8000-0000000000a1', 'https://evil.example/x', 'AAAA', 'BBBB')$$,
  '23514', null, 'even the service role cannot store another host: the table CHECK refuses it');

-- ------------------------------------------------------------ takeover: another person on the same device
set local role authenticated;
select pg_temp.as_user(2);
select is(public.push_subscription_set(pg_temp.ep('e1'), 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', 'tBHItJI5svbpez7KI4CCXg') ->> 'ok',
  'true', 'the owner of X sets the endpoint that the multi-business person held');
reset role;
select is(pg_temp.subs(pg_temp.u(1)), 0, 'set by the owner of X removes the first person''s rows for the same endpoint in every business');
select is(pg_temp.subs(pg_temp.u(2), pg_temp.tx()), 1, 'and the new person holds it');
select is((select count(*)::int from public.audit_log where action = 'notification.push_off' and metadata ->> 'reason' = 'taken_over' and actor_user_id = pg_temp.u(2)), 2,
  'audit: taken_over once per removed row');
select is((select count(*)::int from public.audit_log where action like 'notification.push%' and (metadata::text like '%fcm.googleapis%' or metadata::text like '%BNcRdre%' or metadata::text like '%tBHItJ%')), 0,
  'no audit row holds the endpoint or a key');

-- the same person in two businesses keeps both rows when they set again
set local role authenticated;
select pg_temp.as_user(3);
select public.push_subscription_set(pg_temp.ep('two'), 'AAAA', 'BBBB');
select public.push_subscription_set(pg_temp.ep('two'), 'AAAA', 'BBBB');
reset role;
select is(pg_temp.subs(pg_temp.u(3)), 2, 'set does not remove the person''s own rows in another business (Y owner, C manager)');

-- newest five per member per business
set local role authenticated;
select pg_temp.as_user(3);
select public.push_subscription_set(pg_temp.ep('n' || i), 'AAAA', 'BBBB') from generate_series(1, 6) i;
reset role;
select is(pg_temp.subs(pg_temp.u(3), pg_temp.ty()), 5, 'set keeps the newest 5 devices per member per business');
select is(pg_temp.subs_ep(pg_temp.ep('two')), 0, 'and the oldest was the one dropped (the earlier device)');

-- detail switch: per device, off by default, applies to the person''s rows for that endpoint
set local role authenticated;
select pg_temp.as_user(3);
select is(public.push_subscription_set(pg_temp.ep('n6'), 'AAAA', 'BBBB') ->> 'show_caller', 'false', 'show caller on the lock screen is off by default');
select is(public.push_subscription_detail_set(pg_temp.ep('n6'), true) ->> 'ok', 'true', 'the owner of Y can turn it on for this device');
select is(public.push_subscription_set(pg_temp.ep('n6'), 'AAAA', 'BBBB') ->> 'show_caller', 'true', 'and set reports it back on the next page load');
select is(public.push_subscription_detail_set(pg_temp.ep('nobody'), true) ->> 'error', 'not_found', 'an endpoint the person does not hold changes nothing');
select pg_temp.as_user(2);
select is(public.push_subscription_detail_set(pg_temp.ep('n6'), false) ->> 'error', 'not_found', '[X] another person cannot change a device they do not hold');
reset role;
select is((select count(*)::int from public.push_subscriptions where endpoint = pg_temp.ep('n6') and show_caller), 2, 'both of the person''s rows for that device carry the switch');

-- delete: the caller's rows for that endpoint, in every business, nobody else's
set local role authenticated;
select pg_temp.as_user(3);
select is(public.push_subscription_delete(pg_temp.ep('n6')) ->> 'ok', 'true', 'delete answers ok');
select is(public.push_subscription_delete(pg_temp.ep('n6')) ->> 'ok', 'true', 'and ok again when nothing is left');
reset role;
select is(pg_temp.subs_ep(pg_temp.ep('n6')), 0, 'delete removed the caller''s rows for that endpoint in every business');
select is(pg_temp.subs(pg_temp.u(2), pg_temp.tx()), 1, 'and another person''s row is untouched');

-- ------------------------------------------------------------ fan-out: who gets a push delivery
-- Subscribed: the owner of D (D), the multi-business person in A and B (again). Not subscribed: manager a5 of A.
set local role authenticated;
select pg_temp.as_user(1);
select public.push_subscription_set(pg_temp.ep('a1'), 'AAAA', 'BBBB');
select pg_temp.as_user(6);
select public.push_subscription_set(pg_temp.ep('d6'), 'AAAA', 'BBBB');
select pg_temp.as_user(7);
select public.push_subscription_set(pg_temp.ep('e7'), 'AAAA', 'BBBB');
reset role;
select set_config('request.jwt.claims', '', true);
select public.notify_urgent_call_service(pg_temp.ta(), 'conv-push-1', null, 'gas_smell', '+15550170101');
select is(pg_temp.dn('push', pg_temp.ta(), pg_temp.u(1)), 1, 'an urgent_call for a subscribed owner queues one push row');
select is(pg_temp.dn('push', pg_temp.ta(), pg_temp.u(5)), 0, 'no push row for an unsubscribed manager');
select is(pg_temp.dn('push', pg_temp.ta(), pg_temp.u(4)), 0, 'no push row for a staff member');
select private.notify(pg_temp.ta(), 'visit_booked', 'system', null, false, 'push-visit-1');
select private.notify(pg_temp.ta(), 'call_needs_you', 'system', null, false, 'push-call-1');
select is(pg_temp.dn('push', pg_temp.ta(), pg_temp.u(1)), 3, 'visit_booked and call_needs_you push too');
select private.notify(pg_temp.ta(), 'usage_100', 'system', null, false, 'push-usage-1');
select private.notify(pg_temp.ta(), 'new_job', 'system', null, false, 'push-job-1', pg_temp.u(4));
select is(pg_temp.dn('push', pg_temp.ta(), pg_temp.u(1)) + pg_temp.dn('push', pg_temp.ta(), pg_temp.u(4)), 3, 'a usage alert and a new_job alert (staff assignee) queue no push row');
-- the actor of an event gets nothing
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u(1), 'role', 'authenticated')::text, true);
select private.notify(pg_temp.ta(), 'visit_booked', 'system', null, false, 'push-actor-1');
select set_config('request.jwt.claims', '', true);
select is(pg_temp.dn('push', pg_temp.ta(), pg_temp.u(1)), 3, 'the actor of the event gets no push row');

-- ------------------------------------------------------------ claim: the channel filter
create temp table got as select id, channel from public.notification_deliveries_claim_service(100);
select is((select count(*)::int from got where channel = 'push'), 0, 'claim with one argument never returns a push row');
select is((select count(*)::int from got where channel = 'email'), (select count(*)::int from public.notification_deliveries where channel = 'email' and status = 'sending'),
  'the same call still claims every waiting email');
select is((select count(*)::int from public.notification_deliveries where channel = 'push' and status = 'waiting'), (select count(*)::int from public.notification_deliveries where channel = 'push'),
  'and every push row is still waiting');
create temp table got2 as select id, channel from public.notification_deliveries_claim_service(100, array['email', 'sms', 'push']);
select ok((select count(*) from got2 where channel = 'push') > 0, 'a worker that names push claims push rows');

-- an inactive member
select public.notify_urgent_call_service(pg_temp.td(), 'conv-push-d', null, 'gas_smell', '+15550170102');
update public.memberships set active = false where tenant_id = pg_temp.td() and user_id = pg_temp.u(6);
select count(*) from public.notification_deliveries_claim_service(100, array['email', 'sms', 'push']);
select is(pg_temp.dstate('push', pg_temp.td()), 'skipped/not_a_member', 'claim skips a push row of an inactive member');

-- a 61-minute-old alert: push is too late (1 h), the same-age email is still sent (24 h)
select public.notify_urgent_call_service(pg_temp.te(), 'conv-push-e', null, 'gas_smell', '+15550170103');
update public.notifications set created_at = now() - interval '61 minutes' where tenant_id = pg_temp.te();
select count(*) from public.notification_deliveries_claim_service(100, array['email', 'sms', 'push']);
select is(pg_temp.dstate('push', pg_temp.te()), 'skipped/too_late', 'claim skips a 61-minute-old push row');
select is(pg_temp.dstate('email', pg_temp.te()), 'sending/-', 'while a same-age email is claimed');

-- a member demoted to staff keeps the device row, but a waiting push row of theirs is skipped
select public.notify_urgent_call_service(pg_temp.tb(), 'conv-push-f', null, 'gas_smell', '+15550170104');
update public.memberships set role = 'staff' where tenant_id = pg_temp.tb() and user_id = pg_temp.u(1);
select count(*) from public.notification_deliveries_claim_service(100, array['email', 'sms', 'push']);
select is((select count(*)::int from public.notification_deliveries where channel = 'push' and tenant_id = pg_temp.tb() and user_id = pg_temp.u(1)
           and status = 'skipped' and skip_reason = 'not_a_member'), 1, 'a waiting push row of a member demoted to staff is skipped');

-- ------------------------------------------------------------ cascade
delete from public.memberships where tenant_id = pg_temp.tx() and user_id = pg_temp.u(2);
select is(pg_temp.subs(pg_temp.u(2)), 0, 'removing a membership removes its push subscriptions');

-- ------------------------------------------------------------ the VAPID platform secret
select is(private.platform_secret_provider('VAPID_PRIVATE_KEY'), 'webpush', 'VAPID_PRIVATE_KEY belongs to the webpush provider');
select lives_ok($$insert into public.platform_secrets (name, ciphertext, iv, auth_tag, last4) values ('VAPID_PRIVATE_KEY', 'x', 'x', 'x', 'x')$$,
  'the table accepts the VAPID_PRIVATE_KEY name');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.u(8), 'role', 'authenticated', 'email', 'push-admin@synthetic.test', 'iat', extract(epoch from now())::bigint, 'aal', 'aal2',
  'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
select is(public.platform_secret_tested('webpush', true) ->> 'ok', 'true', 'platform_secret_tested accepts webpush');
reset role;

select * from finish();
rollback;
