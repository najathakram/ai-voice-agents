-- Texts (migration 20261212020200): sender state, the consent ledger, caller text enqueue rules, the claim and its
-- lease, the one status recorder, STOP and START per sender, the breaker, reads and grants.
-- Synthetic data only; phone numbers are in the 555-01xx range.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(213);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000000a1', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000000a3', 'staff-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000000b1', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('d0000000-0000-4000-8000-0000000000d1', 'admin@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11111111-1111-4111-8111-1111111111a1', 'texts-alpha', 'Texts Alpha (synthetic)', 'active', 'America/New_York'),
  ('22222222-2222-4222-8222-2222222222b2', 'texts-bravo', 'Texts Bravo (synthetic)', 'active', 'America/Chicago');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a3', 'staff', true),
  ('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b1', 'owner', true);
insert into public.platform_admins (user_id) values ('d0000000-0000-4000-8000-0000000000d1');
insert into public.member_text_phones (tenant_id, user_id, phone_e164, state, verified_at) values
  ('11111111-1111-4111-8111-1111111111a1', 'a0000000-0000-4000-8000-0000000000a1', '+15550186001', 'verified', now()),
  ('22222222-2222-4222-8222-2222222222b2', 'b0000000-0000-4000-8000-0000000000b1', '+15550186001', 'verified', now());
insert into public.staff (id, tenant_id, name) values
  ('5a000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-1111111111a1', 'Sam Synthetic'),
  ('5b000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-2222222222b2', 'Bea Synthetic');
insert into public.appointment_types (id, tenant_id, name, duration_minutes) values
  ('7a000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-1111111111a1', 'Visit', 60),
  ('7b000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-2222222222b2', 'Visit', 60);
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164) values
  ('c1000000-0000-4000-8000-000000000008', '11111111-1111-4111-8111-1111111111a1', 'conv-t-8', 'completed', '+15550184008'),
  ('c1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-1111111111a1', 'conv-t-1', 'completed', '+15550184001'),
  ('c1000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-1111111111a1', 'conv-t-2', 'completed', '+15550184002'),
  ('c1000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-1111111111a1', 'conv-t-3', 'completed', '+15550184003'),
  ('c1000000-0000-4000-8000-000000000004', '11111111-1111-4111-8111-1111111111a1', 'conv-t-4', 'completed', '+15550184004'),
  ('c1000000-0000-4000-8000-000000000005', '11111111-1111-4111-8111-1111111111a1', 'conv-t-5', 'completed', '+15550184005'),
  ('c1000000-0000-4000-8000-000000000006', '11111111-1111-4111-8111-1111111111a1', 'conv-t-6', 'completed', '+15550184006'),
  ('c1000000-0000-4000-8000-000000000007', '11111111-1111-4111-8111-1111111111a1', 'conv-t-7', 'completed', '+15550184007'),
  ('c1000000-0000-4000-8000-000000000009', '11111111-1111-4111-8111-1111111111a1', 'conv-t-9', 'completed', '+15550184009'),
  ('c1000000-0000-4000-8000-0000000000b1', '22222222-2222-4222-8222-2222222222b2', 'conv-t-b', 'completed', '+15550185001');

create function pg_temp.ta() returns uuid language sql immutable as $f$ select '11111111-1111-4111-8111-1111111111a1'::uuid $f$;
create function pg_temp.tb() returns uuid language sql immutable as $f$ select '22222222-2222-4222-8222-2222222222b2'::uuid $f$;
create function pg_temp.oa() returns uuid language sql immutable as $f$ select 'a0000000-0000-4000-8000-0000000000a1'::uuid $f$;
create function pg_temp.sa() returns uuid language sql immutable as $f$ select 'a0000000-0000-4000-8000-0000000000a3'::uuid $f$;
create function pg_temp.ob() returns uuid language sql immutable as $f$ select 'b0000000-0000-4000-8000-0000000000b1'::uuid $f$;
create function pg_temp.adm() returns uuid language sql immutable as $f$ select 'd0000000-0000-4000-8000-0000000000d1'::uuid $f$;
-- The visit ids used below: a<n> is 9a000000-...-00000000000<n>; the call of a<n> is c1000000-...-00000000000<n>.
create function pg_temp.ap(p_n integer) returns uuid language sql immutable as $f$
  select ('9a000000-0000-4000-8000-00000000000' || p_n::text)::uuid $f$;
create function pg_temp.cl(p_n integer) returns uuid language sql immutable as $f$
  select ('c1000000-0000-4000-8000-00000000000' || p_n::text)::uuid $f$;
create function pg_temp.day(p_days integer, p_hour integer) returns timestamptz language sql stable as $f$
  select date_trunc('day', now()) + p_days * interval '1 day' + p_hour * interval '1 hour';
$f$;
-- A held visit for tenant A (or B when p_tenant is B) on its own day, so no two visits overlap.
create function pg_temp.mk(p_id uuid, p_call uuid, p_day integer) returns void language plpgsql as $f$
begin
  insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status,
    hold_expires_at, created_by_kind, source_call_id)
  values (p_id, pg_temp.ta(), '5a000000-0000-4000-8000-000000000001', '7a000000-0000-4000-8000-000000000001',
    pg_temp.day(p_day, 10), pg_temp.day(p_day, 11), pg_temp.day(p_day, 10), pg_temp.day(p_day, 11), 'held',
    now() + interval '1 hour', 'receptionist', p_call);
end;
$f$;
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
-- The calendar copy is out of date again (the reconciler will write it).
create function pg_temp.unsynced(p_id uuid) returns void language plpgsql as $f$
begin
  perform private.appointment_write_on();
  update public.appointments set synced_version = null where id = p_id;
  perform private.appointment_write_off();
end;
$f$;
-- The calendar took the visit: the version it holds is the current one (as the reconciler records it).
create function pg_temp.synced(p_id uuid) returns void language plpgsql as $f$
begin
  perform private.appointment_write_on();
  update public.appointments set synced_version = sync_version where id = p_id;
  perform private.appointment_write_off();
end;
$f$;
-- A move as P26 does it: the visit stays confirmed and the new start is set, which bumps sync_version; the move is settled
-- once the calendar records that version (p_pending false), and waits while it has not (p_pending true).
create function pg_temp.mv(p_id uuid, p_starts timestamptz, p_pending boolean) returns void language plpgsql as $f$
begin
  perform private.appointment_write_on();
  update public.appointments
  set starts_at = p_starts, ends_at = p_starts + interval '1 hour', block_start = p_starts, block_end = p_starts + interval '1 hour'
  where id = p_id;
  -- Not pending: the calendar has the new time (the version trigger bumped sync_version above).
  if not p_pending then
    update public.appointments set synced_version = sync_version where id = p_id;
  end if;
  perform private.appointment_write_off();
end;
$f$;
-- Caller texts of a visit, optionally of one kind / one status.
create function pg_temp.ct(p_appt uuid, p_kind text default null, p_status text default null) returns integer language sql stable as $f$
  select count(*)::int from public.caller_texts t
  where t.appointment_id = p_appt and (p_kind is null or t.kind = p_kind) and (p_status is null or t.status = p_status);
$f$;
create function pg_temp.ctid(p_appt uuid, p_kind text) returns uuid language sql stable as $f$
  select t.id from public.caller_texts t where t.appointment_id = p_appt and t.kind = p_kind order by t.seq limit 1;
$f$;
create function pg_temp.nk(p_user uuid, p_kind text, p_subject uuid default null) returns integer language sql stable as $f$
  select count(*)::int from public.notifications n
  join public.notification_events e on e.tenant_id = n.tenant_id and e.id = n.event_id
  where n.user_id = p_user and e.kind = p_kind and (p_subject is null or e.subject_id = p_subject);
