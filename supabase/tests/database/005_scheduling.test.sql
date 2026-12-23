-- Scheduling (migrations 0500 and 0700): RLS and grants, token table, overlap exclusion, buffers, stale holds, state machine,
-- confirm/move/cancel/finish, settings, calendar connections, the sync columns and the record function (P26: the visit row
-- is the truth, one function is the only place a visit is confirmed by the calendar), tenant isolation, one audit row per write.
-- Synthetic data only. Times are built from now() in the tenant time zone, so the file does not age.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(488);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-00000000000a', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-00000000000c', 'staff-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-00000000000e', 'manager-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-00000000000a', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11111111-1111-4111-8111-111111111111', 'alpha-builders', 'Alpha Builders (synthetic)', 'active', 'America/New_York'),
  ('22222222-2222-4222-8222-222222222222', 'bravo-roofing', 'Bravo Roofing (synthetic)', 'active', 'America/Chicago');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000a', 'owner', true),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000c', 'staff', true),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000e', 'manager', true),
  ('22222222-2222-4222-8222-222222222222', 'b0000000-0000-4000-8000-00000000000a', 'owner', true);
insert into public.contacts (id, tenant_id, name, phone_e164) values
  ('c0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Pat Rivera', '+15550150001'),
  ('c0000000-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'Bea Other', '+15550150002');
insert into public.leads (id, tenant_id, contact_id, stage) values
  ('e0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'c0000000-0000-4000-8000-000000000001', 'new');

create function pg_temp.ta() returns uuid language sql immutable as $f$ select '11111111-1111-4111-8111-111111111111'::uuid $f$;
create function pg_temp.tb() returns uuid language sql immutable as $f$ select '22222222-2222-4222-8222-222222222222'::uuid $f$;
-- A local wall-clock time on a day N days from now in tenant A's zone, as an instant.
create function pg_temp.slot(p_days integer, p_hhmm text) returns timestamptz language sql stable as $f$
  select ((date_trunc('day', now() at time zone 'America/New_York') + p_days * interval '1 day' + p_hhmm::time)
          at time zone 'America/New_York');
$f$;
create function pg_temp.day(p_days integer) returns date language sql stable as $f$
  select (date_trunc('day', now() at time zone 'America/New_York') + p_days * interval '1 day')::date;
$f$;
-- The audit rows tenant A gained since the last call, as a comma list in write order ('' for none).
create temp table mark (last_id bigint not null);
insert into mark values (0);
grant all on mark to public;
create function pg_temp.new_audit() returns text language plpgsql security definer set search_path = '' as $f$
declare v text; v_max bigint;
begin
  select string_agg(a.action, ',' order by a.id), max(a.id) into v, v_max
  from public.audit_log a where a.tenant_id = '11111111-1111-4111-8111-111111111111' and a.id > (select last_id from mark);
  if v_max is not null then update mark set last_id = v_max; end if;
  return coalesce(v, '');
end;
$f$;
grant execute on function pg_temp.ta(), pg_temp.tb(), pg_temp.slot(integer, text), pg_temp.day(integer), pg_temp.new_audit() to public;
create temp table res (k text primary key, j jsonb);
grant all on res to public;

-- ------------------------------------------------------------ structure
select is((select count(*)::int from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity
           and relname in ('staff', 'appointment_types', 'staff_appointment_types', 'business_hours', 'closed_dates',
                           'appointments', 'calendar_connections', 'calendar_tokens')), 8, 'RLS is on for all eight scheduling tables');
select is(to_regclass('public.calendar_events'), null, 'P26: the event ledger table is gone (the visit row is the only truth)');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and grantee = 'authenticated' and privilege_type <> 'SELECT'
             and table_name in ('staff', 'appointment_types', 'staff_appointment_types', 'business_hours', 'closed_dates',
                                'appointments', 'calendar_connections', 'calendar_tokens')), 0, 'authenticated has SELECT only');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and table_name = 'calendar_tokens' and grantee in ('authenticated', 'anon')), 0,
  'calendar_tokens has no grant for authenticated or anon');
select is((select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'calendar_tokens'), 0,
  'calendar_tokens has no policy');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and grantee = 'anon'
             and table_name in ('staff', 'appointment_types', 'staff_appointment_types', 'business_hours', 'closed_dates',
                                'appointments', 'calendar_connections', 'calendar_tokens')), 0, 'anon has nothing');
select is((select count(*)::int from pg_constraint where conrelid = 'public.appointments'::regclass and contype = 'x'), 1,
  'the appointments exclusion constraint exists');

select is((select relrowsecurity from pg_class where oid = 'public.job_leases'::regclass), true, 'RLS is on for job_leases');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and table_name = 'job_leases' and grantee in ('authenticated', 'anon')), 0,
  'job_leases has no grant for authenticated or anon');
select is((select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'job_leases'), 0, 'job_leases has no policy');

-- ------------------------------------------------------------ owner sets up the week, people and kinds of visit
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
insert into res select 'hours', public.business_hours_set(pg_temp.ta(),
  '[{"weekday":0,"opens":"08:00","closes":"18:00"},{"weekday":1,"opens":"08:00","closes":"18:00"},{"weekday":2,"opens":"08:00","closes":"18:00"},
    {"weekday":3,"opens":"08:00","closes":"18:00"},{"weekday":4,"opens":"08:00","closes":"18:00"},{"weekday":5,"opens":"08:00","closes":"18:00"},
    {"weekday":6,"opens":"08:00","closes":"18:00"}]');
select is((select j ->> 'ok' from res where k = 'hours'), 'true', 'business hours for the whole week saved');
select is(pg_temp.new_audit(), 'business_hours.set', 'audit: one business_hours.set row');
select is((select count(*)::int from public.business_hours where tenant_id = pg_temp.ta()), 7, 'seven weekday rows');

insert into res select 's1', public.staff_save(pg_temp.ta(), null, '  Alex Lead  ', 'Estimator', 'blue', null);
insert into res select 's2', public.staff_save(pg_temp.ta(), null, 'Blair Second', null, 'green', 'a0000000-0000-4000-8000-00000000000c');
insert into res select 's3', public.staff_save(pg_temp.ta(), null, 'Casey Third', null, 'amber', null);
select is(pg_temp.new_audit(), 'staff.created,staff.created,staff.created', 'audit: three staff.created rows');
select is((select name from public.staff where id = (select (j ->> 'id')::uuid from res where k = 's1')), 'Alex Lead', 'name is trimmed');
insert into res select 't1', public.appointment_type_save(pg_temp.ta(), null, 'Site estimate', 60, 15, 15, 120, 30);
insert into res select 't2', public.appointment_type_save(pg_temp.ta(), null, 'Quick look', 30, 0, 0, 0, 30);
insert into res select 't3', public.appointment_type_save(pg_temp.ta(), null, 'Planned job', 60, 0, 0, 10080, 60);
select is(pg_temp.new_audit(), 'appointment_type.created,appointment_type.created,appointment_type.created', 'audit: three appointment_type.created rows');
-- s1 does t1 only
insert into res select 'st', public.staff_types_set(pg_temp.ta(), (select (j ->> 'id')::uuid from res where k = 's1'), array[(select (j ->> 'id')::uuid from res where k = 't1')]);
select is(pg_temp.new_audit(), 'staff.types_set', 'audit: staff.types_set');
reset role;
create temp table ids (k text primary key, v uuid);
grant all on ids to public;
insert into ids select 's1', (j ->> 'id')::uuid from res where k = 's1';
insert into ids select 's2', (j ->> 'id')::uuid from res where k = 's2';
insert into ids select 's3', (j ->> 'id')::uuid from res where k = 's3';
insert into ids select 't1', (j ->> 'id')::uuid from res where k = 't1';
insert into ids select 't2', (j ->> 'id')::uuid from res where k = 't2';
insert into ids select 't3', (j ->> 'id')::uuid from res where k = 't3';
create function pg_temp.id(p_k text) returns uuid language sql stable as $f$ select v from ids where k = p_k $f$;
grant execute on function pg_temp.id(text) to public;
-- Fixed connection ids (the caller chooses the id before it encrypts: H10), event ids by generation.
insert into ids values ('c2', 'cd000000-0000-4000-8000-000000000001'), ('c2b', 'cd000000-0000-4000-8000-000000000002'), ('c2c', 'cd000000-0000-4000-8000-000000000003');
create function pg_temp.ev(p_k text, p_gen integer) returns text language sql stable as $f$
  select replace(pg_temp.id(p_k)::text, '-', '') || lpad(to_hex(p_gen), 2, '0') $f$;
grant execute on function pg_temp.ev(text, integer) to public;

-- One fixed refresh token (the holder of a token refresh claim).
create function pg_temp.tk() returns uuid language sql immutable as $f$ select 'ee000000-0000-4000-8000-0000000000e1'::uuid $f$;
grant execute on function pg_temp.tk() to public;

-- Sync helpers. lx: a direct write to the visits as the test's own set-up (the write flag, switched off again).
create function pg_temp.lx(p_sql text) returns void language plpgsql as $f$
begin
  perform pg_catalog.set_config('app.appointment_write', 'on', true);
  execute p_sql;
  perform pg_catalog.set_config('app.appointment_write', '', true);
end; $f$;
-- The screen's word for a visit's outside calendar, a visit's status, and its sync columns as text "gen/version/synced/problem".
create function pg_temp.cal(p_k text) returns text language sql stable as $f$
  select public.appointment_calendar_state(a) from public.appointments a where a.id = pg_temp.id(p_k) $f$;
create function pg_temp.vs(p_k text) returns text language sql stable as $f$
  select a.status from public.appointments a where a.id = pg_temp.id(p_k) $f$;
create function pg_temp.sy(p_k text) returns text language sql stable as $f$
  select a.calendar_event_gen || '/' || a.sync_version || '/' || coalesce(a.synced_version::text, '-') || '/' || coalesce(a.sync_problem, '-')
  from public.appointments a where a.id = pg_temp.id(p_k) $f$;
-- What the engine passes to the record function for a visit, taken from the visit as it is now.
create function pg_temp.rec(p_k text, p_kind text, p_problem text default null, p_version integer default null) returns jsonb language sql as $f$
  select public.calendar_sync_record_service(pg_temp.ta(), a.id, coalesce(p_version, a.sync_version), a.calendar_connection_id, a.calendar_event_gen::integer,
    p_kind, a.starts_at, a.ends_at, p_problem)
  from public.appointments a where a.id = pg_temp.id(p_k) $f$;
-- Build a visit in any state (superuser set-up; the visit has no hold when it is not held). `p_synced`: the copy is current.
create function pg_temp.mkvisit(p_key text, p_status text, p_staff text, p_day integer, p_hhmm text, p_conn uuid, p_synced boolean, p_problem text default null)
  returns uuid language plpgsql as $f$
declare
  v_id uuid := gen_random_uuid();
  v_start timestamptz := pg_temp.slot(p_day, p_hhmm);
  v_first text := case when p_status in ('pending_external', 'reconciliation_required') then 'held' else p_status end;
begin
  perform pg_catalog.set_config('app.appointment_write', 'on', true);
  insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end,
                                   status, hold_expires_at, finished_at, created_by_kind, calendar_connection_id)
  values (v_id, pg_temp.ta(), pg_temp.id(p_staff), pg_temp.id('t2'), v_start, v_start + interval '30 minutes', v_start,
          v_start + interval '30 minutes', v_first, case when v_first = 'held' then now() + interval '1 hour' end,
          case when v_first in ('completed', 'no_show') then now() end, 'user', p_conn);
  if p_status in ('pending_external', 'reconciliation_required') then
    update public.appointments set status = 'pending_external', hold_expires_at = null where id = v_id;
  end if;
  if p_status = 'reconciliation_required' then
    update public.appointments set status = 'reconciliation_required' where id = v_id;
  end if;
  update public.appointments
  set sync_version = 1, synced_version = case when p_synced then 1 end,
      sync_dirty_since = case when p_synced then null else now() end, sync_problem = p_problem
  where id = v_id;
  perform pg_catalog.set_config('app.appointment_write', '', true);
  delete from ids where k = p_key;
  insert into ids values (p_key, v_id);
  return v_id;
end; $f$;
-- A person, and a connection of a person with the given status and calendar id (superuser set-up).
create function pg_temp.mkstaff(p_key text) returns void language plpgsql as $f$
declare v_staff uuid := gen_random_uuid();
begin
  insert into public.staff (id, tenant_id, name) values (v_staff, pg_temp.ta(), 'Set-up ' || p_key);
  insert into ids values (p_key, v_staff);
end; $f$;
create function pg_temp.mkconn(p_key text, p_staff text, p_status text, p_cal text) returns void language plpgsql as $f$
declare v_id uuid := gen_random_uuid();
begin
  insert into public.calendar_connections (id, tenant_id, staff_id, provider_calendar_id, status)
  values (v_id, pg_temp.ta(), pg_temp.id(p_staff), p_cal, p_status);
  insert into ids values (p_key, v_id);
end; $f$;
grant execute on function pg_temp.lx(text), pg_temp.cal(text), pg_temp.vs(text), pg_temp.sy(text), pg_temp.tk(),
  pg_temp.rec(text, text, text, integer), pg_temp.mkvisit(text, text, text, integer, text, uuid, boolean, text), pg_temp.mkstaff(text),
  pg_temp.mkconn(text, text, text, text) to public;
select is((select (j ->> 'id') is not null from res where k = 't1'), true, 'a visit type was created');

-- ------------------------------------------------------------ settings: who may write
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.staff_save(pg_temp.ta(), null, 'Intruder', null, 'blue', null), '{"error": "not_found"}'::jsonb, 'staff role cannot add a person');
select is(public.staff_set_active(pg_temp.ta(), pg_temp.id('s3'), false), '{"error": "not_found"}'::jsonb, 'staff role cannot deactivate');
select is(public.appointment_type_save(pg_temp.ta(), null, 'X', 60, 0, 0, 0, 30), '{"error": "not_found"}'::jsonb, 'staff role cannot add a visit type');
select is(public.business_hours_set(pg_temp.ta(), '[]'), '{"error": "not_found"}'::jsonb, 'staff role cannot change hours');
select is(public.closed_date_add(pg_temp.ta(), pg_temp.day(40), 'x'), '{"error": "not_found"}'::jsonb, 'staff role cannot close a day');
select is(public.staff_types_set(pg_temp.ta(), pg_temp.id('s1'), '{}'), '{"error": "not_found"}'::jsonb, 'staff role cannot set who does what');
select is(pg_temp.new_audit(), '', 'audit: the six refused settings writes wrote nothing');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000e","role":"authenticated"}';
insert into res select 'mgr', public.staff_save(pg_temp.ta(), pg_temp.id('s3'), 'Casey Third', 'Helper', 'amber', null);
select is((select j ->> 'id' from res where k = 'mgr'), pg_temp.id('s3')::text, 'a manager can edit a person');
select is(pg_temp.new_audit(), 'staff.updated', 'audit: staff.updated');
select is(public.staff_save(pg_temp.ta(), pg_temp.id('s3'), 'Casey Third', 'Helper', 'amber', null), jsonb_build_object('id', pg_temp.id('s3'), 'unchanged', true), 'saving the same values again is a no-op');
select is(pg_temp.new_audit(), '', 'audit: the no-op wrote nothing');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';

