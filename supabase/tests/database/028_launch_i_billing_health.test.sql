-- Launch I Q28 (migration 20261213090000_platform_billing_health.sql): the platform admin start page reads how many billing
-- alerts are undelivered and when each billing job last ran, through one admin-only function that records the read.
-- Every refusal is {error:'not_found'} (no session raises) and writes no audit row.
-- Synthetic data only. One transaction; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(22);

-- Admin e0..a1 (row inserted directly, as 010 does). Alpha has an owner (u2) and staff (u3). Beta has an owner (u4). u5 is nobody.
insert into auth.users (id, email, aud, role, raw_user_meta_data, email_confirmed_at) values
  ('e0000000-0000-4000-8000-0000000000a1', 'launch-i-admin@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('e0000000-0000-4000-8000-0000000000a2', 'launch-i-owner-alpha@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('e0000000-0000-4000-8000-0000000000a3', 'launch-i-staff-alpha@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('e0000000-0000-4000-8000-0000000000a4', 'launch-i-owner-beta@synthetic.test', 'authenticated', 'authenticated', '{}', now());
insert into public.platform_admins (user_id) values ('e0000000-0000-4000-8000-0000000000a1');
insert into public.tenants (id, slug, name, status) values
  ('e1111111-1111-4111-8111-1111111111a1', 'li-alpha', 'LI Alpha (synthetic)', 'active'),
  ('e2222222-2222-4222-8222-2222222222b2', 'li-beta', 'LI Beta (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('e1111111-1111-4111-8111-1111111111a1', 'e0000000-0000-4000-8000-0000000000a2', 'owner', true),
  ('e1111111-1111-4111-8111-1111111111a1', 'e0000000-0000-4000-8000-0000000000a3', 'staff', true),
  ('e2222222-2222-4222-8222-2222222222b2', 'e0000000-0000-4000-8000-0000000000a4', 'owner', true);
-- Two undelivered alerts (one platform-wide, one for Alpha) and one delivered. The two jobs' heartbeats.
insert into public.billing_alerts (kind, tenant_id, dedupe_key, result, delivered_at) values
  ('billing_job_stale', null, 'li-stale-1', 'recorded', null),
  ('billing_attention', 'e1111111-1111-4111-8111-1111111111a1', 'li-attention-1', 'recorded', null),
  ('billing_attention', 'e1111111-1111-4111-8111-1111111111a1', 'li-attention-2', 'recorded', now());
insert into public.provider_sync_state (provider, scope, last_run_at, last_result) values
  ('stripe', 'billing-job', '2026-12-13 09:00:00+00', 'ok'),
  ('stripe', 'billing-reconcile-job', '2026-12-13 08:37:00+00', 'partial')
on conflict (provider, scope) do update set last_run_at = excluded.last_run_at, last_result = excluded.last_result;

create function pg_temp.claims(p_uid text, p_email text, p_aal text, p_method text, p_age_hours numeric) returns text language sql as $f$
  select json_strip_nulls(json_build_object('sub', p_uid, 'role', 'authenticated', 'email', p_email, 'iat', extract(epoch from now())::bigint, 'aal', p_aal,
    'amr', case when p_age_hours is null then null
                else json_build_array(json_build_object('method', p_method,
                       'timestamp', extract(epoch from now() - p_age_hours * interval '1 hour')::bigint)) end))::text
$f$;
create function pg_temp.undelivered_n() returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.billing_alerts where delivered_at is null;
$f$;
create function pg_temp.deliver(p_key text) returns void language sql security definer set search_path = '' as $f$
  update public.billing_alerts set delivered_at = now() where dedupe_key = p_key;
$f$;
create function pg_temp.drop_reconcile() returns void language sql security definer set search_path = '' as $f$
  delete from public.provider_sync_state where provider = 'stripe' and scope = 'billing-reconcile-job';
$f$;
create function pg_temp.audit_n() returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where action = 'platform.billing_health_viewed' and actor_user_id = 'e0000000-0000-4000-8000-0000000000a1';
$f$;
create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated;
grant execute on function pg_temp.claims(text, text, text, text, numeric), pg_temp.undelivered_n(), pg_temp.deliver(text),
  pg_temp.drop_reconcile(), pg_temp.audit_n() to public;

-- ------------------------------------------------------------ structure and grants
select has_function('public', 'platform_billing_health', array[]::text[], 'the function exists');
select is(has_function_privilege('anon', 'public.platform_billing_health()', 'execute'), false, 'anon cannot run it');
select is(has_function_privilege('authenticated', 'public.platform_billing_health()', 'execute'), true,
  'a signed-in user can reach it (the body refuses anyone who is not a fresh admin)');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'platform_billing_health'
           and p.prosecdef and p.proconfig = array['search_path=""']), 1, 'it is SECURITY DEFINER with an empty search_path');

-- ------------------------------------------------------------ no session
set local role authenticated;
select set_config('request.jwt.claims', '', true);
select throws_ok($$select public.platform_billing_health()$$, '42501', null, 'with no session the call is refused');

-- ------------------------------------------------------------ [X] refused: not a fresh admin
select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000a1', 'launch-i-admin@synthetic.test', 'aal1', 'password', 0), true);
insert into answers select 'r1', public.platform_billing_health();
select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000a1', 'launch-i-admin@synthetic.test', 'aal2', 'totp', 30), true);
insert into answers select 'r2', public.platform_billing_health();
select is((select v ->> 'error' from answers where k = 'r1'), 'not_found', '[X] an admin with the password only (aal1) is refused');
select is((select v ->> 'error' from answers where k = 'r2'), 'not_found', '[X] an admin whose code is 30 hours old is refused');
select ok((select not (v ? 'undelivered') from answers where k = 'r1'), 'and a refusal says nothing about the alerts');

-- ------------------------------------------------------------ [X] refused: not an admin at all
select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000a2', 'launch-i-owner-alpha@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'o1', public.platform_billing_health();
select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000a3', 'launch-i-staff-alpha@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 's1', public.platform_billing_health();
select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000a4', 'launch-i-owner-beta@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'b1', public.platform_billing_health();
select is((select v ->> 'error' from answers where k = 'o1'), 'not_found', '[X] an owner is refused');
select is((select v ->> 'error' from answers where k = 's1'), 'not_found', '[X] staff are refused');
select is((select v ->> 'error' from answers where k = 'b1'), 'not_found', '[X] the owner of another business is refused');
select is(pg_temp.audit_n(), 0, 'no refusal wrote an audit row');

-- ------------------------------------------------------------ a fresh admin
select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000a1', 'launch-i-admin@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'a1', public.platform_billing_health();
select is((select (v ->> 'undelivered')::int from answers where k = 'a1'), pg_temp.undelivered_n(), 'a fresh admin gets the count of undelivered alerts');
select cmp_ok((select (v ->> 'undelivered')::int from answers where k = 'a1'), '>=', 2, 'it includes the two recorded here and not the delivered one');
select is((select v #>> '{billing_job,last_result}' from answers where k = 'a1'), 'ok', 'the billing job heartbeat result');
select is((select (v #>> '{billing_job,last_run_at}')::timestamptz from answers where k = 'a1'), '2026-12-13 09:00:00+00'::timestamptz, 'and its last run');
select is((select v #>> '{reconcile_job,last_result}' from answers where k = 'a1'), 'partial', 'the reconcile job heartbeat result');
select is((select (v #>> '{reconcile_job,last_run_at}')::timestamptz from answers where k = 'a1'), '2026-12-13 08:37:00+00'::timestamptz, 'and its last run');
select is(pg_temp.audit_n(), 1, 'the read was audited once');
select is((select actor_kind || '|' || (metadata ->> 'undelivered') from public.audit_log
   where action = 'platform.billing_health_viewed' and actor_user_id = 'e0000000-0000-4000-8000-0000000000a1'),
  'platform_admin|' || pg_temp.undelivered_n(), 'as the platform admin, with the count only');

-- ------------------------------------------------------------ the answer follows the data
select pg_temp.deliver('li-stale-1');
select pg_temp.drop_reconcile();
insert into answers select 'a2', public.platform_billing_health();
select is((select (v ->> 'undelivered')::int from answers where k = 'a2'), (select (v ->> 'undelivered')::int - 1 from answers where k = 'a1'), 'delivering one alert lowers the count by one');
select is((select jsonb_typeof(v -> 'reconcile_job') from answers where k = 'a2'), 'null', 'a job that has never run is null');

reset role;
select * from finish();
rollback;
