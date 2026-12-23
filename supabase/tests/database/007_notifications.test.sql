-- Notifications (migration 20261212020100, with the phone proof from 20261212020200): own rows only, fan out by role,
-- the actor is not notified, grouping, the delivery claim and its lease, retries, the urgent email fallback, the
-- verify code, preferences, "Try again", grants. Synthetic data only; phone numbers are in the 555-01xx range.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(214);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000000a1', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a2', 'manager-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a3', 'staff-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000000b1', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11111111-1111-4111-8111-1111111111a1', 'notif-alpha', 'Notif Alpha (synthetic)', 'active', 'America/New_York'),
  ('22222222-2222-4222-8222-2222222222b2', 'notif-bravo', 'Notif Bravo (synthetic)', 'active', 'America/Chicago');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a2', 'manager', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'staff', true),
  ('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b1', 'owner', true);
update public.text_senders set messaging_service_sid = 'MGplatform0001' where scope = 'platform';
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164) values
  ('c1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-1111111111a1', 'conv-n-1', 'in_progress', '+15550170001'),
  ('c1000000-0000-4000-8000-0000000000b1', '22222222-2222-4222-8222-2222222222b2', 'conv-n-b1', 'in_progress', '+15550170002');
insert into public.member_text_phones (tenant_id, user_id, phone_e164, state, verified_at) values
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', '+15550170000', 'verified', now());

create function pg_temp.ta() returns uuid language sql immutable as $f$ select '11111111-1111-4111-8111-1111111111a1'::uuid $f$;
create function pg_temp.tb() returns uuid language sql immutable as $f$ select '22222222-2222-4222-8222-2222222222b2'::uuid $f$;
create function pg_temp.oa() returns uuid language sql immutable as $f$ select 'a0000000-0000-4000-8000-0000000000a1'::uuid $f$;
create function pg_temp.ma() returns uuid language sql immutable as $f$ select 'a0000000-0000-4000-8000-0000000000a2'::uuid $f$;
create function pg_temp.sa() returns uuid language sql immutable as $f$ select 'a0000000-0000-4000-8000-0000000000a3'::uuid $f$;
create function pg_temp.ob() returns uuid language sql immutable as $f$ select 'b0000000-0000-4000-8000-0000000000b1'::uuid $f$;
-- Notifications a person holds for events of a kind about a subject (both optional).
create function pg_temp.nk(p_user uuid, p_kind text, p_subject uuid default null) returns integer language sql stable as $f$
  select count(*)::int from public.notifications n
  join public.notification_events e on e.tenant_id = n.tenant_id and e.id = n.event_id
  where n.user_id = p_user and e.kind = p_kind and (p_subject is null or e.subject_id = p_subject);
$f$;
-- Notifications a person holds for the event with this dedupe key.
create function pg_temp.nd(p_user uuid, p_key text) returns integer language sql stable as $f$
  select count(*)::int from public.notifications n
  join public.notification_events e on e.tenant_id = n.tenant_id and e.id = n.event_id
  where n.user_id = p_user and e.dedupe_key = p_key;
$f$;
-- Deliveries of one channel a person holds for the event with this dedupe key.
create function pg_temp.dc(p_user uuid, p_key text, p_channel text) returns integer language sql stable as $f$
  select count(*)::int from public.notification_deliveries d
  join public.notifications n on n.tenant_id = d.tenant_id and n.id = d.notification_id
  join public.notification_events e on e.tenant_id = n.tenant_id and e.id = n.event_id
  where d.user_id = p_user and e.dedupe_key = p_key and d.channel = p_channel;
$f$;
create function pg_temp.did(p_user uuid, p_key text, p_channel text) returns uuid language sql stable as $f$
  select d.id from public.notification_deliveries d
  join public.notifications n on n.tenant_id = d.tenant_id and n.id = d.notification_id
  join public.notification_events e on e.tenant_id = n.tenant_id and e.id = n.event_id
  where d.user_id = p_user and e.dedupe_key = p_key and d.channel = p_channel;
$f$;
-- A visit for tenant A's person; update through the write flag like the real functions do.
create function pg_temp.upd(p_id uuid, p_status text, p_starts timestamptz default null) returns void language plpgsql as $f$
begin
  perform private.appointment_write_on();
  update public.appointments
  set status = p_status,
      -- A visit waits on the calendar only when it has one (appointments_pending_connection, P26): the person's live one.
      calendar_connection_id = case when p_status = 'pending_external' then coalesce(calendar_connection_id,
        (select c.id from public.calendar_connections c
          where c.tenant_id = appointments.tenant_id and c.staff_id = appointments.staff_id and c.status = 'connected'))
        else calendar_connection_id end,
      hold_expires_at = case when p_status = 'held' then hold_expires_at else null end,
      finished_at = case when p_status in ('completed', 'no_show') then now() else null end,
      starts_at = coalesce(p_starts, starts_at), ends_at = coalesce(p_starts, starts_at) + interval '1 hour',
      block_start = coalesce(p_starts, starts_at), block_end = coalesce(p_starts, starts_at) + interval '1 hour'
  where id = p_id;
  perform private.appointment_write_off();
end;
$f$;
create function pg_temp.day(p_days integer, p_hour integer) returns timestamptz language sql stable as $f$
  select date_trunc('day', now()) + p_days * interval '1 day' + p_hour * interval '1 hour';
$f$;
grant execute on function pg_temp.ta(), pg_temp.tb(), pg_temp.oa(), pg_temp.ma(), pg_temp.sa(), pg_temp.ob(),
  pg_temp.nk(uuid, text, uuid), pg_temp.nd(uuid, text), pg_temp.dc(uuid, text, text), pg_temp.did(uuid, text, text),
  pg_temp.upd(uuid, text, timestamptz), pg_temp.day(integer, integer) to public;
create temp table res (k text primary key, j jsonb);
create temp table ids (k text primary key, v uuid);
create temp table got (id uuid);
grant all on res, ids, got to public;

-- ------------------------------------------------------------ structure and grants
select is((select count(*)::int from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity
           and relname in ('notification_events', 'notifications', 'notification_deliveries', 'notification_prefs', 'member_text_phones')), 5,
  'RLS is on for all five notification tables');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and grantee = 'authenticated' and privilege_type <> 'SELECT'
             and table_name in ('notification_events', 'notifications', 'notification_deliveries', 'notification_prefs', 'member_text_phones')), 0,
  'authenticated has SELECT only on the five tables');
select is((select count(*)::int from information_schema.column_privileges
           where table_schema = 'public' and grantee = 'authenticated' and privilege_type <> 'SELECT'
             and table_name in ('notification_events', 'notifications', 'notification_deliveries', 'notification_prefs', 'member_text_phones')), 0,
  'and no column privilege other than SELECT');
select is((select count(*)::int from information_schema.column_privileges
           where table_schema = 'public' and grantee in ('anon', 'public')
             and table_name in ('notification_events', 'notifications', 'notification_deliveries', 'notification_prefs', 'member_text_phones')), 0,
  'anon has nothing on the five tables');
select is((select count(*)::int from information_schema.column_privileges
           where table_schema = 'public' and grantee = 'authenticated'
             and ((table_name = 'notification_deliveries' and column_name in ('verify_code', 'provider_message_id', 'locked_at'))
               or (table_name = 'member_text_phones' and column_name in ('code_hash', 'attempts'))
               or (table_name = 'notification_events' and column_name in ('dedupe_key', 'provider_conversation_id')))), 0,
  'clients cannot read the verify code, the code hash, provider ids or dedupe keys');
