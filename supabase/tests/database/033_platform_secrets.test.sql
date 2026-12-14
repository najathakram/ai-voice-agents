-- H02 PR-A (migration 20261214000000_platform_secrets.sql): provider keys entered by a platform admin are stored encrypted
-- (AES-GCM, done in the application) in public.platform_secrets, written and read only through admin-only functions. Every
-- refusal is {error:'not_found'} with no row and no audit row (no session raises). Synthetic data only: the "ciphertext" below
-- is a fake string. One transaction; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(37);

insert into auth.users (id, email, aud, role, raw_user_meta_data, email_confirmed_at) values
  ('e0000000-0000-4000-8000-0000000000d1', 'sec-admin@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('e0000000-0000-4000-8000-0000000000d2', 'sec-owner@synthetic.test', 'authenticated', 'authenticated', '{}', now());
insert into public.platform_admins (user_id) values ('e0000000-0000-4000-8000-0000000000d1');
insert into public.tenants (id, slug, name, status) values ('e1111111-1111-4111-8111-1111111111d1', 'sec-alpha', 'SEC Alpha (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('e1111111-1111-4111-8111-1111111111d1', 'e0000000-0000-4000-8000-0000000000d2', 'owner', true);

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
create function pg_temp.stored(p_name text, p_col text) returns text language sql security definer set search_path = '' as $f$
  select to_jsonb(s) ->> p_col from public.platform_secrets s where name = p_name;
$f$;
create function pg_temp.last_meta(p_action text) returns jsonb language sql security definer set search_path = '' as $f$
  select metadata from public.audit_log where action = p_action order by id desc limit 1;
$f$;
create function pg_temp.leaks(p_a text, p_b text) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where action like 'platform.secret%' and (metadata::text like '%' || p_a || '%' or metadata::text like '%' || p_b || '%');
$f$;
create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated;
grant execute on function pg_temp.claims(text, text, text, text, numeric), pg_temp.audit_n(text), pg_temp.rows_n(), pg_temp.stored(text, text), pg_temp.last_meta(text), pg_temp.leaks(text, text) to public;

-- Shape ---------------------------------------------------------------------------------------------------------------
select has_function('public', 'platform_secret_set', array['text', 'text', 'text', 'text', 'text'], 'platform_secret_set exists');
select has_function('public', 'platform_secret_tested', array['text', 'boolean'], 'platform_secret_tested exists');
select has_function('public', 'platform_secrets_status', array[]::text[], 'platform_secrets_status exists');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
           and p.proname in ('platform_secret_set', 'platform_secret_tested', 'platform_secrets_status')
           and p.prosecdef and p.proconfig = array['search_path=""']), 3, 'all three are SECURITY DEFINER with an empty search_path');
select is(has_function_privilege('anon', 'public.platform_secret_set(text, text, text, text, text)', 'execute')
          or has_function_privilege('anon', 'public.platform_secret_tested(text, boolean)', 'execute')
          or has_function_privilege('anon', 'public.platform_secrets_status()', 'execute'), false, 'anon cannot run any of them');
select is(has_function_privilege('authenticated', 'public.platform_secret_set(text, text, text, text, text)', 'execute')
          and has_function_privilege('authenticated', 'public.platform_secret_tested(text, boolean)', 'execute')
          and has_function_privilege('authenticated', 'public.platform_secrets_status()', 'execute'), true, 'a signed-in user can reach them (the body refuses non-admins)');
select is((select relrowsecurity from pg_class where oid = 'public.platform_secrets'::regclass), true, 'row level security is on');
select is((select count(*)::int from pg_policies where tablename = 'platform_secrets'), 0, 'and there is no policy');
select is(has_table_privilege('authenticated', 'public.platform_secrets', 'select')
          or has_table_privilege('anon', 'public.platform_secrets', 'select')
          or has_table_privilege('authenticated', 'public.platform_secrets', 'insert')
          or has_table_privilege('authenticated', 'public.platform_secrets', 'update'), false, 'neither anon nor a signed-in user has any grant on the table');
select is((select array_agg(column_name::text order by column_name) from information_schema.columns
           where table_schema = 'public' and table_name = 'platform_secrets'),
          array['auth_tag', 'ciphertext', 'iv', 'last4', 'name', 'updated_at', 'updated_by'], 'there is no plaintext column');
select throws_ok($$insert into public.platform_secrets (name, ciphertext, iv, auth_tag, last4) values ('APP_ENV', 'x', 'x', 'x', 'x')$$, '23514', null, 'a name outside the eleven is refused by the table');

-- Refusals: no session, anon, a business owner, an admin below aal2 ---------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '', true);
select throws_ok($$select public.platform_secret_set('RESEND_API_KEY', 'ct', 'iv', 'tag', '1234')$$, '42501', null, 'with no session a save is refused');
select throws_ok($$select public.platform_secrets_status()$$, '42501', null, 'and so is the status');

create temp table base as select pg_temp.audit_n('platform.secret%') as n, pg_temp.rows_n() as r,
  pg_temp.audit_n('platform.secret_set') as sets, pg_temp.audit_n('platform.secrets_viewed') as views;
grant select on base to authenticated;