-- settings validation
select is(public.appointment_type_save(pg_temp.ta(), null, 'Too short', 10, 0, 0, 0, 30), '{"error": "invalid"}'::jsonb, 'a 10 minute visit is invalid');
select is(public.appointment_type_save(pg_temp.ta(), null, 'Big buffer', 60, 300, 0, 0, 30), '{"error": "invalid"}'::jsonb, 'a 300 minute buffer is invalid');
select is(public.appointment_type_save(pg_temp.ta(), null, 'Far', 60, 0, 0, 0, 400), '{"error": "invalid"}'::jsonb, 'a 400 day horizon is invalid');
select is(public.staff_save(pg_temp.ta(), null, '   ', null, 'blue', null), '{"error": "invalid"}'::jsonb, 'a blank name is invalid');
select is(public.staff_save(pg_temp.ta(), null, 'Pink', null, 'pink', null), '{"error": "invalid"}'::jsonb, 'an unknown colour is invalid');
select is(public.staff_save(pg_temp.ta(), null, 'Lonely', null, 'blue', 'b0000000-0000-4000-8000-00000000000a'), '{"error": "invalid"}'::jsonb, 'linking a user of another tenant is invalid');
select is(public.staff_save(pg_temp.ta(), null, 'Twin', null, 'blue', 'a0000000-0000-4000-8000-00000000000c'), '{"error": "user_in_use"}'::jsonb, 'one team member is linked to one person only');
select is(public.business_hours_set(pg_temp.ta(), '[{"weekday":1,"opens":"10:00","closes":"09:00"}]'), '{"error": "invalid"}'::jsonb, 'closing before opening is invalid');
select is(public.business_hours_set(pg_temp.ta(), '[{"weekday":1,"opens":"08:00","closes":"09:00"},{"weekday":1,"opens":"10:00","closes":"11:00"}]'), '{"error": "invalid"}'::jsonb, 'a weekday twice is invalid');
select is(public.business_hours_set(pg_temp.ta(), '[{"weekday":9,"opens":"08:00","closes":"09:00"}]'), '{"error": "invalid"}'::jsonb, 'weekday 9 is invalid');
select is(public.staff_types_set(pg_temp.ta(), pg_temp.id('s1'), array['99999999-9999-4999-8999-999999999999'::uuid]), '{"error": "invalid"}'::jsonb, 'an unknown visit type cannot be assigned');
select is((select count(*)::int from public.business_hours where tenant_id = pg_temp.ta()), 7, 'the refused hours writes changed nothing');
select is(pg_temp.new_audit(), '', 'audit: the eleven refused settings writes wrote nothing');

-- ------------------------------------------------------------ hold: validation
insert into res select 'h1', public.appointment_hold(p_tenant_id => pg_temp.ta(), p_staff_id => pg_temp.id('s1'), p_appointment_type_id => pg_temp.id('t1'),
  p_starts_at => pg_temp.slot(3, '10:00'), p_contact_id => 'c0000000-0000-4000-8000-000000000001', p_site_address => '9 Elm St SYNTH-ADDR',
  p_notes => 'Gate code SYNTH-NOTE', p_idempotency_key => 'key-h1-aaaaaaaa');
select is((select j ->> 'status' from res where k = 'h1'), 'held', 'a member can hold a slot');
select is(pg_temp.new_audit(), 'appointment.held', 'audit: one appointment.held row');
insert into ids select 'h1', (j ->> 'id')::uuid from res where k = 'h1';
select is((select block_start from public.appointments where id = pg_temp.id('h1')), pg_temp.slot(3, '09:45'), 'block starts 15 minutes before (buffer before)');
select is((select block_end from public.appointments where id = pg_temp.id('h1')), pg_temp.slot(3, '11:15'), 'block ends 15 minutes after (buffer after)');
select is((select hold_expires_at > now() and hold_expires_at <= now() + interval '16 minutes' from public.appointments where id = pg_temp.id('h1')), true, 'a member hold lasts 15 minutes by default');
select is((select created_by_kind || '|' || created_by_user_id::text from public.appointments where id = pg_temp.id('h1')), 'user|a0000000-0000-4000-8000-00000000000a', 'created by the member');

select is(public.appointment_hold(p_tenant_id => pg_temp.ta(), p_staff_id => pg_temp.id('s1'), p_appointment_type_id => pg_temp.id('t1'),
  p_starts_at => pg_temp.slot(3, '10:00'), p_contact_id => 'c0000000-0000-4000-8000-000000000001', p_idempotency_key => 'key-h1-aaaaaaaa') ->> 'replayed', 'true', 'the same key returns the same visit');
select is(public.appointment_hold(p_tenant_id => pg_temp.ta(), p_staff_id => pg_temp.id('s1'), p_appointment_type_id => pg_temp.id('t1'),
  p_starts_at => pg_temp.slot(3, '10:00'), p_idempotency_key => 'key-h1-aaaaaaaa') ->> 'id', pg_temp.id('h1')::text, 'a replay names the first row');
select is(pg_temp.new_audit(), '', 'audit: the two replays wrote nothing');
select is(public.appointment_hold(p_tenant_id => pg_temp.ta(), p_staff_id => pg_temp.id('s1'), p_appointment_type_id => pg_temp.id('t1'),
  p_starts_at => pg_temp.slot(3, '14:00'), p_idempotency_key => 'key-h1-aaaaaaaa'), '{"error": "invalid"}'::jsonb, 'the same key for a different time is refused');
select is((select count(*)::int from public.appointments where tenant_id = pg_temp.ta()), 1, 'still one visit');

select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(3, '10:30')), '{"error": "slot_taken"}'::jsonb, 'an overlapping hold for the same person is slot_taken');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(3, '11:00')), '{"error": "slot_taken"}'::jsonb, 'the buffer blocks a visit that starts when the first one ends');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(3, '08:45')), '{"error": "slot_taken"}'::jsonb, 'the buffer blocks a visit that ends where the first one starts');
select is(pg_temp.new_audit(), '', 'audit: refused holds wrote nothing');
insert into res select 'after', public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(3, '11:30'));
select is((select j ->> 'status' from res where k = 'after'), 'held', 'a visit whose block just touches is allowed');
insert into res select 'before', public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(3, '08:00'));
select is((select j ->> 'status' from res where k = 'before'), 'held', 'a visit that ends in time for the buffer is allowed');
insert into res select 'other', public.appointment_hold(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('t1'), pg_temp.slot(3, '10:00'));
select is((select j ->> 'status' from res where k = 'other'), 'held', 'the same time for another person is allowed');
select is(pg_temp.new_audit(), 'appointment.held,appointment.held,appointment.held', 'audit: three holds, three rows');

select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(3, '07:00')), '{"error": "outside_hours"}'::jsonb, 'before opening is outside_hours');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(3, '17:30')), '{"error": "outside_hours"}'::jsonb, 'a visit that ends after closing is outside_hours');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), date_trunc('minute', now() - interval '2 hours')), '{"error": "in_past"}'::jsonb, 'the past is in_past');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(40, '10:00')), '{"error": "too_far"}'::jsonb, 'beyond the horizon is too_far');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t2'), pg_temp.slot(3, '10:00')), '{"error": "staff_unavailable"}'::jsonb, 'a person ticked for other types only is staff_unavailable, also when nobody is ticked for this one');
select is(public.appointment_hold(pg_temp.ta(), '99999999-9999-4999-8999-999999999999', pg_temp.id('t1'), pg_temp.slot(3, '13:00')), '{"error": "staff_unavailable"}'::jsonb, 'an unknown person is staff_unavailable');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), '99999999-9999-4999-8999-999999999999', pg_temp.slot(3, '13:00')), '{"error": "invalid"}'::jsonb, 'an unknown visit type is invalid');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(3, '13:00') + interval '30 seconds'), '{"error": "invalid"}'::jsonb, 'a start with seconds is invalid');
select is(public.appointment_hold(p_tenant_id => pg_temp.ta(), p_staff_id => pg_temp.id('s1'), p_appointment_type_id => pg_temp.id('t1'), p_starts_at => pg_temp.slot(3, '13:00'), p_hold_minutes => 0), '{"error": "invalid"}'::jsonb, 'a hold of 0 minutes is invalid');
select is(public.appointment_hold(p_tenant_id => pg_temp.ta(), p_staff_id => pg_temp.id('s1'), p_appointment_type_id => pg_temp.id('t1'), p_starts_at => pg_temp.slot(3, '13:00'), p_hold_minutes => 5000), '{"error": "invalid"}'::jsonb, 'a hold longer than 72 hours is invalid');
select is(public.appointment_hold(p_tenant_id => pg_temp.ta(), p_staff_id => pg_temp.id('s1'), p_appointment_type_id => pg_temp.id('t1'), p_starts_at => pg_temp.slot(3, '13:00'), p_contact_id => 'c0000000-0000-4000-8000-000000000002'), '{"error": "invalid"}'::jsonb, 'a customer of another tenant is invalid');
select is(public.appointment_hold(p_tenant_id => pg_temp.ta(), p_staff_id => pg_temp.id('s1'), p_appointment_type_id => pg_temp.id('t1'), p_starts_at => pg_temp.slot(3, '13:00'), p_idempotency_key => 'short'), '{"error": "invalid"}'::jsonb, 'a key under 8 characters is invalid');
select is(public.appointment_hold(p_tenant_id => pg_temp.ta(), p_staff_id => pg_temp.id('s1'), p_appointment_type_id => pg_temp.id('t1'), p_starts_at => pg_temp.slot(3, '13:00'), p_lead_id => 'e0000000-0000-4000-8000-000000000001', p_contact_id => 'c0000000-0000-4000-8000-000000000002'), '{"error": "invalid"}'::jsonb, 'a job that belongs to another customer is invalid');
-- a member skips the lead time; a type with a 7 day lead time is booked tomorrow by a member
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('t3'), pg_temp.slot(3, '15:00')) ->> 'status', 'held', 'a member skips min_lead (3 days out, type needs 7)');
-- closed days
insert into res select 'closed', public.closed_date_add(pg_temp.ta(), pg_temp.day(5), 'Holiday SYNTH-CLOSED');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(5, '10:00')), '{"error": "closed_day"}'::jsonb, 'a closed date is closed_day');
select is(pg_temp.new_audit(), 'appointment.held,closed_date.added', 'audit: the lead-time hold and the closed date, nothing for refusals');
select is(public.closed_date_add(pg_temp.ta(), pg_temp.day(5), 'Holiday SYNTH-CLOSED'), (select jsonb_build_object('id', (j ->> 'id')::uuid, 'unchanged', true) from res where k = 'closed'), 'closing the same day again is a no-op');
select is(public.closed_date_remove(pg_temp.ta(), pg_temp.day(5)) ->> 'reason', 'Holiday SYNTH-CLOSED', 'removing returns the reason so Undo can restore it');
select is(public.closed_date_remove(pg_temp.ta(), pg_temp.day(5)), '{"error": "not_found"}'::jsonb, 'removing a day that is not closed is not_found');
select is(pg_temp.new_audit(), 'closed_date.removed', 'audit: closed_date.removed');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(5, '10:00')) ->> 'status', 'held', 'the reopened day takes a hold');
-- weekday with no hours row is closed
reset role;
delete from public.business_hours where tenant_id = pg_temp.ta() and weekday = extract(dow from pg_temp.day(6))::int;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(6, '10:00')), '{"error": "closed_day"}'::jsonb, 'a weekday with no opening hours is closed_day');
reset role;
insert into public.business_hours (tenant_id, weekday, opens, closes)
  values (pg_temp.ta(), extract(dow from pg_temp.day(6))::int, '08:00', '18:00');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(pg_temp.new_audit(), 'appointment.held', 'audit: the hold on the reopened day, and nothing for the test own hours fix-up');

-- staff role and other tenant
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t1'), pg_temp.slot(3, '10:00')) ->> 'status', 'held', 'a member with the staff role can hold');
select is(pg_temp.new_audit(), 'appointment.held', 'audit: staff hold');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(9, '10:00')), '{"error": "not_found"}'::jsonb, 'a member of another tenant cannot hold in this one');
select is(public.appointment_confirm(pg_temp.ta(), pg_temp.id('h1')), '{"error": "not_found"}'::jsonb, 'another tenant cannot confirm');
select is(public.appointment_confirm(pg_temp.tb(), pg_temp.id('h1')), '{"error": "not_found"}'::jsonb, 'with its own tenant id, a foreign visit is not_found too');
select is(public.appointment_cancel(pg_temp.tb(), pg_temp.id('h1'), null), '{"error": "not_found"}'::jsonb, 'another tenant cannot cancel');
select is(public.appointment_move(pg_temp.tb(), pg_temp.id('h1'), pg_temp.slot(9, '10:00'), null), '{"error": "not_found"}'::jsonb, 'another tenant cannot move');
select is(public.appointment_finish(pg_temp.tb(), pg_temp.id('h1'), 'no_show'), '{"error": "not_found"}'::jsonb, 'another tenant cannot finish');
select is(public.staff_set_active(pg_temp.ta(), pg_temp.id('s3'), false), '{"error": "not_found"}'::jsonb, 'another tenant cannot change settings');
select is((select count(*)::int from public.staff) + (select count(*)::int from public.appointments) + (select count(*)::int from public.appointment_types)
          + (select count(*)::int from public.business_hours) + (select count(*)::int from public.closed_dates)
          + (select count(*)::int from public.staff_appointment_types) + (select count(*)::int from public.calendar_connections), 0,
  'tenant B sees no tenant A scheduling row in any table');
reset role;
select is(pg_temp.new_audit(), '', 'audit: tenant B refusals wrote nothing in tenant A');