select is(has_function_privilege('anon', 'public.notification_mark_read(uuid, uuid[])', 'execute'), false, 'anon cannot mark read');
select is(has_function_privilege('authenticated', 'public.notification_deliveries_claim_service(integer, text[])', 'execute'), false, 'a member cannot run the delivery claim');
select is(has_function_privilege('authenticated', 'public.notification_delivery_finish_service(uuid, text, text, text)', 'execute'), false, 'a member cannot finish a delivery');
select is(has_function_privilege('authenticated', 'public.notify_urgent_call_service(uuid, text, uuid, text, text)', 'execute'), false, 'a member cannot raise an urgent call alert');
select is(has_function_privilege('authenticated', 'public.notify_service(uuid, text, text, uuid, text)', 'execute'), false, 'a member cannot raise a system alert');
select is(has_function_privilege('service_role', 'public.notify_urgent_call_service(uuid, text, uuid, text, text)', 'execute'), true, 'the service role can raise an urgent call alert');
select is(has_function_privilege('service_role', 'public.notification_deliveries_claim_service(integer, text[])', 'execute'), true, 'the service role can claim deliveries');
select is(has_function_privilege('authenticated', 'private.notify(uuid, text, text, uuid, boolean, text, uuid, uuid, text, text, text)', 'execute'), false, 'private.notify is not callable by members');

-- ------------------------------------------------------------ urgent call: fan out, one event, the S3 seam
insert into res select 'u1', public.notify_urgent_call_service(pg_temp.ta(), 'conv-n-1', null, 'gas_smell', '+15550170001');
select is((select j ->> 'created' from res where k = 'u1'), 'true', 'urgent: the first call creates the event');
select is(pg_temp.nd(pg_temp.oa(), 'urgent:conv-n-1:gas_smell'), 1, 'fan out urgent_call: the owner gets one');
select is(pg_temp.nd(pg_temp.ma(), 'urgent:conv-n-1:gas_smell'), 1, 'fan out urgent_call: the manager gets one');
select is(pg_temp.nd(pg_temp.sa(), 'urgent:conv-n-1:gas_smell'), 0, 'fan out urgent_call to owners and managers, not staff');
select is(pg_temp.nd(pg_temp.ob(), 'urgent:conv-n-1:gas_smell'), 0, 'another business gets nothing');
select is(pg_temp.dc(pg_temp.oa(), 'urgent:conv-n-1:gas_smell', 'sms'), 1, 'the owner has a verified phone: one sms');
select is(pg_temp.dc(pg_temp.oa(), 'urgent:conv-n-1:gas_smell', 'email'), 1, 'and one email (default on for owners for urgent kinds)');
select is(pg_temp.dc(pg_temp.ma(), 'urgent:conv-n-1:gas_smell', 'email'), 1, 'the manager gets the email');
select is(pg_temp.dc(pg_temp.ma(), 'urgent:conv-n-1:gas_smell', 'sms'), 0, 'but no sms (sms is on by default for owners only)');
select is((select subject_id from public.notification_events where tenant_id = pg_temp.ta() and dedupe_key = 'urgent:conv-n-1:gas_smell'), null,
  'mid-call there is no call id yet');
select is((select phone_e164 from public.notification_events where tenant_id = pg_temp.ta() and dedupe_key = 'urgent:conv-n-1:gas_smell'), '+15550170001',
  'the callback number is kept for the alert');

insert into res select 'u2', public.notify_urgent_call_service(pg_temp.ta(), 'conv-n-1', 'c1000000-0000-4000-8000-000000000001', 'gas_smell', null);
select is((select j ->> 'created' from res where k = 'u2'), 'false', 'two calls for the same conversation and reason give one event: the second creates nothing');
select is((select j ->> 'attached' from res where k = 'u2'), 'true', 'and the second attaches the call id');
select is((select count(*)::int from public.notification_events where tenant_id = pg_temp.ta() and dedupe_key = 'urgent:conv-n-1:gas_smell'), 1, 'still one event');
select is((select subject_id from public.notification_events where tenant_id = pg_temp.ta() and dedupe_key = 'urgent:conv-n-1:gas_smell'),
  'c1000000-0000-4000-8000-000000000001'::uuid, 'the call id is now on the event');
select is((select phone_e164 from public.notification_events where tenant_id = pg_temp.ta() and dedupe_key = 'urgent:conv-n-1:gas_smell'), '+15550170001',
  'a later call with no number does not erase the number');
select is(pg_temp.dc(pg_temp.oa(), 'urgent:conv-n-1:gas_smell', 'sms'), 1, 'still one sms for the owner');
insert into res select 'u3', public.notify_urgent_call_service(pg_temp.ta(), 'conv-n-1', 'c1000000-0000-4000-8000-000000000001', 'gas_smell', '+15550170001');
select is((select j ->> 'attached' from res where k = 'u3'), 'false', 'a third call has nothing left to attach');

insert into res select 'u4', public.notify_urgent_call_service(pg_temp.ta(), 'conv-n-1', 'c1000000-0000-4000-8000-000000000001', 'carbon_monoxide', '+15550170001');
select is((select j ->> 'created' from res where k = 'u4'), 'true', 'another reason for the same call is another alert (urgent alerts are not grouped)');
select is((select count(*)::int from public.notification_events where tenant_id = pg_temp.ta() and provider_conversation_id = 'conv-n-1'), 2, 'two events for the conversation');
select is(public.notify_urgent_call_service(pg_temp.ta(), 'conv-n-1', 'c1000000-0000-4000-8000-0000000000b1', 'gas_smell', null), '{"error": "not_found"}'::jsonb,
  'another business call id is not found');
select is(public.notify_urgent_call_service(pg_temp.ta(), 'conv-other', 'c1000000-0000-4000-8000-000000000001', 'gas_smell', null), '{"error": "not_found"}'::jsonb,
  'a call id that belongs to another conversation is not found');
select is(public.notify_urgent_call_service(pg_temp.ta(), 'conv-n-1', null, 'fire', null), '{"error": "invalid"}'::jsonb, 'an unknown reason is invalid');
select is(public.notify_urgent_call_service(pg_temp.ta(), '', null, 'gas_smell', null), '{"error": "invalid"}'::jsonb, 'an empty conversation id is invalid');
select is(public.notify_urgent_call_service('99999999-9999-4999-8999-999999999999', 'conv-n-1', null, 'gas_smell', null), '{"error": "not_found"}'::jsonb,
  'an unknown business is not found');
select is((select count(*)::int from public.audit_log where tenant_id = pg_temp.ta() and action = 'notification.urgent_raised'), 2, 'audit: one row per new urgent event');
select is((select count(*)::int from public.audit_log where action = 'notification.urgent_raised' and metadata::text like '%+1555%'), 0, 'audit holds no phone number');