$f$;
create function pg_temp.dch(p_user uuid, p_key text, p_channel text) returns integer language sql stable as $f$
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
grant execute on function pg_temp.synced(uuid), pg_temp.unsynced(uuid) to public;
grant execute on function pg_temp.ta(), pg_temp.tb(), pg_temp.oa(), pg_temp.sa(), pg_temp.ob(), pg_temp.adm(), pg_temp.ap(integer),
  pg_temp.cl(integer), pg_temp.day(integer, integer), pg_temp.mk(uuid, uuid, integer), pg_temp.upd(uuid, text, timestamptz), pg_temp.mv(uuid, timestamptz, boolean),
  pg_temp.ct(uuid, text, text), pg_temp.ctid(uuid, text), pg_temp.nk(uuid, text, uuid), pg_temp.dch(uuid, text, text),
  pg_temp.did(uuid, text, text) to public;
create temp table res (k text primary key, j jsonb);
create temp table ids (k text primary key, v uuid);
create temp table cnt (k text primary key, n integer);
create temp table claimed (id uuid, seq bigint, appointment_id uuid);
grant all on res, ids, cnt, claimed to public;

-- ------------------------------------------------------------ structure and grants
select is((select count(*)::int from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity
           and relname in ('text_senders', 'text_consents', 'text_suppressions', 'caller_texts')), 4, 'RLS is on for the four text tables');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and grantee in ('anon', 'public') and table_name in ('text_senders', 'text_consents', 'text_suppressions', 'caller_texts')), 0,
  'anon has nothing on the text tables');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and grantee = 'authenticated' and privilege_type <> 'SELECT'
             and table_name in ('text_senders', 'text_consents', 'text_suppressions', 'caller_texts')), 0, 'authenticated has SELECT only');
select is((select count(*)::int from information_schema.column_privileges
           where table_schema = 'public' and grantee = 'authenticated'
             and ((table_name = 'text_consents') or (table_name = 'text_suppressions')
               or (table_name = 'text_senders' and column_name in ('messaging_service_sid', 'state_reason'))
               or (table_name = 'caller_texts' and column_name in ('provider_message_sid', 'error_code', 'dedupe_key', 'consent_id', 'locked_at', 'next_attempt_at', 'template_version')))), 0,
  'clients cannot read the consent ledger, the opt-out list, the Messaging Service id, provider ids or error codes');
select is((select count(*)::int from public.text_senders where scope = 'platform'), 1, 'one platform sender row exists, not set up');
select is((select state from public.text_senders where scope = 'platform'), 'not_set_up', 'and it starts not set up');
select is((select string_agg(p.proname, ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('text_consent_record_service', 'caller_text_promise_allowed', 'text_sender_set_state_service',
             'text_inbound_record_service', 'text_status_record_service', 'caller_texts_claim_service', 'caller_text_finish_service',
             'caller_text_context_service', 'owner_text_context_service')
             and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))), null,
  'no text service function is callable by a member or by anon');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('text_consent_record_service', 'caller_text_promise_allowed', 'text_sender_set_state_service',
             'text_inbound_record_service', 'text_status_record_service', 'caller_texts_claim_service', 'caller_text_finish_service',
             'caller_text_context_service', 'owner_text_context_service') and has_function_privilege('service_role', p.oid, 'execute')), 9,
  'all nine are callable by the service role');
select is(has_function_privilege('authenticated', 'public.member_text_phone_start(uuid, text)', 'execute'), true, 'a member can start the phone proof');
select is(has_function_privilege('anon', 'public.member_text_phone_confirm(uuid, text)', 'execute'), false, 'anon cannot confirm it');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname in ('public', 'private') and p.prosecdef and p.proname in ('text_consent_record_service', 'caller_text_promise_allowed',
             'text_sender_set_state_service', 'text_inbound_record_service', 'text_status_record_service', 'caller_texts_claim_service',
             'caller_text_finish_service', 'caller_text_context_service', 'owner_text_context_service', 'member_text_phone_start',
             'member_text_phone_confirm', 'appointments_caller_text_trigger', 'caller_texts_not_sent_trigger')
             and exists (select 1 from unnest(p.proconfig) c where c = 'search_path=""')), 13,
  'every security definer text function pins an empty search_path');

-- ------------------------------------------------------------ sender state (platform admin only)
select is(public.text_sender_set_state_service(pg_temp.sa(), 'tenant', pg_temp.ta(), 'pending', null, 'MGtenantA0001', '+15550181000', false) ->> 'error',
  'not_allowed', 'a person who is not a platform admin cannot set a sender state');
select is(public.text_sender_set_state_service(null, 'tenant', pg_temp.ta(), 'pending', null, 'MGtenantA0001', '+15550181000', false) ->> 'error',
  'not_allowed', 'and neither can no one');
select is(public.text_sender_set_state_service(pg_temp.adm(), 'platform', pg_temp.ta(), 'pending', null, 'MGplatform0001', null, null) ->> 'error',
  'invalid', 'a platform sender with a business id is invalid');
select is(public.text_sender_set_state_service(pg_temp.adm(), 'tenant', pg_temp.ta(), 'launched', null, 'MGtenantA0001', null, null) ->> 'error',
  'invalid', 'an unknown state is invalid');
select is(public.text_sender_set_state_service(pg_temp.adm(), 'tenant', pg_temp.ta(), 'pending', 'Free Text Here', 'MGtenantA0001', null, null) ->> 'error',
  'invalid', 'a reason that is free text is invalid');
select is(public.text_sender_set_state_service(pg_temp.adm(), 'tenant', '99999999-9999-4999-8999-999999999999', 'pending', null, 'MGnobody00001', null, null) ->> 'error',
  'not_found', 'an unknown business is not found');
select is(public.text_sender_set_state_service(pg_temp.adm(), 'tenant', pg_temp.ta(), 'pending', null, null, null, null) ->> 'missing',
  'messaging_service', 'pending needs a Messaging Service');
select is(public.caller_text_promise_allowed(pg_temp.ta(), '+15550184001'), false, 'caller_text_promise_allowed is false when there is no sender');
select is(public.text_sender_set_state_service(pg_temp.adm(), 'tenant', pg_temp.ta(), 'pending', null, 'MGtenantA0001', '+15550181000', false) ->> 'state',
  'pending', 'an admin sets the business sender to pending');
select is(public.caller_text_promise_allowed(pg_temp.ta(), '+15550184001'), false, 'caller_text_promise_allowed false when sender pending');
select is(public.text_sender_set_state_service(pg_temp.adm(), 'tenant', pg_temp.ta(), 'ready', null, null, null, null) ->> 'missing',
  'spanish_keywords', 'text_sender_set_state_service refuses ready without spanish_keywords_set');
select is((select state from public.text_senders where scope = 'tenant' and tenant_id = pg_temp.ta()), 'pending', 'and the state did not change');
select is(public.caller_text_promise_allowed(pg_temp.ta(), '+15550184001'), false, 'still not allowed');
select is(public.text_sender_set_state_service(pg_temp.adm(), 'tenant', pg_temp.ta(), 'ready', null, null, null, true) ->> 'state', 'ready',
  'ready once the Spanish keywords are set');
select is(public.caller_text_promise_allowed(pg_temp.ta(), '+15550184001'), true, 'caller_text_promise_allowed is true when ready');
select is(public.caller_text_promise_allowed(pg_temp.ta(), 'not a number'), false, 'not for a number that is not a number');
select is(public.caller_text_promise_allowed(pg_temp.ta(), null), false, 'not for no number');
select is(public.caller_text_promise_allowed(pg_temp.tb(), '+15550184001'), false, 'and not for the other business, which has no sender');
select is(public.text_sender_set_state_service(pg_temp.adm(), 'tenant', pg_temp.tb(), 'ready', null, 'MGtenantB0001', '+15550182000', true) ->> 'state', 'ready',
  'the other business is set ready in one call');
select is(public.text_sender_set_state_service(pg_temp.adm(), 'platform', null, 'ready', null, 'MGplatform0001', '+15550183000', true) ->> 'state', 'ready',
  'and so is the platform sender');
