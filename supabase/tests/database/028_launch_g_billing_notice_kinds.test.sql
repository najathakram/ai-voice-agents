-- Launch blocker Q23 (migration 20261213070000): notify_service accepts billing_lapsed, refund_proposed and setup_fee_refunded
-- with the rules payment_failed has. Payment and refund notices are the owner's only; usage notices keep owner and manager.
-- Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(33);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a7000000-0000-4000-8000-0000000000a1', 'owner@launch-g.synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a7000000-0000-4000-8000-0000000000a2', 'manager@launch-g.synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a7000000-0000-4000-8000-0000000000a3', 'staff@launch-g.synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a7000000-0000-4000-8000-0000000000b1', 'owner-b@launch-g.synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('17000000-0000-4000-8000-0000000000a1', 'launchg-a', 'Launch G Alpha (synthetic)', 'active', 'America/New_York'),
  ('27000000-0000-4000-8000-0000000000b2', 'launchg-b', 'Launch G Bravo (synthetic)', 'active', 'America/Chicago');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('17000000-0000-4000-8000-0000000000a1', 'a7000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('17000000-0000-4000-8000-0000000000a1', 'a7000000-0000-4000-8000-0000000000a2', 'manager', true),
  ('17000000-0000-4000-8000-0000000000a1', 'a7000000-0000-4000-8000-0000000000a3', 'staff', true),
  ('27000000-0000-4000-8000-0000000000b2', 'a7000000-0000-4000-8000-0000000000b1', 'owner', true);

create function pg_temp.ta() returns uuid language sql immutable as $f$ select '17000000-0000-4000-8000-0000000000a1'::uuid $f$;
create function pg_temp.oa() returns uuid language sql immutable as $f$ select 'a7000000-0000-4000-8000-0000000000a1'::uuid $f$;
create function pg_temp.ma() returns uuid language sql immutable as $f$ select 'a7000000-0000-4000-8000-0000000000a2'::uuid $f$;
create function pg_temp.sa() returns uuid language sql immutable as $f$ select 'a7000000-0000-4000-8000-0000000000a3'::uuid $f$;
create function pg_temp.ob() returns uuid language sql immutable as $f$ select 'a7000000-0000-4000-8000-0000000000b1'::uuid $f$;
-- Alerts of one kind a person holds, and the deliveries of one channel behind them.
create function pg_temp.nk(p_user uuid, p_kind text) returns integer language sql stable as $f$
  select count(*)::int from public.notifications n
  join public.notification_events e on e.tenant_id = n.tenant_id and e.id = n.event_id
  where n.user_id = p_user and e.kind = p_kind;
$f$;
create function pg_temp.dk(p_user uuid, p_kind text, p_channel text) returns integer language sql stable as $f$
  select count(*)::int from public.notification_deliveries d
  join public.notifications n on n.tenant_id = d.tenant_id and n.id = d.notification_id
  join public.notification_events e on e.tenant_id = n.tenant_id and e.id = n.event_id
  where d.user_id = p_user and e.kind = p_kind and d.channel = p_channel;
$f$;

select is(public.notify_service(pg_temp.ta(), 'billing_lapsed', 'system', null, 'g-lapsed-1') ->> 'created', 'true', 'billing_lapsed is accepted');
select is(public.notify_service(pg_temp.ta(), 'refund_proposed', 'system', null, 'g-proposed-1') ->> 'created', 'true', 'refund_proposed is accepted');
select is(public.notify_service(pg_temp.ta(), 'setup_fee_refunded', 'system', null, 'g-refunded-1') ->> 'created', 'true', 'setup_fee_refunded is accepted');

select is(pg_temp.nk(pg_temp.oa(), 'billing_lapsed') + pg_temp.nk(pg_temp.oa(), 'refund_proposed') + pg_temp.nk(pg_temp.oa(), 'setup_fee_refunded'), 3,
  'the owner is told of all three');
select is(pg_temp.nk(pg_temp.ma(), 'billing_lapsed') + pg_temp.nk(pg_temp.ma(), 'refund_proposed') + pg_temp.nk(pg_temp.ma(), 'setup_fee_refunded'), 0,
  'the manager is not told: payment and refund notices are the owner''s (they cannot open Billing)');
select is(public.notify_service(pg_temp.ta(), 'payment_failed', 'system', null, 'g-pay-1') ->> 'created', 'true', 'payment_failed is raised');
select is(pg_temp.nk(pg_temp.oa(), 'payment_failed') * 10 + pg_temp.nk(pg_temp.ma(), 'payment_failed'), 10, 'and reaches the owner only');
select public.notify_service(pg_temp.ta(), 'usage_100', 'system', null, 'g-usage-1');
select is(pg_temp.nk(pg_temp.oa(), 'usage_100') * 10 + pg_temp.nk(pg_temp.ma(), 'usage_100'), 11, 'while a usage notice still reaches the owner and the manager');
select is(pg_temp.nk(pg_temp.sa(), 'billing_lapsed') + pg_temp.nk(pg_temp.sa(), 'refund_proposed') + pg_temp.nk(pg_temp.sa(), 'setup_fee_refunded'), 0,
  'staff are not told');
select is(pg_temp.nk(pg_temp.ob(), 'billing_lapsed') + pg_temp.nk(pg_temp.ob(), 'refund_proposed') + pg_temp.nk(pg_temp.ob(), 'setup_fee_refunded'), 0,
  'the owner of another business is not told');

select is(pg_temp.dk(pg_temp.oa(), 'billing_lapsed', 'email') + pg_temp.dk(pg_temp.oa(), 'refund_proposed', 'email') + pg_temp.dk(pg_temp.oa(), 'setup_fee_refunded', 'email'), 3,
  'each reaches the owner by email by default');
select is(pg_temp.dk(pg_temp.ma(), 'billing_lapsed', 'email') + pg_temp.dk(pg_temp.ma(), 'refund_proposed', 'email') + pg_temp.dk(pg_temp.ma(), 'setup_fee_refunded', 'email'), 0,
  'and the manager by none');
select is(pg_temp.dk(pg_temp.oa(), 'billing_lapsed', 'sms') + pg_temp.dk(pg_temp.oa(), 'refund_proposed', 'sms') + pg_temp.dk(pg_temp.oa(), 'setup_fee_refunded', 'sms'), 0,
  'and never by text');

select is((select string_agg(e.kind || ':' || e.urgent::text, ',' order by e.kind) from public.notification_events e
           where e.tenant_id = pg_temp.ta() and e.kind in ('billing_lapsed', 'refund_proposed', 'setup_fee_refunded')),
  'billing_lapsed:true,refund_proposed:false,setup_fee_refunded:false', 'a lapsed plan is urgent like a failed payment; the refund notices are not');

select is(public.notify_service(pg_temp.ta(), 'billing_lapsed', 'system', null, 'g-lapsed-1') ->> 'created', 'false', 'the same dedupe key again creates nothing');
select is(pg_temp.nk(pg_temp.oa(), 'billing_lapsed'), 1, 'so the owner still holds one billing_lapsed alert');

select is(public.notify_service(pg_temp.ta(), 'refund_failed', 'system', null, 'g-x-1') ->> 'error', 'invalid', 'a kind only for the platform admin is still refused (refund_failed)');
select is(public.notify_service(pg_temp.ta(), 'billing_attention', 'system', null, 'g-x-2') ->> 'error', 'invalid', 'and billing_attention');
select is(public.notify_service(pg_temp.ta(), 'urgent_call', 'system', null, 'g-x-3') ->> 'error', 'invalid', 'and a kind that carries caller data');

-- The settings screen and the switches know the three kinds.
set local role authenticated;
set local request.jwt.claims = '{"sub":"a7000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select is((select count(*)::int from public.notification_prefs_effective(pg_temp.ta())), 14, 'a manager lists 14 kinds');
select is((select count(*)::int from public.notification_prefs_effective(pg_temp.ta())
           where kind in ('payment_failed', 'billing_lapsed', 'refund_proposed', 'setup_fee_refunded')), 0,
  'none of them a payment or refund notice, so no switch is offered');
set local request.jwt.claims = '{"sub":"a7000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is((select count(*)::int from public.notification_prefs_effective(pg_temp.ta())), 18, 'the owner lists 18 kinds (refund_proposed goes to the platform admin; it has no switch)');
select is((select string_agg(kind || ':' || email::text, ',' order by kind) from public.notification_prefs_effective(pg_temp.ta())
           where kind in ('billing_lapsed', 'refund_proposed', 'setup_fee_refunded')),
  'billing_lapsed:true,setup_fee_refunded:true', 'with the email switch on for each, and none offered for refund_proposed');
select is((select count(*)::int from public.notification_prefs_effective(pg_temp.ta()) where kind = 'refund_proposed'), 0, 'the owner is not offered a switch that never sends');
select is(public.notification_pref_set(pg_temp.ta(), 'billing_lapsed', false) ->> 'ok', 'true', 'the owner can turn one off');
select is(public.notification_pref_set(pg_temp.ta(), 'setup_fee_refunded', false) ->> 'ok', 'true', 'and another');
select is(public.notification_pref_set(pg_temp.ta(), 'refund_proposed', true) ->> 'ok', 'true', 'and set the third on');
set local request.jwt.claims = '';
reset role;

select public.notify_service(pg_temp.ta(), 'billing_lapsed', 'system', null, 'g-lapsed-2');
select is(pg_temp.dk(pg_temp.oa(), 'billing_lapsed', 'email'), 1, 'after the switch is off the owner is still told in the app but gets no second email');
select is(pg_temp.dk(pg_temp.ma(), 'billing_lapsed', 'email'), 0, 'and the manager gets none');

select ok(has_function_privilege('service_role', 'public.notify_service(uuid, text, text, uuid, text)', 'execute')
      and not has_function_privilege('authenticated', 'public.notify_service(uuid, text, text, uuid, text)', 'execute')
      and not has_function_privilege('anon', 'public.notify_service(uuid, text, text, uuid, text)', 'execute'),
  'only the service role can still raise a system alert');

-- Q51: the result of the refund check is the owner's notice, with the rules the other refund notice has.
select is(public.notify_service(pg_temp.ta(), 'setup_fee_refund_closed', 'system', null, 'q51-closed-1') ->> 'created', 'true', 'setup_fee_refund_closed is accepted');
select is(pg_temp.nk(pg_temp.oa(), 'setup_fee_refund_closed') * 10 + pg_temp.nk(pg_temp.ma(), 'setup_fee_refund_closed') + pg_temp.nk(pg_temp.sa(), 'setup_fee_refund_closed'), 10,
  'it reaches the owner only');
select is(pg_temp.dk(pg_temp.oa(), 'setup_fee_refund_closed', 'email'), 1, 'and the owner gets it by email by default');

select * from finish();
rollback;