-- ------------------------------------------------------------ own rows only (RLS)
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is((select count(*)::int from public.notifications), 2, 'member reads only own notifications and deliveries: the owner sees their two');
select is((select count(*)::int from public.notifications where user_id <> auth.uid()), 0, 'no other member notification is visible');
select is((select count(*)::int from public.notification_deliveries), 4, 'the owner sees their four deliveries (two emails, two sms)');
select is((select count(*)::int from public.notification_deliveries where user_id <> auth.uid()), 0, 'no other member delivery is visible');
select is((select count(*)::int from public.notification_events), 2, 'the owner sees the two events they were sent');
select is((select count(*)::int from public.member_text_phones), 1, 'the owner sees their own phone row');
select throws_ok($$select verify_code from public.notification_deliveries$$, '42501', null, 'the verify code column is not readable');
select throws_ok($$select dedupe_key from public.notification_events$$, '42501', null, 'the dedupe key column is not readable');
select throws_ok($$insert into public.notifications (tenant_id, event_id, user_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$$, '42501', null,
  'a member cannot insert a notification');
select throws_ok($$update public.notifications set read_at = now()$$, '42501', null, 'a member cannot update a notification directly');
select throws_ok($$truncate public.notifications$$, '42501', null, 'a member cannot truncate notifications');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select is((select count(*)::int from public.notifications), 2, 'the manager sees their own two');
select is((select count(*)::int from public.notifications where user_id <> auth.uid()), 0, 'and not the owner ones');
select is((select count(*)::int from public.notification_deliveries), 2, 'the manager sees their two emails only');
select is((select count(*)::int from public.member_text_phones), 0, 'the manager sees no phone row');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
select is((select count(*)::int from public.notifications) + (select count(*)::int from public.notification_deliveries)
          + (select count(*)::int from public.notification_events), 0, 'staff sees none of the urgent alerts');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select is((select count(*)::int from public.notifications) + (select count(*)::int from public.notification_deliveries)
          + (select count(*)::int from public.notification_events), 0, 'another business sees none of them');
reset role;

-- ------------------------------------------------------------ mark read, dismiss, restore
insert into ids select 'n_oa_e1', n.id from public.notifications n join public.notification_events e on e.id = n.event_id
  where n.user_id = pg_temp.oa() and e.reason = 'gas_smell';
insert into ids select 'n_oa_e2', n.id from public.notifications n join public.notification_events e on e.id = n.event_id
  where n.user_id = pg_temp.oa() and e.reason = 'carbon_monoxide';
insert into ids select 'n_ma_e1', n.id from public.notifications n join public.notification_events e on e.id = n.event_id
  where n.user_id = pg_temp.ma() and e.reason = 'gas_smell';
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.notification_mark_read(pg_temp.ta(), array[(select v from ids where k = 'n_oa_e1')]), 1, 'mark read: one row changed');
select is(public.notification_mark_read(pg_temp.ta(), array[(select v from ids where k = 'n_oa_e1')]), 0, 'marking it again changes nothing');
select is(public.notification_mark_read(pg_temp.ta(), array[(select v from ids where k = 'n_ma_e1')]), 0, 'another member row is not touched');
select is(public.notification_dismiss(pg_temp.ta(), (select v from ids where k = 'n_oa_e1')), true, 'dismiss');
select is(public.notification_restore(pg_temp.ta(), (select v from ids where k = 'n_oa_e1')), true, 'restore is the Undo');
select is(public.notification_restore(pg_temp.ta(), (select v from ids where k = 'n_oa_e1')), false, 'restoring a row that is not dismissed says false');
select is(public.notification_dismiss(pg_temp.ta(), (select v from ids where k = 'n_ma_e1')), false, 'dismissing another member row says false');
select is(public.notification_mark_all_read(pg_temp.ta()), 1, 'mark all read changes the one unread row');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
select is(public.notification_mark_read(pg_temp.ta(), array[(select v from ids where k = 'n_oa_e2')]), 0, 'staff cannot mark an owner row');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select is(public.notification_mark_read(pg_temp.ta(), array[(select v from ids where k = 'n_ma_e1')]), 0, 'a person outside the business gets 0');
set local request.jwt.claims = '{"role":"authenticated"}';
select throws_ok($$select public.notification_mark_all_read('11111111-1111-4111-8111-1111111111a1')$$, '42501', null, 'signed out is refused');
reset role;
select is((select read_at is null from public.notifications where id = (select v from ids where k = 'n_ma_e1')), true, 'the manager row stayed unread');
select is((select read_at is not null and dismissed_at is null from public.notifications where id = (select v from ids where k = 'n_oa_e2')), true, 'the owner second row is read and not dismissed');

-- ------------------------------------------------------------ grouping
insert into ids select 'g1', private.notify(pg_temp.ta(), 'call_needs_you', 'call', 'c1000000-0000-4000-8000-000000000001', false, 'g1');
insert into ids select 'g2', private.notify(pg_temp.ta(), 'call_needs_you', 'call', 'c1000000-0000-4000-8000-000000000001', false, 'g2');
select isnt((select v from ids where k = 'g1'), null, 'the first alert makes an event');
select is((select v from ids where k = 'g2'), null, 'same kind and subject within 10 min updates the unread alert instead of making another');
select is((select count(*)::int from public.notification_events where tenant_id = pg_temp.ta() and kind = 'call_needs_you'
           and subject_id = 'c1000000-0000-4000-8000-000000000001'), 1, 'one event (naive: 2)');
select is((select occurrences from public.notification_events where id = (select v from ids where k = 'g1')), 2, 'and it counts the second');
select is(pg_temp.nk(pg_temp.oa(), 'call_needs_you', 'c1000000-0000-4000-8000-000000000001'), 1, 'the owner holds one notification');
select is(pg_temp.nk(pg_temp.ma(), 'call_needs_you', 'c1000000-0000-4000-8000-000000000001'), 1, 'the manager holds one notification');
select is(pg_temp.nk(pg_temp.sa(), 'call_needs_you', 'c1000000-0000-4000-8000-000000000001'), 0, 'staff holds none');
select is((select count(*)::int from public.notification_deliveries d join public.notifications n on n.id = d.notification_id
           where n.event_id = (select v from ids where k = 'g1')), 2, 'a call that needs you emails the owner and the manager (X6: on by default in a new business)');
select is(private.notify(pg_temp.ta(), 'call_needs_you', 'call', 'c1000000-0000-4000-8000-000000000001', false, 'g1'), null, 'the same key again is a no-op');
update public.notifications set read_at = now() where event_id = (select v from ids where k = 'g1');
insert into ids select 'g3', private.notify(pg_temp.ta(), 'call_needs_you', 'call', 'c1000000-0000-4000-8000-000000000001', false, 'g3');
select isnt((select v from ids where k = 'g3'), null, 'once the earlier alert is read, a new one is made');

-- ------------------------------------------------------------ triggers: visits (the actor is not notified)
insert into public.staff (id, tenant_id, user_id, name) values ('5a000000-0000-4000-8000-000000000001', pg_temp.ta(), pg_temp.sa(), 'Sam Synthetic');
insert into public.appointment_types (id, tenant_id, name, duration_minutes) values ('7a000000-0000-4000-8000-000000000001', pg_temp.ta(), 'Visit', 60);
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, hold_expires_at, created_by_kind) values
  ('9a000000-0000-4000-8000-000000000001', pg_temp.ta(), '5a000000-0000-4000-8000-000000000001', '7a000000-0000-4000-8000-000000000001',
   pg_temp.day(10, 10), pg_temp.day(10, 11), pg_temp.day(10, 10), pg_temp.day(10, 11), 'held', now() + interval '1 hour', 'receptionist'),
  ('9a000000-0000-4000-8000-000000000002', pg_temp.ta(), '5a000000-0000-4000-8000-000000000001', '7a000000-0000-4000-8000-000000000001',
   pg_temp.day(11, 10), pg_temp.day(11, 11), pg_temp.day(11, 10), pg_temp.day(11, 11), 'held', now() + interval '1 hour', 'receptionist');
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-0000000000a1"}', true);
select pg_temp.upd('9a000000-0000-4000-8000-000000000001', 'confirmed');
select set_config('request.jwt.claims', '', true);
select is(pg_temp.nk(pg_temp.oa(), 'visit_booked', '9a000000-0000-4000-8000-000000000001'), 0, 'actor is not notified of own change');
select is(pg_temp.nk(pg_temp.ma(), 'visit_booked', '9a000000-0000-4000-8000-000000000001'), 1, 'the manager is told of the visit');
select is(pg_temp.nk(pg_temp.sa(), 'visit_booked', '9a000000-0000-4000-8000-000000000001'), 1, 'and so is the person it is assigned to');
select pg_temp.upd('9a000000-0000-4000-8000-000000000001', 'confirmed', pg_temp.day(10, 14));
select is(pg_temp.nk(pg_temp.oa(), 'visit_changed', '9a000000-0000-4000-8000-000000000001'), 1, 'a move by the receptionist tells the owner (no actor)');
select is(pg_temp.nk(pg_temp.sa(), 'visit_changed', '9a000000-0000-4000-8000-000000000001'), 1, 'and the assigned person');
select pg_temp.upd('9a000000-0000-4000-8000-000000000001', 'cancelled');
select is(pg_temp.nk(pg_temp.oa(), 'visit_cancelled', '9a000000-0000-4000-8000-000000000001'), 1, 'a cancel tells the owner');
select pg_temp.upd('9a000000-0000-4000-8000-000000000002', 'cancelled');
select is(pg_temp.nk(pg_temp.oa(), 'visit_cancelled', '9a000000-0000-4000-8000-000000000002'), 0, 'a hold that was never booked tells nobody when it is cancelled');