select is(public.text_sender_set_state_service(pg_temp.adm(), 'tenant', pg_temp.tb(), 'ready', null, 'MGtenantA0001', null, null) ->> 'error', 'sid_in_use',
  'one Messaging Service cannot serve two senders');
select is((select count(*)::int from public.audit_log where action = 'text_sender.state_set' and actor_kind = 'platform_admin'
           and actor_user_id = pg_temp.adm()), 4, 'audit: four accepted state changes by the admin');
select is((select count(*)::int from public.audit_log where action = 'text_sender.state_set' and (metadata::text like '%MG%' or metadata::text like '%+1555%')), 0,
  'audit holds no service id and no number');

-- ------------------------------------------------------------ consent ledger (the S3 seam)
select is(public.text_consent_record_service(pg_temp.ta(), 'conv-t-1', '+15550184001', true, 'en', 'consent-v1') ->> 'created', 'true', 'a yes is recorded');
select is(public.text_consent_record_service(pg_temp.ta(), 'conv-t-1', '+15550184001', true, 'en', 'consent-v1') ->> 'created', 'false', 'the same yes again is a no-op');
select is((select count(*)::int from public.text_consents where tenant_id = pg_temp.ta() and provider_conversation_id = 'conv-t-1'), 1, 'one row');
select is((select call_id from public.text_consents where tenant_id = pg_temp.ta() and provider_conversation_id = 'conv-t-1'), pg_temp.cl(1),
  'the row knows its call when the call exists');
select is(public.text_consent_record_service(pg_temp.ta(), 'conv-t-b', '+15550185001', true, 'en', 'consent-v1') ->> 'error', 'not_found',
  'a conversation that belongs to another business is not found');
select is(public.text_consent_record_service(pg_temp.ta(), 'conv-t-1', '+15550184001', true, 'fr', 'consent-v1') ->> 'error', 'invalid', 'an unknown language is invalid');
select is(public.text_consent_record_service(pg_temp.ta(), 'conv-t-1', '5550184001', true, 'en', 'consent-v1') ->> 'error', 'invalid', 'a number that is not E.164 is invalid');
select is(public.text_consent_record_service(pg_temp.ta(), 'conv-t-1', '+15550184001', null, 'en', 'consent-v1') ->> 'error', 'invalid', 'no answer is invalid');
select is(public.text_consent_record_service(pg_temp.ta(), 'conv-t-1', '+15550184001', true, 'en', 'bad version!') ->> 'error', 'invalid', 'a script version with odd characters is invalid');
select is(public.text_consent_record_service('99999999-9999-4999-8999-999999999999', 'conv-t-1', '+15550184001', true, 'en', 'consent-v1') ->> 'error', 'not_found',
  'an unknown business is not found');
select is((select count(*)::int from public.audit_log where action = 'text_consent.recorded' and tenant_id = pg_temp.ta()), 1, 'audit: one row, with enums only');
select is((select count(*)::int from public.audit_log where action = 'text_consent.recorded' and metadata::text like '%+1555%'), 0, 'no number in the audit row');
select throws_ok($$update public.text_consents set granted = false$$, '42501', null, 'the ledger cannot be edited');
select throws_ok($$delete from public.text_consents$$, '42501', null, 'or deleted from');
select lives_ok($$select public.text_consent_record_service('11111111-1111-4111-8111-1111111111a1', 'conv-t-late', '+15550184011', true, 'es', 'consent-v1')$$,
  'a consent can arrive before the call row exists');
select is((select call_id from public.text_consents where provider_conversation_id = 'conv-t-late'), null, 'it has no call id yet');
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164) values
  ('c1000000-0000-4000-8000-000000000010', pg_temp.ta(), 'conv-t-late', 'completed', '+15550184011');
select lives_ok($$update public.text_consents set call_id = 'c1000000-0000-4000-8000-000000000010' where provider_conversation_id = 'conv-t-late'$$,
  'ingest may set the call id once');
select throws_ok($$update public.text_consents set call_id = 'c1000000-0000-4000-8000-000000000001' where provider_conversation_id = 'conv-t-late'$$, '42501', null,
  'but not change it again');
select public.text_consent_record_service('11111111-1111-4111-8111-1111111111a1', 'conv-t-late2', '+15550184012', true, 'en', 'consent-v1');
select throws_ok($$update public.text_consents set granted = false, call_id = 'c1000000-0000-4000-8000-000000000010' where provider_conversation_id = 'conv-t-late2'$$,
  '42501', null, 'and nothing else changes with it (a row whose call id is still empty)');

-- ------------------------------------------------------------ enqueue: first booked visit
select public.text_consent_record_service(pg_temp.ta(), 'conv-t-2', '+15550184002', true, 'en', 'consent-v1');
select public.text_consent_record_service(pg_temp.ta(), 'conv-t-5', '+15550184005', true, 'es', 'consent-v1');
select public.text_consent_record_service(pg_temp.ta(), 'conv-t-7', '+15550184007', true, 'en', 'consent-v1');
select public.text_consent_record_service(pg_temp.ta(), 'conv-t-4', '+15550184004', false, 'en', 'consent-v1');
select public.text_consent_record_service(pg_temp.ta(), 'conv-t-9', '+15550184009', true, 'en', 'consent-v1');
select pg_temp.mk(pg_temp.ap(1), pg_temp.cl(1), 10);
select pg_temp.upd(pg_temp.ap(1), 'confirmed');
select is(pg_temp.ct(pg_temp.ap(1), 'caller_confirmation'), 1, 'first booked visit enqueues one caller_confirmation');
select is((select to_e164 || '|' || language || '|' || status || '|' || template_version from public.caller_texts where appointment_id = pg_temp.ap(1)),
  '+15550184001|en|waiting|caller-v1', 'to the number that agreed, in the language they agreed in, waiting');
select is((select call_id from public.caller_texts where appointment_id = pg_temp.ap(1)), pg_temp.cl(1), 'tied to the call');
select is((select consent_id is not null and visit_starts_at = pg_temp.day(10, 10) from public.caller_texts where appointment_id = pg_temp.ap(1)), true,
  'with the consent and the visit start it describes');
select pg_temp.upd(pg_temp.ap(1), 'confirmed');
select is(pg_temp.ct(pg_temp.ap(1)), 1, 'an update with the same start adds nothing');

-- pending, no consent, a no, a later no, completed back to confirmed, reconciliation round trip
select pg_temp.mk(pg_temp.ap(2), pg_temp.cl(2), 11);
-- Sam's calendar, so a visit can wait on it (pending_external needs a connection since P26).
insert into public.calendar_connections (id, tenant_id, staff_id, provider_calendar_id) values
  ('ca000000-0000-4000-8000-00000000000f', pg_temp.ta(), '5a000000-0000-4000-8000-000000000001', 'primary');
select pg_temp.upd(pg_temp.ap(2), 'pending_external');
select is(pg_temp.ct(pg_temp.ap(2)), 0, 'pending_external visit enqueues nothing');
select pg_temp.upd(pg_temp.ap(2), 'confirmed');
select is(pg_temp.ct(pg_temp.ap(2), 'caller_confirmation'), 0, 'confirmed on a calendar that has not taken it yet: no confirmation');
-- The calendar answers: the reconciler records the version it wrote (synced_version = sync_version).
select pg_temp.synced(pg_temp.ap(2));
select is(pg_temp.ct(pg_temp.ap(2), 'caller_confirmation'), 1, 'and one confirmation once the calendar has it');

select pg_temp.mk(pg_temp.ap(3), pg_temp.cl(3), 12);
select pg_temp.upd(pg_temp.ap(3), 'confirmed');
select is(pg_temp.ct(pg_temp.ap(3)), 0, 'a visit with no consent from its call enqueues nothing');
select public.text_consent_record_service(pg_temp.ta(), 'conv-t-3', '+15550184003', true, 'en', 'consent-v1');
select is(pg_temp.ct(pg_temp.ap(3), 'caller_confirmation'), 1, 'consent after booking queues the confirmation');
select pg_temp.upd(pg_temp.ap(3), 'completed');
select pg_temp.upd(pg_temp.ap(3), 'confirmed');
select is(pg_temp.ct(pg_temp.ap(3)), 1, 'completed to confirmed undo enqueues nothing: the visit keeps its one confirmation');

