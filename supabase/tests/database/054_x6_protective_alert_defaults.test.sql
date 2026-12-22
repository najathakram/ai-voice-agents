-- X6: the four protective alert emails (call_needs_you, visit_booked, booking_not_confirmed, calendar_disconnected; not new_job) start on for the owner and managers of a NEW
-- business only. A business that existed before the migration (flag false) keeps the role defaults; a saved switch is never
-- overwritten. Synthetic data only. One transaction; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(18);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000053a1', 'owner-new@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000053a2', 'manager-new@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000053a3', 'staff-new@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000053b1', 'owner-old@synthetic.test', 'authenticated', 'authenticated', '{}');
-- 'old' stands for a business created before the migration: its flag is false.
insert into public.tenants (id, slug, name, status, timezone, protective_alert_defaults) values
  ('11111111-1111-4111-8111-1111111153a1', 'x6-new', 'X6 New (synthetic)', 'active', 'America/New_York', default),
  ('22222222-2222-4222-8222-2222222253b2', 'x6-old', 'X6 Old (synthetic)', 'active', 'America/New_York', false);
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-1111111153a1', 'a0000000-0000-4000-8000-0000000053a1', 'owner', true),
  ('11111111-1111-4111-8111-1111111153a1', 'a0000000-0000-4000-8000-0000000053a2', 'manager', true),
  ('11111111-1111-4111-8111-1111111153a1', 'a0000000-0000-4000-8000-0000000053a3', 'staff', true),
  ('22222222-2222-4222-8222-2222222253b2', 'b0000000-0000-4000-8000-0000000053b1', 'owner', true);

create function pg_temp.kinds(p_tenant uuid, p_user uuid) returns text language sql security definer set search_path = '' as $f$
  select coalesce(string_agg(kind || '=' || coalesce(email::text, 'null'), ',' order by kind), 'none')
  from public.notification_prefs where tenant_id = p_tenant and user_id = p_user;
$f$;
create function pg_temp.emails(p_user uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.notification_deliveries where user_id = p_user and channel = 'email';
$f$;
grant execute on function pg_temp.kinds(uuid, uuid), pg_temp.emails(uuid) to public;

select is((select column_default from information_schema.columns where table_schema = 'public' and table_name = 'tenants' and column_name = 'protective_alert_defaults'),
  'true', 'a new business is flagged by the column default');
select is(pg_temp.kinds('11111111-1111-4111-8111-1111111153a1', 'a0000000-0000-4000-8000-0000000053a1'),
  'booking_not_confirmed=true,calendar_disconnected=true,call_needs_you=true,visit_booked=true', 'new business: the owner has the four protective emails on');
select is(pg_temp.kinds('11111111-1111-4111-8111-1111111153a1', 'a0000000-0000-4000-8000-0000000053a2'),
  'booking_not_confirmed=true,calendar_disconnected=true,call_needs_you=true,visit_booked=true', 'new business: so does a manager');
select is(pg_temp.kinds('11111111-1111-4111-8111-1111111153a1', 'a0000000-0000-4000-8000-0000000053a3'), 'none', 'new business: staff gets no saved switch');
select is(pg_temp.kinds('22222222-2222-4222-8222-2222222253b2', 'b0000000-0000-4000-8000-0000000053b1'), 'none', 'an existing business gets no saved switch');

-- Effective list and real sending agree.
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000053a1","role":"authenticated"}';
select is((select array_agg(kind order by kind) from public.notification_prefs_effective('11111111-1111-4111-8111-1111111153a1') where email and kind in ('booking_not_confirmed', 'calendar_disconnected', 'call_needs_you', 'new_job', 'visit_booked')),
  array['booking_not_confirmed', 'calendar_disconnected', 'call_needs_you', 'visit_booked'], 'the settings list shows the four on and new_job off');
select is((select email from public.notification_prefs_effective('11111111-1111-4111-8111-1111111153a1') where kind = 'visit_changed'), false, 'the other kinds stay off');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000053b1","role":"authenticated"}';
select is((select email from public.notification_prefs_effective('22222222-2222-4222-8222-2222222253b2') where kind = 'new_job'), false, 'an existing business still shows new_job off');
reset role;

-- One callback or job call raises both kinds and sends one email.
select isnt(private.notify('11111111-1111-4111-8111-1111111153a1', 'call_needs_you', 'system', null, false, 'x6-new-1'), null, 'a call-needs-you alert is made in the new business');
select isnt(private.notify('11111111-1111-4111-8111-1111111153a1', 'new_job', 'system', null, false, 'x6-new-2'), null, 'and the new-job alert of the same call');
select is(pg_temp.emails('a0000000-0000-4000-8000-0000000053a1'), 1, 'the new business owner gets exactly one email for the two');
select is(pg_temp.emails('a0000000-0000-4000-8000-0000000053a2'), 1, 'and the manager');
select isnt(private.notify('22222222-2222-4222-8222-2222222253b2', 'new_job', 'system', null, false, 'x6-old-1'), null, 'an alert is made in the existing business');
select is(pg_temp.emails('b0000000-0000-4000-8000-0000000053b1'), 0, 'the existing business owner gets no email for it (role default unchanged)');

-- An existing business gets no call_needs_you email either (role default unchanged).
select isnt(private.notify('22222222-2222-4222-8222-2222222253b2', 'call_needs_you', 'system', null, false, 'x6-old-2'), null, 'a call-needs-you alert is made in the existing business');
select is(pg_temp.emails('b0000000-0000-4000-8000-0000000053b1'), 0, 'and the existing business owner still gets no email for it');

-- A promotion from staff seeds the four switches; a reactivation keeps a switch the person turned off.
update public.memberships set role = 'manager' where tenant_id = '11111111-1111-4111-8111-1111111153a1' and user_id = 'a0000000-0000-4000-8000-0000000053a3';
select is(pg_temp.kinds('11111111-1111-4111-8111-1111111153a1', 'a0000000-0000-4000-8000-0000000053a3'),
  'booking_not_confirmed=true,calendar_disconnected=true,call_needs_you=true,visit_booked=true', 'staff promoted to manager gets the four protective emails on');
update public.notification_prefs set email = false
  where tenant_id = '11111111-1111-4111-8111-1111111153a1' and user_id = 'a0000000-0000-4000-8000-0000000053a2' and kind = 'visit_booked';
update public.memberships set active = false where tenant_id = '11111111-1111-4111-8111-1111111153a1' and user_id = 'a0000000-0000-4000-8000-0000000053a2';
update public.memberships set active = true where tenant_id = '11111111-1111-4111-8111-1111111153a1' and user_id = 'a0000000-0000-4000-8000-0000000053a2';
select is(pg_temp.kinds('11111111-1111-4111-8111-1111111153a1', 'a0000000-0000-4000-8000-0000000053a2'),
  'booking_not_confirmed=true,calendar_disconnected=true,call_needs_you=true,visit_booked=false', 'a reactivated manager keeps the switch they turned off');

select * from finish();
rollback;