-- a visit that could not be confirmed: urgent while the caller is still on the line
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164) values
  ('c1000000-0000-4000-8000-000000000003', pg_temp.ta(), 'conv-n-3', 'in_progress', '+15550170009'),
  ('c1000000-0000-4000-8000-000000000004', pg_temp.ta(), 'conv-n-4', 'completed', '+15550170010');
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, hold_expires_at, created_by_kind, source_call_id) values
  ('9a000000-0000-4000-8000-000000000003', pg_temp.ta(), '5a000000-0000-4000-8000-000000000001', '7a000000-0000-4000-8000-000000000001',
   pg_temp.day(12, 10), pg_temp.day(12, 11), pg_temp.day(12, 10), pg_temp.day(12, 11), 'held', now() + interval '1 hour', 'receptionist', 'c1000000-0000-4000-8000-000000000003'),
  ('9a000000-0000-4000-8000-000000000004', pg_temp.ta(), '5a000000-0000-4000-8000-000000000001', '7a000000-0000-4000-8000-000000000001',
   pg_temp.day(13, 10), pg_temp.day(13, 11), pg_temp.day(13, 10), pg_temp.day(13, 11), 'held', now() + interval '1 hour', 'receptionist', 'c1000000-0000-4000-8000-000000000004');
-- Sam's calendar, so a visit can wait on it (pending_external needs a connection since P26).
insert into public.calendar_connections (id, tenant_id, staff_id, provider_calendar_id) values
  ('ca000000-0000-4000-8000-00000000000f', pg_temp.ta(), '5a000000-0000-4000-8000-000000000001', 'primary');
select pg_temp.upd('9a000000-0000-4000-8000-000000000003', 'pending_external');
select pg_temp.upd('9a000000-0000-4000-8000-000000000003', 'failed');
select pg_temp.upd('9a000000-0000-4000-8000-000000000004', 'pending_external');
select pg_temp.upd('9a000000-0000-4000-8000-000000000004', 'failed');
-- Replaced (no alert): the calendar tests below connect Sam's calendar afresh.
update public.calendar_connections set status = 'replaced' where id = 'ca000000-0000-4000-8000-00000000000f';
select is((select e.urgent from public.notification_events e where e.tenant_id = pg_temp.ta() and e.kind = 'booking_not_confirmed'
           and e.subject_id = '9a000000-0000-4000-8000-000000000003'), true, 'a failed booking while the caller is on the line is urgent');
select is((select e.urgent from public.notification_events e where e.tenant_id = pg_temp.ta() and e.kind = 'booking_not_confirmed'
           and e.subject_id = '9a000000-0000-4000-8000-000000000004'), false, 'a failed booking after the call is not');
select is(pg_temp.nd(pg_temp.oa(), 'urgent:conv-n-3:booking_waiting'), 1, 'and it raises the urgent call alert for the live call');
select is((select phone_e164 from public.notification_events where tenant_id = pg_temp.ta() and dedupe_key = 'urgent:conv-n-3:booking_waiting'),
  '+15550170009', 'with the caller number to call back');
select is((select count(*)::int from public.notification_events where tenant_id = pg_temp.ta() and dedupe_key = 'urgent:conv-n-4:booking_waiting'), 0,
  'no urgent call alert once the call is over');

-- ------------------------------------------------------------ triggers: calls, jobs, calendar
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition, follow_up_status, caller_e164) values
  ('c1000000-0000-4000-8000-000000000005', pg_temp.ta(), 'conv-n-5', 'in_progress', 'unknown', 'none', '+15550170012'),
  ('c1000000-0000-4000-8000-000000000006', pg_temp.ta(), 'conv-n-6', 'failed', 'unknown', 'none', '+15550170013'),
  ('c1000000-0000-4000-8000-000000000007', pg_temp.ta(), 'conv-n-7', 'completed', 'info_only', 'none', '+15550170014'),
  ('c1000000-0000-4000-8000-000000000008', pg_temp.ta(), 'conv-n-8', 'completed', 'transferred', 'none', '+15550170015');
select is(pg_temp.nk(pg_temp.oa(), 'call_needs_you', 'c1000000-0000-4000-8000-000000000005'), 0, 'a call still in progress needs nobody yet');
update public.calls set status = 'completed', disposition = 'callback_requested' where id = 'c1000000-0000-4000-8000-000000000005';
select is(pg_temp.nk(pg_temp.oa(), 'call_needs_you', 'c1000000-0000-4000-8000-000000000005'), 1, 'a finished call with a callback request needs the owner');
select is(pg_temp.nk(pg_temp.sa(), 'call_needs_you', 'c1000000-0000-4000-8000-000000000005'), 0, 'not staff');
update public.calls set follow_up_status = 'needs_action' where id = 'c1000000-0000-4000-8000-000000000005';
select is((select count(*)::int from public.notification_events where tenant_id = pg_temp.ta() and kind = 'call_needs_you'
           and subject_id = 'c1000000-0000-4000-8000-000000000005'), 1, 'a later change on the same call makes no second alert');
select is(pg_temp.nk(pg_temp.oa(), 'call_needs_you', 'c1000000-0000-4000-8000-000000000006'), 1, 'a call inserted as failed needs the owner');
select is(pg_temp.nk(pg_temp.oa(), 'call_needs_you', 'c1000000-0000-4000-8000-000000000007'), 0, 'an information call needs nobody');
update public.calls set follow_up_status = 'needs_action' where id = 'c1000000-0000-4000-8000-000000000008';
select is(pg_temp.nk(pg_temp.oa(), 'call_needs_you', 'c1000000-0000-4000-8000-000000000008'), 1, 'a transfer that needs a check needs the owner');

insert into public.contacts (id, tenant_id, name, phone_e164) values ('c0000000-0000-4000-8000-000000000001', pg_temp.ta(), 'Pat Rivera', '+15550170020');
insert into public.leads (id, tenant_id, contact_id, source_call_id, assigned_user_id) values
  ('e0000000-0000-4000-8000-000000000001', pg_temp.ta(), 'c0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', pg_temp.sa());
insert into public.leads (id, tenant_id, contact_id) values ('e0000000-0000-4000-8000-000000000002', pg_temp.ta(), 'c0000000-0000-4000-8000-000000000001');
select is(pg_temp.nk(pg_temp.oa(), 'new_job', 'e0000000-0000-4000-8000-000000000001'), 1, 'a job from a call tells the owner');
select is(pg_temp.nk(pg_temp.sa(), 'new_job', 'e0000000-0000-4000-8000-000000000001'), 1, 'and the person it is assigned to');
select is(pg_temp.nk(pg_temp.oa(), 'new_job', 'e0000000-0000-4000-8000-000000000002'), 0, 'a job a person typed in tells nobody');

insert into public.calendar_connections (id, tenant_id, staff_id, provider_calendar_id) values
  ('ca000000-0000-4000-8000-000000000001', pg_temp.ta(), '5a000000-0000-4000-8000-000000000001', 'primary');
update public.calendar_connections set status = 'revoked' where id = 'ca000000-0000-4000-8000-000000000001';
select is(pg_temp.nk(pg_temp.oa(), 'calendar_disconnected', 'ca000000-0000-4000-8000-000000000001'), 1, 'a disconnected calendar tells the owner');
select is(pg_temp.nk(pg_temp.sa(), 'calendar_disconnected', 'ca000000-0000-4000-8000-000000000001'), 1, 'and the person whose calendar it is');
insert into public.calendar_connections (id, tenant_id, staff_id, provider_calendar_id) values
  ('ca000000-0000-4000-8000-000000000002', pg_temp.ta(), '5a000000-0000-4000-8000-000000000001', 'primary');
update public.calendar_connections set status = 'error' where id = 'ca000000-0000-4000-8000-000000000002';
update public.calendar_connections set status = 'connected' where id = 'ca000000-0000-4000-8000-000000000002';
select is(pg_temp.nk(pg_temp.oa(), 'calendar_disconnected', 'ca000000-0000-4000-8000-000000000002'), 1, 'an error counts once and coming back tells nobody');