select pg_temp.mk(pg_temp.ap(4), pg_temp.cl(4), 13);
select pg_temp.upd(pg_temp.ap(4), 'confirmed');
select is(pg_temp.ct(pg_temp.ap(4)), 0, 'a caller who said no gets no text');

select public.text_consent_record_service(pg_temp.ta(), 'conv-t-9', '+15550184009', false, 'en', 'consent-v1');
select pg_temp.mk(pg_temp.ap(9), pg_temp.cl(9), 17);
select pg_temp.upd(pg_temp.ap(9), 'confirmed');
select is(pg_temp.ct(pg_temp.ap(9)), 0, 'a later no beats an earlier yes');

-- Since P26 a confirmed visit never goes back to reconciliation_required (a stale calendar copy is a sync problem
-- instead), so the round trips are: needs checking, then confirmed on the calendar; and the calendar copy going stale
-- and being written again.
select pg_temp.mk(pg_temp.ap(7), pg_temp.cl(7), 15);
select pg_temp.upd(pg_temp.ap(7), 'pending_external');
select pg_temp.upd(pg_temp.ap(7), 'reconciliation_required');
select pg_temp.upd(pg_temp.ap(7), 'confirmed');
select pg_temp.synced(pg_temp.ap(7));
select is(pg_temp.ct(pg_temp.ap(7)), 1, 'a visit that needed checking, then confirmed on the calendar, gets one confirmation');
select pg_temp.unsynced(pg_temp.ap(7));
select pg_temp.synced(pg_temp.ap(7));
select is(pg_temp.ct(pg_temp.ap(7)), 1, 'the calendar copy going stale and written again keeps the one confirmation');

-- another business: its own sender and its own row
insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, hold_expires_at,
  created_by_kind, source_call_id) values
  ('9b000000-0000-4000-8000-000000000001', pg_temp.tb(), '5b000000-0000-4000-8000-000000000001', '7b000000-0000-4000-8000-000000000001',
   pg_temp.day(10, 10), pg_temp.day(10, 11), pg_temp.day(10, 10), pg_temp.day(10, 11), 'held', now() + interval '1 hour', 'receptionist',
   'c1000000-0000-4000-8000-0000000000b1');
select public.text_consent_record_service(pg_temp.tb(), 'conv-t-b', '+15550185001', true, 'en', 'consent-v1');
select pg_temp.upd('9b000000-0000-4000-8000-000000000001', 'confirmed');
select is((select count(*)::int from public.caller_texts where tenant_id = pg_temp.tb()), 1, 'the other business has its own confirmation');

-- move, then cancel
select pg_temp.mk(pg_temp.ap(5), pg_temp.cl(5), 14);
select pg_temp.upd(pg_temp.ap(5), 'confirmed');
select pg_temp.upd(pg_temp.ap(5), 'confirmed', pg_temp.day(14, 15));
select is(pg_temp.ct(pg_temp.ap(5), 'caller_moved', 'waiting'), 1, 'a move enqueues caller_moved');
select is(pg_temp.ct(pg_temp.ap(5), 'caller_confirmation', 'skipped'), 1, 'and the confirmation that never went out is superseded');
select is((select visit_starts_at from public.caller_texts where appointment_id = pg_temp.ap(5) and kind = 'caller_moved'), pg_temp.day(14, 15),
  'the moved text carries the new start');
select pg_temp.upd(pg_temp.ap(5), 'cancelled');
select is((select string_agg(kind || ':' || status || ':' || coalesce(skip_reason, '-'), ',' order by seq) from public.caller_texts where appointment_id = pg_temp.ap(5)),
  'caller_confirmation:skipped:superseded,caller_moved:skipped:superseded,caller_cancelled:waiting:-',
  'move then cancel: only cancelled stays unsent, moved is superseded');
select is((select superseded_by from public.caller_texts where appointment_id = pg_temp.ap(5) and kind = 'caller_moved'),
  pg_temp.ctid(pg_temp.ap(5), 'caller_cancelled'), 'the moved text points at the cancel that replaced it');
select is((select to_e164 from public.caller_texts where appointment_id = pg_temp.ap(5) and kind = 'caller_cancelled'), '+15550184005', 'the cancel goes to the same number');
select is(pg_temp.nk(pg_temp.oa(), 'caller_text_not_sent', pg_temp.ap(5)), 0, 'a replaced text does not tell anyone to call');

select pg_temp.mk(pg_temp.ap(6), pg_temp.cl(6), 16);
select pg_temp.upd(pg_temp.ap(6), 'confirmed');
select pg_temp.upd(pg_temp.ap(6), 'cancelled');
select is(pg_temp.ct(pg_temp.ap(6)), 0, 'a cancel with no earlier text enqueues nothing');

-- ------------------------------------------------------------ claim and lease
insert into public.caller_texts (id, tenant_id, kind, appointment_id, to_e164, template_version, dedupe_key, visit_starts_at, appointment_version)
values ('ca000000-0000-4000-8000-000000000001', pg_temp.ta(), 'caller_moved', pg_temp.ap(1), '+15550184099', 'caller-v1', 'extra-1',
  pg_temp.day(10, 12), private.appointment_text_version(pg_temp.day(10, 12), 'confirmed'));
insert into claimed select id, seq, appointment_id from public.caller_texts_claim_service(100);
select is((select count(*)::int from claimed), 6, 'claim takes one row per visit: six visits had a row waiting');
select is((select count(*)::int from claimed where appointment_id = pg_temp.ap(1)), 1, 'the visit with two waiting rows gave one');
select is((select id from claimed where appointment_id = pg_temp.ap(1)), pg_temp.ctid(pg_temp.ap(1), 'caller_confirmation'), 'and it was the oldest');
select is((select id from claimed order by seq limit 1), pg_temp.ctid(pg_temp.ap(1), 'caller_confirmation'), 'oldest first across visits');
select is((select status || '|' || attempts::text from public.caller_texts where id = pg_temp.ctid(pg_temp.ap(1), 'caller_confirmation')), 'sending|1',
  'claimed rows are sending with one attempt');
select is((select status from public.caller_texts where id = 'ca000000-0000-4000-8000-000000000001'), 'waiting', 'the second row of the visit still waits');
delete from claimed;
insert into claimed select id, seq, appointment_id from public.caller_texts_claim_service(100);
select is((select count(*)::int from claimed), 0, 'claim skips a visit that has a text in flight');
update public.caller_texts set locked_at = now() - interval '6 minutes' where id = pg_temp.ctid(pg_temp.ap(1), 'caller_confirmation');
insert into claimed select id, seq, appointment_id from public.caller_texts_claim_service(100);
select is((select status from public.caller_texts where id = pg_temp.ctid(pg_temp.ap(1), 'caller_confirmation')), 'unknown',
  'claim never returns a sending row after lease expiry: it becomes unknown');
select is((select count(*)::int from claimed where id = pg_temp.ctid(pg_temp.ap(1), 'caller_confirmation')), 0, 'and is not handed out again');
select is((select count(*)::int from claimed where id = 'ca000000-0000-4000-8000-000000000001'), 1, 'the next row of the visit may go now');
select is(pg_temp.nk(pg_temp.oa(), 'caller_text_not_sent', pg_temp.ap(1)), 1, 'an unknown text tells the owner to call the person');
select is((select count(*)::int from public.notification_deliveries d join public.notifications n on n.id = d.notification_id
           join public.notification_events e on e.id = n.event_id where e.kind = 'caller_text_not_sent' and e.tenant_id = pg_temp.ta()), 0, 'that alert is in the app only');

-- ------------------------------------------------------------ finish
select is(public.caller_text_finish_service(pg_temp.ta(), pg_temp.ctid(pg_temp.ap(2), 'caller_confirmation'), 'sent', null, 'SMc00000002', null) ->> 'status',
  'sent', 'finish sent');