-- ------------------------------------------------------------ stale holds stop blocking
reset role;
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, hold_expires_at, created_by_kind)
values ('aa000000-0000-4000-8000-000000000001', pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('t1'), pg_temp.slot(4, '10:00'), pg_temp.slot(4, '11:00'),
        pg_temp.slot(4, '09:45'), pg_temp.slot(4, '11:15'), 'held', now() - interval '1 minute', 'user');
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, hold_expires_at, created_by_kind)
values ('aa000000-0000-4000-8000-000000000002', pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t1'), pg_temp.slot(4, '14:00'), pg_temp.slot(4, '15:00'),
        pg_temp.slot(4, '13:45'), pg_temp.slot(4, '15:15'), 'held', now() - interval '1 minute', 'user');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('t1'), pg_temp.slot(4, '10:00')) ->> 'status', 'held',
  'a hold that ran out no longer blocks the slot');
select is((select status from public.appointments where id = 'aa000000-0000-4000-8000-000000000001'), 'expired', 'and it is now expired');
select is(pg_temp.new_audit(), 'appointment.hold_expired,appointment.held', 'audit: the expiry and the new hold, one row each');
select is(public.appointment_confirm(pg_temp.ta(), 'aa000000-0000-4000-8000-000000000002'), '{"error": "hold_expired", "status": "expired"}'::jsonb,
  'confirming a hold that ran out says hold_expired');
select is((select status from public.appointments where id = 'aa000000-0000-4000-8000-000000000002'), 'expired', 'and the visit became expired');
select is(pg_temp.new_audit(), 'appointment.hold_expired', 'audit: one hold_expired row');
select is(public.appointment_move(pg_temp.ta(), 'aa000000-0000-4000-8000-000000000002', pg_temp.slot(4, '16:00'), null) ->> 'error', 'invalid_state', 'an expired visit cannot be moved');

-- ------------------------------------------------------------ the sweep
reset role;
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, hold_expires_at, created_by_kind)
values ('aa000000-0000-4000-8000-000000000003', pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(7, '09:00'), pg_temp.slot(7, '10:00'),
        pg_temp.slot(7, '08:45'), pg_temp.slot(7, '10:15'), 'held', now() - interval '5 minutes', 'user'),
       ('aa000000-0000-4000-8000-000000000004', pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t1'), pg_temp.slot(7, '09:00'), pg_temp.slot(7, '10:00'),
        pg_temp.slot(7, '08:45'), pg_temp.slot(7, '10:15'), 'held', now() - interval '5 minutes', 'user');
select pg_temp.new_audit();
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok($$select public.appointments_expire_holds_service()$$, '42501', null, 'a member cannot run the sweep');
reset role;
set local role service_role;
-- Other tenants' stale holds in a shared database are swept too, so the count is "at least our two"; what must hold
-- is that OUR two are expired (never an equality on a number that depends on rows this file did not create).
insert into res select 'sweep', public.appointments_expire_holds_service();
reset role;
select cmp_ok((select (j ->> 'expired')::int from res where k = 'sweep'), '>=', 2, 'the service sweep expires at least the two stale holds of this tenant');
select ok((select j ? 'remaining' from res where k = 'sweep'), 'the sweep says how many stale holds are left');
select is((select count(*)::int from public.appointments
           where id in ('aa000000-0000-4000-8000-000000000003', 'aa000000-0000-4000-8000-000000000004') and status = 'expired'), 2,
  'both of tenant A stale holds are expired');
select is(pg_temp.new_audit(), 'appointment.hold_expired,appointment.hold_expired', 'audit: one row per swept hold');
select is((select count(*)::int from public.audit_log where action = 'appointment.hold_expired' and actor_kind = 'service' and tenant_id = pg_temp.ta()), 4,
  'every expiry is recorded as a service action');

-- ------------------------------------------------------------ the state machine
select results_eq($$
  select f, t from (values ('held'), ('pending_external'), ('confirmed'), ('reconciliation_required'), ('failed'), ('expired'),
                          ('cancelled'), ('completed'), ('no_show')) a(f)
  cross join (values ('held'), ('pending_external'), ('confirmed'), ('reconciliation_required'), ('failed'), ('expired'),
                     ('cancelled'), ('completed'), ('no_show')) b(t)
  where private.appointment_edge_allowed(f, t) order by 1, 2$$,
  $$values ('completed', 'confirmed'), ('confirmed', 'cancelled'), ('confirmed', 'completed'), ('confirmed', 'no_show'),
           ('held', 'cancelled'), ('held', 'confirmed'), ('held', 'expired'),
           ('held', 'pending_external'), ('no_show', 'confirmed'), ('pending_external', 'cancelled'), ('pending_external', 'confirmed'),
           ('pending_external', 'failed'), ('pending_external', 'reconciliation_required'),
           ('reconciliation_required', 'cancelled'), ('reconciliation_required', 'confirmed'), ('reconciliation_required', 'failed')$$,
  'exactly the 16 allowed edges exist (no revert edge confirmed to reconciliation_required; pending_external to cancelled added), all 65 others are refused');
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, finished_at, created_by_kind) values
  ('bb000000-0000-4000-8000-000000000001', pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t2'), pg_temp.slot(20, '10:00'), pg_temp.slot(20, '10:30'), pg_temp.slot(20, '10:00'), pg_temp.slot(20, '10:30'), 'cancelled', null, 'user'),
  ('bb000000-0000-4000-8000-000000000002', pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t2'), pg_temp.slot(20, '11:00'), pg_temp.slot(20, '11:30'), pg_temp.slot(20, '11:00'), pg_temp.slot(20, '11:30'), 'failed', null, 'user'),
  ('bb000000-0000-4000-8000-000000000003', pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t2'), pg_temp.slot(20, '12:00'), pg_temp.slot(20, '12:30'), pg_temp.slot(20, '12:00'), pg_temp.slot(20, '12:30'), 'expired', null, 'user'),
  ('bb000000-0000-4000-8000-000000000004', pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t2'), pg_temp.slot(20, '13:00'), pg_temp.slot(20, '13:30'), pg_temp.slot(20, '13:00'), pg_temp.slot(20, '13:30'), 'completed', now(), 'user'),
  ('bb000000-0000-4000-8000-000000000005', pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t2'), pg_temp.slot(20, '14:00'), pg_temp.slot(20, '14:30'), pg_temp.slot(20, '14:00'), pg_temp.slot(20, '14:30'), 'confirmed', null, 'user');
select throws_ok($$update public.appointments set status = 'confirmed' where id = 'bb000000-0000-4000-8000-000000000001'$$, '55000', 'invalid_transition', 'direct SQL: cancelled to confirmed is refused');
select throws_ok($$update public.appointments set status = 'confirmed' where id = 'bb000000-0000-4000-8000-000000000002'$$, '55000', 'invalid_transition', 'direct SQL: failed to confirmed is refused');
select throws_ok($$update public.appointments set status = 'held' where id = 'bb000000-0000-4000-8000-000000000003'$$, '55000', 'invalid_transition', 'direct SQL: expired to held is refused');
select throws_ok($$update public.appointments set status = 'held' where id = 'bb000000-0000-4000-8000-000000000004'$$, '55000', 'invalid_transition', 'direct SQL: completed to held is refused');
select throws_ok($$update public.appointments set status = 'held' where id = 'bb000000-0000-4000-8000-000000000005'$$, '55000', 'invalid_transition', 'direct SQL: confirmed to held is refused');
select throws_ok($$update public.appointments set status = 'pending_external' where id = 'bb000000-0000-4000-8000-000000000005'$$, '55000', 'invalid_transition', 'direct SQL: confirmed to pending_external is refused');
-- H8: an allowed edge is not enough; a guarded column changes only inside the write helpers (flag), for every role.
select throws_ok($$update public.appointments set status = 'cancelled' where id = 'bb000000-0000-4000-8000-000000000005'$$, '55000', 'direct_write_refused', 'H8: direct SQL cannot take an allowed edge without the write flag');
select throws_ok($$update public.appointments set starts_at = starts_at + interval '1 hour' where id = 'bb000000-0000-4000-8000-000000000005'$$, '55000', 'direct_write_refused', 'H8: nor change the time');
select throws_ok($$update public.appointments set synced_version = 0 where id = 'bb000000-0000-4000-8000-000000000005'$$, '55000', 'direct_write_refused', 'H8: nor the synced version (only the record function writes it)');
select throws_ok($$update public.appointments set calendar_event_gen = 1 where id = 'bb000000-0000-4000-8000-000000000005'$$, '55000', 'direct_write_refused', 'H8: nor the event generation');
select throws_ok($$update public.appointments set staff_id = pg_temp.id('s1') where id = 'bb000000-0000-4000-8000-000000000005'$$, '55000', 'direct_write_refused', 'H8: nor the person');
set local role service_role;
select throws_ok($$update public.appointments set status = 'cancelled' where id = 'bb000000-0000-4000-8000-000000000005'$$, '55000', 'direct_write_refused', 'H8: the service role is refused too');
reset role;
select lives_ok($$update public.appointments set notes = 'plain note' where id = 'bb000000-0000-4000-8000-000000000005'$$, 'H8: a column that is not guarded can still be written');
select is((select current_setting('app.appointment_write', true)), '', 'H8: the write flag is off again outside the helpers');
select throws_ok($$select private.appointment_transition(pg_temp.ta(), 'bb000000-0000-4000-8000-000000000003', 'confirmed')$$, '55000', 'invalid_transition', 'the transition function refuses a bad edge too');
select throws_ok($$insert into public.appointments (tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, created_by_kind)
  values (pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(3, '10:30'), pg_temp.slot(3, '11:30'), pg_temp.slot(3, '10:15'), pg_temp.slot(3, '11:45'), 'confirmed', 'user')$$,
  '23P01', null, 'direct SQL: an overlapping confirmed insert hits the exclusion constraint');
select throws_ok($$insert into public.appointments (tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, hold_expires_at, idempotency_key, created_by_kind)
  values (pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(25, '10:00'), pg_temp.slot(25, '11:00'), pg_temp.slot(25, '10:00'), pg_temp.slot(25, '11:00'), 'held', pg_temp.slot(25, '10:00'), 'key-h1-aaaaaaaa', 'user')$$,
  '23505', null, 'direct SQL: the same idempotency key twice in one workspace hits the unique index');
select lives_ok($$insert into public.appointments (tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, created_by_kind)
  values (pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(3, '10:30'), pg_temp.slot(3, '11:30'), pg_temp.slot(3, '10:15'), pg_temp.slot(3, '11:45'), 'cancelled', 'user')$$,
  'but the same time as a cancelled visit is fine');

-- ------------------------------------------------------------ confirm without a calendar, job stage, history
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
insert into res select 'f1', public.appointment_hold(p_tenant_id => pg_temp.ta(), p_staff_id => pg_temp.id('s1'), p_appointment_type_id => pg_temp.id('t1'),
  p_starts_at => pg_temp.slot(8, '10:00'), p_lead_id => 'e0000000-0000-4000-8000-000000000001');
insert into ids select 'f1', (j ->> 'id')::uuid from res where k = 'f1';
select is((select contact_id from public.appointments where id = pg_temp.id('f1')), 'c0000000-0000-4000-8000-000000000001'::uuid, 'the customer comes from the job');
select is(pg_temp.new_audit(), 'appointment.held', 'audit: hold with a job');
select is(public.appointment_finish(pg_temp.ta(), pg_temp.id('f1'), 'completed') ->> 'error', 'invalid_state', 'a tentative visit cannot be marked done');
select is(public.appointment_confirm(pg_temp.ta(), pg_temp.id('f1')) ->> 'status', 'confirmed', 'no calendar connected: held goes straight to confirmed');
select is(pg_temp.new_audit(), 'appointment.confirmed', 'audit: one appointment.confirmed row');
select is((select metadata ->> 'lead_stage_to' from public.audit_log where action = 'appointment.confirmed' and resource_id = pg_temp.id('f1')::text), 'visit_booked', 'the audit row says the job moved to visit_booked');
select is((select stage from public.leads where id = 'e0000000-0000-4000-8000-000000000001'), 'visit_booked', 'the job stage is visit_booked');
select is((select array_agg(kind order by kind) from public.contact_events where lead_id = 'e0000000-0000-4000-8000-000000000001'), array['stage_changed', 'visit_booked'], 'history has stage_changed and visit_booked');
select is((select meta ->> 'appointment_id' from public.contact_events where kind = 'visit_booked' and lead_id = 'e0000000-0000-4000-8000-000000000001'), pg_temp.id('f1')::text, 'the event names the visit');
select is(public.appointment_confirm(pg_temp.ta(), pg_temp.id('f1')) ->> 'replayed', 'true', 'confirming a confirmed visit again is a replay');
select is(pg_temp.new_audit(), '', 'audit: the repeated confirm wrote nothing');
select is(public.appointment_finish(pg_temp.ta(), pg_temp.id('f1'), 'completed') ->> 'error', 'too_early', 'a visit in the future cannot be marked done');

-- move, no calendar: applied at once, old values returned
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('f1'), pg_temp.slot(8, '14:00'), null) ->> 'pending', 'false', 'move without a calendar applies at once');
select is((select starts_at from public.appointments where id = pg_temp.id('f1')), pg_temp.slot(8, '14:00'), 'the visit is at the new time');
select is((select block_start from public.appointments where id = pg_temp.id('f1')), pg_temp.slot(8, '13:45'), 'and keeps its buffers');
select is(pg_temp.new_audit(), 'appointment.moved', 'audit: appointment.moved');
select is((select count(*)::int from public.contact_events where kind = 'visit_moved' and lead_id = 'e0000000-0000-4000-8000-000000000001'), 1, 'history: one visit_moved');
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('f1'), pg_temp.slot(8, '14:00'), null) ->> 'unchanged', 'true', 'moving to the same time changes nothing');
select is(pg_temp.new_audit(), '', 'audit: the no-op move wrote nothing');
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('f1'), pg_temp.slot(8, '10:00'), null, pg_temp.slot(8, '09:00'), null) ->> 'error', 'changed',
  'an Undo that expects an older time is refused when the visit changed since (L-016)');
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('f1'), pg_temp.slot(8, '10:00'), null, pg_temp.slot(8, '14:00'), pg_temp.id('s1')) ->> 'status', 'confirmed', 'an Undo that matches the state it expects works');
select is((select starts_at from public.appointments where id = pg_temp.id('f1')), pg_temp.slot(8, '10:00'), 'the visit is back at 10:00');
select is(pg_temp.new_audit(), 'appointment.moved', 'audit: the undo is one appointment.moved row');
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('f1'), pg_temp.slot(3, '10:30'), null), '{"error": "slot_taken"}'::jsonb, 'moving onto another visit is slot_taken');
select is((select starts_at from public.appointments where id = pg_temp.id('f1')), pg_temp.slot(8, '10:00'), 'the refused move left the visit where it was');
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('f1'), pg_temp.slot(8, '19:00'), null) ->> 'error', 'outside_hours', 'a move uses the same hour rules');
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('f1'), pg_temp.slot(8, '11:00'), pg_temp.id('s2')) ->> 'status', 'confirmed', 'a visit can be given to someone else');
select is((select staff_id from public.appointments where id = pg_temp.id('f1')), pg_temp.id('s2'), 'it now belongs to the other person');
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('f1'), pg_temp.slot(8, '11:00'), pg_temp.id('s2'), null, null) ->> 'unchanged', 'true', 'same person and time is unchanged');
select is(pg_temp.new_audit(), 'appointment.moved', 'audit: only the give-to-someone-else wrote');
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('f1'), pg_temp.slot(8, '11:00'), pg_temp.id('s2')) ->> 'error', null, 'moving again is not an error');