-- ------------------------------------------------------------ claim, lease, finish, retries
insert into res select 'w0', to_jsonb((select count(*)::int from public.notification_deliveries where status = 'waiting' and tenant_id in (pg_temp.ta(), pg_temp.tb())));
insert into got select id from public.notification_deliveries_claim_service(100);
select is((select count(*)::int from got g join public.notification_deliveries d on d.id = g.id where d.tenant_id in (pg_temp.ta(), pg_temp.tb())), (select (j #>> '{}')::int from res where k = 'w0'), 'the claim takes every waiting delivery once');
select is((select count(*)::int from public.notification_deliveries where status = 'waiting' and tenant_id in (pg_temp.ta(), pg_temp.tb())), 0, 'and leaves nothing waiting');
select is((select count(*)::int from public.notification_deliveries where status = 'sending' and tenant_id in (pg_temp.ta(), pg_temp.tb())), (select count(*)::int from got g join public.notification_deliveries d on d.id = g.id where d.tenant_id in (pg_temp.ta(), pg_temp.tb())), 'claimed rows are sending');
delete from got;
insert into got select id from public.notification_deliveries_claim_service(100);
select is((select count(*)::int from got), 0, 'deliveries claim twice returns each row once: the second claim gets nothing (sequential here; parallel skip-locked is covered by the integration test)');

insert into ids select 'x_ma_email', pg_temp.did(pg_temp.ma(), 'urgent:conv-n-1:gas_smell', 'email');
update public.notification_deliveries set locked_at = now() - interval '6 minutes' where id = (select v from ids where k = 'x_ma_email');
-- A push row of the same alert, its worker dead too.
with q as (
  insert into public.notification_deliveries (tenant_id, notification_id, user_id, channel, status, attempts, locked_at)
  select tenant_id, notification_id, user_id, 'push', 'sending', 1, now() - interval '6 minutes'
  from public.notification_deliveries where id = (select v from ids where k = 'x_ma_email')
  returning id)
insert into ids select 'x_ma_push', id from q;
delete from got;
insert into got select id from public.notification_deliveries_claim_service(100, array['email', 'sms', 'push']);
select is((select status || '|' || attempts::text from public.notification_deliveries where id = (select v from ids where k = 'x_ma_email')
           and id in (select id from got)), 'sending|2', 'an urgent email whose worker died is claimed again');
select is((select status || '|' || attempts::text from public.notification_deliveries where id = (select v from ids where k = 'x_ma_push')
           and id in (select id from got)), 'sending|2', 'a push goes again');
update public.notification_deliveries set attempts = 5, locked_at = now() - interval '6 minutes' where id = (select v from ids where k = 'x_ma_email');
update public.notification_deliveries set attempts = 4, locked_at = now() - interval '6 minutes' where id = (select v from ids where k = 'x_ma_push');
delete from got;
insert into got select id from public.notification_deliveries_claim_service(100, array['email', 'sms', 'push']);
select is((select status from public.notification_deliveries where id = (select v from ids where k = 'x_ma_email')), 'unknown', 'after 5 claims it is unknown');
select is((select status from public.notification_deliveries where id = (select v from ids where k = 'x_ma_push')), 'unknown', 'at 4 a push is unknown');
select is((select count(*)::int from got where id in (select v from ids where k in ('x_ma_email', 'x_ma_push'))), 0, 'and neither is handed out again');

-- retries: email 1 min, 5 min, 30 min, 2 h, then failed
insert into ids select 'y_oa_email', pg_temp.did(pg_temp.oa(), 'urgent:conv-n-1:gas_smell', 'email');
insert into res select 'f1', public.notification_delivery_finish_service((select v from ids where k = 'y_oa_email'), 'retryable', '503', null);
select is((select j ->> 'status' from res where k = 'f1'), 'waiting', 'a retryable email goes back to waiting');
select is((select next_attempt_at from public.notification_deliveries where id = (select v from ids where k = 'y_oa_email')), now() + interval '1 minute', 'after attempt 1: 1 minute');
update public.notification_deliveries set status = 'sending', attempts = 2 where id = (select v from ids where k = 'y_oa_email');
select public.notification_delivery_finish_service((select v from ids where k = 'y_oa_email'), 'retryable', '503', null);
select is((select next_attempt_at from public.notification_deliveries where id = (select v from ids where k = 'y_oa_email')), now() + interval '5 minutes', 'after attempt 2: 5 minutes');
update public.notification_deliveries set status = 'sending', attempts = 3 where id = (select v from ids where k = 'y_oa_email');
select public.notification_delivery_finish_service((select v from ids where k = 'y_oa_email'), 'retryable', '503', null);
select is((select next_attempt_at from public.notification_deliveries where id = (select v from ids where k = 'y_oa_email')), now() + interval '30 minutes', 'after attempt 3: 30 minutes');
update public.notification_deliveries set status = 'sending', attempts = 4 where id = (select v from ids where k = 'y_oa_email');
select public.notification_delivery_finish_service((select v from ids where k = 'y_oa_email'), 'retryable', '503', null);
select is((select next_attempt_at from public.notification_deliveries where id = (select v from ids where k = 'y_oa_email')), now() + interval '2 hours', 'after attempt 4: 2 hours');
update public.notification_deliveries set status = 'sending', attempts = 5 where id = (select v from ids where k = 'y_oa_email');
select public.notification_delivery_finish_service((select v from ids where k = 'y_oa_email'), 'retryable', '503', null);
select is((select status from public.notification_deliveries where id = (select v from ids where k = 'y_oa_email')), 'failed', 'after attempt 5: failed');

-- a non-urgent sms (the verify code text): 1 min, 5 min, 30 min, then failed. An urgent alert text fails at once (below).
with q as (
  insert into public.notification_deliveries (tenant_id, user_id, kind, channel, status, attempts)
  values (pg_temp.ta(), pg_temp.oa(), 'verify_code', 'sms', 'sending', 3) returning id)
insert into ids select 'z_oa_sms', id from q;
select public.notification_delivery_finish_service((select v from ids where k = 'z_oa_sms'), 'retryable', '20429', null);
select is((select status || '|' || next_attempt_at::text from public.notification_deliveries where id = (select v from ids where k = 'z_oa_sms')),
  'waiting|' || (now() + interval '30 minutes')::text, 'a non-urgent sms after attempt 3 still waits 30 minutes');
update public.notification_deliveries set status = 'sending', attempts = 4 where id = (select v from ids where k = 'z_oa_sms');
select public.notification_delivery_finish_service((select v from ids where k = 'z_oa_sms'), 'retryable', '20429', null);
select is((select status from public.notification_deliveries where id = (select v from ids where k = 'z_oa_sms')), 'failed', 'sms after attempt 4: failed (no 2 hour step)');

-- not configured: nothing was tried
insert into ids select 'n_oa_email2', pg_temp.did(pg_temp.oa(), 'urgent:conv-n-1:carbon_monoxide', 'email');
select public.notification_delivery_finish_service((select v from ids where k = 'n_oa_email2'), 'not_configured', null, null);
select is((select status || '|' || skip_reason || '|' || attempts::text from public.notification_deliveries where id = (select v from ids where k = 'n_oa_email2')),
  'waiting|email_not_set_up|0', 'no key leaves the email waiting with email_not_set_up and gives the attempt back');
select is((select next_attempt_at from public.notification_deliveries where id = (select v from ids where k = 'n_oa_email2')), now() + interval '10 minutes', 'and looks again in 10 minutes');

-- sent, and a repeat
insert into ids select 's_ma_email2', pg_temp.did(pg_temp.ma(), 'urgent:conv-n-1:carbon_monoxide', 'email');
insert into res select 'f2', public.notification_delivery_finish_service((select v from ids where k = 's_ma_email2'), 'sent', null, 'em_synthetic_1');
select is((select status || '|' || provider_message_id from public.notification_deliveries where id = (select v from ids where k = 's_ma_email2')), 'sent|em_synthetic_1', 'sent records the provider id');
insert into res select 'f3', public.notification_delivery_finish_service((select v from ids where k = 's_ma_email2'), 'sent', null, 'em_synthetic_1');
select is((select j ->> 'noop' from res where k = 'f3'), 'true', 'a repeat of sent is a no-op');
select is(public.notification_delivery_finish_service((select v from ids where k = 's_ma_email2'), 'exploded', null, null), '{"error": "invalid"}'::jsonb, 'an unknown outcome is invalid');
select is(public.notification_delivery_finish_service(gen_random_uuid(), 'sent', null, null), '{"error": "not_found"}'::jsonb, 'an unknown delivery is not found');

-- a skipped urgent text: the owner is told texts are not reaching them (once a day)
insert into ids select 'k_oa_sms1', pg_temp.did(pg_temp.oa(), 'urgent:conv-n-1:gas_smell', 'sms');
select public.notification_delivery_finish_service((select v from ids where k = 'k_oa_sms1'), 'skipped', 'no_consent', null);
select is((select status || '|' || skip_reason from public.notification_deliveries where id = (select v from ids where k = 'k_oa_sms1')), 'skipped|no_consent', 'skipped keeps its reason');
select is(pg_temp.nk(pg_temp.oa(), 'texts_not_reaching_you'), 1, 'a failed or skipped urgent text tells the owner texts are not reaching them');
select is(pg_temp.nk(pg_temp.ma(), 'texts_not_reaching_you'), 0, 'and only the owner');

-- ------------------------------------------------------------ urgent fallback to email
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
insert into res select 'p1', public.notification_pref_set(pg_temp.ta(), 'urgent_call', false, null);
reset role;
select set_config('request.jwt.claims', '', true);
select is((select j ->> 'ok' from res where k = 'p1'), 'true', 'the owner turns their urgent email off');
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164) values
  ('c1000000-0000-4000-8000-000000000009', pg_temp.ta(), 'conv-n-fb', 'in_progress', '+15550170030');
select public.notify_urgent_call_service(pg_temp.ta(), 'conv-n-fb', null, 'caller_emergency', '+15550170030');
select is(pg_temp.dc(pg_temp.oa(), 'urgent:conv-n-fb:caller_emergency', 'email'), 0, 'with the switch off, no email at first');
select is(pg_temp.dc(pg_temp.oa(), 'urgent:conv-n-fb:caller_emergency', 'sms'), 1, 'and one sms');
insert into got select id from public.notification_deliveries_claim_service(100);
select public.notification_delivery_finish_service(pg_temp.did(pg_temp.oa(), 'urgent:conv-n-fb:caller_emergency', 'sms'), 'sent', null, 'SMfb0000000001');
select is(public.text_status_record_service('d', pg_temp.did(pg_temp.oa(), 'urgent:conv-n-fb:caller_emergency', 'sms'), 'SMfb0000000001', 'undelivered', '30006', 'MGplatform0001') ->> 'result',
  'applied', 'the carrier says undelivered');
select is(pg_temp.dc(pg_temp.oa(), 'urgent:conv-n-fb:caller_emergency', 'email'), 1, 'urgent sms ending undelivered enqueues email even with email off');
select is((select status from public.notification_deliveries where id = pg_temp.did(pg_temp.oa(), 'urgent:conv-n-fb:caller_emergency', 'email')), 'waiting', 'and the email is waiting to go');
select is(pg_temp.nk(pg_temp.oa(), 'texts_not_reaching_you'), 1, 'the owner is told once a day, not once per text');

-- an urgent text that hits a retryable error (Twilio 429) fails at once and the email is queued now
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164) values
  ('c1000000-0000-4000-8000-00000000000a', pg_temp.ta(), 'conv-n-429', 'in_progress', '+15550170031');
select public.notify_urgent_call_service(pg_temp.ta(), 'conv-n-429', null, 'caller_emergency', '+15550170031');
select is(pg_temp.dc(pg_temp.oa(), 'urgent:conv-n-429:caller_emergency', 'email'), 0, '429: with email off, no email before the text is tried');
insert into got select id from public.notification_deliveries_claim_service(100);
select public.notification_delivery_finish_service(pg_temp.did(pg_temp.oa(), 'urgent:conv-n-429:caller_emergency', 'sms'), 'retryable', '20429', null);
select is((select status from public.notification_deliveries where id = pg_temp.did(pg_temp.oa(), 'urgent:conv-n-429:caller_emergency', 'sms')), 'failed',
  'an urgent text that hit 429 fails at once instead of waiting');
select is(pg_temp.dc(pg_temp.oa(), 'urgent:conv-n-429:caller_emergency', 'email'), 1, 'and exactly one fallback email is queued now');
select is((select last_error_code from public.notification_deliveries where id = pg_temp.did(pg_temp.oa(), 'urgent:conv-n-429:caller_emergency', 'sms')), '20429',
  'the error code is kept');

-- A text whose worker died is never sent again (no key at the carrier): the fallback email stands in.
select public.notify_urgent_call_service(pg_temp.ta(), 'conv-n-lease', null, 'caller_emergency', '+15550170032');
insert into got select id from public.notification_deliveries_claim_service(100, array['sms']);
update public.notification_deliveries set locked_at = now() - interval '6 minutes' where id = pg_temp.did(pg_temp.oa(), 'urgent:conv-n-lease:caller_emergency', 'sms');
delete from got;
insert into got select id from public.notification_deliveries_claim_service(100, array['sms']);
select is((select status from public.notification_deliveries where id = pg_temp.did(pg_temp.oa(), 'urgent:conv-n-lease:caller_emergency', 'sms')), 'unknown', 'a text stays unknown');
select is((select count(*)::int from got where id = pg_temp.did(pg_temp.oa(), 'urgent:conv-n-lease:caller_emergency', 'sms')), 0, 'and is not sent again');
select is((select status from public.notification_deliveries where id = pg_temp.did(pg_temp.oa(), 'urgent:conv-n-lease:caller_emergency', 'email')), 'waiting',
  'its fallback email waits');

-- ------------------------------------------------------------ the owner phone proof
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
insert into res select 'v1', public.member_text_phone_start(pg_temp.ta(), '+15550170002');
select is((select j ->> 'ok' from res where k = 'v1'), 'true', 'verify: a code is queued');
select is(public.member_text_phone_start(pg_temp.ta(), '+15550170002') ->> 'error', 'too_soon', 'a second code inside 30 seconds is refused');
select is(public.member_text_phone_start(pg_temp.ta(), 'not a number') ->> 'error', 'invalid_phone', 'a bad number is refused');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
select is(public.member_text_phone_start(pg_temp.ta(), '+15550170004') ->> 'error', 'forbidden', 'staff cannot set an alert phone');
set local request.jwt.claims = '{"role":"authenticated"}';
select throws_ok($$select public.member_text_phone_start('11111111-1111-4111-8111-1111111111a1', '+15550170004')$$, '42501', null, 'signed out is refused');
reset role;
select is((select state from public.member_text_phones where tenant_id = pg_temp.ta() and user_id = pg_temp.oa()), 'unverified', 'the phone is unverified until the code is typed');
select is((select count(*)::int from public.notification_deliveries where user_id = pg_temp.oa() and kind = 'verify_code' and status = 'waiting' and verify_code is not null), 1,
  'one code text is waiting');
select is((select count(*)::int from public.audit_log where action = 'member_text_phone.verify_started' and tenant_id = pg_temp.ta() and metadata = '{}'::jsonb), 1, 'audit: started, with no number and no code');

create function pg_temp.the_code() returns text language sql stable security definer set search_path = '' as $f$
  select d.verify_code from public.notification_deliveries d
  where d.user_id = 'a0000000-0000-4000-8000-0000000000a1' and d.kind = 'verify_code' and d.verify_code is not null
  order by d.created_at desc, d.id limit 1;
$f$;
create function pg_temp.wrong_code() returns text language sql stable security definer set search_path = '' as $f$
  select case when pg_temp.the_code() = '000000' then '111111' else '000000' end;
$f$;
grant execute on function pg_temp.the_code(), pg_temp.wrong_code() to public;
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.member_text_phone_confirm(pg_temp.ta(), pg_temp.wrong_code()) ->> 'tries_left', '4', 'first wrong code: 4 tries left');
select is(public.member_text_phone_confirm(pg_temp.ta(), pg_temp.wrong_code()) ->> 'tries_left', '3', 'second wrong code: 3 left');
select is(public.member_text_phone_confirm(pg_temp.ta(), pg_temp.wrong_code()) ->> 'tries_left', '2', 'third: 2 left');
select is(public.member_text_phone_confirm(pg_temp.ta(), pg_temp.wrong_code()) ->> 'tries_left', '1', 'fourth: 1 left');
select is(public.member_text_phone_confirm(pg_temp.ta(), pg_temp.wrong_code()) ->> 'tries_left', '0', 'fifth: none left');
select is(public.member_text_phone_confirm(pg_temp.ta(), pg_temp.the_code()) ->> 'error', 'too_many_tries', 'verify code: 6th try refused, even with the right code');
reset role;
select is((select state from public.member_text_phones where tenant_id = pg_temp.ta() and user_id = pg_temp.oa()), 'unverified', 'and the phone is still unverified');