select is(public.caller_text_finish_service(pg_temp.tb(), pg_temp.ctid(pg_temp.ap(2), 'caller_confirmation'), 'sent', null, 'SMc00000002', null) ->> 'error',
  'not_found', 'another business id does not find it');
select is(public.caller_text_finish_service(pg_temp.ta(), pg_temp.ctid(pg_temp.ap(2), 'caller_confirmation'), 'exploded', null, null, null) ->> 'error',
  'invalid', 'an unknown outcome is invalid');
select is(public.caller_text_finish_service(pg_temp.ta(), pg_temp.ctid(pg_temp.ap(7), 'caller_confirmation'), 'retryable', '30003', null, null) ->> 'status',
  'waiting', 'retryable goes back to waiting');
select is((select next_attempt_at from public.caller_texts where id = pg_temp.ctid(pg_temp.ap(7), 'caller_confirmation')), now() + interval '1 minute',
  'after the first attempt: 1 minute');
select is(public.caller_text_finish_service(pg_temp.ta(), pg_temp.ctid(pg_temp.ap(5), 'caller_cancelled'), 'not_configured', null, null, null) ->> 'status',
  'waiting', 'no sender configured keeps it waiting');
select is((select attempts::text || '|' || skip_reason from public.caller_texts where id = pg_temp.ctid(pg_temp.ap(5), 'caller_cancelled')), '0|not_set_up',
  'with the attempt given back and a plain reason');
update public.caller_texts set status = 'sending', attempts = 1, locked_at = now() where id = pg_temp.ctid(pg_temp.ap(5), 'caller_cancelled');
select is(public.caller_text_finish_service(pg_temp.ta(), pg_temp.ctid(pg_temp.ap(5), 'caller_cancelled'), 'skipped', 'no_consent', null, null) ->> 'status',
  'skipped', 'the gate can skip a text');
select is(pg_temp.nk(pg_temp.oa(), 'caller_text_not_sent', pg_temp.ap(5)), 1, 'a skipped promised text tells the owner to call');
select is(public.caller_text_finish_service(pg_temp.ta(), 'ca000000-0000-4000-8000-000000000001', 'held', null, null, now() - interval '1 minute') ->> 'error',
  'invalid', 'held needs a time in the future');
select is(public.caller_text_finish_service(pg_temp.ta(), 'ca000000-0000-4000-8000-000000000001', 'held', null, null, now() + interval '1 hour') ->> 'status',
  'held', 'held keeps it for later');
select is((select attempts from public.caller_texts where id = 'ca000000-0000-4000-8000-000000000001'), 0, 'and gives the attempt back');
update public.caller_texts set status = 'sending', held_until = null, attempts = 1, locked_at = now(), to_e164 = '+15550184099'
  where id = 'ca000000-0000-4000-8000-000000000001';
select is(public.caller_text_finish_service(pg_temp.ta(), 'ca000000-0000-4000-8000-000000000001', 'rejected', '21610', null, null) ->> 'status', 'failed',
  'rejected is final');
select is(public.caller_text_promise_allowed(pg_temp.ta(), '+15550184099'), false, 'an error 21610 opts that number out for the business');
select is((select reason from public.text_suppressions where tenant_id = pg_temp.ta() and phone_e164 = '+15550184099' and cleared_at is null), 'error_21610',
  'with its reason');
select is(public.caller_text_promise_allowed(pg_temp.ta(), '+15550184005'), true, 'other numbers are not affected');

-- ------------------------------------------------------------ the one status recorder
select is(public.text_status_record_service('c', pg_temp.ctid(pg_temp.ap(2), 'caller_confirmation'), 'SMc00000002', 'delivered', null, 'MGtenantA0001') ->> 'result', 'applied',
  'status: delivered is recorded');
select is(public.text_status_record_service('c', pg_temp.ctid(pg_temp.ap(2), 'caller_confirmation'), 'SMc00000002', 'sent', null, 'MGtenantA0001') ->> 'result', 'noop',
  'status: a late sent after delivered is a no-op');
select is((select status from public.caller_texts where id = pg_temp.ctid(pg_temp.ap(2), 'caller_confirmation')), 'delivered', 'status: delivered then sent stays delivered');
select is(public.text_status_record_service('c', pg_temp.ctid(pg_temp.ap(2), 'caller_confirmation'), 'SMother0001', 'undelivered', '30003', 'MGtenantA0001') ->> 'reason', 'sid_mismatch',
  'status with a different MessageSid is rejected');
select is((select status from public.caller_texts where id = pg_temp.ctid(pg_temp.ap(2), 'caller_confirmation')), 'delivered', 'and nothing changed');
select is(public.text_status_record_service('c', pg_temp.ctid(pg_temp.ap(2), 'caller_confirmation'), 'SMc0000000x', 'delivered', 'abc', 'MGtenantA0001') ->> 'reason', 'invalid',
  'an error code that is not a number is invalid');
select is(public.text_status_record_service('c', pg_temp.ctid(pg_temp.ap(2), 'caller_confirmation'), 'SMc00000002', 'queued', null, 'MGtenantA0001') ->> 'reason', 'invalid',
  'a status we do not record is invalid');
select is(public.text_status_record_service('x', pg_temp.ctid(pg_temp.ap(2), 'caller_confirmation'), 'SMc00000002', 'sent', null, 'MGtenantA0001') ->> 'reason', 'invalid',
  'an unknown table letter is invalid');
select is(public.text_status_record_service('c', gen_random_uuid(), 'SMc00000009', 'sent', null, 'MGtenantA0001') ->> 'reason', 'not_found', 'an unknown text is not found');
insert into ids select 'b_text', t.id from public.caller_texts t where t.tenant_id = pg_temp.tb();
update public.caller_texts set status = 'sending', attempts = 1, locked_at = now() where id = (select v from ids where k = 'b_text');
select is(public.text_status_record_service('c', (select v from ids where k = 'b_text'), 'SMb00000001', 'sent', null, 'MGtenantA0001') ->> 'reason', 'sender_mismatch',
  'a callback from another business sender is not applied to this text');
select is(public.text_status_record_service('c', (select v from ids where k = 'b_text'), 'SMb00000001', 'sent', null, 'MGplatform0001') ->> 'reason', 'sender_mismatch',
  'nor one from the platform sender');
select is(public.text_status_record_service('c', (select v from ids where k = 'b_text'), 'SMb00000001', 'sent', null, 'MGnobody99999') ->> 'reason', 'unknown_sender',
  'nor one from a service we do not know');
select is(public.text_status_record_service('c', (select v from ids where k = 'b_text'), 'SMb00000001', 'sent', null, 'MGtenantB0001') ->> 'result', 'applied',
  'the right sender records it, and the row adopts the sid');
select is((select provider_message_sid from public.caller_texts where id = (select v from ids where k = 'b_text')), 'SMb00000001', 'the sid is stored');
select is(public.text_status_record_service('c', pg_temp.ctid(pg_temp.ap(5), 'caller_cancelled'), 'SMc00000005', 'sent', null, 'MGtenantA0001') ->> 'reason', 'unexpected',
  'a callback for a text that was never sent is not trusted');

-- ------------------------------------------------------------ context for the gate
insert into res select 'ctx', public.caller_text_context_service(pg_temp.ta(), pg_temp.ctid(pg_temp.ap(7), 'caller_confirmation'));
select is((select j ->> 'sender_state' from res where k = 'ctx'), 'ready', 'context: the live sender state');
select is((select j ->> 'consent_granted' from res where k = 'ctx'), 'true', 'context: the live consent for this call and number');
select is((select j ->> 'suppressed' from res where k = 'ctx'), 'false', 'context: not opted out');
select is((select j ->> 'current_version' from res where k = 'ctx'), (select j ->> 'appointment_version' from res where k = 'ctx'),
  'context: the visit has not moved since the text was written');
