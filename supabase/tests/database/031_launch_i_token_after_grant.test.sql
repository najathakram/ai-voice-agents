-- Launch I fix round 1 (migration 20261213110000_platform_admin_token_after_grant.sql): a token issued before an admin was
-- (re)granted is not an admin token. `private.is_platform_admin()` needs the jwt `iat` at or after the second the admin row was
-- written. A lost device that refreshed between "delete the row" and "grant again" holds exactly such a token.
-- Synthetic data only. One transaction; rolled back. now() is fixed inside a transaction, so ages are computed from it.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(15);

insert into auth.users (id, email, aud, role, raw_user_meta_data, email_confirmed_at) values
  ('e3000000-0000-4000-8000-0000000000a1', 'launch-i-grant@synthetic.test', 'authenticated', 'authenticated', '{}', now());
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('e3f00000-0000-4000-8000-0000000000a1', 'e3000000-0000-4000-8000-0000000000a1', 'synthetic phone', 'totp', 'verified', now(), now());

-- A claim set with an explicit iat (null: no iat claim at all). The totp sign-in is fresh in every case, so only iat varies.
create function pg_temp.claims_iat(p_iat jsonb) returns text language sql as $f$
  select json_strip_nulls(json_build_object('sub', 'e3000000-0000-4000-8000-0000000000a1', 'role', 'authenticated',
    'aal', 'aal2', 'iat', p_iat,
    'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint))))::text
$f$;
create function pg_temp.ago(p_minutes integer) returns jsonb language sql as $f$
  select to_jsonb(extract(epoch from now() - p_minutes * interval '1 minute')::bigint)
$f$;
create function pg_temp.granted_at() returns timestamptz language sql security definer set search_path = '' as $f$
  select created_at from public.platform_admins where user_id = 'e3000000-0000-4000-8000-0000000000a1';
$f$;
create function pg_temp.old_grant() returns void language sql security definer set search_path = '' as $f$
  insert into public.platform_admins (user_id, created_at) values ('e3000000-0000-4000-8000-0000000000a1', now() - interval '3 hours');
$f$;
create function pg_temp.remove_admin() returns void language sql security definer set search_path = '' as $f$
  delete from public.platform_admins where user_id = 'e3000000-0000-4000-8000-0000000000a1';
$f$;
create function pg_temp.audit_n() returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where actor_user_id = 'e3000000-0000-4000-8000-0000000000a1' and action = 'platform.tenants_listed';
$f$;
create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated;
grant execute on function pg_temp.claims_iat(jsonb), pg_temp.ago(integer), pg_temp.granted_at(), pg_temp.old_grant(), pg_temp.remove_admin(), pg_temp.audit_n() to public;

-- An admin granted three hours ago, with a token from two hours ago: still an admin (the rule only looks at grant time).
select pg_temp.old_grant();
set local role authenticated;
select set_config('request.jwt.claims', pg_temp.claims_iat(pg_temp.ago(120)), true);
select is((public.platform_access() ->> 'active'), 'true', 'a token issued after an old grant is an admin token');

-- The row is deleted (lost phone) and granted again by the operator.
reset role;
select pg_temp.remove_admin();
select is((public.platform_admin_grant_service('e3000000-0000-4000-8000-0000000000a1') ->> 'granted'), 'true', 'granting again after the delete writes a new row');
select is(pg_temp.granted_at(), now(), 'and the new row has a new created_at (now), not the old three hours ago');

set local role authenticated;
-- The old device's token, refreshed ten minutes ago: before the new grant.
select set_config('request.jwt.claims', pg_temp.claims_iat(pg_temp.ago(10)), true);
select is((public.platform_access() ->> 'active'), 'false', '[X] a token issued before the grant is refused');
select is((public.platform_access() ->> 'admin_row'), 'true', 'while the row itself exists');
insert into answers select 't1', public.platform_tenants_list();
select is((select v ->> 'error' from answers where k = 't1'), 'not_found', '[X] and the console reads refuse it');
select is(pg_temp.audit_n(), 0, 'with no audit row');
-- A token issued a second before the grant is refused, one issued at or after it is allowed.
select set_config('request.jwt.claims', pg_temp.claims_iat(to_jsonb(floor(extract(epoch from now()))::bigint - 1)), true);
select is((public.platform_access() ->> 'active'), 'false', '[X] a token issued one second before the grant is refused');
select set_config('request.jwt.claims', pg_temp.claims_iat(to_jsonb(floor(extract(epoch from now()))::bigint)), true);
select is((public.platform_access() ->> 'active'), 'true', 'a token issued in the second of the grant is allowed (the sign-in right after it)');
select set_config('request.jwt.claims', pg_temp.claims_iat(pg_temp.ago(-5)), true);
select is((public.platform_access() ->> 'active'), 'true', 'a token issued after the grant is allowed');
insert into answers select 't2', public.platform_tenants_list();
select is((select v ->> 'ok' from answers where k = 't2'), 'true', 'and the console reads work, audited');

-- Fail closed: no iat, junk iat, milliseconds, a fraction, an array.
select set_config('request.jwt.claims', pg_temp.claims_iat(null), true);
select is((public.platform_access() ->> 'active'), 'false', '[X] a token with no iat is refused');
select set_config('request.jwt.claims', pg_temp.claims_iat('"soon"'::jsonb), true);
select is((public.platform_access() ->> 'active'), 'false', '[X] a text iat is refused');
select set_config('request.jwt.claims', pg_temp.claims_iat(to_jsonb(extract(epoch from now())::bigint * 1000)), true);
select is((public.platform_access() ->> 'active'), 'false', '[X] an iat in milliseconds is refused');
select set_config('request.jwt.claims', pg_temp.claims_iat('[1]'::jsonb), true);
select is((public.platform_access() ->> 'active'), 'false', '[X] an iat that is an array is refused and does not raise');

reset role;
select * from finish();
rollback;
