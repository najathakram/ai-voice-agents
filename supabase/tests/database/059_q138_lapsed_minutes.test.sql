-- Q138 (migration 20261226000000): the minutes of a call that began while the business was lapsed are never booked, and the
-- call is judged by its own start time, not by the state of the business when the job runs. Synthetic data only.
-- now() is fixed inside this transaction: "after we recorded it" is a start later than now(), and a lapse that lies in the
-- past is made by backdating past_due_since (the trigger sees that) or lapsed_during (it does not).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(41);

insert into public.tenants (id, slug, name, status)
select ('a1380000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'q138-' || i, 'Q138 ' || i || ' (synthetic)', 'active'
from generate_series(1, 23) i;

create function pg_temp.t(p_i int) returns uuid language sql as $f$
  select ('a1380000-0000-4000-8000-' || lpad(p_i::text, 12, '0'))::uuid
$f$;
create function pg_temp.g() returns integer language sql as $f$
  select grace_days from public.billing_plans where active
$f$;
-- Every apply carries now() as the Stripe key: an equal key is applied, only an older one is stale.
create function pg_temp.st(p_i int, p_status text, p_ending boolean default false, p_canceled_at timestamptz default null)
returns jsonb language sql as $f$
  select public.billing_apply_subscription('cus_q138_' || p_i, 'sub_q138_' || p_i, 'standard', p_status, false, p_ending,
    now() - interval '60 days', now() + interval '30 days', p_canceled_at, now())
$f$;
create function pg_temp.biz(p_i int, p_status text default 'active', p_ending boolean default false,
  p_canceled_at timestamptz default null) returns void language plpgsql as $f$
begin
  perform public.billing_link_customer(pg_temp.t(p_i), 'cus_q138_' || p_i);
  perform pg_temp.st(p_i, p_status, p_ending, p_canceled_at);
end;
$f$;
create function pg_temp.since(p_i int, p_ago interval) returns void language sql as $f$
  update public.billing_subscriptions set past_due_since = now() - p_ago where stripe_subscription_id = 'sub_q138_' || p_i
$f$;
-- Past due with the grace days over 72 hours ago.
create function pg_temp.late(p_i int) returns void language plpgsql as $f$
begin
  perform pg_temp.st(p_i, 'past_due');
  perform pg_temp.since(p_i, (pg_temp.g() * 24 + 72) * interval '1 hour');
end;
$f$;
-- Durations are whole minutes and differ inside one business, so the total says which calls were booked.
create function pg_temp.call(p_i int, p_at timestamptz, p_seconds int) returns void language sql as $f$
  insert into public.calls (tenant_id, provider_conversation_id, status, started_at, duration_seconds)
  values (pg_temp.t(p_i), 'q138-' || p_i || '-' || p_seconds, 'completed', p_at, p_seconds)
$f$;
create function pg_temp.book(p_i int) returns integer language plpgsql as $f$
begin
  perform public.usage_book_calls(pg_temp.t(p_i));
  return (select sum(used_seconds)::integer from public.usage_periods where tenant_id = pg_temp.t(p_i));
end;
$f$;
create function pg_temp.lapsed(p_i int) returns tstzmultirange language sql as $f$
  select lapsed_during from public.billing_subscriptions where stripe_subscription_id = 'sub_q138_' || p_i
$f$;

-- ---------------------------------------------------------------- privileges
select is((select array_agg(has_function_privilege(r, 'private.billing_track_lapse()', 'execute') order by r)
           from unnest(array['anon', 'authenticated', 'service_role']) r), array[false, false, false],
  'the trigger function cannot be run by any client role');
select is((select array_agg(has_function_privilege(r, 'private.billing_lapsed_ranges(tstzmultirange, text, timestamptz)', 'execute') order by r)
           from unnest(array['anon', 'authenticated', 'service_role']) r), array[false, false, false],
  'the ranges helper cannot be run by any client role');
select is((select array_agg(has_function_privilege(r, 'public.usage_book_calls(uuid, integer)', 'execute') order by r)
           from unnest(array['anon', 'authenticated', 'service_role']) r), array[false, false, true],
  'only the service role can book calls');

-- ---------------------------------------------------------------- case 1: in service, the call begins after the status
select pg_temp.biz(1);
select pg_temp.call(1, now() + interval '1 minute', 60);
select is(pg_temp.book(1), 60, 'case 1: active counts');
select pg_temp.biz(2, 'trialing');
select pg_temp.call(2, now() + interval '1 minute', 60);
select is(pg_temp.book(2), 60, 'case 1: trial counts');
select pg_temp.biz(3);
select pg_temp.st(3, 'active', true);
select pg_temp.call(3, now() + interval '1 minute', 60);
select is(pg_temp.book(3), 60, 'case 1: ending counts');
select pg_temp.biz(4);
select pg_temp.st(4, 'paused');
select pg_temp.call(4, now() + interval '1 minute', 60);
select is(pg_temp.book(4), 60, 'case 1: paused counts');
select pg_temp.biz(5);
select pg_temp.st(5, 'past_due');
select pg_temp.since(5, pg_temp.g() * interval '12 hours');
select pg_temp.call(5, now() + interval '1 minute', 60);
select is(pg_temp.book(5), 60, 'case 1: past due inside the grace days counts');

-- ---------------------------------------------------------------- cases 2 and 3: grace ended at now() - 72 hours
select pg_temp.biz(6);
select pg_temp.late(6);
select pg_temp.call(6, now() - interval '72 hours' - interval '1 second', 60);
select is(pg_temp.book(6), 60, 'case 2: a call that began before the grace days ended, stored after, counts');
select pg_temp.call(6, now() - interval '72 hours', 120);
select pg_temp.call(6, now() - interval '1 day', 240);
select is(pg_temp.book(6), 60, 'case 3: a call that began at or after the end of grace does not count');

-- ---------------------------------------------------------------- cases 4 to 6: pays before the job runs
select pg_temp.biz(7);
select pg_temp.late(7);
select pg_temp.call(7, now() - interval '4 days', 60);
select pg_temp.call(7, now() - interval '1 day', 120);
select pg_temp.st(7, 'active');
select is(pg_temp.lapsed(7), tstzmultirange(tstzrange(now() - interval '72 hours', now())),
  'case 4: paying records the lapse from the end of grace to now');
select is(pg_temp.book(7), 60, 'case 4: a lapsed call still does not count after the business paid');
-- The instant it paid is already in service (the range excludes its end).
select pg_temp.call(7, now(), 240);
select is(pg_temp.book(7), 300, 'case 5: a new call after it paid counts');
-- Both stored calls change: the counted one is adjusted (so the rescan happened), the lapsed one still books nothing.
update public.calls set duration_seconds = duration_seconds + 600
where tenant_id = pg_temp.t(7) and duration_seconds in (60, 120);
select is(pg_temp.book(7), 900, 'case 6: a changed lapsed call, scanned again, still does not count');

-- ---------------------------------------------------------------- cases 7 and 8: unpaid and canceled
select pg_temp.biz(8);
select pg_temp.st(8, 'unpaid');
select pg_temp.call(8, now() - interval '1 hour', 60);
select pg_temp.call(8, now() + interval '1 minute', 120);
select is(pg_temp.book(8), 60, 'case 7: unpaid, a call that began after we recorded it does not count');
select pg_temp.biz(10, 'unpaid');
select pg_temp.call(10, now() - interval '1 hour', 60);
select pg_temp.call(10, now() + interval '1 minute', 120);
select is(pg_temp.book(10), 60, 'case 7: first seen as unpaid (insert), a later call does not count');
select pg_temp.biz(9);
select pg_temp.st(9, 'canceled', false, now());
select pg_temp.call(9, now() - interval '1 hour', 60);
select is(pg_temp.book(9), 60, 'case 8: canceled now, a call that began before and is stored after counts');
select pg_temp.call(9, now() + interval '1 minute', 120);
select is(pg_temp.book(9), 60, 'case 7: canceled, a call that began after we recorded it does not count');

-- ---------------------------------------------------------------- case 9: canceled at period end
select pg_temp.biz(11, 'active', true, now() - interval '21 days');
select pg_temp.call(11, now() - interval '7 days', 60);
select pg_temp.st(11, 'canceled', true, now() - interval '21 days');
select pg_temp.call(11, now() + interval '1 minute', 120);
select is(pg_temp.book(11), 60, 'case 9: canceled_at weeks old, a call that began before the end counts');

-- ---------------------------------------------------------------- case 10: past due past grace, then canceled
select pg_temp.biz(12);
select pg_temp.late(12);
select pg_temp.st(12, 'canceled', false, now());
select is(pg_temp.lapsed(12), tstzmultirange(tstzrange(now() - interval '72 hours', null)),
  'case 10: one range from the end of grace, without a gap');
select pg_temp.call(12, now() - interval '4 days', 60);
select pg_temp.call(12, now() - interval '1 day', 120);
select pg_temp.call(12, now() + interval '1 minute', 240);
select is(pg_temp.book(12), 60, 'case 10: only the call before the end of grace counts');

-- ---------------------------------------------------------------- case 11: the same status twice
select pg_temp.biz(13);
select pg_temp.st(13, 'unpaid');
-- As if recorded 10 days ago (lapsed_during alone does not fire the trigger).
update public.billing_subscriptions set lapsed_during = tstzmultirange(tstzrange(now() - interval '10 days', null))
where stripe_subscription_id = 'sub_q138_13';
select pg_temp.st(13, 'unpaid');
select is(pg_temp.lapsed(13), tstzmultirange(tstzrange(now() - interval '10 days', null)),
  'case 11: unpaid applied again keeps the first start');
select pg_temp.biz(14);
select pg_temp.late(14);
select pg_temp.st(14, 'past_due');
select pg_temp.st(14, 'past_due');
select is(pg_temp.lapsed(14), tstzmultirange(tstzrange(now() - interval '72 hours', now())),
  'case 11: past due applied again keeps the first start');

-- ---------------------------------------------------------------- case 12: paid inside the grace days
select pg_temp.biz(15);
select pg_temp.st(15, 'past_due');
select pg_temp.since(15, pg_temp.g() * interval '12 hours');
select pg_temp.call(15, now() - interval '1 hour', 60);
select pg_temp.st(15, 'active');
select is(pg_temp.lapsed(15), '{}'::tstzmultirange, 'case 12: past due and paid inside grace records nothing');
select is(pg_temp.book(15), 60, 'case 12: its calls count');

-- ---------------------------------------------------------------- case 13: the others' lapses change nothing for business 1
select pg_temp.call(1, now() + interval '2 minutes', 120);
select is(pg_temp.book(1), 180, 'case 13: a business in service is booked as before');
select is(pg_temp.lapsed(1), '{}'::tstzmultirange, 'case 13: nothing was recorded for it');

-- ---------------------------------------------------------------- cases 15 to 17: a new checkout, a second subscription
create function pg_temp.checkout(p_i int, p_status text, p_start timestamptz) returns jsonb language sql as $f$
  select public.billing_apply_subscription('cus_q138_' || p_i, 'sub_q138_new_' || p_i, 'standard', p_status, false, false,
    p_start, p_start + interval '30 days', null, now())
$f$;
create function pg_temp.new_lapsed(p_i int) returns tstzmultirange language sql as $f$
  select lapsed_during from public.billing_subscriptions where stripe_subscription_id = 'sub_q138_new_' || p_i
$f$;
-- Canceled (lapse recorded from p_since), then a new checkout that began at p_start and is not paid. Both rows are written at
-- now(), so the old one is backdated before the checkout: its created_at makes the new row the latest, and its lapsed_during
-- is set directly (that alone does not fire the trigger).
create function pg_temp.back(p_i int, p_start timestamptz, p_since timestamptz) returns void language plpgsql as $f$
begin
  perform pg_temp.biz(p_i);
  perform pg_temp.st(p_i, 'canceled', false, now());
  update public.billing_subscriptions
  set created_at = now() - interval '60 days', lapsed_during = tstzmultirange(tstzrange(p_since, null))
  where stripe_subscription_id = 'sub_q138_' || p_i;
  perform pg_temp.checkout(p_i, 'incomplete', p_start);
end;
$f$;

-- now() cannot move inside this transaction, so the days between checkout and payment come from a period start in the past.
select pg_temp.back(18, now() - interval '2 days', now() - interval '3 days');
select is(pg_temp.new_lapsed(18), tstzmultirange(tstzrange(now() - interval '2 days', null)),
  'case 15: a new checkout after a cancellation is lapsed until paid');
select pg_temp.call(18, now() - interval '1 day', 120);
select pg_temp.checkout(18, 'active', now() - interval '2 days');
select pg_temp.call(18, now() + interval '1 minute', 60);
select is(pg_temp.book(18), 60, 'case 15: the call before payment does not count, a later one counts');

-- A first checkout.
select public.billing_link_customer(pg_temp.t(17), 'cus_q138_17');
select pg_temp.checkout(17, 'incomplete', now() - interval '1 hour');
select pg_temp.checkout(17, 'active', now() - interval '1 hour');
select is(pg_temp.new_lapsed(17), '{}'::tstzmultirange, 'case 16: a first checkout, then paid, records nothing');

-- The very first instant of the new period, before our row was written; the cancellation was recorded before that.
select pg_temp.back(19, now() - interval '1 hour', now() - interval '2 days');
select pg_temp.call(19, now() - interval '1 hour', 240);
select pg_temp.checkout(19, 'active', now() - interval '1 hour');
select pg_temp.call(19, now() + interval '1 minute', 60);
select is(pg_temp.book(19), 60, 'case 17: a call between the start of the new period and our row does not count');

-- Canceled, a checkout that expired unpaid, then a new one: the expired row does not end the lapse.
select pg_temp.biz(23);
select pg_temp.st(23, 'canceled', false, now());
update public.billing_subscriptions set lapsed_during = tstzmultirange(tstzrange(now() - interval '3 days', null))
where stripe_subscription_id = 'sub_q138_23';
select public.billing_apply_subscription('cus_q138_23', 'sub_q138_expired_23', 'standard', s, false, false,
  now() - interval '2 days', now() + interval '28 days', null, now()) from unnest(array['incomplete', 'incomplete_expired']) s;
select pg_temp.checkout(23, 'incomplete', now() - interval '1 hour');
select is(pg_temp.new_lapsed(23), tstzmultirange(tstzrange(now() - interval '1 hour', null)),
  'case 15: an expired checkout in between does not end the lapse');

-- ---------------------------------------------------------------- case 18: a refused duplicate, canceled, is the newest row
select pg_temp.biz(20);
update public.billing_subscriptions set created_at = now() - interval '60 days' where stripe_subscription_id = 'sub_q138_20';
select pg_temp.checkout(20, 'canceled', now() - interval '1 hour');
select pg_temp.call(20, now() - interval '30 minutes', 60);
select pg_temp.call(20, now() + interval '1 minute', 120);
select is(pg_temp.book(20), 180, 'case 18: the paying subscription''s calls count, before and after the duplicate');
select pg_temp.checkout(20, 'canceled', now() - interval '1 hour');
select is((select usage_start_at from public.billing_subscriptions where stripe_subscription_id = 'sub_q138_new_20'),
  null::timestamptz, 'case 18: applied again, the duplicate still has no usage start');
-- Then the paying one is canceled too, after both calls (set directly: now() cannot move). The calls are still inside the
-- booking lag, so they are scanned again.
select pg_temp.st(20, 'canceled');
update public.billing_subscriptions set lapsed_during = tstzmultirange(tstzrange(now() + interval '2 minutes', null))
where stripe_subscription_id = 'sub_q138_20';
select is(pg_temp.book(20), 180, 'case 18: with both canceled, nothing booked is reversed');

-- ---------------------------------------------------------------- case 19: the period began before the cancellation record
select pg_temp.back(21, now() - interval '1 hour', now());
select is(pg_temp.new_lapsed(21), tstzmultirange(tstzrange(now(), null)),
  'case 19: the new checkout is not lapsed before the canceled subscription was');
select pg_temp.call(21, now() - interval '30 minutes', 60);
select pg_temp.checkout(21, 'active', now() - interval '1 hour');
select is(pg_temp.book(21), 60, 'case 19: a call before the cancellation record counts');

-- A checkout that was unpaid when the migration ran: the migration's own update, on a row with nothing recorded.
select pg_temp.back(22, now() - interval '1 hour', now() - interval '30 minutes');
update public.billing_subscriptions set lapsed_during = '{}' where stripe_subscription_id = 'sub_q138_new_22';
update public.billing_subscriptions set status = status where stripe_subscription_id = 'sub_q138_new_22';
select is(pg_temp.new_lapsed(22), tstzmultirange(tstzrange(now() - interval '30 minutes', null)),
  'an existing unpaid checkout is recorded by writing its status again');

-- ---------------------------------------------------------------- case 14: no active plan (last: it changes the plan)
select pg_temp.biz(16);
select pg_temp.late(16);
-- updated_at older than the booking lag, so a booking that ran would move the cursor past them for good.
insert into public.calls (tenant_id, provider_conversation_id, status, started_at, duration_seconds, updated_at)
values (pg_temp.t(16), 'q138-16-60', 'completed', now() - interval '4 days', 60, now() - interval '1 hour'),
       (pg_temp.t(16), 'q138-16-120', 'completed', now() - interval '1 day', 120, now() - interval '1 hour');
update public.billing_plans set active = false where active;
select is(pg_temp.book(16), 0, 'case 14: with no active plan a past due business books nothing');
select is((public.usage_book_calls(pg_temp.t(16)))->>'reason', 'no_plan', 'case 14: and says why');
update public.billing_plans set active = true where code = 'standard';
select is(pg_temp.book(16), 60, 'case 14: with the plan back only the call inside the grace days counts');

select * from finish();
rollback;