-- cancel
select is(public.appointment_cancel(pg_temp.ta(), pg_temp.id('f1'), repeat('x', 201)), '{"error": "invalid"}'::jsonb, 'a cancel reason over 200 characters is invalid');
select is(public.appointment_cancel(pg_temp.ta(), pg_temp.id('f1'), 'Changed mind SYNTH-REASON') ->> 'status', 'cancelled', 'a confirmed visit can be cancelled');
select is(pg_temp.new_audit(), 'appointment.cancelled', 'audit: appointment.cancelled');
select is((select cancel_reason from public.appointments where id = pg_temp.id('f1')), 'Changed mind SYNTH-REASON', 'the reason is kept on the visit');
select is((select count(*)::int from public.contact_events where kind = 'visit_cancelled' and lead_id = 'e0000000-0000-4000-8000-000000000001'), 1, 'history: one visit_cancelled');
select is(public.appointment_cancel(pg_temp.ta(), pg_temp.id('f1'), null) ->> 'error', 'invalid_state', 'a cancelled visit cannot be cancelled again');
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('f1'), pg_temp.slot(8, '15:00'), null) ->> 'error', 'invalid_state', 'a cancelled visit cannot be moved');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('t1'), pg_temp.slot(8, '11:00')) ->> 'status', 'held', 'a cancelled visit frees its slot');
select is(pg_temp.new_audit(), 'appointment.held', 'audit: the new hold');
select is(public.appointment_cancel(pg_temp.ta(), pg_temp.id('h1'), null) ->> 'status', 'cancelled', 'a tentative visit can be cancelled');
select is((select count(*)::int from public.contact_events where kind = 'visit_cancelled' and contact_id = 'c0000000-0000-4000-8000-000000000001'), 1, 'a tentative cancel writes no history event');
select is(pg_temp.new_audit(), 'appointment.cancelled', 'audit: held cancel');

-- finish and its 24 hour undo
reset role;
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, created_by_kind) values
  ('cc000000-0000-4000-8000-000000000001', pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t2'), now() - interval '1 day', now() - interval '1 day' + interval '30 minutes',
   now() - interval '1 day', now() - interval '1 day' + interval '30 minutes', 'confirmed', 'user');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_finish(pg_temp.ta(), 'cc000000-0000-4000-8000-000000000001', 'completed') ->> 'status', 'completed', 'a visit after its start time can be marked done');
select isnt((select finished_at from public.appointments where id = 'cc000000-0000-4000-8000-000000000001'), null, 'finished_at is set');
select is(pg_temp.new_audit(), 'appointment.finished', 'audit: appointment.finished');
select is(public.appointment_finish(pg_temp.ta(), 'cc000000-0000-4000-8000-000000000001', 'no_show') ->> 'error', 'invalid_state', 'done cannot become did-not-happen without reversing first');
select is(public.appointment_finish(pg_temp.ta(), 'cc000000-0000-4000-8000-000000000001', 'confirmed') ->> 'status', 'confirmed', 'marking done can be reversed within 24 hours');
select is((select finished_at from public.appointments where id = 'cc000000-0000-4000-8000-000000000001'), null, 'finished_at is cleared');
select is(pg_temp.new_audit(), 'appointment.finish_reversed', 'audit: appointment.finish_reversed');
select is(public.appointment_finish(pg_temp.ta(), 'cc000000-0000-4000-8000-000000000001', 'no_show') ->> 'status', 'no_show', 'did-not-happen works');
reset role;
update public.appointments set finished_at = now() - interval '25 hours' where id = 'cc000000-0000-4000-8000-000000000001';
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_finish(pg_temp.ta(), 'cc000000-0000-4000-8000-000000000001', 'confirmed') ->> 'error', 'invalid_state', 'after 24 hours the reversal is refused');
select is(public.appointment_finish(pg_temp.ta(), 'cc000000-0000-4000-8000-000000000001', 'sold') ->> 'error', 'invalid', 'an unknown outcome is invalid');
select is(pg_temp.new_audit(), 'appointment.finished', 'audit: one more finished row, the refusals wrote nothing');

-- ------------------------------------------------------------ calendar connection and tokens (service role)
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok($$select public.calendar_connection_save_service(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('c2'), 'primary', 'a@synthetic.test', 'CIPHER-1', 'IV-1', 'TAG-1', now())$$,
  '42501', null, 'a member cannot save a calendar connection');
select throws_ok($$select * from public.calendar_tokens$$, '42501', null, 'a member cannot read the token table');
reset role;
set local role service_role;
insert into res select 'conn', public.calendar_connection_save_service(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('c2'), 'primary', 'alex@synthetic.test', 'CIPHER-1', 'IV-1', 'TAG-1', now() + interval '1 hour');
reset role;
select is((select j ->> 'status' from res where k = 'conn'), 'connected', 'the service role saved a connection');
select is((select j ->> 'id' from res where k = 'conn'), pg_temp.id('c2')::text, 'H10: the connection has the id the caller chose (it is part of the encryption context)');
select is(pg_temp.new_audit(), 'calendar.connected', 'audit: calendar.connected');
select is((select count(*)::int from public.calendar_tokens where connection_id = (select (j ->> 'id')::uuid from res where k = 'conn')), 1, 'its token row exists');
set local role service_role;
select is((select ciphertext from public.calendar_tokens where connection_id = (select (j ->> 'id')::uuid from res where k = 'conn')), 'CIPHER-1', 'the service role can read the token row');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is((select count(*)::int from public.calendar_connections where tenant_id = pg_temp.ta()), 1, 'members can read the connection (status, no secrets)');
reset role;
set local role service_role;
select is(public.calendar_token_rotate_service(pg_temp.ta(), (select (j ->> 'id')::uuid from res where k = 'conn'), 'CIPHER-2', 'IV-2', 'TAG-2', now() + interval '2 hours'), true, 'a token can be rotated');
select is(public.calendar_token_rotate_service(pg_temp.tb(), (select (j ->> 'id')::uuid from res where k = 'conn'), 'CIPHER-3', 'IV-3', 'TAG-3', now()), false, 'another tenant id cannot rotate it');
select is((select ciphertext from public.calendar_tokens where connection_id = (select (j ->> 'id')::uuid from res where k = 'conn')), 'CIPHER-2', 'the refused rotation changed nothing');
select is(public.calendar_connection_save_service(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('c2'), 'primary', 'alex@synthetic.test', 'CIPHER-4', 'IV-4', 'TAG-4', now() + interval '1 hour') ->> 'error',
  'invalid', 'J5: a connection id is never reused: saving with an existing id is refused');
select is((select status from public.calendar_connections where id = pg_temp.id('c2')), 'connected', 'J5: and the live connection is untouched');
select is((select ciphertext from public.calendar_tokens where connection_id = pg_temp.id('c2')), 'CIPHER-2', 'the refused save kept the stored token');
reset role;
select is((select count(*)::int from public.calendar_connections where tenant_id = pg_temp.ta() and status not in ('revoked', 'replaced')), 1, 'still one live connection for the person');
select throws_ok($$insert into public.calendar_connections (tenant_id, staff_id, provider_calendar_id) values (pg_temp.ta(), pg_temp.id('s2'), 'x')$$, '23505', null,
  'the database allows one live connection per person');
select is(pg_temp.new_audit(), 'calendar.token_rotated', 'audit: one row for the rotation, none for the refused save');
select is((select count(*)::int from public.audit_log where tenant_id = pg_temp.ta() and metadata::text ~ 'CIPHER|IV-|TAG-|alex@synthetic'), 0, 'no audit row holds a token or an e-mail address');

-- an outside calendar write: held, confirm (waiting, connection recorded), then the record function is the one place it becomes confirmed
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
insert into res select 'v', public.appointment_hold(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('t1'), pg_temp.slot(10, '10:00'));
insert into ids select 'v', (j ->> 'id')::uuid from res where k = 'v';
select is(pg_temp.new_audit(), 'appointment.held', 'audit: hold on a connected person');
select is(pg_temp.cal('v'), 'none', 'a held visit has no outside calendar state');
select is(public.appointment_confirm(pg_temp.ta(), pg_temp.id('v')) ->> 'status', 'pending_external', 'with a calendar connected, confirm moves held to pending_external (nothing is confirmed before the calendar says so)');
select is((select calendar_connection_id from public.appointments where id = pg_temp.id('v')), pg_temp.id('c2'), 'and the visit records the connection the write will go to');
select is((select hold_expires_at from public.appointments where id = pg_temp.id('v')), null, 'a pending visit no longer has a hold timer');
select is(pg_temp.sy('v'), '0/2/-/-', 'generation 0, version 2 (the connection and the status each moved it), nothing synced, no problem');
select is(pg_temp.cal('v'), 'syncing', 'a visit whose event is not confirmed on the calendar is syncing');
select is(pg_temp.new_audit(), 'appointment.external_begun', 'audit: appointment.external_begun');
select is(public.appointment_confirm(pg_temp.ta(), pg_temp.id('v')) ->> 'needs_external', 'true', 'confirming a waiting visit again says it still waits');
select is(pg_temp.new_audit(), '', 'audit: the second confirm wrote nothing');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('t1'), pg_temp.slot(10, '10:00')), '{"error": "slot_taken"}'::jsonb, 'a pending visit blocks its slot');
select is(public.appointment_cancel(pg_temp.ta(), '99999999-9999-4999-8999-999999999999', null) ->> 'error', 'not_found', 'cancelling an unknown visit is not_found');
select throws_ok($$select public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('v'), 1, pg_temp.id('c2'), 0, 'present', pg_temp.slot(10, '10:00'), pg_temp.slot(10, '11:00'), null)$$,
  '42501', null, 'a member cannot call the record function');
reset role;
-- the record function, on this visit
set local role service_role;
select is(public.calendar_sync_load_service(pg_temp.ta(), pg_temp.id('v')) ->> 'connection_id', pg_temp.id('c2')::text, 'the engine reads the visit with its connection');
select is(pg_temp.rec('v', 'maybe') ->> 'error', 'invalid', 'an unknown kind is invalid');
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('v'), 1, pg_temp.id('c2'), 256, 'present', pg_temp.slot(10, '10:00'), pg_temp.slot(10, '11:00'), null) ->> 'error', 'invalid', 'a generation over 255 is invalid');
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('v'), 1, pg_temp.id('c2'), 0, 'present', null, null, null) ->> 'error', 'invalid', 'present needs the seen times');
select is(pg_temp.rec('v', 'problem', 'bogus') ->> 'error', 'invalid', 'a problem is one of the named words');
select is(pg_temp.rec('v', 'present', null, 7) ->> 'recorded', 'false', 'a version that moved on is stale: nothing is recorded');
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('v'), 1, pg_temp.id('c2b'), 0, 'present', pg_temp.slot(10, '10:00'), pg_temp.slot(10, '11:00'), null) ->> 'recorded', 'false', 'another connection is stale too');
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('v'), 1, pg_temp.id('c2'), 0, 'present', pg_temp.slot(10, '10:30'), pg_temp.slot(10, '11:30'), null) ->> 'recorded', 'false',
  'INV-2: the calendar shows other times than the row: not recorded, the visit is NOT confirmed');
reset role;
select is(pg_temp.vs('v'), 'pending_external', 'it is still waiting');
select is(pg_temp.new_audit(), '', 'audit: the refused records wrote nothing');
set local role service_role;
select is(pg_temp.rec('v', 'present') ->> 'recorded', 'true', 'the calendar shows the visit''s times: recorded');
select is(pg_temp.rec('v', 'present') ->> 'status', 'confirmed', 'and the visit is confirmed (the one place that happens)');
select is(pg_temp.rec('v', 'present') ->> 'recorded', 'true', 'recording the same proof again is harmless');
reset role;
select is(pg_temp.new_audit(), 'appointment.confirmed', 'audit: one confirmed row, the refused and repeated records wrote nothing');
select is(pg_temp.sy('v'), '0/2/2/-', 'the copy is current: synced version = version');
select is(pg_temp.cal('v'), 'synced', 'and the visit is synced');