update public.member_text_phones set code_sent_at = now() - interval '1 minute' where tenant_id = pg_temp.ta() and user_id = pg_temp.oa();
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
insert into res select 'v2', public.member_text_phone_start(pg_temp.ta(), '+15550170002');
reset role;
select is((select j ->> 'ok' from res where k = 'v2'), 'true', 'a new code can be asked for after 30 seconds');
select is((select attempts from public.member_text_phones where tenant_id = pg_temp.ta() and user_id = pg_temp.oa()), 0, 'and the tries start again');
select is((select count(*)::int from public.notification_deliveries where user_id = pg_temp.oa() and kind = 'verify_code' and status = 'waiting'), 1,
  'the older unsent code was replaced');
update public.member_text_phones set code_expires_at = now() - interval '1 minute' where tenant_id = pg_temp.ta() and user_id = pg_temp.oa();
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.member_text_phone_confirm(pg_temp.ta(), pg_temp.the_code()) ->> 'error', 'expired', 'verify code: an expired code is refused');
reset role;
update public.member_text_phones set code_sent_at = now() - interval '1 minute' where tenant_id = pg_temp.ta() and user_id = pg_temp.oa();
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.member_text_phone_start(pg_temp.ta(), '+15550170002') ->> 'ok', 'true', 'a third code');
select is(public.member_text_phone_confirm(pg_temp.ta(), pg_temp.the_code()) ->> 'ok', 'true', 'the right code verifies the phone');
reset role;
select is((select state from public.member_text_phones where tenant_id = pg_temp.ta() and user_id = pg_temp.oa()), 'verified', 'the phone is verified');
select is((select code_hash is null and verified_at is not null from public.member_text_phones where tenant_id = pg_temp.ta() and user_id = pg_temp.oa()), true,
  'the code hash is gone');
