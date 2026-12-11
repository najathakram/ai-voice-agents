-- S4-F3: the text-alert switch of notification_pref_set is enforced in the database by role. Owners and managers may
-- change it; staff may change only the email switches; nobody reaches a business they are not an active member of.
-- Synthetic data only. One transaction; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(23);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000000a1', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a2', 'manager-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a3', 'staff-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a4', 'former-manager-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000000b1', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000000b3', 'staff-b@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11111111-1111-4111-8111-1111111111a1', 'pref-alpha', 'Pref Alpha (synthetic)', 'active', 'America/New_York'),
  ('22222222-2222-4222-8222-2222222222b2', 'pref-bravo', 'Pref Bravo (synthetic)', 'active', 'America/Chicago');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a2', 'manager', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'staff', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a4', 'manager', false),
  ('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b1', 'owner', true),
  ('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b3', 'staff', true);

create function pg_temp.ta() returns uuid language sql immutable as $f$ select '11111111-1111-4111-8111-1111111111a1'::uuid $f$;
create function pg_temp.tb() returns uuid language sql immutable as $f$ select '22222222-2222-4222-8222-2222222222b2'::uuid $f$;
-- Saved switch of one person, read as the database owner: "email|sms" or "none".
create function pg_temp.pref(p_tenant uuid, p_user uuid, p_kind text) returns text language sql security definer set search_path = '' as $f$
  select coalesce((select coalesce(email::text, '-') || '|' || coalesce(sms::text, '-') from public.notification_prefs
                   where tenant_id = p_tenant and user_id = p_user and kind = p_kind), 'none');
$f$;
create function pg_temp.n_audit(p_user uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where action = 'notification.pref_set' and actor_user_id = p_user;
$f$;
grant execute on function pg_temp.pref(uuid, uuid, text), pg_temp.n_audit(uuid) to public;

-- ------------------------------------------------------------ owner
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.notification_pref_set(pg_temp.ta(), 'urgent_call', null, true) ->> 'ok', 'true', 'owner: the text-alert switch can be turned on');
select is(public.notification_pref_set(pg_temp.ta(), 'urgent_call', false, false) ->> 'ok', 'true', 'owner: email and text switches can change together');

-- ------------------------------------------------------------ manager
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select is(public.notification_pref_set(pg_temp.ta(), 'urgent_call', null, true) ->> 'ok', 'true', 'manager: the text-alert switch can be turned on');

-- ------------------------------------------------------------ staff: email switches only
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
select is(public.notification_pref_set(pg_temp.ta(), 'urgent_call', null, true) ->> 'error', 'forbidden', 'staff: turning the text-alert switch on is refused');
select is(public.notification_pref_set(pg_temp.ta(), 'urgent_call', null, false) ->> 'error', 'forbidden', 'staff: turning the text-alert switch off is refused too');
select is(public.notification_pref_set(pg_temp.ta(), 'urgent_call', true, true) ->> 'error', 'forbidden', 'staff: an email change that carries a text change is refused whole');
select is(public.notification_pref_set(pg_temp.ta(), 'new_job', true, null) ->> 'ok', 'true', 'staff: their own email switch still works');
select is(public.notification_pref_set(pg_temp.ta(), 'urgent_call', true, null) ->> 'ok', 'true', 'staff: the urgent-call email switch still works');
select is(public.notification_pref_set(pg_temp.ta(), 'call_needs_you', null, true) ->> 'error', 'invalid', 'staff: the kind rule is unchanged (invalid before forbidden)');

-- ------------------------------------------------------------ not a member of the business named
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select is(public.notification_pref_set(pg_temp.ta(), 'urgent_call', null, true) ->> 'error', 'invalid', '[X] owner of B cannot set a text switch in A');
select is(public.notification_pref_set(pg_temp.ta(), 'urgent_call', true, null) ->> 'error', 'invalid', '[X] owner of B cannot set an email switch in A');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000000b3","role":"authenticated"}';
select is(public.notification_pref_set(pg_temp.ta(), 'urgent_call', null, true) ->> 'error', 'invalid', '[X] staff of B cannot set a text switch in A');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select is(public.notification_pref_set(pg_temp.tb(), 'urgent_call', null, true) ->> 'error', 'invalid', '[X] manager of A cannot set a text switch in B');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a4","role":"authenticated"}';
select is(public.notification_pref_set(pg_temp.ta(), 'urgent_call', null, true) ->> 'error', 'invalid', '[X] a manager whose membership ended cannot set a text switch');
set local request.jwt.claims = '';
select throws_ok($$select public.notification_pref_set('11111111-1111-4111-8111-1111111111a1', 'urgent_call', null, true)$$, '42501', 'not authenticated', 'no session: refused');

-- ------------------------------------------------------------ what was written
reset role;
select is(pg_temp.pref(pg_temp.ta(), 'a0000000-0000-4000-8000-0000000000a1', 'urgent_call'), 'false|false', 'owner row holds the last accepted change');
select is(pg_temp.pref(pg_temp.ta(), 'a0000000-0000-4000-8000-0000000000a2', 'urgent_call'), '-|true', 'manager row holds the text switch');
select is(pg_temp.pref(pg_temp.ta(), 'a0000000-0000-4000-8000-0000000000a3', 'urgent_call'), 'true|-', 'staff row holds only the email switch (sms stays unset)');
select is(pg_temp.pref(pg_temp.ta(), 'b0000000-0000-4000-8000-0000000000b1', 'urgent_call'), 'none', '[X] no row for the owner of B in A');
select is(pg_temp.pref(pg_temp.ta(), 'b0000000-0000-4000-8000-0000000000b3', 'urgent_call'), 'none', '[X] no row for the staff of B in A');
select is(pg_temp.pref(pg_temp.tb(), 'a0000000-0000-4000-8000-0000000000a2', 'urgent_call'), 'none', '[X] no row for the manager of A in B');
select is(pg_temp.pref(pg_temp.ta(), 'a0000000-0000-4000-8000-0000000000a4', 'urgent_call'), 'none', '[X] no row for the former manager');
select is(pg_temp.n_audit('a0000000-0000-4000-8000-0000000000a3'), 2, 'audit: staff have two accepted email changes and nothing for the refused ones');

select * from finish();
rollback;