-- a booking that cannot be settled: it waits (a failed answer never fails a visit), and after 30 minutes it goes to a person
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
insert into res select 'w', public.appointment_hold(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('t1'), pg_temp.slot(11, '10:00'));
insert into ids select 'w', (j ->> 'id')::uuid from res where k = 'w';
select is(public.appointment_confirm(pg_temp.ta(), pg_temp.id('w')) ->> 'status', 'pending_external', 'a second visit waits for its calendar');
select is(pg_temp.new_audit(), 'appointment.held,appointment.external_begun', 'audit: hold and wait');
reset role;
set local role service_role;
select is(public.calendar_sync_note_service(pg_temp.ta(), pg_temp.id('c2'), false, pg_temp.id('w')), true, 'a failed try is noted on the connection (backoff 1, 2, 4, 8, 10 minutes)');
select is(public.calendar_sync_backoff_service(pg_temp.ta(), pg_temp.id('c2')), true, 'and the connection is in backoff');
select is((select count(*)::int from jsonb_array_elements(public.calendar_sync_due_service(100)) d where d ->> 'appointment_id' = pg_temp.id('w')::text), 0, 'a visit on a connection in backoff is not due');
select is(public.calendar_sync_note_service(pg_temp.ta(), pg_temp.id('c2'), true, null), true, 'a good answer clears the backoff');
select is(public.calendar_sync_backoff_service(pg_temp.ta(), pg_temp.id('c2')), false, 'the connection is out of backoff');
select is((select count(*)::int from jsonb_array_elements(public.calendar_sync_due_service(100)) d where d ->> 'appointment_id' = pg_temp.id('w')::text), 0, 'T: a visit whose try failed waits its own minute (M2), whatever the connection says');
reset role;
select pg_temp.lx(format($q$update public.appointments set next_sync_at = now() - interval '1 second' where id = %L$q$, pg_temp.id('w')));
set local role service_role;
select is((select count(*)::int from jsonb_array_elements(public.calendar_sync_due_service(100)) d where d ->> 'appointment_id' = pg_temp.id('w')::text), 1, 'T: and is due again once its own wait has passed');
reset role;
select is(pg_temp.vs('w'), 'pending_external', 'still waiting: nothing concluded');
select is(pg_temp.new_audit(), '', 'audit: nothing for the notes');
-- T3 flag (a): pending too long
select pg_temp.lx(format($q$update public.appointments set sync_dirty_since = now() - interval '31 minutes' where id = %L$q$, pg_temp.id('w')));
set local role service_role;
select cmp_ok((public.appointments_flag_stale_service() ->> 'pending_stale')::int, '>=', 1, 'T3: the flag job moves a visit that waited more than 30 minutes');
reset role;
select is(pg_temp.vs('w'), 'reconciliation_required', 'T3: it is reconciliation_required');
select is((select metadata ->> 'reason' from public.audit_log where tenant_id = pg_temp.ta() and action = 'appointment.reconciliation_required' and resource_id = pg_temp.id('w')::text), 'stale', 'T3: reason stale');
select is(pg_temp.new_audit(), 'appointment.reconciliation_required', 'audit: reconciliation_required');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('t1'), pg_temp.slot(11, '10:00')), '{"error": "slot_taken"}'::jsonb, 'an unresolved visit keeps blocking its slot');
reset role;
-- the calendar answers later and shows the event: confirmed from reconciliation_required (same rule as any other)
set local role service_role;
select is(pg_temp.rec('w', 'present') ->> 'status', 'confirmed', 'a later proof confirms a visit that needed a person');
reset role;
select is(pg_temp.sy('w'), '0/2/2/-', 'and it is synced with no problem left');
select is(pg_temp.new_audit(), 'appointment.confirmed', 'audit: confirmed');

-- a move: final in our records, the version moves, the calendar follows; a record of an older version is stale
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('v'), pg_temp.slot(10, '14:00'), null) ->> 'pending', 'true', 'moving a visit that has an outside event: the calendar follows, so it is syncing');
select is((select starts_at from public.appointments where id = pg_temp.id('v')), pg_temp.slot(10, '14:00'), 'the visit already has the new time (final in our records)');
select is((select status from public.appointments where id = pg_temp.id('v')), 'confirmed', 'and stays confirmed while the calendar catches up');
select is(pg_temp.sy('v'), '0/3/2/-', 'the version moved (3), the synced version did not (2): the copy is behind');
select is(pg_temp.new_audit(), 'appointment.moved', 'audit: appointment.moved');
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('v'), pg_temp.slot(10, '15:00'), null) ->> 'pending', 'true', 'a second move while the first is still syncing is accepted');
select is(pg_temp.sy('v'), '0/4/2/-', 'the version is 4 now');
select is(public.appointment_finish(pg_temp.ta(), pg_temp.id('v'), 'completed') ->> 'error', 'too_early', 'mark done is judged on the visit alone, not on the calendar');
reset role;
set local role service_role;
select is(pg_temp.rec('v', 'present', null, 3) ->> 'recorded', 'false', 'a write that was sent for version 3 is stale after version 4: not recorded');
select is(pg_temp.rec('v', 'present') ->> 'pending', 'false', 'the write for the latest times is recorded: synced');
reset role;
select is(pg_temp.sy('v'), '0/4/4/-', 'synced version = version');
select is(pg_temp.new_audit(), 'appointment.moved', 'audit: the second move; the records wrote nothing');

-- no revert: a person's edit in Google is recorded as a problem; the visit keeps its time and a card is asked
set local role service_role;
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('v'), 4, pg_temp.id('c2'), 0, 'problem', pg_temp.slot(10, '17:00'), pg_temp.slot(10, '18:00'), 'edited_in_google') ->> 'sync_problem', 'edited_in_google', 'a person moved the event: edited_in_google, with what Google shows');
reset role;
select is(pg_temp.cal('v'), 'needs_person', 'INV-3: the calendar state says needs_person');
select is((select starts_at from public.appointments where id = pg_temp.id('v')), pg_temp.slot(10, '15:00'), 'INV-3: and the visit keeps its time: there is no revert');
select is((select sync_seen_starts_at from public.appointments where id = pg_temp.id('v')), pg_temp.slot(10, '17:00'), 'the card has what Google shows');
select is(pg_temp.vs('v'), 'confirmed', 'it stays confirmed');
select is(pg_temp.new_audit(), 'appointment.sync_problem', 'audit: appointment.sync_problem (a code, no event text)');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.calendar_sync_problem_resolve(pg_temp.ta(), pg_temp.id('v'), 'keep') ->> 'error', 'not_found', 'plain staff cannot answer a card');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.calendar_sync_problem_resolve(pg_temp.ta(), gen_random_uuid(), 'keep') ->> 'error', 'not_found', 'an unknown visit is not_found');
select is(public.calendar_sync_problem_resolve(pg_temp.ta(), pg_temp.id('v'), 'maybe') ->> 'error', 'invalid', 'an unknown answer is invalid');
select is(public.calendar_sync_problem_resolve(pg_temp.ta(), pg_temp.id('v'), 'put_back') ->> 'calendar', 'syncing', 'put back: the visit writes its own times again (a new version, still confirmed)');
select is(pg_temp.sy('v'), '0/5/4/-', 'the problem is cleared and the version moved');
select is(public.calendar_sync_problem_resolve(pg_temp.ta(), pg_temp.id('v'), 'keep') ->> 'error', 'invalid_state', 'a visit with no problem has nothing to answer');
select is(pg_temp.new_audit(), 'appointment.sync_resolved', 'audit: appointment.sync_resolved (a manual decision)');
reset role;
set local role service_role;
select is(pg_temp.rec('v', 'present') ->> 'recorded', 'true', 'the engine writes it again and records it');
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('v'), 5, pg_temp.id('c2'), 0, 'problem', pg_temp.slot(10, '09:00'), pg_temp.slot(10, '10:00'), 'removed_in_google') ->> 'sync_problem', 'removed_in_google', 'a person deleted the event: removed_in_google');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.calendar_sync_problem_resolve(pg_temp.ta(), pg_temp.id('v'), 'put_back') ->> 'calendar', 'syncing', 'put back after a delete: the next generation is written (the old id cannot be used again)');
select is(pg_temp.sy('v'), '1/6/-/-', 'generation 1, version 5, nothing synced');
select is(pg_temp.new_audit(), 'appointment.sync_problem,appointment.sync_resolved', 'audit: the problem and its answer');
reset role;
-- a move to a person on another calendar takes the next generation; to a person with none, the visit has no calendar
select pg_temp.mkstaff('g1');
select pg_temp.mkconn('cg1', 'g1', 'connected', 'primary-g1');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('v'), pg_temp.slot(10, '09:00'), pg_temp.id('g1')) ->> 'calendar', 'syncing', 'giving the visit to a person on another calendar: syncing');
reset role;
select is(pg_temp.sy('v'), '2/7/-/-', 'T10: the next generation (2), never a reused id');
select is((select calendar_connection_id from public.appointments where id = pg_temp.id('v')), pg_temp.id('cg1'), 'and the visit follows the new person''s connection');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('v'), pg_temp.slot(10, '09:00'), pg_temp.id('s1')) ->> 'calendar', 'none', 'giving the visit to a person with no calendar: no outside calendar');
reset role;
select is((select calendar_connection_id from public.appointments where id = pg_temp.id('v')), null, 'the visit has no connection');
select is(pg_temp.cal('v'), 'none', 'and the screen says none');
select is((select staff_id from public.appointments where id = pg_temp.id('v')), pg_temp.id('s1'), 'and it belongs to the new person');
select is(pg_temp.new_audit(), 'appointment.moved,appointment.moved', 'audit: the two moves');

-- withdrawn access deletes the tokens
set local role service_role;
select is(public.calendar_connection_set_status_service(pg_temp.ta(), (select (j ->> 'id')::uuid from res where k = 'conn'), 'error', 'timeout') ->> 'status', 'error', 'a check can mark the connection error');
select is(public.calendar_connection_set_status_service(pg_temp.ta(), (select (j ->> 'id')::uuid from res where k = 'conn'), 'error', 'timeout') ->> 'status', 'error', 'the same status again');
select is(public.calendar_connection_set_status_service(pg_temp.ta(), (select (j ->> 'id')::uuid from res where k = 'conn'), 'connected', 'BAD CODE!') ->> 'error', 'invalid', 'an error code must be a short lower-case word');
reset role;
select is(pg_temp.new_audit(), 'calendar.status_set', 'audit: one row for the change, none for the repeat');
select isnt((select last_checked_at from public.calendar_connections where id = (select (j ->> 'id')::uuid from res where k = 'conn')), null, 'the repeat still moved last_checked_at');
set local role service_role;
select is(public.calendar_connection_set_status_service(pg_temp.ta(), (select (j ->> 'id')::uuid from res where k = 'conn'), 'revoked', 'auth_revoked') ->> 'status', 'revoked', 'access withdrawn');
select is((select count(*)::int from public.calendar_tokens where connection_id = (select (j ->> 'id')::uuid from res where k = 'conn')), 0, 'the tokens were deleted');
select is(public.calendar_connection_set_status_service(pg_temp.ta(), (select (j ->> 'id')::uuid from res where k = 'conn'), 'connected', null) ->> 'error', 'invalid_state', 'a withdrawn connection is never revived');
select is(public.calendar_token_rotate_service(pg_temp.ta(), (select (j ->> 'id')::uuid from res where k = 'conn'), 'C', 'I', 'T', now()), false, 'and cannot take a new token');
select is(public.calendar_connection_save_service(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('c2b'), 'primary', null, 'CIPHER-5', 'IV-5', 'TAG-5', now()) ->> 'id', pg_temp.id('c2b')::text, 'reconnecting makes a new connection with the id the caller chose');
reset role;
select is((select count(*)::int from public.calendar_connections where tenant_id = pg_temp.ta() and staff_id = pg_temp.id('s2')), 2, 'the withdrawn one stays as history');
select is((select count(*)::int from public.calendar_connections where tenant_id = pg_temp.ta() and staff_id = pg_temp.id('s2') and status <> 'revoked'), 1, 'with exactly one live connection');
select is(pg_temp.new_audit(), 'calendar.status_set,calendar.connected', 'audit: the withdrawal and the new connection');

-- H12: refresh claim, counted refusals, unavailable_since (on the new connection)
set local role service_role;
select is(public.calendar_refresh_claim_service(pg_temp.ta(), pg_temp.id('c2b'), pg_temp.tk(), 30), true, 'H12: one refresh at a time: the first claim wins');
select is(public.calendar_refresh_claim_service(pg_temp.ta(), pg_temp.id('c2b'), gen_random_uuid(), 30), false, 'H12: the second claim loses');
select is(public.calendar_refresh_release_service(pg_temp.ta(), pg_temp.id('c2b'), gen_random_uuid()), false, 'H12: only the holder can give it back');
select is(public.calendar_refresh_failed_service(pg_temp.ta(), pg_temp.id('c2b'), pg_temp.tk()) ->> 'failures', '1', 'H12: a refused refresh is counted once');
select is(public.calendar_refresh_failed_service(pg_temp.ta(), pg_temp.id('c2b'), pg_temp.tk()) ->> 'failures', '1', 'H12: and not again inside ten minutes');
reset role;
select isnt((select unavailable_since from public.calendar_connections where id = pg_temp.id('c2b')), null, 'a failed refresh starts the unavailable clock');
select is((select refresh_claim from public.calendar_connections where id = pg_temp.id('c2b')), null, 'and the failing holder gave its claim back');
update public.calendar_connections set last_refresh_failed_at = now() - interval '11 minutes' where id = pg_temp.id('c2b');
set local role service_role;
select is(public.calendar_refresh_failed_service(pg_temp.ta(), pg_temp.id('c2b'), pg_temp.tk()) ->> 'failures', '2', 'H12: after ten minutes the next refusal is counted');
reset role;
update public.calendar_connections set last_refresh_failed_at = now() - interval '11 minutes' where id = pg_temp.id('c2b');
set local role service_role;
select is(public.calendar_refresh_failed_service(pg_temp.ta(), pg_temp.id('c2b'), pg_temp.tk()) ->> 'status', 'error', 'H12: the third counted refusal sets status error');
select is(public.calendar_connection_note_available_service(pg_temp.ta(), pg_temp.id('c2b'), true), true, 'a handle that works again clears the clock');
reset role;
select is(pg_temp.new_audit(), 'calendar.status_set', 'audit: one row for the move to error');
select is((select unavailable_since from public.calendar_connections where id = pg_temp.id('c2b')), null, 'unavailable_since is cleared');
select is(private.connection_dead(pg_temp.ta(), pg_temp.id('c2b')), true, 'a connection in error is dead (cancel and move may go ahead, flagged stale)');
select is(private.connection_dead(pg_temp.ta(), pg_temp.id('c2')), true, 'a withdrawn one is dead');
update public.calendar_connections set status = 'connected', last_error_code = null where id = pg_temp.id('c2b');
select is(private.connection_dead(pg_temp.ta(), pg_temp.id('c2b')), false, 'a live one is not');
update public.calendar_connections set unavailable_since = now() - interval '31 minutes', unavailable_count = 3 where id = pg_temp.id('c2b');
select is(private.connection_dead(pg_temp.ta(), pg_temp.id('c2b')), true, 'unreachable for more than 30 minutes is dead');
update public.calendar_connections set unavailable_since = null where id = pg_temp.id('c2b');
update public.calendar_connections set unavailable_since = now() - interval '31 minutes', unavailable_count = 2 where id = pg_temp.id('c2b');
select is(private.connection_dead(pg_temp.ta(), pg_temp.id('c2b')), false, 'J3: 31 minutes but only two failed attempts is not dead');
update public.calendar_connections set unavailable_since = now() - interval '1 minute', unavailable_count = 9 where id = pg_temp.id('c2b');
select is(private.connection_dead(pg_temp.ta(), pg_temp.id('c2b')), false, 'J3: many attempts but only a minute is not dead');
update public.calendar_connections set unavailable_since = null, unavailable_count = 0 where id = pg_temp.id('c2b');
set local role service_role;
select is(public.calendar_connection_note_available_service(pg_temp.ta(), pg_temp.id('c2b'), false), true, 'J3: a failed attempt is recorded');
select is(public.calendar_connection_note_available_service(pg_temp.ta(), pg_temp.id('c2b'), false), true, 'J3: and another');
reset role;
select is((select unavailable_count from public.calendar_connections where id = pg_temp.id('c2b')), 2, 'J3: the attempts are counted');
select isnt((select unavailable_since from public.calendar_connections where id = pg_temp.id('c2b')), null, 'J3: and the clock started at the first');
set local role service_role;
select is(public.calendar_connection_note_available_service(pg_temp.ta(), pg_temp.id('c2b'), true), true, 'J3: a success clears both');
reset role;
select is((select unavailable_count from public.calendar_connections where id = pg_temp.id('c2b')), 0, 'J3: the count is back to zero');

