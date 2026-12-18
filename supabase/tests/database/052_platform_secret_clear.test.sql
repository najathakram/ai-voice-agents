-- Q95 B3 (migration 20261217090000_platform_secret_clear.sql): an admin can clear a stored provider value; nobody else can.
-- Refusals are {error:'not_found'} with no row change and no audit row; no session raises. The audit row holds the name only.
-- Synthetic data only; one transaction; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(15);

insert into auth.users (id, email, aud, role, raw_user_meta_data, email_confirmed_at) values
  ('e0000000-0000-4000-8000-0000000000e1', 'clr-admin@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('e0000000-0000-4000-8000-0000000000e2', 'clr-owner@synthetic.test', 'authenticated', 'authenticated', '{}', now());
insert into public.platform_admins (user_id) values ('e0000000-0000-4000-8000-0000000000e1');
insert into public.tenants (id, slug, name, status) values ('e1111111-1111-4111-8111-1111111111e1', 'clr-alpha', 'CLR Alpha (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('e1111111-1111-4111-8111-1111111111e1', 'e0000000-0000-4000-8000-0000000000e2', 'owner', true);
insert into public.platform_secrets (name, ciphertext, iv, auth_tag, last4) values ('TWILIO_ACCOUNT_SID', 'FAKECIPHERTEXT-clr', 'FAKEIV', 'FAKETAG', 'c001');

create function pg_temp.claims(p_uid text, p_email text, p_aal text, p_method text, p_age_hours numeric) returns text language sql as $f$
  select json_strip_nulls(json_build_object('sub', p_uid, 'role', 'authenticated', 'email', p_email, 'iat', extract(epoch from now())::bigint, 'aal', p_aal,
    'amr', json_build_array(json_build_object('method', p_method, 'timestamp', extract(epoch from now() - p_age_hours * interval '1 hour')::bigint))))::text
$f$;
create function pg_temp.audit_n(p_like text) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where action like p_like;
$f$;
create function pg_temp.rows_n() returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.platform_secrets;
$f$;
create function pg_temp.last_meta(p_action text) returns jsonb language sql security definer set search_path = '' as $f$
  select metadata from public.audit_log where action = p_action order by id desc limit 1;
$f$;
create function pg_temp.record_test() returns void language sql security definer set search_path = '' as $f$
  insert into public.audit_log (actor_kind, action, resource_type, metadata) values ('platform_admin', 'platform.secret_tested', 'platform', '{"provider":"twilio","ok":true}');
$f$;
create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated;
grant execute on function pg_temp.claims(text, text, text, text, numeric), pg_temp.audit_n(text), pg_temp.rows_n(), pg_temp.last_meta(text), pg_temp.record_test() to public;

select has_function('public', 'platform_secret_clear', array['text'], 'platform_secret_clear exists');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'platform_secret_clear'
           and p.prosecdef and p.proconfig = array['search_path=""']), 1, 'it is SECURITY DEFINER with an empty search_path');
select is(has_function_privilege('anon', 'public.platform_secret_clear(text)', 'execute'), false, 'anon cannot run it');
select is(has_function_privilege('authenticated', 'public.platform_secret_clear(text)', 'execute'), true, 'a signed-in user can reach it (the body refuses non-admins)');

create temp table base as select pg_temp.rows_n() as r, pg_temp.audit_n('platform.secret%') as n;
grant select on base to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', '', true);
select throws_ok($$select public.platform_secret_clear('TWILIO_ACCOUNT_SID')$$, '42501', null, 'with no session a clear is refused');

select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000e2', 'clr-owner@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'owner', public.platform_secret_clear('TWILIO_ACCOUNT_SID');
select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000e1', 'clr-admin@synthetic.test', 'aal1', 'password', 0), true);
insert into answers select 'aal1', public.platform_secret_clear('TWILIO_ACCOUNT_SID');
select is((select count(*)::int from answers where v ->> 'error' = 'not_found'), 2, '[X] a business owner and an admin without a verified code are both refused');
select is(pg_temp.rows_n() - (select r from base), 0, 'the refusals removed nothing');
select is(pg_temp.audit_n('platform.secret%') - (select n from base), 0, 'and wrote no audit row');

select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000e1', 'clr-admin@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'bad_name', public.platform_secret_clear('APP_ENV');
select is((select v ->> 'error' from answers where k = 'bad_name'), 'invalid', 'a name that is not a provider value is answered invalid');
select is(pg_temp.rows_n() - (select r from base), 0, 'and removes nothing');

select pg_temp.record_test();
insert into answers select 'clear', public.platform_secret_clear('TWILIO_ACCOUNT_SID');
select is((select v ->> 'cleared' from answers where k = 'clear'), 'true', 'an aal2 admin clears the value');
select is(pg_temp.rows_n() - (select r from base), -1, 'the row is gone');
select is(pg_temp.last_meta('platform.secret_cleared'), '{"name": "TWILIO_ACCOUNT_SID"}'::jsonb, 'the audit row holds the name and nothing else');
insert into answers select 'again', public.platform_secret_clear('TWILIO_ACCOUNT_SID');
select is((select v ->> 'cleared' from answers where k = 'again') || ':' || pg_temp.audit_n('platform.secret_cleared')::text, 'false:1', 'clearing an empty field is a no-op and is not audited again');
insert into answers select 'status', public.platform_secrets_status();
select is((select jsonb_array_length(v -> 'tests') from answers where k = 'status'), 0, 'a clear hides the provider''s older test, like a save');

select * from finish();
rollback;