select is((select j ->> 'business_name' from res where k = 'ctx'), 'Texts Alpha (synthetic)', 'context: the business name');
select is(public.caller_text_context_service(pg_temp.tb(), pg_temp.ctid(pg_temp.ap(7), 'caller_confirmation')) ->> 'error', 'not_found',
  'context: another business id finds nothing');

-- first_text: true until an earlier text to the same number for the same business has left us
insert into public.caller_texts (id, tenant_id, kind, appointment_id, to_e164, template_version, dedupe_key, visit_starts_at, appointment_version)
values ('ca000000-0000-4000-8000-0000000000f1', pg_temp.ta(), 'caller_moved', pg_temp.ap(1), '+15550184077', 'caller-v1', 'first-1',
  pg_temp.day(11, 12), private.appointment_text_version(pg_temp.day(11, 12), 'confirmed'));
select is(public.caller_text_context_service(pg_temp.ta(), 'ca000000-0000-4000-8000-0000000000f1') ->> 'first_text', 'true',
  'context: a number with no earlier sent text is on its first text');
insert into public.caller_texts (id, tenant_id, kind, appointment_id, to_e164, template_version, dedupe_key, visit_starts_at, appointment_version)
values ('ca000000-0000-4000-8000-0000000000f2', pg_temp.ta(), 'caller_cancelled', pg_temp.ap(1), '+15550184077', 'caller-v1', 'first-2',
  pg_temp.day(12, 12), private.appointment_text_version(pg_temp.day(12, 12), 'confirmed'));
update public.caller_texts set status = 'sent', sent_at = now() where id = 'ca000000-0000-4000-8000-0000000000f2';
select is(public.caller_text_context_service(pg_temp.ta(), 'ca000000-0000-4000-8000-0000000000f1') ->> 'first_text', 'false',
  'context: after one text to that number was sent, the next is not the first');
select is(public.caller_text_context_service(pg_temp.ta(), 'ca000000-0000-4000-8000-0000000000f2') ->> 'first_text', 'true',
  'context: the text that was sent is not counted against itself');
insert into public.caller_texts (id, tenant_id, kind, appointment_id, to_e164, template_version, dedupe_key, visit_starts_at, appointment_version)
values ('ca000000-0000-4000-8000-0000000000f3', pg_temp.ta(), 'caller_moved', pg_temp.ap(1), '+15550184078', 'caller-v1', 'first-3',
  pg_temp.day(13, 12), private.appointment_text_version(pg_temp.day(13, 12), 'confirmed'));
insert into public.caller_texts (id, tenant_id, kind, appointment_id, to_e164, template_version, dedupe_key, visit_starts_at, appointment_version)
values ('ca000000-0000-4000-8000-0000000000f4', pg_temp.ta(), 'caller_cancelled', pg_temp.ap(1), '+15550184078', 'caller-v1', 'first-4',
  pg_temp.day(14, 12), private.appointment_text_version(pg_temp.day(14, 12), 'confirmed'));
update public.caller_texts set status = 'undelivered' where id = 'ca000000-0000-4000-8000-0000000000f4';
select is(public.caller_text_context_service(pg_temp.ta(), 'ca000000-0000-4000-8000-0000000000f3') ->> 'first_text', 'true',
  'context: an earlier undelivered text never reached the caller, so the next is still the first');
-- Another business's sent text to the same number never counts: each business owes the caller its own first text.
insert into public.caller_texts (id, tenant_id, kind, appointment_id, to_e164, template_version, dedupe_key, visit_starts_at, appointment_version)
values ('ca000000-0000-4000-8000-0000000000f6', pg_temp.tb(), 'caller_moved', '9b000000-0000-4000-8000-000000000001', '+15550184079',
  'caller-v1', 'first-6', pg_temp.day(15, 12), private.appointment_text_version(pg_temp.day(15, 12), 'confirmed'));
update public.caller_texts set status = 'sent', sent_at = now() where id = 'ca000000-0000-4000-8000-0000000000f6';
insert into public.caller_texts (id, tenant_id, kind, appointment_id, to_e164, template_version, dedupe_key, visit_starts_at, appointment_version)
values ('ca000000-0000-4000-8000-0000000000f5', pg_temp.ta(), 'caller_moved', pg_temp.ap(1), '+15550184079', 'caller-v1', 'first-5',
  pg_temp.day(16, 12), private.appointment_text_version(pg_temp.day(16, 12), 'confirmed'));
select is(public.caller_text_context_service(pg_temp.ta(), 'ca000000-0000-4000-8000-0000000000f5') ->> 'first_text', 'true',
  'context: another business already texted this number, and it still does not count for this business');
insert into public.caller_texts (id, tenant_id, kind, appointment_id, to_e164, template_version, dedupe_key, visit_starts_at, appointment_version)
values ('ca000000-0000-4000-8000-0000000000f7', pg_temp.tb(), 'caller_cancelled', '9b000000-0000-4000-8000-000000000001', '+15550184079',
  'caller-v1', 'first-7', pg_temp.day(17, 12), private.appointment_text_version(pg_temp.day(17, 12), 'confirmed'));
select is(public.caller_text_context_service(pg_temp.tb(), 'ca000000-0000-4000-8000-0000000000f7') ->> 'first_text', 'false',
  'context: while for the business that sent it, its next text to that number is not the first');

-- ------------------------------------------------------------ a yes that arrives after the visit is booked (the real call order)
select pg_temp.mk(pg_temp.ap(8), pg_temp.cl(8), 18);
select pg_temp.upd(pg_temp.ap(8), 'confirmed');
select is(pg_temp.ct(pg_temp.ap(8)), 0, 'booked first, no answer yet: nothing queued');
select public.text_consent_record_service(pg_temp.ta(), 'conv-t-8', '+15550184008', true, 'en', 'consent-v1');
select is(pg_temp.ct(pg_temp.ap(8), 'caller_confirmation', 'waiting'), 1, 'consent recorded after booking enqueues one caller_confirmation');
select is((select to_e164 from public.caller_texts where appointment_id = pg_temp.ap(8)), '+15550184008', 'to the number that agreed');
select public.text_consent_record_service(pg_temp.ta(), 'conv-t-8', '+15550184008', true, 'en', 'consent-v1');
select is(pg_temp.ct(pg_temp.ap(8)), 1, 'the same yes again adds no second text');
select public.text_consent_record_service(pg_temp.ta(), 'conv-t-8', '+15550184008', false, 'en', 'consent-v1');
select is(pg_temp.ct(pg_temp.ap(8)), 1, 'and a later no queues nothing more');

-- ------------------------------------------------------------ a move as P26 does it (confirmed, the new time not yet on the calendar)
select pg_temp.mk(pg_temp.ap(0), pg_temp.cl(7), 19);
select pg_temp.upd(pg_temp.ap(0), 'pending_external');
select pg_temp.upd(pg_temp.ap(0), 'confirmed');
select pg_temp.synced(pg_temp.ap(0));
select is(pg_temp.ct(pg_temp.ap(0), 'caller_confirmation'), 1, 'a second visit of the same call gets its own confirmation');
select pg_temp.mv(pg_temp.ap(0), pg_temp.day(19, 15), true);
select is(pg_temp.ct(pg_temp.ap(0)), 1, 'a move waiting for the calendar enqueues nothing yet');
select pg_temp.mv(pg_temp.ap(0), pg_temp.day(19, 10), false);
select is(pg_temp.ct(pg_temp.ap(0), 'caller_moved'), 0, 'reverted move enqueues no caller_moved');
select pg_temp.mv(pg_temp.ap(0), pg_temp.day(19, 15), true);
select pg_temp.mv(pg_temp.ap(0), pg_temp.day(19, 15), false);
select is(pg_temp.ct(pg_temp.ap(0), 'caller_moved', 'waiting'), 1, 'move then apply enqueues one caller_moved');
select is((select visit_starts_at from public.caller_texts where appointment_id = pg_temp.ap(0) and kind = 'caller_moved'), pg_temp.day(19, 15),
  'with the new start');