-- ------------------------------------------------------------ service hold, other settings, grants
set local role service_role;
select is(public.appointment_hold_service(pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t3'), pg_temp.slot(4, '09:00')), '{"error": "too_soon"}'::jsonb, 'the receptionist path enforces the lead time');
insert into res select 'svc', public.appointment_hold_service(p_tenant_id => pg_temp.ta(), p_staff_id => pg_temp.id('s3'), p_appointment_type_id => pg_temp.id('t1'),
  p_starts_at => pg_temp.slot(13, '10:00'), p_idempotency_key => 'call-key-0001');
reset role;
select is((select j ->> 'status' from res where k = 'svc'), 'held', 'the receptionist can hold');
select is((select created_by_kind from public.appointments where id = (select (j ->> 'id')::uuid from res where k = 'svc')), 'receptionist', 'and is recorded as the receptionist');
select is((select actor_kind from public.audit_log where action = 'appointment.held' and resource_id = (select j ->> 'id' from res where k = 'svc')), 'service', 'the audit row says service');
select is(pg_temp.new_audit(), 'appointment.held', 'audit: one row for the receptionist hold');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok($$select public.appointment_hold_service(pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t1'), pg_temp.slot(14, '10:00'))$$, '42501', null, 'a member cannot call the receptionist hold');
select throws_ok($$select public.calendar_sync_load_service(pg_temp.ta(), pg_temp.id('v'))$$, '42501', null, 'a member cannot call load_service');
select throws_ok($$select public.calendar_sync_due_service(5)$$, '42501', null, 'a member cannot ask which visits are due');
select throws_ok($$select public.calendar_reconcile_due_service(5)$$, '42501', null, 'nor which calendars are due');
select throws_ok($$select public.calendar_sync_note_service(pg_temp.ta(), pg_temp.id('c2'), false, null)$$, '42501', null, 'nor note a failed try');
select throws_ok($$select public.calendar_sync_backoff_service(pg_temp.ta(), pg_temp.id('c2'))$$, '42501', null, 'nor ask about the backoff');
select throws_ok($$select public.appointments_flag_stale_service()$$, '42501', null, 'nor run the flag job');
select throws_ok($$select public.appointment_state_service(pg_temp.ta(), pg_temp.id('v'))$$, '42501', null, 'nor state_service');
select throws_ok($$select public.job_lease_acquire_service('scheduling', 90)$$, '42501', null, 'a member cannot take the job lease');
select throws_ok($$select public.calendar_refresh_claim_service(pg_temp.ta(), pg_temp.id('c2b'), gen_random_uuid(), 30)$$, '42501', null, 'a member cannot claim a token refresh');
select throws_ok($$select public.calendar_refresh_failed_service(pg_temp.ta(), pg_temp.id('c2b'), gen_random_uuid())$$, '42501', null, 'nor count a failed refresh');
select throws_ok($$select public.calendar_connection_note_available_service(pg_temp.ta(), pg_temp.id('c2b'), false)$$, '42501', null, 'nor note availability');
select throws_ok($$select * from public.job_leases$$, '42501', null, 'a member cannot read the job lease table');
select throws_ok($$select public.calendar_connection_set_status_service(pg_temp.ta(), pg_temp.id('v'), 'revoked', null)$$, '42501', null, 'a member cannot call set_status_service');
select throws_ok($$select private.appointment_edge_allowed('held', 'confirmed')$$, '42501', null, 'a member cannot call the private state machine');
set local request.jwt.claims = '{"role":"authenticated"}';
select throws_ok($$select public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(14, '10:00'))$$, '42501', null, 'a session with no user is refused');
reset role;
set local role anon;
select throws_ok($$select public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(14, '10:00'))$$, '42501', null, 'anon cannot hold');
select throws_ok($$select public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('v'), 1, pg_temp.id('c2'), 0, 'present', now(), now(), null)$$, '42501', null, 'anon cannot call the record function');
select throws_ok($$select public.job_lease_acquire_service('scheduling', 90)$$, '42501', null, 'anon cannot take the job lease');
reset role;

-- deactivating
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.staff_set_active(pg_temp.ta(), pg_temp.id('s1'), false), '{"error": "has_future_visits"}'::jsonb, 'a person with future visits cannot be deactivated');
insert into res select 's4', public.staff_save(pg_temp.ta(), null, 'Dana Fourth', null, 'violet', null);
insert into ids select 's4', (j ->> 'id')::uuid from res where k = 's4';
select is(public.staff_set_active(pg_temp.ta(), pg_temp.id('s4'), false) ->> 'active', 'false', 'a person with no future visits can be deactivated');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s4'), pg_temp.id('t1'), pg_temp.slot(3, '10:00')), '{"error": "staff_unavailable"}'::jsonb, 'an inactive person cannot take visits');
select is(public.staff_set_active(pg_temp.ta(), pg_temp.id('s4'), true) ->> 'active', 'true', 'and can be activated again');
select is(public.appointment_type_set_active(pg_temp.ta(), pg_temp.id('t3'), false) ->> 'active', 'false', 'a visit type can be switched off');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t3'), pg_temp.slot(15, '10:00')), '{"error": "invalid"}'::jsonb, 'and then cannot be booked');
select is(public.staff_types_set(pg_temp.ta(), pg_temp.id('s1'), '{}') -> 'previous_type_ids' ->> 0, pg_temp.id('t1')::text, 'staff_types_set returns the previous list for Undo');
reset role;
select is(pg_temp.new_audit(), 'staff.created,staff.active_set,staff.active_set,appointment_type.active_set,staff.types_set', 'audit: one row per settings write');

-- ------------------------------------------------------------ job lease
set local role service_role;
select is(public.job_lease_acquire_service('s2-test', 90) is not null, true, 'the job lease can be taken');
select is(public.job_lease_acquire_service('s2-test', 90), null, 'and only once at a time');
select is(public.job_lease_release_service('s2-test', gen_random_uuid()), false, 'only the holder can give it back');
reset role;
update public.job_leases set until = now() - interval '1 second' where name = 's2-test';
set local role service_role;
select is(public.job_lease_acquire_service('s2-test', 90) is not null, true, 'an expired lease can be taken over');
reset role;
delete from public.job_leases where name = 's2-test';

-- ------------------------------------------------------------ H4: the owner decides a visit that needs checking
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
insert into res select 'r1', public.appointment_hold(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('t2'), pg_temp.slot(16, '10:00'));
insert into res select 'r2', public.appointment_hold(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('t2'), pg_temp.slot(17, '10:00'));
reset role;
insert into ids select 'r1', (j ->> 'id')::uuid from res where k = 'r1';
insert into ids select 'r2', (j ->> 'id')::uuid from res where k = 'r2';
-- Put both into reconciliation_required the way the engine does it: confirm (waiting), then the flag job after 31 minutes (c2b is live).
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select public.appointment_confirm(pg_temp.ta(), pg_temp.id('r1'));
select public.appointment_confirm(pg_temp.ta(), pg_temp.id('r2'));
reset role;
select pg_temp.lx(format($q$update public.appointments set sync_dirty_since = now() - interval '31 minutes' where id in (%L, %L)$q$, pg_temp.id('r1'), pg_temp.id('r2')));
set local role service_role;
select public.appointments_flag_stale_service();
reset role;
select is((select status from public.appointments where id = pg_temp.id('r1')), 'reconciliation_required', 'r1 needs checking');
select pg_temp.new_audit();
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.appointment_resolve(pg_temp.ta(), pg_temp.id('r1'), 'keep'), '{"error": "not_found"}'::jsonb, 'H4: plain staff cannot decide');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_resolve(pg_temp.ta(), pg_temp.id('r1'), 'later') ->> 'error', 'invalid', 'H4: an unknown choice is invalid');
select is(public.appointment_resolve(pg_temp.ta(), pg_temp.id('r1'), 'keep') ->> 'status', 'confirmed', 'H4: keep: confirmed');
select is(pg_temp.cal('r1'), 'none', 'H4: "Keep, not on Google": nothing more is written to Google for it');
select is((select sync_problem from public.appointments where id = pg_temp.id('r1')), 'off', 'H4: and the visit says so (off)');
select is(public.appointment_resolve(pg_temp.ta(), pg_temp.id('r1'), 'keep') ->> 'error', 'invalid_state', 'H4: a visit that no longer needs checking cannot be resolved again');
select is(public.appointment_resolve(pg_temp.ta(), pg_temp.id('r2'), 'cancel') ->> 'status', 'cancelled', 'H4: cancel: cancelled');
select is(public.appointment_hold(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('t2'), pg_temp.slot(17, '10:00')) ->> 'status', 'held', 'H4: and the slot is free again');
select is(pg_temp.new_audit(), 'appointment.resolved,appointment.resolved,appointment.held', 'H4: audit: two resolved rows and the new hold');
select is((select count(*)::int from public.audit_log where action = 'appointment.resolved' and resource_id in (pg_temp.id('r1')::text, pg_temp.id('r2')::text)
           and metadata ->> 'manual' = 'true' and metadata ->> 'choice' in ('keep', 'cancel')), 2, 'H4: each is audited as a manual decision with the choice (an enum)');
reset role;

-- ------------------------------------------------------------ H4, INV-5: cancel always succeeds in our records
select pg_temp.mkvisit('dd1', 'confirmed', 's2', 18, '10:00', pg_temp.id('c2'), true);
select pg_temp.mkvisit('dd2', 'confirmed', 's1', 18, '12:00', pg_temp.id('c2'), true);
select pg_temp.mkvisit('dd3', 'confirmed', 's2', 18, '14:00', pg_temp.id('c2b'), true);
select is(pg_temp.cal('dd1'), 'synced', 'a booked visit with its event on the calendar is synced');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
-- c2 is withdrawn (revoked above): dead. c2b is live. Neither matters for a cancel.
select is(public.appointment_cancel(pg_temp.ta(), 'dd000000-0000-4000-8000-000000000000', 'gone') ->> 'error', 'not_found', 'cancelling a visit that does not exist is not_found');
select is(public.appointment_cancel(pg_temp.ta(), pg_temp.id('dd1'), 'gone') ->> 'status', 'cancelled', 'INV-5: cancel after Disconnect works');
select is(public.appointment_cancel(pg_temp.ta(), pg_temp.id('dd3'), null) ->> 'status', 'cancelled', 'INV-5: cancel with a live connection works at once');
select is(public.appointment_cancel(pg_temp.ta(), pg_temp.id('dd3'), null) ->> 'error', 'invalid_state', 'a cancelled visit cannot be cancelled again');
select is(public.appointment_move(pg_temp.ta(), pg_temp.id('dd2'), pg_temp.slot(18, '13:00'), null) ->> 'status', 'confirmed', 'H4: move after Disconnect goes ahead');
reset role;
select is(pg_temp.cal('dd3'), 'syncing', 'a cancelled visit''s live event is left until the pass removes it');
select pg_temp.new_audit();
-- the removal is recorded by the one function: a cancelled visit is settled when its event is gone
set local role service_role;
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('dd3'), (select sync_version from public.appointments where id = pg_temp.id('dd3')),
  pg_temp.id('c2b'), 0, 'removed', null, null, null) ->> 'recorded', 'true', 'T4: the pass removed the event and recorded it');
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('dd2'), (select sync_version from public.appointments where id = pg_temp.id('dd2')),
  (select calendar_connection_id from public.appointments where id = pg_temp.id('dd2')), 0, 'removed', null, null, null) ->> 'recorded', 'false', 'T4: a live visit is never "removed" (that is a stale answer)');
reset role;
select is(pg_temp.cal('dd3'), 'synced', 'T4: the cancelled visit is settled');
select is(pg_temp.vs('dd3'), 'cancelled', 'T4: the visit is cancelled all the same');
select pg_temp.new_audit();

-- ------------------------------------------------------------ H9: finish reversal sweeps stale holds first
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, created_by_kind) values
  ('cc000000-0000-4000-8000-000000000002', pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t2'), now() - interval '2 days', now() - interval '2 days' + interval '30 minutes',
   now() - interval '2 days', now() - interval '2 days' + interval '30 minutes', 'confirmed', 'user');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_finish(pg_temp.ta(), 'cc000000-0000-4000-8000-000000000002', 'completed') ->> 'status', 'completed', 'H9: done');
reset role;
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, hold_expires_at, created_by_kind)
values ('cc000000-0000-4000-8000-000000000003', pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t2'), now() - interval '2 days', now() - interval '2 days' + interval '30 minutes',
        now() - interval '2 days', now() - interval '2 days' + interval '30 minutes', 'held', now() - interval '1 hour', 'user');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_finish(pg_temp.ta(), 'cc000000-0000-4000-8000-000000000002', 'confirmed') ->> 'status', 'confirmed', 'H9: undoing done succeeds although a hold that ran out sits on the slot');
select is((select status from public.appointments where id = 'cc000000-0000-4000-8000-000000000003'), 'expired', 'H9: the stale hold was swept, not left in the way');
reset role;
select pg_temp.new_audit();

-- ------------------------------------------------------------ H11: closing time at most 23:59
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.business_hours_set(pg_temp.ta(), '[{"weekday":2,"opens":"00:00","closes":"24:00"}]'), '{"error": "invalid"}'::jsonb, 'H11: closing at 24:00 is invalid (overnight hours are not supported)');
select is(public.business_hours_set(pg_temp.ta(), '[{"weekday":2,"opens":"00:00","closes":"23:59:30"}]'), '{"error": "invalid"}'::jsonb, 'H11: and so is 23:59:30');
select is(public.business_hours_set(pg_temp.ta(), '[{"weekday":2,"opens":"00:00","closes":"23:59"}]') ->> 'ok', 'true', 'H11: 23:59 is the latest allowed close');
select is(public.business_hours_set(pg_temp.ta(), '[{"weekday":0,"opens":"08:00","closes":"18:00"},{"weekday":1,"opens":"08:00","closes":"18:00"},{"weekday":2,"opens":"08:00","closes":"18:00"},{"weekday":3,"opens":"08:00","closes":"18:00"},{"weekday":4,"opens":"08:00","closes":"18:00"},{"weekday":5,"opens":"08:00","closes":"18:00"},{"weekday":6,"opens":"08:00","closes":"18:00"}]') ->> 'ok', 'true', 'the full working week is set again');
reset role;
select pg_temp.new_audit();