select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000d2', 'sec-owner@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'owner_set', public.platform_secret_set('RESEND_API_KEY', 'ct', 'iv', 'tag', '1234');
insert into answers select 'owner_tested', public.platform_secret_tested('stripe', true);
insert into answers select 'owner_status', public.platform_secrets_status();
select is((select count(*)::int from answers where k like 'owner_%' and v ->> 'error' = 'not_found'), 3, '[X] a business owner is refused by all three');

select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000d1', 'sec-admin@synthetic.test', 'aal1', 'password', 0), true);
insert into answers select 'aal1_set', public.platform_secret_set('RESEND_API_KEY', 'ct', 'iv', 'tag', '1234');
insert into answers select 'aal1_tested', public.platform_secret_tested('stripe', true);
insert into answers select 'aal1_status', public.platform_secrets_status();
select is((select count(*)::int from answers where k like 'aal1_%' and v ->> 'error' = 'not_found'), 3, '[X] an admin without a verified code is refused by all three');
select is(pg_temp.rows_n() - (select r from base), 0, 'the refusals wrote no row');
select is(pg_temp.audit_n('platform.secret%') - (select n from base), 0, 'and no audit row');

-- An admin save --------------------------------------------------------------------------------------------------------
select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000d1', 'sec-admin@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'bad_name', public.platform_secret_set('APP_ENV', 'ct', 'iv', 'tag', '1234');
insert into answers select 'bad_blob', public.platform_secret_set('RESEND_API_KEY', '', 'iv', 'tag', '1234');
select is((select count(*)::int from answers where k in ('bad_name', 'bad_blob') and v ->> 'error' = 'invalid'), 2, 'an unknown name or an empty blob is answered invalid');
select is(pg_temp.rows_n() - (select r from base) + pg_temp.audit_n('platform.secret%') - (select n from base), 0, 'and writes nothing');

insert into answers select 'set1', public.platform_secret_set('STRIPE_SECRET_KEY', 'FAKECIPHERTEXT-aaa', 'FAKEIV', 'FAKETAG', 'f001');
select is((select v ->> 'ok' from answers where k = 'set1'), 'true', 'an aal2 admin can save');
select is(pg_temp.stored('STRIPE_SECRET_KEY', 'ciphertext'), 'FAKECIPHERTEXT-aaa', 'the blob is stored as sent');
select is(pg_temp.stored('STRIPE_SECRET_KEY', 'updated_by'), 'e0000000-0000-4000-8000-0000000000d1', 'with who saved it');
select is(pg_temp.audit_n('platform.secret_set') - (select sets from base), 1, 'the save was audited once');
select is(pg_temp.last_meta('platform.secret_set'), '{"name": "STRIPE_SECRET_KEY"}'::jsonb, 'the audit row holds the name and nothing else');
select is(pg_temp.leaks('FAKECIPHERTEXT', 'f001'), 0, 'no part of the value is in the audit log');

insert into answers select 'set2', public.platform_secret_set('STRIPE_SECRET_KEY', 'FAKECIPHERTEXT-bbb', 'FAKEIV', 'FAKETAG', 'f002');
select is(pg_temp.rows_n() - (select r from base), 1, 'a second save replaces the row');
select is(pg_temp.stored('STRIPE_SECRET_KEY', 'last4'), 'f002', 'with the new last four');

-- Tests recorded and status ---------------------------------------------------------------------------------------------
insert into answers select 'bad_provider', public.platform_secret_tested('paypal', true);
select is((select v ->> 'error' from answers where k = 'bad_provider'), 'invalid', 'an unknown provider is answered invalid');
insert into answers select 'tested', public.platform_secret_tested('stripe', true);
select is(pg_temp.last_meta('platform.secret_tested'), '{"provider": "stripe", "ok": true}'::jsonb, 'a recorded test holds the provider and the result only');

insert into answers select 'status1', public.platform_secrets_status();
select is((select v #>> '{secrets,0,last4}' from answers where k = 'status1'), 'f002', 'the status shows the last four');
select is((select v #>> '{secrets,0,updated_by_email}' from answers where k = 'status1'), 'sec-admin@synthetic.test', 'and who saved it');
select is((select position('FAKECIPHERTEXT' in v::text) from answers where k = 'status1'), 0, 'and never the ciphertext');
select is((select v #>> '{tests,0,provider}' from answers where k = 'status1') || ':' || (select v #>> '{tests,0,ok}' from answers where k = 'status1'), 'stripe:true', 'the latest test per provider is shown');
select is(pg_temp.audit_n('platform.secrets_viewed') - (select views from base), 1, 'the status read was audited');

-- A newer save of the same provider hides the older test; another provider keeps its own.
insert into answers select 'tested_twilio', public.platform_secret_tested('twilio', false);
insert into answers select 'set3', public.platform_secret_set('STRIPE_WEBHOOK_SECRET', 'FAKECIPHERTEXT-ccc', 'FAKEIV', 'FAKETAG', 'f003');
insert into answers select 'status2', public.platform_secrets_status();
select is((select jsonb_array_length(v -> 'tests') from answers where k = 'status2'), 1, 'a save after a test removes that provider''s test');
select is((select v #>> '{tests,0,provider}' from answers where k = 'status2'), 'twilio', 'and leaves the other provider''s');
select is((select jsonb_array_length(v -> 'secrets') from answers where k = 'status2'), 2, 'both saved names are listed');

select * from finish();
rollback;
