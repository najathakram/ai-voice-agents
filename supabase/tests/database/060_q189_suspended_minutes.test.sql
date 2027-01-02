-- Q189 (migration 20270101190000): the minutes of a call that began while staff had the business suspended are never booked,
-- and the call is judged by its own start time, not by the state of the business when the job runs. Synthetic data only.
-- now() is fixed inside this transaction: a suspension that lies in the past is made by setting suspended_during directly
-- between the suspend and the resume (that does not fire the trigger); otherwise the range is empty.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(27);

insert into public.tenants (id, slug, name, status)
select ('a1890000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'q189-' || i, 'q189 ' || i || ' (synthetic)',
  case when i = 8 then 'onboarding' else 'active' end::public.tenant_status
from unnest(array[1, 2, 3, 4, 5, 6, 7, 8, 20, 21, 22, 23]) i;

-- A platform admin with a verified factor, signed in at aal2 for the whole transaction (as 010 does).
insert into auth.users (id, email, aud, role, raw_user_meta_data, email_confirmed_at) values
  ('a1890000-0000-4000-8000-0000000000a1', 'q189-admin@synthetic.test', 'authenticated', 'authenticated', '{}', now());
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('a1890000-0000-4000-8000-0000000000f1', 'a1890000-0000-4000-8000-0000000000a1', 'q189 phone', 'totp', 'verified', now(), now());
select public.platform_admin_grant_service('a1890000-0000-4000-8000-0000000000a1');
select set_config('request.jwt.claims', json_build_object('sub', 'a1890000-0000-4000-8000-0000000000a1', 'role', 'authenticated',
  'email', 'q189-admin@synthetic.test', 'iat', extract(epoch from now())::bigint, 'aal', 'aal2',
  'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);

create function pg_temp.t(p_i int) returns uuid language sql as $f$
  select ('a1890000-0000-4000-8000-' || lpad(p_i::text, 12, '0'))::uuid
$f$;
create function pg_temp.st(p_i int, p_status text) returns jsonb language sql as $f$
  select public.billing_apply_subscription('cus_q189_' || p_i, 'sub_q189_' || p_i, 'standard', p_status, false, false,
    now() - interval '60 days', now() + interval '30 days', null, now())
$f$;
create function pg_temp.biz(p_i int) returns void language plpgsql as $f$
begin
  perform public.billing_link_customer(pg_temp.t(p_i), 'cus_q189_' || p_i);
  perform pg_temp.st(p_i, 'active');
end;
$f$;
-- Durations are whole minutes and differ inside one business, so the total says which calls were booked.
create function pg_temp.call(p_i int, p_at timestamptz, p_seconds int) returns void language sql as $f$
  insert into public.calls (tenant_id, provider_conversation_id, status, started_at, duration_seconds)
  values (pg_temp.t(p_i), 'q189-' || p_i || '-' || p_seconds, 'completed', p_at, p_seconds)
$f$;
create function pg_temp.book(p_i int) returns integer language plpgsql as $f$
begin
  perform public.usage_book_calls(pg_temp.t(p_i));
  return (select sum(used_seconds)::integer from public.usage_periods where tenant_id = pg_temp.t(p_i));
end;
$f$;
-- The admin screen's action: suspend or resume.
create function pg_temp.admin_set(p_i int, p_to public.tenant_status, p_from public.tenant_status) returns text language sql as $f$
  select public.platform_tenant_set_status(pg_temp.t(p_i), p_to, p_from) ->> 'ok'
$f$;
-- A change by hand.
create function pg_temp.hand(p_i int, p_to public.tenant_status) returns void language sql as $f$
  update public.tenants set status = p_to where id = pg_temp.t(p_i)
$f$;
create function pg_temp.backdate(p_i int, p_ranges tstzmultirange) returns void language sql as $f$
  update public.tenants set suspended_during = p_ranges where id = pg_temp.t(p_i)
$f$;
create function pg_temp.susp(p_i int) returns tstzmultirange language sql as $f$
  select suspended_during from public.tenants where id = pg_temp.t(p_i)
$f$;

-- ---------------------------------------------------------------- case 13: privileges
select is((select array_agg(has_function_privilege(r, 'private.tenant_track_suspension()', 'execute') order by r)
           from unnest(array['anon', 'authenticated', 'service_role']) r), array[false, false, false],
  'case 13: the trigger function cannot be run by any client role');
select is((select array_agg(has_function_privilege(r, 'public.usage_book_calls(uuid, integer)', 'execute') order by r)
           from unnest(array['anon', 'authenticated', 'service_role']) r), array[false, false, true],
  'case 13: only the service role can book calls');

-- ---------------------------------------------------------------- cases 1 and 2
select pg_temp.biz(1);
select is(pg_temp.admin_set(1, 'suspended', 'active'), 'true', 'case 1: staff suspend the business');
select pg_temp.call(1, now() + interval '1 minute', 60);
select is(pg_temp.book(1), 0, 'case 1: a call that began after the suspension does not count');
select pg_temp.call(1, now() - interval '1 hour', 120);
select is(pg_temp.book(1), 120, 'case 2: a call that began before the suspension, stored after it, counts');

-- ---------------------------------------------------------------- cases 3 to 5: resumed before the job runs
select pg_temp.biz(2);
select is(pg_temp.admin_set(2, 'suspended', 'active'), 'true', 'case 3: staff suspend the business');
select pg_temp.backdate(2, tstzmultirange(tstzrange(now() - interval '2 hours', null)));
select pg_temp.call(2, now() - interval '1 hour', 60);
select is(pg_temp.admin_set(2, 'active', 'suspended'), 'true', 'case 3: and resume it');
select is(pg_temp.susp(2), tstzmultirange(tstzrange(now() - interval '2 hours', now())), 'case 3: resuming closes the range');
select is(pg_temp.book(2), 0, 'case 3: a call from the suspension still does not count after the resume');
select pg_temp.call(2, now(), 120);
select is(pg_temp.book(2), 120, 'case 4: a call at the instant of resuming counts');
select pg_temp.call(2, now() + interval '1 minute', 240);
select is(pg_temp.book(2), 360, 'case 4: a later call counts');
-- Both stored calls change: the counted one is adjusted (so the rescan happened), the suspended one still books nothing.
update public.calls set duration_seconds = duration_seconds + 600
where tenant_id = pg_temp.t(2) and duration_seconds in (60, 120);
select is(pg_temp.book(2), 960, 'case 5: a changed call from the suspension, scanned again, still does not count');

-- ---------------------------------------------------------------- case 6: suspended written twice
select pg_temp.hand(3, 'suspended');
select pg_temp.backdate(3, tstzmultirange(tstzrange(now() - interval '10 days', null)));
select pg_temp.hand(3, 'suspended');
select is(pg_temp.susp(3), tstzmultirange(tstzrange(now() - interval '10 days', null)),
  'case 6: written twice, the first start stays');

-- ---------------------------------------------------------------- case 7: suspended, resumed, suspended again
select pg_temp.biz(4);
select pg_temp.hand(4, 'suspended');
select pg_temp.backdate(4, tstzmultirange(tstzrange(now() - interval '3 days', null)));
select pg_temp.hand(4, 'active');
-- As if that resume was two days ago, and the second suspension one day ago.
select pg_temp.backdate(4, tstzmultirange(tstzrange(now() - interval '3 days', now() - interval '2 days')));
select pg_temp.hand(4, 'suspended');
select pg_temp.backdate(4, tstzmultirange(tstzrange(now() - interval '3 days', now() - interval '2 days'),
  tstzrange(now() - interval '1 day', null)));
select pg_temp.hand(4, 'active');
select is(pg_temp.susp(4), tstzmultirange(tstzrange(now() - interval '3 days', now() - interval '2 days'),
  tstzrange(now() - interval '1 day', now())), 'case 7: two ranges');
select pg_temp.call(4, now() - interval '60 hours', 60);
select pg_temp.call(4, now() - interval '36 hours', 120);
select pg_temp.call(4, now() - interval '12 hours', 240);
select is(pg_temp.book(4), 120, 'case 7: only the call in the gap counts');

-- ---------------------------------------------------------------- case 8: suspended and lapsed
-- Lapsed from now() - 72 hours on (grace over); suspended once before that and once inside it.
select pg_temp.biz(5);
select pg_temp.st(5, 'past_due');
update public.billing_subscriptions
set past_due_since = now() - ((select grace_days from public.billing_plans where active) * 24 + 72) * interval '1 hour'
where stripe_subscription_id = 'sub_q189_5';
select pg_temp.backdate(5, tstzmultirange(tstzrange(now() - interval '10 days', now() - interval '9 days'),
  tstzrange(now() - interval '48 hours', now() - interval '24 hours')));
select pg_temp.call(5, now() - interval '11 days', 60);   -- neither: counts
select pg_temp.call(5, now() - interval '228 hours', 120); -- suspended only
select pg_temp.call(5, now() - interval '5 days', 240);    -- neither: counts
select pg_temp.call(5, now() - interval '36 hours', 480);  -- both
select pg_temp.call(5, now() - interval '12 hours', 960);  -- lapsed only
select is(pg_temp.book(5), 300, 'case 8: calls in either a suspension or a lapse do not count');

-- ---------------------------------------------------------------- case 9: suspended before its subscription exists
select pg_temp.hand(6, 'suspended');
select pg_temp.backdate(6, tstzmultirange(tstzrange(now() - interval '3 days', null)));
select pg_temp.biz(6);
select pg_temp.hand(6, 'active');
select is(pg_temp.susp(6), tstzmultirange(tstzrange(now() - interval '3 days', now())), 'case 9: the suspension is recorded');
select pg_temp.call(6, now() - interval '1 day', 60);
select pg_temp.call(6, now() - interval '4 days', 120);
select is(pg_temp.book(6), 120, 'case 9: the call during the suspension does not count');

-- ---------------------------------------------------------------- case 10: another business, never suspended
select pg_temp.biz(7);
select pg_temp.call(7, now() - interval '1 day', 60);
select is(pg_temp.book(7), 60, 'case 10: a business never suspended is booked as before');
select is(pg_temp.susp(7), '{}'::tstzmultirange, 'case 10: nothing was recorded for it');

-- ---------------------------------------------------------------- case 11: onboarding to active
select is(pg_temp.admin_set(8, 'active', 'onboarding'), 'true', 'case 11: onboarding to active');
select is(pg_temp.susp(8), '{}'::tstzmultirange, 'case 11: nothing recorded');

-- A business written as suspended from the start: the insert half of the trigger.
insert into public.tenants (id, slug, name, status) values (pg_temp.t(9), 'q189-9', 'q189 9 (synthetic)', 'suspended');
select is(pg_temp.susp(9), tstzmultirange(tstzrange(now(), null)), 'case 6: inserted as suspended, it is recorded at once');

-- ---------------------------------------------------------------- case 12: history (last: it rewrites every business)
-- The state before the migration: 20 and 23 active, 21 and 22 suspended, nothing recorded.
select pg_temp.hand(21, 'suspended');
select pg_temp.hand(22, 'suspended');
update public.tenants set suspended_during = '{}' where id in (pg_temp.t(21), pg_temp.t(22));
insert into public.audit_log (tenant_id, actor_kind, action, resource_type, metadata, created_at)
select pg_temp.t(v.i), 'platform_admin', v.action, 'tenant', jsonb_build_object('to', v.to_status), now() - v.days * interval '1 day'
from (values
  (20, 'platform.tenant_status_changed', 'suspended', 10),
  (20, 'platform.tenant_created', 'onboarding', 9),
  (20, 'platform.tenant_status_changed', 'active', 8),
  (20, 'platform.tenant_status_changed', 'suspended', 6),
  (20, 'platform.tenant_status_changed', 'suspended', 5),
  (20, 'platform.tenant_status_changed', 'active', 4),
  (21, 'platform.tenant_status_changed', 'suspended', 3),
  (23, 'platform.tenant_status_changed', 'suspended', 2)
) v(i, action, to_status, days);

-- The two statements of the migration, verbatim.
update public.tenants t
set suspended_during = h.ranges
from (
  select s.tenant_id, pg_catalog.range_agg(pg_catalog.tstzrange(s.created_at, s.until_at)) as ranges
  from (
    select a.tenant_id, a.metadata ->> 'to' as to_status, a.created_at,
      lead(a.created_at) over (partition by a.tenant_id order by a.created_at, a.id) as until_at
    from public.audit_log a
    where a.action = 'platform.tenant_status_changed'
  ) s
  where s.to_status = 'suspended'
  group by s.tenant_id
) h
where t.id = h.tenant_id;

update public.tenants set status = status where status = 'suspended' or upper_inf(suspended_during);

select is(pg_temp.susp(20), tstzmultirange(tstzrange(now() - interval '10 days', now() - interval '8 days'),
  tstzrange(now() - interval '6 days', now() - interval '4 days')), 'case 12: closed suspensions');
select is(pg_temp.susp(21), tstzmultirange(tstzrange(now() - interval '3 days', null)), 'case 12: an open suspension');
select is(pg_temp.susp(22), tstzmultirange(tstzrange(now(), null)),
  'case 12: suspended with no audit row is recorded from the migration on');
select is(pg_temp.susp(23), tstzmultirange(tstzrange(now() - interval '2 days', now())),
  'case 12: made active by hand, the open range is closed');

select * from finish();
rollback;