select is((select count(*)::int from public.notification_deliveries where user_id = pg_temp.oa() and verify_code is not null), 0, 'no code is left in any delivery');
select is((select count(*)::int from public.text_consents where scope = 'platform' and phone_e164 = '+15550170002' and granted and source = 'settings'
           and user_id = pg_temp.oa()), 1, 'one platform consent row from settings');
select is((select count(*)::int from public.audit_log where action = 'member_text_phone.verified' and tenant_id = pg_temp.ta() and metadata = '{}'::jsonb), 1, 'audit: verified');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.member_text_phone_start(pg_temp.ta(), '+15550170002') ->> 'error', 'already_verified', 'the same verified number needs no new code');
reset role;
insert into public.text_suppressions (tenant_id, scope, phone_e164, reason) values (null, 'platform', '+15550170003', 'stop');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.member_text_phone_start(pg_temp.ta(), '+15550170003') ->> 'error', 'stopped', 'a number that replied STOP is told to reply START first');
reset role;
update public.member_text_phones set state = 'unverified', code_sent_at = now() - interval '1 minute', window_started_at = now(), starts_in_window = 5
  where tenant_id = pg_temp.ta() and user_id = pg_temp.oa();
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.member_text_phone_start(pg_temp.ta(), '+15550170005') ->> 'error', 'too_many', 'five codes in an hour is the limit');

-- ------------------------------------------------------------ preferences
select is(public.notification_pref_set(pg_temp.ta(), 'urgent_call', null, true) ->> 'ok', 'true', 'the sms switch can be turned on for urgent calls');
select is(public.notification_pref_set(pg_temp.ta(), 'call_needs_you', null, true) ->> 'error', 'invalid', 'sms on a non-urgent kind is refused');
select is(public.notification_pref_set(pg_temp.ta(), 'made_up', true, null) ->> 'error', 'invalid', 'an unknown kind is refused');
select is(public.notification_pref_set(pg_temp.ta(), 'new_job', null, null) ->> 'error', 'invalid', 'a call that changes nothing is refused');
select is((select email from public.notification_prefs_effective(pg_temp.ta()) where kind = 'urgent_call'), false, 'effective: the owner email for urgent calls is off (their switch)');
select is((select sms from public.notification_prefs_effective(pg_temp.ta()) where kind = 'urgent_call'), true, 'effective: sms is on');
select is((select email from public.notification_prefs_effective(pg_temp.ta()) where kind = 'booking_not_confirmed'), true, 'effective: booking_not_confirmed email is on (X6 default in a new business)');
select is((select email from public.notification_prefs_effective(pg_temp.ta()) where kind = 'usage_100'), true, 'effective: usage_100 email is on, as sent');
select is((select email from public.notification_prefs_effective(pg_temp.ta()) where kind = 'visit_changed'), false, 'effective: off for the rest');
select is((select count(*)::int from public.notification_prefs), 5, 'the owner reads only their own saved switches (the urgent email and sms changes share one row, plus the four X6 defaults)');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select is((select email from public.notification_prefs_effective(pg_temp.ta()) where kind = 'urgent_call'), true, 'effective: the manager default email is on');
select is((select sms from public.notification_prefs_effective(pg_temp.ta()) where kind = 'urgent_call'), false, 'and sms is off for managers by default');
select is((select count(*)::int from public.notification_prefs where user_id <> auth.uid()), 0, 'the manager sees no saved switch of the owner');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select is((select count(*)::int from public.notification_prefs_effective(pg_temp.ta())), 0, 'a person outside the business gets no list');
reset role;
select is((select count(*)::int from public.audit_log where action = 'notification.pref_set' and actor_user_id = pg_temp.oa()), 2, 'audit: the two accepted changes, none for the refused ones');

-- ------------------------------------------------------------ Try again
insert into ids select 'r_oa_failed', pg_temp.did(pg_temp.oa(), 'urgent:conv-n-1:gas_smell', 'email');
select is((select status from public.notification_deliveries where id = (select v from ids where k = 'r_oa_failed')), 'failed', 'this delivery ended failed');
update public.notification_deliveries set provider_message_id = 'em_old_1' where id = (select v from ids where k = 'r_oa_failed');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a2","role":"authenticated"}';
select is(public.notification_delivery_retry(pg_temp.ta(), (select v from ids where k = 'r_oa_failed')) ->> 'error', 'not_found', 'a manager cannot retry the owner delivery');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is(public.notification_delivery_retry(pg_temp.ta(), (select v from ids where k = 'r_oa_failed')) ->> 'ok', 'true', 'the owner retries their own');
select is(public.notification_delivery_retry(pg_temp.ta(), (select v from ids where k = 'r_oa_failed')) ->> 'error', 'invalid_state', 'a second Try again while it waits is refused');
reset role;
select is((select status || '|' || attempts::text || '|' || coalesce(provider_message_id, 'none') from public.notification_deliveries where id = (select v from ids where k = 'r_oa_failed')),
  'waiting|0|none', 'it is waiting again with a clean slate');
insert into ids select 'r_ev', gen_random_uuid();
insert into public.notification_events (id, tenant_id, kind, subject_type, dedupe_key) values
  ((select v from ids where k = 'r_ev'), pg_temp.ta(), 'new_job', 'system', 'r-staff');
insert into public.notifications (id, tenant_id, event_id, user_id) values
  ('90000000-0000-4000-8000-000000000001', pg_temp.ta(), (select v from ids where k = 'r_ev'), pg_temp.sa());
insert into public.notification_deliveries (id, tenant_id, notification_id, user_id, channel, status) values
  ('d0000000-0000-4000-8000-000000000001', pg_temp.ta(), '90000000-0000-4000-8000-000000000001', pg_temp.sa(), 'email', 'failed');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