-- ------------------------------------------------------------ H13: a call says "booked" only for a confirmed visit
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name, status) values
  ('aaaaaaaa-0000-4000-8000-00000000000a', pg_temp.ta(), 'proj_a', 'agent_a', 'alpha-receptionist', 'active');
insert into public.calls (id, tenant_id, agent_id, provider_conversation_id, status, disposition, follow_up_status, caller_e164) values
  ('ca000000-0000-4000-8000-000000000001', pg_temp.ta(), 'aaaaaaaa-0000-4000-8000-00000000000a', 'conv_sched-1', 'completed', 'lead_captured', 'none', '+15550150001');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
insert into res select 'k1', public.appointment_hold(p_tenant_id => pg_temp.ta(), p_staff_id => pg_temp.id('s1'), p_appointment_type_id => pg_temp.id('t1'),
  p_starts_at => pg_temp.slot(22, '10:00'), p_contact_id => 'c0000000-0000-4000-8000-000000000001', p_source_call_id => 'ca000000-0000-4000-8000-000000000001');
select is((select disposition from public.calls where id = 'ca000000-0000-4000-8000-000000000001'), 'booking_pending', 'H13: asked to book, not confirmed yet: booking_pending');
select is(public.appointment_confirm(pg_temp.ta(), (select (j ->> 'id')::uuid from res where k = 'k1')) ->> 'status', 'confirmed', 'the visit is confirmed (no calendar for this person)');
select is((select disposition from public.calls where id = 'ca000000-0000-4000-8000-000000000001'), 'booked', 'H13: a confirmed visit: booked');
select is(public.appointment_cancel(pg_temp.ta(), (select (j ->> 'id')::uuid from res where k = 'k1'), null) ->> 'status', 'cancelled', 'the visit is cancelled');
select is((select disposition from public.calls where id = 'ca000000-0000-4000-8000-000000000001'), 'unknown', 'H13: no visit left alive: back to unknown, so the owner must look');
select is((select follow_up_status from public.calls where id = 'ca000000-0000-4000-8000-000000000001'), 'none', 'H13: the follow-up status is never touched');
reset role;
select pg_temp.new_audit();

-- H13 for every status a linked visit passes through: pending_external and reconciliation_required still mean
-- "booking_pending", and a visit that was done (completed) still means "booked".
insert into public.calls (id, tenant_id, agent_id, provider_conversation_id, status, disposition, follow_up_status, caller_e164) values
  ('ca000000-0000-4000-8000-000000000002', pg_temp.ta(), 'aaaaaaaa-0000-4000-8000-00000000000a', 'conv_sched-2', 'completed', 'lead_captured', 'none', '+15550150002'),
  ('ca000000-0000-4000-8000-000000000003', pg_temp.ta(), 'aaaaaaaa-0000-4000-8000-00000000000a', 'conv_sched-3', 'completed', 'lead_captured', 'none', '+15550150003');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
insert into res select 'k2', public.appointment_hold(p_tenant_id => pg_temp.ta(), p_staff_id => pg_temp.id('s2'), p_appointment_type_id => pg_temp.id('t2'),
  p_starts_at => pg_temp.slot(6, '11:00'), p_contact_id => 'c0000000-0000-4000-8000-000000000001', p_source_call_id => 'ca000000-0000-4000-8000-000000000002');
insert into ids select 'k2', (j ->> 'id')::uuid from res where k = 'k2';
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_confirm(pg_temp.ta(), pg_temp.id('k2')) ->> 'status', 'pending_external', 'H13: confirm with a calendar: waiting');
reset role;
select is((select disposition from public.calls where id = 'ca000000-0000-4000-8000-000000000002'), 'booking_pending', 'H13: pending_external still means booking_pending');
select pg_temp.lx(format($q$update public.appointments set sync_dirty_since = now() - interval '31 minutes' where id = %L$q$, pg_temp.id('k2')));
set local role service_role;
select public.appointments_flag_stale_service();
reset role;
select is(pg_temp.vs('k2'), 'reconciliation_required', 'H13: unclear outside answer: reconciliation_required');
select is((select disposition from public.calls where id = 'ca000000-0000-4000-8000-000000000002'), 'booking_pending', 'H13: reconciliation_required still means booking_pending');
set local role service_role;
select is(pg_temp.rec('k2', 'present') ->> 'status', 'confirmed', 'H13: found and confirmed');
reset role;
select is((select disposition from public.calls where id = 'ca000000-0000-4000-8000-000000000002'), 'booked', 'H13: found and confirmed: booked');
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, created_by_kind, source_call_id) values
  ('cc000000-0000-4000-8000-0000000000e3', pg_temp.ta(), pg_temp.id('s3'), pg_temp.id('t2'), now() - interval '3 days', now() - interval '3 days' + interval '30 minutes',
   now() - interval '3 days', now() - interval '3 days' + interval '30 minutes', 'confirmed', 'user', 'ca000000-0000-4000-8000-000000000003');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.appointment_finish(pg_temp.ta(), 'cc000000-0000-4000-8000-0000000000e3', 'completed') ->> 'status', 'completed', 'H13: a linked visit is marked done');
reset role;
select is((select disposition from public.calls where id = 'ca000000-0000-4000-8000-000000000003'), 'booked', 'H13: completed still means booked');
select pg_temp.new_audit();

-- ------------------------------------------------------------ no free text in any audit row or event meta
select is((select count(*)::int from public.audit_log
           where metadata::text ~ 'SYNTH|Pat Rivera|Elm St|Holiday|Alex Lead|Blair|Casey|Gate code|Changed mind|CIPHER|alex@'), 0,
  'no audit row contains notes, addresses, reasons, names, e-mail addresses or tokens');
select is((select count(*)::int from public.contact_events where kind in ('visit_booked', 'visit_moved', 'visit_cancelled', 'stage_changed')
           and meta::text ~ 'SYNTH|Pat Rivera|Elm St|Changed mind'), 0, 'no visit event meta contains free text');

-- ------------------------------------------------------------ J5: a reconnect replaces, never re-points
select is(pg_temp.new_audit(), pg_temp.new_audit(), 'J5: (audit mark)');
set local role service_role;
select is(public.calendar_connection_save_service(pg_temp.ta(), pg_temp.id('s2'), pg_temp.id('c2c'), 'primary', null, 'CIPHER-6', 'IV-6', 'TAG-6', now()) ->> 'id', pg_temp.id('c2c')::text, 'J5: a reconnect makes a NEW connection with the nominated id');
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('k2'), (select sync_version from public.appointments where id = pg_temp.id('k2')), pg_temp.id('c2b'),
  (select calendar_event_gen::int from public.appointments where id = pg_temp.id('k2')), 'present', pg_temp.slot(6, '11:00'), pg_temp.slot(6, '11:30'), null) ->> 'recorded', 'false',
  'J5: a write that went to the replaced connection is stale: it records nothing');
reset role;
select is((select status from public.calendar_connections where id = pg_temp.id('c2b')), 'replaced', 'J5: the earlier live connection is replaced');
select is((select count(*)::int from public.calendar_tokens where connection_id = pg_temp.id('c2b')), 0, 'J5: its tokens are deleted');
select is(private.connection_dead(pg_temp.ta(), pg_temp.id('c2b')), true, 'J5: a replaced connection is dead');
select is((select count(*)::int from public.calendar_connections where tenant_id = pg_temp.ta() and staff_id = pg_temp.id('s2') and status not in ('revoked', 'replaced')), 1, 'J5: still exactly one live connection');
select is((select calendar_connection_id from public.appointments where id = pg_temp.id('k2')), pg_temp.id('c2c'), 'J5: the person''s visits follow the new connection (their events are found by id, or written again)');
set local role service_role;
select is(public.calendar_connection_set_status_service(pg_temp.ta(), pg_temp.id('c2b'), 'connected', null) ->> 'error', 'invalid_state', 'J5: a replaced connection is never revived');
reset role;
select is((select count(*)::int from public.audit_log where tenant_id = pg_temp.ta() and action = 'calendar.replaced' and resource_id = pg_temp.id('c2b')::text), 1, 'J5: the replacement is audited');

-- ------------------------------------------------------------ the sync columns: structure and guard
select is((select count(*)::int from information_schema.columns where table_schema = 'public' and table_name = 'appointments'
           and (column_name like 'external\_%' escape '\' or column_name in ('recheck_after', 'recheck_op', 'pending_change'))
           and column_name <> 'external_conflict'), 0, 'the visit keeps no event id, recheck or pending change columns');
select hasnt_column('public', 'appointments', 'current_event', 'P26: the visit no longer points at a ledger row');
select hasnt_column('public', 'appointments', 'settle_token', 'P26: and takes no claim');
select has_column('public', 'appointments', 'calendar_event_gen', 'P26: the visit carries the generation of its event id');
select has_column('public', 'appointments', 'sync_version', 'P26: and the version of its content');
select has_column('public', 'appointments', 'synced_version', 'P26: and the version Google was last shown');
select is(to_regprocedure('public.calendar_event_begin_service(uuid, uuid, uuid)'), null, 'P26: the step protocol functions are gone');
select is(to_regprocedure('public.appointment_claim_settle_service(uuid, uuid, uuid, integer)'), null, 'P26: and the claim functions');
select throws_ok($$insert into public.appointments (tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, created_by_kind)
  values (pg_temp.ta(), pg_temp.id('s1'), pg_temp.id('t1'), pg_temp.slot(50, '10:00'), pg_temp.slot(50, '11:00'), pg_temp.slot(50, '10:00'), pg_temp.slot(50, '11:00'), 'pending_external', 'user')$$,
  '23514', null, 'a pending_external visit must have a connection');
select throws_ok($$select pg_temp.lx(format('update public.appointments set calendar_event_gen = 300 where id = %L', pg_temp.id('v')))$$,
  '23514', null, 'H6: the generation is at most 255 (two hex digits of the event id)');
select throws_ok($$select pg_temp.lx(format('update public.appointments set synced_version = sync_version + 1 where id = %L', pg_temp.id('v')))$$,
  '23514', null, 'the synced version is never ahead of the version');
select throws_ok($$select pg_temp.lx(format('update public.appointments set calendar_connection_id = %L where id = %L', gen_random_uuid(), pg_temp.id('v')))$$,
  '23503', null, 'the connection must be one of this tenant''s (composite key)');
set local role service_role;
select throws_ok($$update public.appointments set sync_problem = 'off' where id = 'bb000000-0000-4000-8000-000000000005'$$, '55000', 'direct_write_refused', 'a service-role update of the problem is refused without the write flag');
select throws_ok($$update public.appointments set calendar_connection_id = gen_random_uuid() where id = 'bb000000-0000-4000-8000-000000000005'$$, '55000', 'direct_write_refused', 'nor the connection');
reset role;
select is((select current_setting('app.appointment_write', true)), '', 'the write flag is off again');
-- a whole tenant can still be removed (test clean-up)
insert into public.tenants (id, slug, name, status, timezone) values ('33333333-3333-4333-8333-333333333333', 'gamma-cleanup', 'Gamma (synthetic)', 'active', 'UTC');
insert into public.staff (id, tenant_id, name) values ('33333333-3333-4333-8333-333333333334', '33333333-3333-4333-8333-333333333333', 'Gamma person');
insert into public.appointment_types (id, tenant_id, name, duration_minutes) values ('33333333-3333-4333-8333-333333333335', '33333333-3333-4333-8333-333333333333', 'Gamma visit', 30);
insert into public.calendar_connections (id, tenant_id, staff_id, provider_calendar_id) values ('33333333-3333-4333-8333-333333333336', '33333333-3333-4333-8333-333333333333', '33333333-3333-4333-8333-333333333334', 'primary');
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, created_by_kind, calendar_connection_id)
values ('33333333-3333-4333-8333-333333333337', '33333333-3333-4333-8333-333333333333', '33333333-3333-4333-8333-333333333334', '33333333-3333-4333-8333-333333333335',
        now() + interval '1 day', now() + interval '1 day 30 minutes', now() + interval '1 day', now() + interval '1 day 30 minutes', 'confirmed', 'user',
        '33333333-3333-4333-8333-333333333336');
select lives_ok($$delete from public.tenants where id = '33333333-3333-4333-8333-333333333333'$$, 'deleting a whole tenant (with its visits and connections) still works');

-- ------------------------------------------------------------ the flag job: dead connections, stale copies, the 60 minute put-back
select pg_temp.mkstaff('sg');
select pg_temp.mkconn('cg', 'sg', 'connected', 'cal-g');
select pg_temp.mkstaff('sx');
select pg_temp.mkconn('cx', 'sx', 'error', 'cal-x');
select pg_temp.new_audit();
select pg_temp.mkvisit('fl1', 'pending_external', 'sx', 23, '09:00', pg_temp.id('cx'), false);
select pg_temp.mkvisit('fl2', 'confirmed', 'sx', 23, '10:00', pg_temp.id('cx'), true);
select pg_temp.mkvisit('fl3', 'pending_external', 'sg', 23, '11:00', pg_temp.id('cg'), false);
select pg_temp.mkvisit('fl4', 'cancelled', 'sx', 23, '12:00', pg_temp.id('cx'), false);
set local role service_role;
insert into res select 'flag1', public.appointments_flag_stale_service();
reset role;
select is(pg_temp.vs('fl1'), 'reconciliation_required', 'T3: a pending visit on a dead connection goes to reconciliation_required at once');
select is((select metadata ->> 'reason' from public.audit_log where tenant_id = pg_temp.ta() and action = 'appointment.reconciliation_required' and resource_id = pg_temp.id('fl1')::text), 'no_calendar', 'T3: reason no_calendar');
select is(pg_temp.sy('fl1'), '0/1/-/no_calendar', 'T3: and the visit says no_calendar');
select is(pg_temp.vs('fl2') || '/' || pg_temp.sy('fl2'), 'confirmed/0/1/1/no_calendar', 'T3: a confirmed visit on a dead connection stays confirmed, marked no_calendar');
select is(pg_temp.cal('fl2'), 'none', 'T3: the screen shows no calendar for it (nothing can be written)');
select is(pg_temp.vs('fl3'), 'pending_external', 'T3: a recent pending visit on a healthy connection is left alone');
select is(pg_temp.sy('fl4'), '0/1/1/-', 'T3: a cancelled visit on a dead connection is simply settled (there is nothing to remove through it)');
select ok((select (j ? 'dead') and (j ? 'pending_stale') and (j ? 'confirmed_stale') and (j ? 'put_back') from res where k = 'flag1'), 'the flag job reports its counts');
select cmp_ok((select (j ->> 'dead')::int from res where k = 'flag1'), '>=', 3, 'and counted the three visits on the dead connection');
select pg_temp.new_audit();
-- a copy that has been behind for 31 minutes is flagged stale, a recent one is not
select pg_temp.mkvisit('st1', 'confirmed', 'sg', 24, '09:00', pg_temp.id('cg'), false);
select pg_temp.mkvisit('st2', 'confirmed', 'sg', 24, '10:00', pg_temp.id('cg'), false);
select pg_temp.lx(format($q$update public.appointments set sync_dirty_since = now() - interval '31 minutes' where id = %L$q$, pg_temp.id('st1')));
set local role service_role;
select cmp_ok((public.appointments_flag_stale_service() ->> 'confirmed_stale')::int, '>=', 1, 'T3: the flag job flags a confirmed visit whose copy is 31 minutes behind');
reset role;
select is(pg_temp.sy('st1'), '0/1/-/stale', 'T3: it says stale');
select is(pg_temp.cal('st1'), 'needs_person', 'T3: and the screen asks a person');
select is(pg_temp.sy('st2'), '0/1/-/-', 'T3: a recent one is left alone');
select pg_temp.new_audit();
-- an Edited-in-Google card unanswered when the visit is within 60 minutes is put back
select pg_temp.mkvisit('pb1', 'confirmed', 'sg', 0, '09:00', pg_temp.id('cg'), true);
select pg_temp.mkvisit('pb2', 'confirmed', 'sg', 24, '12:00', pg_temp.id('cg'), true, 'edited_in_google');
select pg_temp.lx(format($q$update public.appointments set starts_at = now() + interval '45 minutes', ends_at = now() + interval '75 minutes',
  block_start = now() + interval '45 minutes', block_end = now() + interval '75 minutes' where id = %L$q$, pg_temp.id('pb1')));
