-- S4-F2 (migration 20261213130000_platform_paused_senders.sql): the platform admin start page lists text senders the breaker
-- paused, through one admin-only function that records the read. Every refusal is {error:'not_found'} (no session raises).
-- Synthetic data only. One transaction; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(16);

insert into auth.users (id, email, aud, role, raw_user_meta_data, email_confirmed_at) values
  ('e0000000-0000-4000-8000-0000000000c1', 'ps-admin@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('e0000000-0000-4000-8000-0000000000c2', 'ps-owner@synthetic.test', 'authenticated', 'authenticated', '{}', now());
insert into public.platform_admins (user_id) values ('e0000000-0000-4000-8000-0000000000c1');
insert into public.tenants (id, slug, name, status) values
  ('e1111111-1111-4111-8111-1111111111c1', 'ps-alpha', 'PS Alpha (synthetic)', 'active'),
  ('e2222222-2222-4222-8222-2222222222c2', 'ps-beta', 'PS Beta (synthetic)', 'active'),
  ('e3333333-3333-4333-8333-3333333333c3', 'ps-gamma', 'PS Gamma (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('e1111111-1111-4111-8111-1111111111c1', 'e0000000-0000-4000-8000-0000000000c2', 'owner', true);

create function pg_temp.claims(p_uid text, p_email text, p_aal text, p_method text, p_age_hours numeric) returns text language sql as $f$
  select json_strip_nulls(json_build_object('sub', p_uid, 'role', 'authenticated', 'email', p_email, 'iat', extract(epoch from now())::bigint, 'aal', p_aal,
    'amr', json_build_array(json_build_object('method', p_method, 'timestamp', extract(epoch from now() - p_age_hours * interval '1 hour')::bigint))))::text
$f$;
create function pg_temp.setup_senders() returns void language sql security definer set search_path = '' as $f$
  update public.text_senders set state = 'ready', messaging_service_sid = 'MG-ps-platform', updated_at = now() where scope = 'platform';
  insert into public.text_senders (scope, tenant_id, messaging_service_sid, phone_e164, state, state_reason) values
    ('tenant', 'e1111111-1111-4111-8111-1111111111c1', 'MG-ps-alpha', '+15555550101', 'suspended', 'carrier_errors'),
    ('tenant', 'e2222222-2222-4222-8222-2222222222c2', 'MG-ps-beta', '+15555550102', 'ready', null),
    ('tenant', 'e3333333-3333-4333-8333-3333333333c3', 'MG-ps-gamma', '+15555550103', 'pending', null);
$f$;
create function pg_temp.suspend_platform() returns void language sql security definer set search_path = '' as $f$
  update public.text_senders set state = 'suspended', state_reason = 'something_new' where scope = 'platform';
$f$;
create function pg_temp.suspend_beta() returns void language sql security definer set search_path = '' as $f$
  update public.text_senders set state = 'suspended', state_reason = 'carrier_errors' where tenant_id = 'e2222222-2222-4222-8222-2222222222c2';
$f$;
create function pg_temp.audit_n() returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where action = 'platform.paused_senders_viewed';
$f$;
create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated;
grant execute on function pg_temp.claims(text, text, text, text, numeric), pg_temp.setup_senders(), pg_temp.suspend_platform(),
  pg_temp.suspend_beta(), pg_temp.audit_n() to public;

select has_function('public', 'platform_paused_senders', array[]::text[], 'the function exists');
select is(has_function_privilege('anon', 'public.platform_paused_senders()', 'execute'), false, 'anon cannot run it');
select is(has_function_privilege('authenticated', 'public.platform_paused_senders()', 'execute'), true, 'a signed-in user can reach it (the body refuses non-admins)');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'platform_paused_senders'
           and p.prosecdef and p.proconfig = array['search_path=""']), 1, 'it is SECURITY DEFINER with an empty search_path');

select pg_temp.setup_senders();
set local role authenticated;
select set_config('request.jwt.claims', '', true);
select throws_ok($$select public.platform_paused_senders()$$, '42501', null, 'with no session the call is refused');

create temp table base as select pg_temp.audit_n() as n;
grant select on base to authenticated;
select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000c2', 'ps-owner@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'owner', public.platform_paused_senders();
select is((select v ->> 'error' from answers where k = 'owner'), 'not_found', '[X] a business owner is refused');
select is(pg_temp.audit_n() - (select n from base), 0, 'and the refusal wrote no audit row');

-- Only the one suspended tenant sender; ready, pending and the ready platform sender are left out.
select set_config('request.jwt.claims', pg_temp.claims('e0000000-0000-4000-8000-0000000000c1', 'ps-admin@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'one', public.platform_paused_senders();
select is((select jsonb_array_length(v -> 'senders') from answers where k = 'one'), 1, 'only the suspended sender is listed');
select is((select v #>> '{senders,0,tenant_name}' from answers where k = 'one'), 'PS Alpha (synthetic)', 'with the business name');
select is((select v #>> '{senders,0,state_reason}' from answers where k = 'one'), 'carrier_errors', 'and the reason');
select is(pg_temp.audit_n() - (select n from base), 1, 'the admin read was audited once');

-- A suspended platform sender and a second suspended business.
select pg_temp.suspend_platform();
select pg_temp.suspend_beta();
insert into answers select 'three', public.platform_paused_senders();
select is((select jsonb_array_length(v -> 'senders') from answers where k = 'three'), 3, 'two businesses and the platform sender are listed');
select is((select count(*)::int from jsonb_array_elements((select v -> 'senders' from answers where k = 'three')) e
           where e ->> 'scope' = 'platform' and e -> 'tenant_id' = 'null'::jsonb and e -> 'tenant_name' = 'null'::jsonb), 1, 'the platform sender has no business');
select is((select count(*)::int from jsonb_array_elements((select v -> 'senders' from answers where k = 'three')) e
           where (select array_agg(k order by k) from jsonb_object_keys(e) k) <> array['scope', 'state_reason', 'tenant_id', 'tenant_name']), 0,
  'no row carries a key beyond the four listed (no time)');
select is((select position('MG-ps' in v::text) from answers where k = 'three'), 0, 'no service id');
select is((select position('+1555' in v::text) from answers where k = 'three'), 0, 'no phone number');

reset role;
select * from finish();
rollback;