-- ------------------------------------------------------------ consent belongs to one call, not to a phone (final review)
-- conv-t-2 (+15550184002) said yes above. The same number calls again (conversation B) and books; B has no answer.
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_e164) values
  ('c1000000-0000-4000-8000-000000000012', pg_temp.ta(), 'conv-t-12', 'completed', '+15550184002');
select pg_temp.mk('9a000000-0000-4000-8000-000000000012', 'c1000000-0000-4000-8000-000000000012', 20);
select pg_temp.upd('9a000000-0000-4000-8000-000000000012', 'confirmed');
select is((select count(*)::int from private.caller_consent_for(pg_temp.ta(), pg_temp.cl(2), 'conv-t-2', '+15550184002') c where c.granted), 1,
  'the older call (conversation A) has a granted consent for this number');
select is((select count(*)::int from private.caller_consent_for(pg_temp.ta(), 'c1000000-0000-4000-8000-000000000012', 'conv-t-12', '+15550184002')), 0,
  'but no consent is found for the new call (conversation B) by the same number');
select is(pg_temp.ct('9a000000-0000-4000-8000-000000000012'), 0,
  'consent given on an older call by the same phone does not cover a visit booked on a new call');

-- ------------------------------------------------------------ inbound: STOP, START, replies (per sender)
insert into cnt select 'consents_before', count(*)::int from public.text_consents;
select is(public.text_inbound_record_service('MGtenantA0001', '+15550184001', 'SMin00000001', 'STOP', null) ->> 'result', 'suppressed',
  'inbound STOP on tenant A''s sender is recorded');
select is(pg_temp.nk(pg_temp.oa(), 'customer_replied'), 0, 'a Twilio STOP raises no notice to the owner');
select is((select count(*)::int from public.text_suppressions where scope = 'tenant' and tenant_id = pg_temp.ta() and phone_e164 = '+15550184001' and cleared_at is null), 1,
  'inbound STOP on tenant A''s sender suppresses A');
select is((select count(*)::int from public.text_suppressions where tenant_id = pg_temp.tb() or scope = 'platform'), 0, 'and not B, and not the platform list');
select is(public.caller_text_promise_allowed(pg_temp.ta(), '+15550184001'), false, 'A can no longer promise that number a text');
select is(public.caller_text_promise_allowed(pg_temp.tb(), '+15550184001'), true, 'B still can: STOP on tenant A''s sender suppresses A only, not B');
select is(public.text_inbound_record_service('MGtenantA0001', '+15550184001', 'SMin00000002', 'STOP', null) ->> 'result', 'suppressed', 'a second STOP is accepted');
select is((select count(*)::int from public.text_suppressions where tenant_id = pg_temp.ta() and phone_e164 = '+15550184001'), 1, 'and adds no second row');
select is(public.caller_text_context_service(pg_temp.ta(), pg_temp.ctid(pg_temp.ap(1), 'caller_confirmation')) ->> 'suppressed', 'true',
  'the gate sees the opt-out at once');
select is(public.text_inbound_record_service('MGtenantA0001', '+15550184002', 'SMin00000003', null, 'keyword_app') ->> 'result', 'suppressed',
  'an app keyword (a custom stop word) suppresses too');
select is(pg_temp.nk(pg_temp.oa(), 'customer_replied'), 1, 'and tells the owner, who may be the one meant by "please cancel"');
select public.text_inbound_record_service('MGtenantA0001', '+15550184002', 'SMin00000003', null, 'keyword_app');
select is(pg_temp.nk(pg_temp.oa(), 'customer_replied'), 1, 'the same message delivered again gives no second notice');
select is(public.text_inbound_record_service('MGtenantA0001', '+15550184003', 'SMin00000013', null, 'keyword_app') ->> 'result', 'suppressed',
  '"gracias por cancelar" (our own word match) suppresses');
select is(pg_temp.nk(pg_temp.oa(), 'customer_replied'), 2, 'and tells the owner');
select public.text_inbound_record_service('MGtenantA0001', '+15550184004', 'SMin00000014', 'STOP', 'keyword_app');
select is(pg_temp.nk(pg_temp.oa(), 'customer_replied'), 2, 'a Twilio STOP the app also matched stays silent');
select is(public.text_inbound_record_service('MGplatform0001', '+15550186002', 'SMin00000015', null, 'keyword_app') ->> 'result', 'suppressed',
  'our own word match on the platform sender suppresses');
select is(pg_temp.nk(pg_temp.oa(), 'customer_replied'), 2, 'and raises no notice (no business owner)');
-- A failing notice must not undo the opt-out: make every notice insert fail for a moment.
create function public.t_fail_notice() returns trigger language plpgsql as $f$ begin raise exception 'boom' using errcode = '23514'; end $f$;
create trigger t_fail_notice before insert on public.notification_events for each row execute function public.t_fail_notice();
select is(public.text_inbound_record_service('MGtenantA0001', '+15550184005', 'SMin00000016', null, 'keyword_app') ->> 'result', 'suppressed',
  'a notice that fails still returns suppressed');
select is((select count(*)::int from public.text_suppressions where tenant_id = pg_temp.ta() and phone_e164 = '+15550184005' and cleared_at is null), 1,
  'and the opt-out stays');
drop trigger t_fail_notice on public.notification_events;
select is((select count(*)::int from public.audit_log where action = 'trigger.failed' and metadata = '{"name": "text_optout_notice", "sqlstate": "23514"}'::jsonb), 1,
  'and the failure is logged with its name and sqlstate only');
select is(public.text_inbound_record_service('MGtenantA0001', '+15550184001', 'SMin00000004', 'START', null) ->> 'result', 'cleared', 'START clears');
select is(public.caller_text_promise_allowed(pg_temp.ta(), '+15550184001'), true, 'A can promise again');
select is((select count(*)::int from public.text_consents) - (select n from cnt where k = 'consents_before'), 0, 'START with no prior consent creates no consent');
select is(public.text_inbound_record_service('MGtenantB0001', '+15550185999', 'SMin00000005', 'START', null) ->> 'result', 'cleared',
  'START from a number we never texted is accepted');
select is((select count(*)::int from public.text_consents where phone_e164 = '+15550185999'), 0, 'and still creates no consent');
select is(public.text_inbound_record_service('MGtenantA0001', '+15550184001', 'SMin00000006', 'HELP', null) ->> 'result', 'ignored', 'HELP is left to the carrier');
select is(public.text_inbound_record_service('MGtenantA0001', '+15550184001', 'SMin00000007', null, null) ->> 'result', 'replied', 'any other reply is a reply');
select is(pg_temp.nk(pg_temp.oa(), 'customer_replied'), 3, 'and tells the owner');
select is(public.text_inbound_record_service('MGtenantA0001', '+15550184001', 'SMin00000007', null, null) ->> 'result', 'replied', 'the same message again');
select is(pg_temp.nk(pg_temp.oa(), 'customer_replied'), 3, 'tells them once');
select is(public.text_inbound_record_service('MGunknown0001', '+15550184001', 'SMin00000008', 'STOP', null) ->> 'result', 'unknown_sender',
  'an unknown Messaging Service is not trusted for any business');
select is(public.text_inbound_record_service('MGtenantA0001', 'not a number', 'SMin00000009', 'STOP', null) ->> 'result', 'ignored', 'a bad number is ignored');

-- ------------------------------------------------------------ the platform sender: STOP stops owner alerts for every business
insert into cnt select 'tenant_supp_before', count(*)::int from public.text_suppressions where scope = 'tenant';
select is(public.text_inbound_record_service('MGplatform0001', '+15550186001', 'SMin00000010', 'STOP', null) ->> 'result', 'suppressed',
  'platform STOP is recorded');
select is((select string_agg(state, ',' order by tenant_id) from public.member_text_phones where phone_e164 = '+15550186001'), 'stopped,stopped',
  'platform STOP suppresses the phone for every tenant''s owner alerts: both owners are stopped');