select pg_temp.lx(format($q$update public.appointments set sync_problem = 'edited_in_google', sync_problem_at = now(), synced_version = sync_version where id = %L$q$, pg_temp.id('pb1')));
set local role service_role;
select cmp_ok((public.appointments_flag_stale_service() ->> 'put_back')::int, '>=', 1, 'T: the flag job puts back a visit whose ask is unanswered within 60 minutes of the visit');
reset role;
select is(pg_temp.sy('pb1'), '0/3/2/-', 'T: the ask is cleared and the version moved: the planner writes our times again');
select is(pg_temp.sy('pb2'), '0/1/1/edited_in_google', 'T: a visit further away keeps its ask');
select is(pg_temp.new_audit(), 'appointment.sync_put_back', 'audit: appointment.sync_put_back');

-- ------------------------------------------------------------ who may do what
set local role authenticated;
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.calendar_sync_problem_resolve(pg_temp.ta(), pg_temp.id('pb2'), 'keep'), '{"error": "not_found"}'::jsonb, 'another tenant cannot answer a card');
select throws_ok($$select public.appointments_flag_stale_service()$$, '42501', null, 'a member cannot run the flag job');
select throws_ok($$select public.calendar_sync_due_service(10)$$, '42501', null, 'nor ask which visits are due');
select throws_ok($$select public.calendar_sync_load_service(pg_temp.ta(), pg_temp.id('v'))$$, '42501', null, 'nor read a visit for the engine');
select throws_ok($$select public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('v'), 1, pg_temp.id('c2'), 0, 'removed', null, null, null)$$, '42501', null, 'nor record a calendar answer');
select throws_ok($$select public.appointment_state_service(pg_temp.ta(), pg_temp.id('v'))$$, '42501', null, 'nor state_service');
reset role;
select pg_temp.new_audit();
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.calendar_sync_problem_resolve(pg_temp.ta(), pg_temp.id('pb2'), 'keep') ->> 'calendar', 'none', 'Keep, not on Google: the visit stays confirmed and nothing more is written');
select is(pg_temp.sy('pb2'), '0/1/1/off', 'the visit says off');
select is(public.calendar_sync_problem_resolve(pg_temp.ta(), pg_temp.id('st1'), 'cancel') ->> 'status', 'cancelled', 'Cancel on a card cancels the visit');
reset role;
select pg_temp.new_audit();

-- ------------------------------------------------------------ the job's lists (what the engine works on)
select pg_temp.mkvisit('du_b1', 'pending_external', 'sg', 25, '09:00', pg_temp.id('cg'), false);
select pg_temp.mkvisit('du_b2', 'reconciliation_required', 'sg', 25, '10:00', pg_temp.id('cg'), false);
select pg_temp.mkvisit('du_u1', 'confirmed', 'sg', 25, '11:00', pg_temp.id('cg'), false);
select pg_temp.mkvisit('du_u2', 'cancelled', 'sg', 25, '12:00', pg_temp.id('cg'), false);
select pg_temp.mkvisit('du_c1', 'confirmed', 'sg', 25, '13:00', pg_temp.id('cg'), true);
select pg_temp.mkvisit('du_e1', 'confirmed', 'sg', 25, '14:00', pg_temp.id('cg'), false, 'edited_in_google');
select pg_temp.mkvisit('du_o1', 'confirmed', 'sg', 25, '15:00', pg_temp.id('cg'), false, 'off');
select pg_temp.mkvisit('du_d1', 'confirmed', 'sx', 25, '09:00', pg_temp.id('cx'), false);
select pg_temp.mkvisit('du_h1', 'held', 'sg', 25, '16:00', pg_temp.id('cg'), false);
set local role service_role;
select is((select string_agg(i.k, ',' order by i.k) from jsonb_array_elements(public.calendar_sync_due_service(500)) d
           join ids i on i.v = (d ->> 'appointment_id')::uuid where i.k like 'du\_%'),
  'du_b1,du_b2,du_u1,du_u2', 'due visits: pending, needs-checking, behind, and a dead visit that must lose its event; not converged, asked-about, kept-off, on a dead connection or held');
select is((select count(*)::int from jsonb_array_elements(public.calendar_sync_due_service(1))), 1, 'the limit is honoured');
select is(public.calendar_sync_note_service(pg_temp.ta(), pg_temp.id('cg'), false, null), true, 'a failed try puts the connection in backoff');
select is((select count(*)::int from jsonb_array_elements(public.calendar_sync_due_service(500)) d join ids i on i.v = (d ->> 'appointment_id')::uuid where i.k like 'du\_%'), 0, 'and none of its visits is due');
select is(public.calendar_sync_note_service(pg_temp.ta(), pg_temp.id('cg'), true, null), true, 'a good answer ends the backoff');
select is((select count(*)::int from jsonb_array_elements(public.calendar_sync_due_service(500)) d join ids i on i.v = (d ->> 'appointment_id')::uuid where i.k like 'du\_%'), 4, 'and they are due again');
reset role;
-- calendars due for a listing: one entry per (tenant, calendar, account), claimed for 5 minutes
select pg_temp.mkstaff('sa');
select pg_temp.mkconn('ka_1', 'sa', 'connected', 'shared-cal');
select pg_temp.mkstaff('sb');
select pg_temp.mkconn('kb_1', 'sb', 'connected', 'shared-cal');
update public.calendar_connections set account_email = 'one@synthetic.test' where id in (pg_temp.id('ka_1'), pg_temp.id('kb_1'));
update public.calendar_connections set next_reconcile_at = now() - interval '1 minute' where tenant_id = pg_temp.ta();
set local role service_role;
insert into res select 'rd1', public.calendar_reconcile_due_service(200);
select is((select count(*)::int from res r, jsonb_array_elements(r.j) d where r.k = 'rd1' and d ->> 'calendar_id' = 'shared-cal'), 1, 'two people on one calendar and one account are listed once');
select is((select count(*)::int from jsonb_array_elements(public.calendar_reconcile_due_service(200)) d where d ->> 'calendar_id' = 'shared-cal'), 0, 'and it is not due again (claimed for five minutes)');
reset role;
select cmp_ok((select next_reconcile_at from public.calendar_connections where id = pg_temp.id('ka_1')), '>', now() + interval '4 minutes', 'the claim is about five minutes');
select pg_temp.new_audit();

-- ------------------------------------------------------------ the record function: gone, gen cap, refusals
select pg_temp.mkvisit('rm1', 'cancelled', 'sg', 26, '09:00', pg_temp.id('cg'), false);
select pg_temp.mkvisit('rm2', 'confirmed', 'sg', 26, '10:00', pg_temp.id('cg'), true);
select pg_temp.mkvisit('big', 'confirmed', 'sg', 27, '09:00', pg_temp.id('cg'), true);
select pg_temp.lx(format($q$update public.appointments set calendar_event_gen = 255 where id = %L$q$, pg_temp.id('big')));
set local role service_role;
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('rm1'), 0, pg_temp.id('cg'), 0, 'removed', null, null, null) ->> 'recorded', 'false', 'a "removed" for a version that moved on is stale');
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('rm1'), (select sync_version from public.appointments where id = pg_temp.id('rm1')), pg_temp.id('cg'), 0, 'removed') ->> 'recorded', 'true', 'removed is recorded for the current version of a cancelled visit');
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('rm2'), 1, pg_temp.id('cg'), 0, 'removed') ->> 'recorded', 'false', 'a live visit is never recorded as removed');
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('rm2'), 1, pg_temp.id('cg'), 0, 'bump_gen') ->> 'gen', '1', 'bump_gen: the next generation (a cancelled event holds the id)');
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('rm2'), 1, pg_temp.id('cg'), 0, 'present', pg_temp.slot(26, '10:00'), pg_temp.slot(26, '10:30')) ->> 'recorded', 'false', 'a record made for the old generation is stale');
select is(public.calendar_sync_record_service(pg_temp.ta(), pg_temp.id('big'), 1, pg_temp.id('cg'), 255, 'bump_gen') ->> 'sync_problem', 'refused', 'the 255 limit: no further generation, the visit asks a person');
select is((select calendar_event_gen::int from public.appointments where id = pg_temp.id('big')), 255, 'and the generation did not move');
reset role;
select is(pg_temp.sy('rm2'), '1/2/-/-', 'the bumped visit: generation 1, version 2, nothing synced');
select is(pg_temp.new_audit(), 'appointment.sync_generation', 'audit: the new generation (a number only)');

-- ------------------------------------------------------------ P26 review 1, M1: a move through a person without a calendar
select pg_temp.mkstaff('sd');
select pg_temp.mkconn('mvd', 'sd', 'connected', 'dave-cal');
select pg_temp.mkvisit('mv', 'confirmed', 'sg', 28, '09:00', pg_temp.id('cg'), true);
select pg_temp.mkvisit('mvn', 'confirmed', 'sg', 28, '10:00', null, false);
select is(pg_temp.sy('mv'), '0/1/1/-', 'M1: a visit synced on the first calendar (generation 0, copy current)');
select pg_temp.lx(format($q$update public.appointments set calendar_connection_id = null where id = %L$q$, pg_temp.id('mv')));
select is(pg_temp.sy('mv'), '0/2/1/-', 'M1: moved to a person with no calendar: still generation 0 (the pass removes the old event), version moves');
select pg_temp.lx(format($q$update public.appointments set calendar_connection_id = %L where id = %L$q$, pg_temp.id('mvd'), pg_temp.id('mv')));
select is(pg_temp.sy('mv'), '1/3/-/-', 'M1: then to a person with another calendar: the next generation, nothing synced (no stale patch, no false removed_in_google)');
select pg_temp.lx(format($q$update public.appointments set calendar_connection_id = %L where id = %L$q$, pg_temp.id('cg'), pg_temp.id('mvn')));
select is(pg_temp.sy('mvn'), '1/2/-/-', 'M1-R: a confirmed visit that regains a calendar spends a generation even with no recorded copy (a begun write may exist)');
select pg_temp.mkvisit('mvh', 'held', 'sg', 28, '11:00', null, false);
select pg_temp.lx(format($q$update public.appointments set calendar_connection_id = %L where id = %L$q$, pg_temp.id('cg'), pg_temp.id('mvh')));
select is(pg_temp.sy('mvh'), '0/2/-/-', 'M1-R: a held visit has written nothing, so its first calendar is generation 0');

-- ------------------------------------------------------------ P26 review 1, M2: a visit that always fails holds nobody
select pg_temp.mkvisit('nv1', 'confirmed', 'sg', 29, '09:00', pg_temp.id('cg'), false);
select pg_temp.mkvisit('nv2', 'confirmed', 'sg', 29, '10:00', pg_temp.id('cg'), false);
set local role service_role;
select is(public.calendar_sync_note_service(pg_temp.ta(), pg_temp.id('cg'), false, pg_temp.id('nv1'), true), true, 'M2: a refusal of one visit is noted on the visit');
select is(public.calendar_sync_backoff_service(pg_temp.ta(), pg_temp.id('cg')), false, 'M2: and the connection is not in backoff');
select is((select string_agg(i.k, ',' order by i.k) from jsonb_array_elements(public.calendar_sync_due_service(500)) d
           join ids i on i.v = (d ->> 'appointment_id')::uuid where i.k in ('nv1', 'nv2')), 'nv2', 'M2: the refused visit waits its own turn; the other visit on the connection is still due');
reset role;
select cmp_ok((select next_sync_at from public.appointments where id = pg_temp.id('nv1')), '>', now() + interval '30 seconds', 'M2: the refused visit has its own next try (1 minute)');
set local role service_role;
select is(public.calendar_sync_note_service(pg_temp.ta(), pg_temp.id('cg'), false, pg_temp.id('nv1'), true), true, 'M2: refused again');
reset role;
select cmp_ok((select next_sync_at from public.appointments where id = pg_temp.id('nv1')), '>', now() + interval '90 seconds', 'M2: the wait doubles (2 minutes)');
select is((select sync_attempts::int from public.appointments where id = pg_temp.id('nv1')), 2, 'M2: two tries counted');
set local role service_role;
select is(public.calendar_sync_note_service(pg_temp.ta(), pg_temp.id('cg'), false, pg_temp.id('nv2')), true, 'M2: a failure that says something about the connection (not visit-only)');
select is(public.calendar_sync_backoff_service(pg_temp.ta(), pg_temp.id('cg')), true, 'M2: puts the connection in backoff');
select is(public.calendar_sync_note_service(pg_temp.ta(), pg_temp.id('cg'), true, null), true, 'M2: and a good answer ends it');
reset role;
select pg_temp.new_audit();

select * from finish();
rollback;
