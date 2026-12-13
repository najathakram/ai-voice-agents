-- Launch blocker Q29a (migration 20261213100000): past_due_since names one spell of non-payment. It is set while the status is
-- past_due or unpaid, kept through canceled, and cleared by any other status (a real recovery), so every owner notice for a
-- spell can use one key. Synthetic data only. Written for CI (pgTAP); the builder cannot run it locally.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(11);

insert into public.tenants (id, slug, name, status) values
  ('1a000000-0000-4000-8000-0000000000a1', 'launchj-a', 'Launch J Alpha (synthetic)', 'active'),
  ('2a000000-0000-4000-8000-0000000000b2', 'launchj-b', 'Launch J Bravo (synthetic)', 'active'),
  ('3a000000-0000-4000-8000-0000000000c3', 'launchj-c', 'Launch J Charlie (synthetic)', 'active');
select public.billing_link_customer('1a000000-0000-4000-8000-0000000000a1', 'cus_synthJA');
select public.billing_link_customer('2a000000-0000-4000-8000-0000000000b2', 'cus_synthJB');
select public.billing_link_customer('3a000000-0000-4000-8000-0000000000c3', 'cus_synthJC');

-- p_n names the business (A, B, C); p_second = the Stripe update key as seconds after 2026-12-10 00:00 UTC.
create function pg_temp.ap(p_n text, p_status text, p_second integer) returns jsonb language sql as $f$
  select public.billing_apply_subscription('cus_synthJ' || p_n, 'sub_synthJ' || p_n, 'standard', p_status, false, false,
    null, null, case when p_status = 'canceled' then '2026-12-10 00:01:00+00'::timestamptz end,
    '2026-12-10 00:00:00+00'::timestamptz + p_second * interval '1 second')
$f$;
create function pg_temp.since(p_n text) returns timestamptz language sql as $f$
  select past_due_since from public.billing_subscriptions where stripe_subscription_id = 'sub_synthJ' || p_n
$f$;

select is(pg_temp.ap('A', 'past_due', 1)->>'applied', 'true', 'spell: a first past_due applies');
select isnt(pg_temp.since('A'), null, 'spell: past_due starts the clock');
update public.billing_subscriptions set past_due_since = '2026-12-01 00:00:00+00' where stripe_subscription_id = 'sub_synthJA';

select pg_temp.ap('A', 'unpaid', 2);
select is(pg_temp.since('A'), '2026-12-01 00:00:00+00'::timestamptz, 'spell: unpaid keeps the start of the spell');
select pg_temp.ap('A', 'unpaid', 3);
select is(pg_temp.since('A'), '2026-12-01 00:00:00+00'::timestamptz, 'spell: a later unpaid event (a new billing cycle) keeps it');
select pg_temp.ap('A', 'canceled', 4);
select is(pg_temp.since('A'), '2026-12-01 00:00:00+00'::timestamptz, 'spell: canceled after unpaid keeps it');
select pg_temp.ap('A', 'active', 5);
select is(pg_temp.since('A'), null, 'spell: a recovery (active) ends the spell');
select pg_temp.ap('A', 'past_due', 6);
select ok(pg_temp.since('A') is not null and pg_temp.since('A') <> '2026-12-01 00:00:00+00'::timestamptz,
  'spell: a second spell after recovery has its own start');
select is(pg_temp.ap('A', 'unpaid', -86400)->>'reason', 'stale', 'spell: an older event is refused as stale');
select is((select status from public.billing_subscriptions where stripe_subscription_id = 'sub_synthJA'), 'past_due',
  'spell: the older event changed nothing');

select pg_temp.ap('B', 'unpaid', 1);
select isnt(pg_temp.since('B'), null, 'spell: a subscription first seen as unpaid also has a start');

select pg_temp.ap('C', 'active', 1);
select pg_temp.ap('C', 'canceled', 2);
select is(pg_temp.since('C'), null, 'spell: canceled straight from active has no start');

select * from finish();
rollback;