select public.notify_urgent_call_service(pg_temp.ta(), 'conv-t-u1', null, 'gas_smell', '+15550184001');
select public.notify_urgent_call_service(pg_temp.tb(), 'conv-t-u2', null, 'gas_smell', '+15550184001');
select is(pg_temp.dch(pg_temp.oa(), 'urgent:conv-t-u1:gas_smell', 'sms') + pg_temp.dch(pg_temp.ob(), 'urgent:conv-t-u2:gas_smell', 'sms'), 0,
  'so neither business owner gets an urgent text');
select is(pg_temp.dch(pg_temp.oa(), 'urgent:conv-t-u1:gas_smell', 'email') + pg_temp.dch(pg_temp.ob(), 'urgent:conv-t-u2:gas_smell', 'email'), 2,
  'but both still get the email');
select is((select count(*)::int from public.text_suppressions where scope = 'tenant') - (select n from cnt where k = 'tenant_supp_before'), 0, 'the business opt-out lists were not touched');
select is(public.text_inbound_record_service('MGplatform0001', '+15550186001', 'SMin00000011', 'START', null) ->> 'result', 'cleared', 'platform START');
select is((select string_agg(state, ',' order by tenant_id) from public.member_text_phones where phone_e164 = '+15550186001'), 'verified,verified',
  'puts a verified phone back to verified');
select is(public.text_inbound_record_service('MGplatform0001', '+15550186001', 'SMin00000012', null, null) ->> 'result', 'ignored',
  'a reply to the platform sender raises nothing');
select public.notify_urgent_call_service(pg_temp.ta(), 'conv-t-u3', null, 'gas_smell', '+15550184001');
select is(pg_temp.dch(pg_temp.oa(), 'urgent:conv-t-u3:gas_smell', 'sms'), 1, 'after START the next urgent alert has its text again');
insert into res select 'octx', public.owner_text_context_service(pg_temp.ta(), pg_temp.did(pg_temp.oa(), 'urgent:conv-t-u3:gas_smell', 'sms'));
select is((select j ->> 'sender_state' || '|' || (j ->> 'phone_state') || '|' || (j ->> 'event_kind') from res where k = 'octx'), 'ready|verified|urgent_call',
  'owner context: the live sender, phone and event');
select is((select j ->> 'consent_granted' from res where k = 'octx'), 'false', 'owner context: no consent row for this phone yet (the gate would skip it)');
select is(public.owner_text_context_service(pg_temp.tb(), pg_temp.did(pg_temp.oa(), 'urgent:conv-t-u3:gas_smell', 'sms')) ->> 'error', 'not_found',
  'owner context: another business id finds nothing');

-- ------------------------------------------------------------ breaker: three carrier errors in ten minutes suspend the sender
insert into public.text_consents (tenant_id, phone_e164, scope, granted, source, user_id, language, script_version)
values (null, '+15550186001', 'platform', true, 'settings', pg_temp.oa(), 'en', 'settings-v1');
select public.notify_urgent_call_service(pg_temp.ta(), 'conv-t-u4', null, 'gas_smell', null);
select public.notify_urgent_call_service(pg_temp.ta(), 'conv-t-u5', null, 'gas_smell', null);
insert into claimed select id, null::bigint, null::uuid from public.notification_deliveries_claim_service(100);
select is(public.text_status_record_service('d', pg_temp.did(pg_temp.oa(), 'urgent:conv-t-u3:gas_smell', 'sms'), 'SMd00000001', 'undelivered', '30007', 'MGplatform0001') ->> 'result',
  'applied', 'a carrier filter error is recorded (1)');
select public.text_status_record_service('d', pg_temp.did(pg_temp.oa(), 'urgent:conv-t-u4:gas_smell', 'sms'), 'SMd00000002', 'undelivered', '30007', 'MGplatform0001');
select is((select state from public.text_senders where scope = 'platform'), 'ready', 'two errors do not suspend the sender');
select public.text_status_record_service('d', pg_temp.did(pg_temp.oa(), 'urgent:conv-t-u5:gas_smell', 'sms'), 'SMd00000003', 'undelivered', '30007', 'MGplatform0001');
select is((select state || '|' || state_reason from public.text_senders where scope = 'platform'), 'suspended|carrier_errors',
  'three 30007 errors in 10 min suspend the platform sender');
select is((select count(*)::int from public.audit_log where action = 'text_sender.suspended' and actor_kind = 'service' and tenant_id is null and created_at >= now()), 1, 'audit: one suspension row');
select is(pg_temp.dch(pg_temp.oa(), 'urgent:conv-t-u4:gas_smell', 'email'), 1, 'the owner still has the email for each failed urgent text');
select is(public.owner_text_context_service(pg_temp.ta(), pg_temp.did(pg_temp.oa(), 'urgent:conv-t-u5:gas_smell', 'sms')) ->> 'sender_state', 'suspended',
  'the gate sees the suspension at once');
select is(public.text_status_record_service('d', pg_temp.did(pg_temp.oa(), 'urgent:conv-t-u5:gas_smell', 'sms'), 'SMd00000003', 'delivered', null, 'MGplatform0001') ->> 'result', 'noop',
  'a late delivered after undelivered changes nothing');

-- ------------------------------------------------------------ reads (RLS and columns)
insert into cnt select 'a_rows', count(*)::int from public.caller_texts where tenant_id = pg_temp.ta();
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
select is((select count(*)::int from public.caller_texts), (select n from cnt where k = 'a_rows'), 'the owner reads their business texts');
select is((select count(*)::int from public.caller_texts where tenant_id = '22222222-2222-4222-8222-2222222222b2'), 0, 'and none of the other business');
select throws_ok($$select provider_message_sid from public.caller_texts$$, '42501', null, 'the provider id column is not readable');
select throws_ok($$select error_code from public.caller_texts$$, '42501', null, 'nor the error code');
select throws_ok($$select * from public.text_consents$$, '42501', null, 'the consent ledger is not readable');
select throws_ok($$select * from public.text_suppressions$$, '42501', null, 'nor the opt-out list');
select throws_ok($$select messaging_service_sid from public.text_senders$$, '42501', null, 'nor the Messaging Service id');
select is((select count(*)::int from public.text_senders), 2, 'the owner sees the platform sender state and their own, not the other business');
select is((select state from public.text_senders where scope = 'tenant'), 'ready', 'the state of their own sender');
select throws_ok($$insert into public.caller_texts (tenant_id, kind, appointment_id, template_version, dedupe_key, visit_starts_at, appointment_version)
  values ('11111111-1111-4111-8111-1111111111a1', 'caller_confirmation', gen_random_uuid(), 'v', 'k', now(), 1)$$, '42501', null, 'a member cannot queue a text');
select throws_ok($$update public.text_senders set state = 'ready'$$, '42501', null, 'a member cannot change a sender');
select throws_ok($$select public.text_sender_set_state_service('d0000000-0000-4000-8000-0000000000d1', 'platform', null, 'not_set_up', null, null, null, null)$$,
  '42501', null, 'a member cannot call the admin function even with an admin id');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000a3","role":"authenticated"}';
select is((select count(*)::int from public.caller_texts), 0, 'staff cannot read caller_texts');
select is((select count(*)::int from public.text_senders), 2, 'staff sees the sender states (platform and their business) but not the texts');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000000b1","role":"authenticated"}';
select is((select count(*)::int from public.caller_texts where tenant_id = '11111111-1111-4111-8111-1111111111a1'), 0, 'tenant B cannot read tenant A''s');
select is((select count(*)::int from public.caller_texts), 3, 'tenant B reads its own three (its confirmation and the two first_text rows)');
reset role;

-- ------------------------------------------------------------ nothing failed quietly
select is((select count(*)::int from public.audit_log where action = 'trigger.failed' and metadata ->> 'name' <> 'text_optout_notice' and created_at >= now()), 0, 'no text or alert trigger failed in this test (but the one made on purpose)');

select * from finish();
rollback;