select is(public.notification_delivery_retry(pg_temp.ta(), 'd0000000-0000-4000-8000-000000000001') ->> 'error', 'forbidden', 'staff cannot use Try again');
reset role;
select is((select count(*)::int from public.audit_log where action = 'notification.delivery_retried' and tenant_id = pg_temp.ta() and metadata = '{"channel": "email", "from": "failed"}'::jsonb), 1,
  'audit: one retry, ids and enums only');

-- ------------------------------------------------------------ system alerts for S5
select is(public.notify_service(pg_temp.ta(), 'usage_80', 'system', null, 'usage80:2026-12') ->> 'created', 'true', 'S5 can raise usage_80');
select is(public.notify_service(pg_temp.ta(), 'urgent_call', 'system', null, 'x') ->> 'error', 'invalid', 'but not a kind that carries caller data');
select is(pg_temp.nd(pg_temp.oa(), 'usage80:2026-12'), 1, 'the owner is told');
select public.notify_service(pg_temp.ta(), 'usage_100', 'system', null, 'usage100:2026-12');
select is(pg_temp.dc(pg_temp.oa(), 'usage100:2026-12', 'email'), 1, 'usage_100 reaches the owner by email, as the settings screen says');

-- ------------------------------------------------------------ wants texts, none can go: the urgent email goes anyway
update public.member_text_phones set state = 'stopped' where tenant_id = pg_temp.ta() and user_id = pg_temp.oa();
select public.notify_urgent_call_service(pg_temp.ta(), 'conv-n-m2', null, 'caller_emergency', '+15550170040');
select is(pg_temp.dc(pg_temp.oa(), 'urgent:conv-n-m2:caller_emergency', 'email'), 1, 'urgent_call with sms wanted, phone stopped, email off enqueues one email');
select is(pg_temp.dc(pg_temp.oa(), 'urgent:conv-n-m2:caller_emergency', 'sms'), 0, 'and no text, because the phone is stopped');

-- ------------------------------------------------------------ a verify code does not outlive its text
insert into public.notification_deliveries (tenant_id, user_id, kind, channel, status, verify_code, locked_at, attempts)
values (pg_temp.ta(), pg_temp.oa(), 'verify_code', 'sms', 'sending', '123456', now() - interval '6 minutes', 1);
insert into got select id from public.notification_deliveries_claim_service(100);
select is((select count(*)::int from public.notification_deliveries where tenant_id = pg_temp.ta() and kind = 'verify_code' and status = 'unknown'
           and verify_code is null), 1, 'a verify code whose lease ran out is unknown and the code is gone');

-- ------------------------------------------------------------ a visit given up after 30 minutes (Google did not answer)
select set_config('request.jwt.claims', '', true);
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition, caller_e164) values
  ('c1000000-0000-4000-8000-000000000021', pg_temp.ta(), 'conv-n-21', 'completed', 'booking_pending', '+15550170050'),
  ('c1000000-0000-4000-8000-000000000022', pg_temp.ta(), 'conv-n-22', 'failed', 'unknown', '+15550170051');
-- 21: by staff; 22: its call alert already said not confirmed; 23: its call alert was about a failed call; 24: its call was never stored.
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, hold_expires_at, created_by_kind, source_call_id, source_conversation_id, created_at)
select v.id::uuid, pg_temp.ta(), '5a000000-0000-4000-8000-000000000001', '7a000000-0000-4000-8000-000000000001',
  pg_temp.day(v.d, 10), pg_temp.day(v.d, 11), pg_temp.day(v.d, 10), pg_temp.day(v.d, 11), 'held', now() + interval '1 hour', v.made_by, v.call_id::uuid, v.conv, now() - v.age
from (values
  ('9a000000-0000-4000-8000-000000000021', 21, 'user', null, null, interval '40 minutes'),
  ('9a000000-0000-4000-8000-000000000022', 22, 'receptionist', 'c1000000-0000-4000-8000-000000000021', null, interval '40 minutes'),
  ('9a000000-0000-4000-8000-000000000023', 23, 'receptionist', 'c1000000-0000-4000-8000-000000000022', null, interval '40 minutes'),
  ('9a000000-0000-4000-8000-000000000024', 24, 'receptionist', null, 'conv-n-never', interval '31 minutes')
) v(id, d, made_by, call_id, conv, age);
select pg_temp.upd(a.id, 'pending_external') from public.appointments a where a.id::text like '9a000000-0000-4000-8000-00000000002_';
update public.appointments set sync_dirty_since = now() - interval '31 minutes' where id::text like '9a000000-0000-4000-8000-00000000002_';
select public.appointments_flag_stale_service();
select is(pg_temp.nk(pg_temp.oa(), 'booking_not_confirmed', '9a000000-0000-4000-8000-000000000021'), 1, 'a staff visit given up after 30 minutes tells the owner');
select is(pg_temp.nk(pg_temp.oa(), 'call_needs_you', 'c1000000-0000-4000-8000-000000000021'), 1, 'fixture: the call alert said not confirmed yet');
select is(pg_temp.nk(pg_temp.oa(), 'booking_not_confirmed', '9a000000-0000-4000-8000-000000000022'), 0, 'no second alert when the call alert already said not confirmed yet');
select is(pg_temp.nk(pg_temp.oa(), 'booking_not_confirmed', '9a000000-0000-4000-8000-000000000023'), 1, 'a visit whose call alert was about something else is told');
select is(pg_temp.nk(pg_temp.oa(), 'booking_not_confirmed', '9a000000-0000-4000-8000-000000000024'), 1, 'a given-up visit whose call was never stored is told');
select is((select e.urgent from public.notification_events e where e.tenant_id = pg_temp.ta() and e.kind = 'booking_not_confirmed'
           and e.subject_id = '9a000000-0000-4000-8000-000000000024'), false, 'and it is not urgent: nobody is on the line');
select is((select count(*)::int from public.notification_events where tenant_id = pg_temp.ta() and dedupe_key = 'urgent:conv-n-never:booking_waiting'), 0,
  'so no urgent call alert');

-- ------------------------------------------------------------ a calendar that has not answered for 30 minutes
update public.calendar_connections set status = 'replaced' where id = 'ca000000-0000-4000-8000-000000000002';
insert into public.calendar_connections (id, tenant_id, staff_id, provider_calendar_id) values
  ('ca000000-0000-4000-8000-000000000003', pg_temp.ta(), '5a000000-0000-4000-8000-000000000001', 'primary');
select public.calendar_connection_note_available_service(pg_temp.ta(), 'ca000000-0000-4000-8000-000000000003', false);
update public.calendar_connections set unavailable_since = now() - interval '31 minutes' where id = 'ca000000-0000-4000-8000-000000000003';
select public.calendar_connection_note_available_service(pg_temp.ta(), 'ca000000-0000-4000-8000-000000000003', false);
select is(pg_temp.nk(pg_temp.oa(), 'calendar_disconnected', 'ca000000-0000-4000-8000-000000000003'), 0, 'two refused tries tell nobody');
select public.calendar_connection_note_available_service(pg_temp.ta(), 'ca000000-0000-4000-8000-000000000003', false);
select is(pg_temp.nk(pg_temp.oa(), 'calendar_disconnected', 'ca000000-0000-4000-8000-000000000003'), 1, 'a calendar refused 3 times over 31 minutes tells the owner');
-- Read, so the 10 minute grouping cannot be what keeps the next try quiet.
update public.notifications set read_at = now() where tenant_id = pg_temp.ta() and user_id = pg_temp.oa();
select public.calendar_connection_note_available_service(pg_temp.ta(), 'ca000000-0000-4000-8000-000000000003', false);
select is(pg_temp.nk(pg_temp.oa(), 'calendar_disconnected', 'ca000000-0000-4000-8000-000000000003'), 1, 'and only once a day');

-- ------------------------------------------------------------ nothing failed quietly
select is((select count(*)::int from public.audit_log where action = 'trigger.failed' and created_at >= now()), 0, 'no alert trigger failed in this test');

select * from finish();
rollback;
