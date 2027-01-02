-- Q190 (migration 20270102100000): tenant_empty_service empties a closed business. Cases 1 to 16 and 19 to 24 of
-- factory/briefs/2027-01-02-q190/brief.md. Synthetic data only. now() is fixed inside this transaction.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(62);

-- ------------------------------------------------------------ helpers
create temp table saved (k text primary key, v jsonb);

create function pg_temp.u(g text, k text) returns uuid language sql as $f$
  select md5('q190-' || g || '-' || k)::uuid
$f$;
create function pg_temp.n(p_table text, p_t uuid) returns bigint language plpgsql as $f$
declare v bigint;
begin
  execute format('select count(*) from public.%I where tenant_id = $1', p_table) into v using p_t;
  return v;
end $f$;
-- One hash per table of the business (and its tenants row): equal means unchanged row for row.
create function pg_temp.snap(p_t uuid) returns jsonb language plpgsql as $f$
declare r record; v text; o jsonb := '{}';
begin
  for r in select g.table_name from private.tenant_table_groups() g union all select 'tenants' loop
    execute format('select md5(coalesce(string_agg(to_jsonb(x)::text, '','' order by to_jsonb(x)::text), '''')) from public.%I x where x.%I = $1',
      r.table_name, case when r.table_name = 'tenants' then 'id' else 'tenant_id' end) into v using p_t;
    o := o || jsonb_build_object(r.table_name, v);
  end loop;
  return o;
end $f$;
-- Queue rows by dedupe key: most of them carry no tenant_id.
create function pg_temp.inbox(p_like text[]) returns text language sql as $f$
  select md5(coalesce(string_agg(to_jsonb(w)::text, ',' order by w.dedupe_key), ''))
  from public.webhook_inbox w where w.dedupe_key like any (p_like)
$f$;
create function pg_temp.untouched_a() returns text[] language sql as $f$
  select array['%:q190-A-stripe', '%:q190-A-forget', 'recording.forget:q190-A-refused', '%:q190-A-done', '%:q190-A-sms']
$f$;
create function pg_temp.kept(g text) returns uuid[] language sql as $f$
  select array_agg(pg_temp.u(g, k) order by pg_temp.u(g, k)) from unnest(array['usage', 'refund', 'unbooked', 'booked', 'refused', 'cut']) k
$f$;
create function pg_temp.kept_columns(g text) returns jsonb language sql as $f$
  select jsonb_agg(jsonb_build_array(c.id, c.tenant_id, c.agent_id, c.provider_conversation_id, c.started_at, c.ended_at,
    c.duration_seconds, c.ended_by, c.status, c.disposition, c.language, c.consent_state, c.created_at) order by c.id)
  from public.calls c where c.id = any (pg_temp.kept(g))
$f$;
-- Whether a late snapshot of this conversation would write a call. Rolled back, so asking changes nothing.
create function pg_temp.would_make(p_t uuid, p_conv text) returns boolean language plpgsql as $f$
declare v boolean;
begin
  begin
    v := public.apply_call_snapshot(p_t, null, p_conv, '{"status":"completed"}'::jsonb, '[]'::jsonb, true, now()) is not null;
    raise exception 'undo' using errcode = 'P0099';
  exception when sqlstate 'P0099' then null;
  end;
  return v;
end $f$;

-- One business with at least one row in every table of the groups except the two text proof tables.
create function pg_temp.seed(g text, n int) returns void language plpgsql as $f$
declare
  t uuid := pg_temp.u(g, 'tenant');
  ow uuid := pg_temp.u(g, 'owner');
  st uuid := pg_temp.u(g, 'staffuser');
  ag uuid := pg_temp.u(g, 'agent');
  ct uuid := pg_temp.u(g, 'contact');
  sh uuid := pg_temp.u('shared', 'user');
  p text := 'q190-' || g || '-';
  h text := md5(g) || md5(g);
  caller text := '+15550194001';
begin
  insert into auth.users (id, email, aud, role, raw_user_meta_data) values
    (ow, p || 'owner@synthetic.test', 'authenticated', 'authenticated', '{}'),
    (st, p || 'staff@synthetic.test', 'authenticated', 'authenticated', '{}');
  insert into public.tenants (id, slug, name, status, voicemail_number, signed_up_by)
    values (t, lower(p) || 'business', 'Q190 ' || g || ' (synthetic)', 'suspended', '+15550194090', ow);
  insert into public.memberships (tenant_id, user_id, role, active) values (t, ow, 'owner', true), (t, st, 'staff', false), (t, sh, 'manager', true);
  insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name, provider_project_name, publishing_release_id)
    values (ag, t, 'proj_q190', 'agent_q190_' || g, 'Q190 receptionist', 'Q190 project', pg_temp.u(g, 'publishing'));
  insert into public.contacts (id, tenant_id, name, phone_e164) values (ct, t, 'Caller Cora', caller);
  insert into public.contacts (tenant_id, name, phone_e164, merged_into_id, merged_at)
    values (t, 'Old Cora', '+15550194002', ct, now());

  -- Calls. usage_start_at below is 10 days ago: 'plain' is before it, 'unbooked' and 'booked' after it.
  insert into public.calls (id, tenant_id, provider_conversation_id, status, started_at, duration_seconds, caller_e164, summary, contact_id) values
    (pg_temp.u(g, 'plain'), t, p || 'plain', 'completed', now() - interval '40 days', 60, caller, 'Plain call', ct),
    (pg_temp.u(g, 'failed'), t, p || 'failed', 'failed', now() - interval '1 day', 30, caller, 'Failed call', ct),
    (pg_temp.u(g, 'nodur'), t, p || 'nodur', 'completed', now() - interval '1 day', null, caller, 'No duration', ct);
  insert into public.calls (id, tenant_id, agent_id, provider_conversation_id, status, started_at, ended_at, duration_seconds,
      ended_by, language, disposition, follow_up_status, follow_up_need, urgency, caller_e164, caller_withheld, dialed_e164,
      transferred_to_e164, summary, audio_object_key, recording_state, consent_state, contact_id)
    select pg_temp.u(g, v.k), t, ag, p || v.k, 'completed', v.began, v.began + interval '120 seconds', 120, 'caller', 'es',
      'transferred', 'needs_action', 'transfer_check', 'urgent', caller, true, '+15550194091', '+15550194092',
      'Summary ' || v.k, t::text || '/' || v.k || '/a.wav', 'available', 'granted', ct
    from (values ('usage', now() - interval '40 days'), ('refund', now() - interval '40 days'),
                 ('unbooked', now() - interval '2 days'), ('booked', now() - interval '1 day')) v(k, began);
  -- Refused by the caller: one ended (its forget job exists already), one cut off (the job is made by the run).
  insert into public.calls (id, tenant_id, provider_conversation_id, status, started_at, ended_at, duration_seconds,
      caller_e164, consent_state, recording_state) values
    (pg_temp.u(g, 'refused'), t, p || 'refused', 'completed', now() - interval '40 days', now() - interval '40 days', 60, caller, 'refused', 'withheld'),
    (pg_temp.u(g, 'cut'), t, p || 'cut', 'failed', now() - interval '40 days', null, null, caller, 'refused', 'withheld');
  insert into public.transcript_turns (tenant_id, call_id, seq, speaker, text) values
    (t, pg_temp.u(g, 'plain'), 0, 'caller', 'plain words'), (t, pg_temp.u(g, 'usage'), 0, 'caller', 'kept words');
  insert into public.call_recording_outcomes (tenant_id, call_id, reason) values
    (t, pg_temp.u(g, 'plain'), 'no_audio'), (t, pg_temp.u(g, 'usage'), 'expired');
  insert into public.call_feedback (tenant_id, call_id, user_id, reason) values (t, pg_temp.u(g, 'plain'), ow, 'other');
  insert into public.tool_calls (tenant_id, provider_conversation_id, tool, request_key, lang) values (t, p || 'tool', 'callback', 'k', 'en');
  insert into public.conversation_intents (tenant_id, provider_conversation_id, call_id, kind, callback_e164)
    values (t, p || 'intent', pg_temp.u(g, 'plain'), 'callback', caller);

  -- Jobs and visits.
  insert into public.leads (id, tenant_id, contact_id, source_call_id, source_conversation_id, assigned_user_id)
    values (pg_temp.u(g, 'lead'), t, ct, pg_temp.u(g, 'plain'), p || 'job', ow);
  insert into public.contact_events (tenant_id, contact_id, lead_id, kind, body) values (t, ct, pg_temp.u(g, 'lead'), 'note', 'A note');
  insert into public.staff (id, tenant_id, user_id, name) values (pg_temp.u(g, 'staff'), t, ow, 'Q190 Staff');
  insert into public.appointment_types (id, tenant_id, name, duration_minutes) values (pg_temp.u(g, 'type'), t, 'Visit', 60);
  insert into public.staff_appointment_types (tenant_id, staff_id, appointment_type_id) values (t, pg_temp.u(g, 'staff'), pg_temp.u(g, 'type'));
  insert into public.calendar_connections (id, tenant_id, staff_id, provider_calendar_id)
    values (pg_temp.u(g, 'connection'), t, pg_temp.u(g, 'staff'), 'primary');
  insert into public.calendar_tokens (connection_id, tenant_id, ciphertext, iv, auth_tag) values (pg_temp.u(g, 'connection'), t, 'x', 'x', 'x');
  insert into public.oauth_states (tenant_id, staff_id, user_id, nonce_hash) values (t, pg_temp.u(g, 'staff'), ow, h);
  insert into public.appointments (id, tenant_id, staff_id, appointment_type_id, contact_id, lead_id, source_call_id,
      source_conversation_id, calendar_connection_id, starts_at, ends_at, block_start, block_end, status, created_by_kind)
    values (pg_temp.u(g, 'visit'), t, pg_temp.u(g, 'staff'), pg_temp.u(g, 'type'), ct, pg_temp.u(g, 'lead'), pg_temp.u(g, 'plain'),
      p || 'visit', pg_temp.u(g, 'connection'), now() + interval '3 days', now() + interval '3 days 1 hour',
      now() + interval '3 days', now() + interval '3 days 1 hour', 'confirmed', 'user');
  insert into public.caller_texts (tenant_id, kind, call_id, appointment_id, to_e164, template_version, dedupe_key, visit_starts_at, appointment_version)
    values (t, 'caller_confirmation', pg_temp.u(g, 'plain'), pg_temp.u(g, 'visit'), caller, 'v1', 'k', now() + interval '3 days', 1);
  insert into public.business_hours (tenant_id, weekday, opens, closes) values (t, 1, '09:00', '17:00');
  insert into public.closed_dates (tenant_id, day) values (t, current_date + 10);

  -- Alerts and texts.
  insert into public.notification_events (id, tenant_id, kind, subject_type, dedupe_key, provider_conversation_id, phone_e164)
    values (pg_temp.u(g, 'event'), t, 'new_job', 'system', p || 'alert', p || 'alert', caller);
  insert into public.notifications (id, tenant_id, event_id, user_id) values (pg_temp.u(g, 'note'), t, pg_temp.u(g, 'event'), ow);
  insert into public.notification_deliveries (tenant_id, notification_id, user_id, channel) values (t, pg_temp.u(g, 'note'), ow, 'email');
  insert into public.notification_prefs (tenant_id, user_id, kind, email) values (t, ow, 'new_job', true);
  insert into public.member_text_phones (tenant_id, user_id, phone_e164, state) values (t, ow, '+15550194093', 'verified');
  insert into public.push_subscriptions (tenant_id, user_id, endpoint, p256dh, auth)
    values (t, ow, 'https://fcm.googleapis.com/fcm/send/q190', 'abc', 'abc');
  insert into public.text_senders (scope, tenant_id, messaging_service_sid, state) values ('tenant', t, 'MGq190' || g, 'pending');
  -- The shared member's own switches, number and device (the four alert switches come from the membership).
  insert into public.member_text_phones (tenant_id, user_id, phone_e164, state) values (t, sh, '+15550194095', 'verified');
  insert into public.push_subscriptions (tenant_id, user_id, endpoint, p256dh, auth)
    values (t, sh, 'https://fcm.googleapis.com/fcm/send/q190shared', 'abc', 'abc');

  -- Settings and the receptionist.
  insert into public.knowledge_versions (id, tenant_id, version, status, content) values (pg_temp.u(g, 'knowledge'), t, 1, 'draft', '{}');
  insert into public.knowledge_translations (tenant_id, path, en_sha256, es_text) values (t, 'about', h, 'hola');
  insert into public.agent_releases (tenant_id, agent_id, knowledge_version_id, config, fixed_lines_sha256, fixed_lines, spanish_coverage)
    values (t, ag, pg_temp.u(g, 'knowledge'), '{}', h, '{}', '{}');
  insert into public.pricing_rules (tenant_id, service_key, label, unit, min_cents, max_cents, valid_from)
    values (t, 'repair', 'Repair', 'job', 100, 200, current_date);
  insert into public.transfer_destinations (tenant_id, label, phone_e164) values (t, 'Owner', '+15550194092');
  insert into public.phone_numbers (tenant_id, agent_id, public_number, forwarding_did)
    values (t, ag, '+1555019410' || n, '+1555019411' || n);
  insert into public.tool_credentials (tenant_id, agent_id, secret_hash) values (t, ag, h);
  insert into public.usage_signals (tenant_id, user_id, signal, area, action) values (t, ow, 'undo_used', 'today', 'call.undo');
  insert into public.ops_status (scope, tenant_id) values ('tenant:' || t::text, t);
  insert into public.invitations (tenant_id, email, role, invited_by) values (t, lower(p) || 'invite@synthetic.test', 'staff', ow);
  insert into public.receptionist_pauses (tenant_id, kind, started_at) values (t, 'manual', now());
  insert into public.receptionist_routing (tenant_id, adapter_status, observed_forward_to) values (t, 'observed', '+15550194094');
  insert into public.service_held_calls (provider_conversation_id, tenant_id) values (p || 'held', t);
  insert into public.deleted_conversations (tenant_id, provider_conversation_id) values (t, p || 'gone');
  insert into public.audit_log (tenant_id, actor_kind, action, resource_type) values (t, 'service', 'q190.seed', 'tenant');

  -- Billing: canceled (usage_start_at survives the change to canceled), and an expired checkout that refuses nothing.
  insert into public.billing_customers (id, tenant_id, stripe_customer_id) values (pg_temp.u(g, 'customer'), t, 'cus_q190' || g);
  insert into public.billing_subscriptions (id, tenant_id, customer_id, stripe_subscription_id, plan_code, status, stripe_updated_at,
      usage_start_at, usage_cursor_at)
    values (pg_temp.u(g, 'sub'), t, pg_temp.u(g, 'customer'), 'sub_q190' || g, 'standard', 'active', now(),
        now() - interval '10 days', now() - interval '10 days'),
      (pg_temp.u(g, 'expired'), t, pg_temp.u(g, 'customer'), 'sub_q190x' || g, 'standard', 'incomplete_expired', now(),
        now() - interval '100 days', null);
  update public.billing_subscriptions set status = 'canceled', canceled_at = now() where id = pg_temp.u(g, 'sub');
  insert into public.billing_payments (id, tenant_id, subscription_id, stripe_invoice_id, currency, amount_captured_cents, paid_at)
    values (pg_temp.u(g, 'payment'), t, pg_temp.u(g, 'sub'), 'in_q190' || g, 'usd', 100, now());
  insert into public.usage_periods (id, tenant_id, subscription_id, period_start, period_end, plan_code, allowance_minutes, overage_cents_per_minute, rounding)
    values (pg_temp.u(g, 'period'), t, pg_temp.u(g, 'sub'), now() - interval '20 days', now() + interval '10 days', 'standard', 100, 10, 'period_ceil');
  insert into public.usage_entries (tenant_id, period_id, call_id, kind, billable_seconds)
    select t, pg_temp.u(g, 'period'), pg_temp.u(g, v.k), 'call', v.s
    from (values ('usage', 120), ('booked', 120), ('refused', 60), ('cut', 60)) v(k, s);
  insert into public.setup_fee_refunds (tenant_id, payment_id, state, window_ends_at, first_real_call_id, amount_cents, idempotency_key)
    values (t, pg_temp.u(g, 'payment'), 'succeeded', now(), pg_temp.u(g, 'refund'), 100, p || 'refund');
  insert into public.billing_alerts (kind, tenant_id, dedupe_key, result) values ('billing_attention', t, p || 'alert', 'x');

  -- The queue. Six unfinished rows of this business.
  insert into public.webhook_inbox (provider, dedupe_key, event_type, tenant_id, payload, state, lane, attempts, last_error, locked_until, claim_token) values
    ('phonic', 'conversation.ended:' || p || 'ibx-tenant', 'conversation.ended', t, '{"words":"+15550194001"}', 'pending', 'event', 0, null, null, null),
    ('phonic', 'conversation.ended:' || p || 'ibx-agent', 'conversation.ended', null,
      jsonb_build_object('data', jsonb_build_object('conversation', jsonb_build_object('agent', jsonb_build_object('id', 'agent_q190_' || g)))),
      'failed', 'event', 1, 'boom', null, null),
    ('phonic', 'recording.copy:' || p || 'ibx-payload', 'recording.copy', null, jsonb_build_object('tenant_id', t), 'processing', 'job', 1, null,
      now() + interval '1 minute', pg_temp.u(g, 'claim')),
    ('phonic', 'conversation.analysis:' || p || 'plain', 'conversation.analysis', null, '{"words":"of a call"}', 'pending', 'event', 0, null, null, null),
    ('phonic', 'conversation.transfer:' || p || 'tool', 'conversation.transfer', null, '{"words":"of a tool call"}', 'pending', 'event', 0, null, null, null),
    ('phonic', 'conversation.ended:' || p || 'gone', 'conversation.ended', null, '{"words":"of a deleted one"}', 'pending', 'event', 0, null, null, null),
    -- These stay: a Stripe row, a forget job, a finished row, a finished text (it refuses nothing).
    ('stripe', 'evt:' || p || 'stripe', 'invoice.paid', t, '{"id":"evt_q190"}', 'pending', 'event', 0, null, null, null),
    ('phonic', 'recording.unkept:' || p || 'forget', 'recording.copy', null,
      jsonb_build_object('tenant_id', t, 'conversation_id', p || 'forget', 'forget', true), 'pending', 'job', 0, null, null, null),
    ('phonic', 'conversation.ended:' || p || 'done', 'conversation.ended', t, '{"scrubbed":true}', 'processed', 'event', 1, null, null, null),
    ('twilio', 'inbound:' || p || 'sms', 'sms.inbound', null, jsonb_build_object('messaging_service_sid', 'MGq190' || g),
      'processed', 'event', 1, null, null, null);
end $f$;

-- One person who belongs to both businesses.
insert into auth.users (id, email, aud, role, raw_user_meta_data)
  values (pg_temp.u('shared', 'user'), 'q190-shared@synthetic.test', 'authenticated', 'authenticated', '{}');
select pg_temp.seed('A', 1);
select pg_temp.seed('B', 2);

-- ------------------------------------------------------------ case 1: the list of tables
select bag_eq(
  $$select table_name::text from private.tenant_table_groups()$$,
  $$select c.relname::text from pg_catalog.pg_class c
    join pg_catalog.pg_namespace s on s.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
    where s.nspname = 'public' and c.relkind in ('r', 'p')$$,
  'case 1: every public table with a tenant_id is listed exactly once, and nothing else');

-- ------------------------------------------------------------ case 2: privileges
select is((select array_agg(has_function_privilege(r, 'public.tenant_empty_service(uuid, boolean, boolean)', 'execute') order by r)
           from unnest(array['anon', 'authenticated', 'service_role']) r), array[false, false, true],
  'case 2: only the service role can run it');

-- ------------------------------------------------------------ what must be true before the run, so nothing passes for a wrong reason
select is((select coalesce(string_agg(x.g || ':' || l.table_name, ', '), '') from private.tenant_table_groups() l
           cross join (values ('A'), ('B')) x(g)
           where l.table_name not in ('text_consents', 'text_suppressions') and pg_temp.n(l.table_name, pg_temp.u(x.g, 'tenant')) = 0),
  '', 'both businesses have a row in every table');

create temp table convs as select 'q190-A-' || k as conv from unnest(array[
  'plain', 'failed', 'nodur', 'usage', 'refund', 'unbooked', 'refused', 'cut', 'tool', 'intent', 'job', 'visit', 'alert',
  'ibx-tenant', 'ibx-agent', 'ibx-payload']) k;
select is((select count(*)::int from public.deleted_conversations d join convs c on c.conv = d.provider_conversation_id), 0,
  'none of the conversations is remembered yet');
select ok(pg_temp.would_make(pg_temp.u('A', 'tenant'), 'q190-A-ibx-agent') and pg_temp.would_make(pg_temp.u('A', 'tenant'), 'q190-A-tool'),
  'before the run a late snapshot would make a call');
select is((select count(*)::int from public.calls where id = any (pg_temp.kept('A'))
             and num_nonnulls(caller_e164, dialed_e164, transferred_to_e164, summary, audio_object_key, contact_id, follow_up_need) = 7
             and caller_withheld and urgency = 'urgent' and recording_state = 'available' and follow_up_status = 'needs_action'),
  4, 'the calls to be kept hold every field that must be blanked');

insert into saved values
  ('a', pg_temp.snap(pg_temp.u('A', 'tenant'))),
  ('b', pg_temp.snap(pg_temp.u('B', 'tenant'))),
  ('inbox_a', to_jsonb(pg_temp.inbox(array['%:q190-A-%']))),
  ('inbox_b', to_jsonb(pg_temp.inbox(array['%:q190-B-%']))),
  ('inbox_stays', to_jsonb(pg_temp.inbox(pg_temp.untouched_a()))),
  ('kept', pg_temp.kept_columns('A')),
  ('users', (select jsonb_agg(x order by x) from unnest(array[pg_temp.u('A', 'owner'), pg_temp.u('A', 'staffuser'), pg_temp.u('shared', 'user')]) x)),
  ('tables', (select jsonb_object_agg(l.table_name, pg_temp.n(l.table_name, pg_temp.u('A', 'tenant')))
              from private.tenant_table_groups() l where l.grp = 'removed' and pg_temp.n(l.table_name, pg_temp.u('A', 'tenant')) > 0));
create temp table old_audit as select * from public.audit_log where tenant_id = pg_temp.u('A', 'tenant');
create temp table old_marks as select * from public.deleted_conversations where tenant_id = pg_temp.u('A', 'tenant');

-- ------------------------------------------------------------ case 3: count only
insert into saved values ('count', public.tenant_empty_service(pg_temp.u('A', 'tenant')));
select is((select jsonb_build_array(v -> 'ran', v -> 'refused') from saved where k = 'count'), '[false, []]'::jsonb,
  'case 3: a count does not run and refuses nothing');
select is(public.tenant_empty_service(pg_temp.u('A', 'tenant'), null), (select v from saved where k = 'count'),
  'case 24: p_run null only counts');
select is((select v -> 'tables' from saved where k = 'count'), (select v from saved where k = 'tables'),
  'case 3: it counts the rows of every table to remove');
select is((select jsonb_build_array(v -> 'calls_deleted', v -> 'calls_blanked', v -> 'inbox_cleared') from saved where k = 'count'),
  '[3, 6, 6]'::jsonb, 'case 3: calls to delete, calls to blank, queue rows to empty');
-- The last 3 is the shell: the business, its agent, the forward number.
select is((select (v ->> 'total')::bigint from saved where k = 'count'),
  (select sum(value::bigint)::bigint + 3 + 6 + 6 + 3 from saved, jsonb_each_text(v) where k = 'tables'), 'case 3: the total');
select is(pg_temp.snap(pg_temp.u('A', 'tenant')), (select v from saved where k = 'a'), 'case 3: every row of every table is unchanged');
select is(to_jsonb(pg_temp.inbox(array['%:q190-A-%'])), (select v from saved where k = 'inbox_a'), 'case 3: so is every queue row');
select is((select count(*)::int from public.audit_log where action = 'tenant.emptied'), 0, 'case 3: no audit row');
select is((select v -> 'user_ids' from saved where k = 'count'), (select v from saved where k = 'users'),
  'case 15: the count names every member, active or not');

-- ------------------------------------------------------------ the run
insert into saved values ('run', public.tenant_empty_service(pg_temp.u('A', 'tenant'), true));
select is((select v -> 'user_ids' from saved where k = 'run'), (select v from saved where k = 'users'),
  'case 15: the run names every member, active or not');
select is((select v from saved where k = 'run'), (select v || '{"ran": true}' from saved where k = 'count'),
  'the run answers what the count said');

-- case 6
select is((select coalesce(string_agg(l.table_name, ', '), '') from private.tenant_table_groups() l
           where l.grp = 'removed' and pg_temp.n(l.table_name, pg_temp.u('A', 'tenant')) > 0), '',
  'case 6: no table to remove has a row of the business');
select is((select jsonb_object_agg(e.key, e.value) from jsonb_each(pg_temp.snap(pg_temp.u('A', 'tenant'))) e
           join private.tenant_table_groups() l on l.table_name = e.key
           where l.grp = 'untouched' and e.key not in ('audit_log', 'deleted_conversations')),
          (select jsonb_object_agg(e.key, e.value) from saved s, jsonb_each(s.v) e
           join private.tenant_table_groups() l on l.table_name = e.key
           where s.k = 'a' and l.grp = 'untouched' and e.key not in ('audit_log', 'deleted_conversations')),
  'case 6: the untouched tables are the same row for row');
select is_empty($$select * from old_marks except select * from public.deleted_conversations$$,
  'case 6: remembered conversations are only added to');

-- cases 7 and 8
select is((select array_agg(id order by id) from public.calls where tenant_id = pg_temp.u('A', 'tenant')), pg_temp.kept('A'),
  'cases 7 and 8: only the calls with usage, a refund or an unbooked finish stay');
select is(pg_temp.kept_columns('A'), (select v from saved where k = 'kept'),
  'case 7: they keep times, length, status, result and language');
select is((select count(*)::int from public.calls where tenant_id = pg_temp.u('A', 'tenant')
             and num_nonnulls(caller_e164, dialed_e164, transferred_to_e164, summary, audio_object_key, contact_id, follow_up_need) = 0
             and not caller_withheld and urgency = 'normal' and recording_state = 'deleted' and follow_up_status = 'done'), 6,
  'case 7: and every other field is blank');
select is(pg_temp.n('transcript_turns', pg_temp.u('A', 'tenant')) + pg_temp.n('call_recording_outcomes', pg_temp.u('A', 'tenant')), 0::bigint,
  'case 8: no transcript and no recording outcome, of kept calls too');

-- case 9
select is((select coalesce(string_agg(c.conv, ', '), '') from convs c where not exists (
             select 1 from public.deleted_conversations d
             where d.tenant_id = pg_temp.u('A', 'tenant') and d.provider_conversation_id = c.conv)), '',
  'case 9: every conversation is remembered');
select is((select coalesce(string_agg(c.conv, ', '), '') from convs c where public.apply_call_snapshot(pg_temp.u('A', 'tenant'), null, c.conv,
             '{"caller_e164":"+15550194001","status":"completed","summary":"late"}'::jsonb,
             '[{"seq":1,"speaker":"caller","text":"late words"}]'::jsonb, true, now()) is not null), '',
  'case 9: a late snapshot of each answers null');
select is(pg_temp.n('calls', pg_temp.u('A', 'tenant')), 6::bigint, 'case 9: and makes no call');

-- case 10
select is((select count(*)::int from public.webhook_inbox w where w.dedupe_key in (
             'conversation.ended:q190-A-ibx-tenant', 'conversation.ended:q190-A-ibx-agent', 'recording.copy:q190-A-ibx-payload',
             'conversation.analysis:q190-A-plain', 'conversation.transfer:q190-A-tool', 'conversation.ended:q190-A-gone')
             and w.state = 'processed' and w.processed_at is not null
             and num_nonnulls(w.locked_until, w.claim_token, w.last_error) = 0
             and w.payload = jsonb_build_object('event_type', w.event_type, 'scrubbed', true)), 6,
  'case 10: rows found by tenant, agent id, payload tenant and conversation are emptied and closed');
select is((select jsonb_build_array(count(*), pg_temp.inbox(pg_temp.untouched_a())) from public.webhook_inbox
           where dedupe_key like any (pg_temp.untouched_a())),
  (select jsonb_build_array(5, v) from saved where k = 'inbox_stays'),
  'case 10: the Stripe row, the forget jobs and the finished rows are row for row the same');

-- case 11
select is((select jsonb_build_array(name, slug = 'closed-' || replace(id::text, '-', ''), voicemail_number, status, signed_up_by)
           from public.tenants where id = pg_temp.u('A', 'tenant')),
  jsonb_build_array('Closed business', true, null, 'suspended', pg_temp.u('A', 'owner')),
  'case 11: the business has a neutral name and slug, no voicemail number, is still suspended and keeps signed_up_by');
select is((select jsonb_agg(jsonb_build_array(id, name, provider_agent_id, provider_project_name, publishing_release_id))
           from public.agents where tenant_id = pg_temp.u('A', 'tenant')),
  jsonb_build_array(jsonb_build_array(pg_temp.u('A', 'agent'), 'Closed business', 'agent_q190_A', 'Q190 project', null)),
  'case 11: the agent has a neutral name, the same ids and the same project name');
select is((select jsonb_agg(observed_forward_to) from public.receptionist_routing where tenant_id = pg_temp.u('A', 'tenant')),
  '[null]'::jsonb, 'case 11: the routing row stays without a forward number');

-- case 12
select is(pg_temp.snap(pg_temp.u('B', 'tenant')), (select v from saved where k = 'b'), 'case 12: the neighbour is unchanged row for row');
select is(to_jsonb(pg_temp.inbox(array['%:q190-B-%'])), (select v from saved where k = 'inbox_b'), 'case 12: and so are its queue rows');

-- case 23
select is((select jsonb_build_array(
             (select count(*) from public.memberships where tenant_id = b.t and user_id = b.u),
             (select count(*) from public.notification_prefs where tenant_id = b.t and user_id = b.u),
             (select count(*) from public.member_text_phones where tenant_id = b.t and user_id = b.u),
             (select count(*) from public.push_subscriptions where tenant_id = b.t and user_id = b.u),
             (select provider_project_name from public.agents where tenant_id = b.t))
           from (select pg_temp.u('B', 'tenant') as t, pg_temp.u('shared', 'user') as u) b),
  '[1, 4, 1, 1, "Q190 project"]'::jsonb,
  'case 23: the shared member keeps membership, switches, number and device in the neighbour');

-- case 14
select is((select jsonb_agg(jsonb_build_array(tenant_id, actor_user_id, actor_kind, resource_type, resource_id, metadata))
           from public.audit_log where action = 'tenant.emptied'),
  (select jsonb_build_array(jsonb_build_array(pg_temp.u('A', 'tenant'), null, 'service', 'tenant', pg_temp.u('A', 'tenant')::text,
     (v - 'user_ids' - 'refused' - 'ran') || '{"disputes_closed": false}')) from saved where k = 'count'),
  'case 14: one audit row, counts only');
select set_eq(
  format('select a::text from public.audit_log a where tenant_id = %L and action <> %L', pg_temp.u('A', 'tenant'), 'tenant.emptied'),
  'select o::text from old_audit o', 'case 14: older audit rows are unchanged');

-- case 16
select is((select jsonb_agg(jsonb_build_array(c.consent_state, c.recording_state, c.summary, c.caller_e164,
             (select count(*) from public.webhook_inbox w where w.dedupe_key = 'recording.forget:' || c.provider_conversation_id))
             order by c.provider_conversation_id)
           from public.calls c where c.id in (pg_temp.u('A', 'cut'), pg_temp.u('A', 'refused'))),
  '[["refused", "deleted", null, null, 1], ["refused", "deleted", null, null, 1]]'::jsonb,
  'case 16: refused calls are blank, still refused, with one forget job each');

-- case 13
update saved set v = pg_temp.snap(pg_temp.u('A', 'tenant')) where k = 'a';
update saved set v = to_jsonb(pg_temp.inbox(array['%:q190-A-%'])) where k = 'inbox_a';
select is((select jsonb_build_array(r -> 'total', r -> 'refused')
           from public.tenant_empty_service(pg_temp.u('A', 'tenant'), true) r), '[0, []]'::jsonb,
  'case 13: a second run finds nothing');
select is((select r -> 'total' from public.tenant_empty_service(pg_temp.u('A', 'tenant')) r), '0'::jsonb,
  'case 13: and a count after it is 0');
select ok(pg_temp.snap(pg_temp.u('A', 'tenant')) = (select v from saved where k = 'a')
          and to_jsonb(pg_temp.inbox(array['%:q190-A-%'])) = (select v from saved where k = 'inbox_a'),
  'case 13: nothing changed, so no second audit row');

-- case 22 (after case 13: booking writes)
select is((select jsonb_build_array(r -> 'booked', r -> 'adjusted') from public.usage_book_calls(pg_temp.u('A', 'tenant')) r),
  '[1, 0]'::jsonb, 'case 22: the billing job books one call after the run, and adjusts none');
select is((select r -> 'booked' from public.usage_book_calls(pg_temp.u('A', 'tenant')) r), '0'::jsonb, 'case 22: once only');
select is((select jsonb_object_agg(x.k, x.entries) from (
             select k, (select jsonb_agg(e.billable_seconds) from public.usage_entries e where e.call_id = pg_temp.u('A', k)) as entries
             from unnest(array['usage', 'booked', 'refused', 'cut', 'unbooked']) k) x),
  '{"usage": [120], "booked": [120], "refused": [60], "cut": [60], "unbooked": [120]}'::jsonb,
  'case 22: with its own seconds, and no booked call gets a new entry');

-- ------------------------------------------------------------ cases 4, 5 and 19 to 21: small businesses, one reason each
select throws_ok($$select public.tenant_empty_service('00000000-0000-4000-8000-000000000190', true)$$, 'P0002', 'not_found',
  'an unknown business raises not_found');

create function pg_temp.small(g text, p_phone text, p_status public.tenant_status default 'suspended') returns uuid language plpgsql as $f$
declare t uuid := pg_temp.u(g, 'tenant'); ow uuid := pg_temp.u(g, 'owner');
begin
  insert into auth.users (id, email, aud, role, raw_user_meta_data)
    values (ow, 'q190-' || g || '@synthetic.test', 'authenticated', 'authenticated', '{}');
  insert into public.tenants (id, slug, name, status) values (t, 'q190-small-' || g, 'Q190 ' || g || ' (synthetic)', p_status);
  insert into public.memberships (tenant_id, user_id, role) values (t, ow, 'owner');
  insert into public.contacts (tenant_id, name) values (t, 'Small Sam');
  insert into public.member_text_phones (tenant_id, user_id, phone_e164) values (t, ow, p_phone);
  return t;
end $f$;
create function pg_temp.billed(g text, p_status text) returns void language sql as $f$
  insert into public.billing_customers (id, tenant_id, stripe_customer_id)
    values (pg_temp.u(g, 'customer'), pg_temp.u(g, 'tenant'), 'cus_q190' || g);
  insert into public.billing_subscriptions (id, tenant_id, customer_id, stripe_subscription_id, plan_code, status, stripe_updated_at)
    values (pg_temp.u(g, 'sub'), pg_temp.u(g, 'tenant'), pg_temp.u(g, 'customer'), 'sub_q190' || g, 'standard', p_status, now());
$f$;
create function pg_temp.paid(g text, p_disputed boolean) returns void language sql as $f$
  select pg_temp.billed(g, 'canceled');
  insert into public.billing_payments (id, tenant_id, subscription_id, stripe_invoice_id, currency, amount_captured_cents, paid_at, disputed)
    values (pg_temp.u(g, 'payment'), pg_temp.u(g, 'tenant'), pg_temp.u(g, 'sub'), 'in_q190' || g, 'usd', 100, now(), p_disputed);
$f$;
create function pg_temp.attempt(g text) returns jsonb language plpgsql as $f$
declare t uuid := pg_temp.u(g, 'tenant'); v_before jsonb := pg_temp.snap(pg_temp.u(g, 'tenant')); r jsonb;
begin
  r := public.tenant_empty_service(t, true);
  return jsonb_build_object('ran', r -> 'ran', 'refused', r -> 'refused', 'work', (r ->> 'total')::int > 0,
    'unchanged', pg_temp.snap(t) = v_before);
end $f$;
create function pg_temp.no(p_code text) returns jsonb language sql as $f$
  select jsonb_build_object('ran', false, 'refused', jsonb_build_array(p_code), 'work', true, 'unchanged', true)
$f$;

select pg_temp.small('active', '+15550195001', 'active');
select is(pg_temp.attempt('active'), pg_temp.no('not_suspended'), 'case 4: not_suspended');

select pg_temp.small('sub', '+15550195002');
select pg_temp.billed('sub', 'incomplete');
select is(pg_temp.attempt('sub'), pg_temp.no('subscription_live'), 'case 4: subscription_live (incomplete counts)');

select pg_temp.small('refund', '+15550195003');
select pg_temp.paid('refund', false);
insert into public.setup_fee_refunds (tenant_id, payment_id, state, window_ends_at, amount_cents, idempotency_key)
  values (pg_temp.u('refund', 'tenant'), pg_temp.u('refund', 'payment'), 'eligible', now(), 100, 'q190-refund-open');
select is(pg_temp.attempt('refund'), pg_temp.no('refund_open'), 'case 4: refund_open');

select pg_temp.small('dispute', '+15550195004');
select pg_temp.paid('dispute', true);
select is(pg_temp.attempt('dispute'), pg_temp.no('dispute'), 'case 4: dispute');

select pg_temp.small('consent', '+15550195005');
insert into public.text_consents (tenant_id, phone_e164, scope, granted, source, language, script_version)
  values (pg_temp.u('consent', 'tenant'), '+15550195099', 'tenant', true, 'call_verbal', 'en', 'v1');
select is(pg_temp.attempt('consent'), pg_temp.no('text_proof'), 'case 4: text_proof, a consent');

select pg_temp.small('stop', '+15550195006');
insert into public.text_suppressions (tenant_id, scope, phone_e164, reason)
  values (pg_temp.u('stop', 'tenant'), 'tenant', '+15550195099', 'stop');
select is(pg_temp.attempt('stop'), pg_temp.no('text_proof'), 'case 4: text_proof, a suppression');

select pg_temp.small('phoneyes', '+15550195007');
insert into public.text_consents (phone_e164, scope, granted, source, language, script_version)
  values ('+15550195007', 'platform', true, 'settings', 'en', 'v1');
select is(pg_temp.attempt('phoneyes'), pg_temp.no('member_text_proof'), 'case 4: member_text_proof, a consent for a member''s number');

select pg_temp.small('phonestop', '+15550195008');
insert into public.text_suppressions (scope, phone_e164, reason) values ('platform', '+15550195008', 'stop');
select is(pg_temp.attempt('phonestop'), pg_temp.no('member_text_proof'), 'case 4: member_text_proof, a suppression for a member''s number');

select pg_temp.small('useryes', '+15550195009');
insert into public.text_consents (phone_e164, scope, granted, source, user_id, language, script_version)
  values ('+15550195098', 'platform', true, 'settings', pg_temp.u('useryes', 'owner'), 'en', 'v1');
select is(pg_temp.attempt('useryes'), pg_temp.no('member_text_proof'), 'case 4: member_text_proof, a consent by a member''s user id');

-- case 19: a dispute on a later charge, known only from its alert
select pg_temp.small('alerted', '+15550195010');
insert into public.billing_alerts (kind, tenant_id, dedupe_key, result)
  values ('billing_attention', pg_temp.u('alerted', 'tenant'), 'alert:dispute_opened:q190', 'x');
select is(pg_temp.attempt('alerted'), pg_temp.no('dispute'), 'case 19: the alert alone refuses');
select is((select jsonb_build_array(r -> 'ran', r -> 'refused') from public.tenant_empty_service(pg_temp.u('alerted', 'tenant'), true, true) r),
  '[true, []]'::jsonb, 'case 19: and it runs once Stripe closed the dispute');

-- case 20: one refund row, moved through every state (counts only: case 4 showed that a refusal changes nothing)
select pg_temp.small('states', '+15550195011');
select pg_temp.paid('states', false);
insert into public.setup_fee_refunds (tenant_id, payment_id, state, window_ends_at, amount_cents, idempotency_key)
  values (pg_temp.u('states', 'tenant'), pg_temp.u('states', 'payment'), 'eligible', now(), 100, 'q190-refund-states');
create function pg_temp.by_state() returns jsonb language plpgsql as $f$
declare s text; o jsonb := '{}';
begin
  foreach s in array array['eligible', 'proposed', 'approved', 'submitted', 'held', 'failed',
                           'ended_live', 'succeeded', 'canceled', 'not_offered'] loop
    update public.setup_fee_refunds set state = s, hold_reason = case when s = 'held' then 'manual' end
    where tenant_id = pg_temp.u('states', 'tenant');
    o := o || jsonb_build_object(s, public.tenant_empty_service(pg_temp.u('states', 'tenant')) -> 'refused');
  end loop;
  return o;
end $f$;
select is(pg_temp.by_state(), '{"eligible": ["refund_open"], "proposed": ["refund_open"], "approved": ["refund_open"],
  "submitted": ["refund_open"], "held": ["refund_open"], "failed": ["refund_open"],
  "ended_live": [], "succeeded": [], "canceled": [], "not_offered": []}'::jsonb, 'case 20: six states refuse, four pass');

-- case 4 again: every subscription status (the refund of this business is settled now)
create function pg_temp.by_status() returns jsonb language plpgsql as $f$
declare s text; o jsonb := '{}';
begin
  foreach s in array array['trialing', 'active', 'incomplete', 'past_due', 'unpaid', 'paused', 'canceled', 'incomplete_expired'] loop
    update public.billing_subscriptions set status = s where tenant_id = pg_temp.u('states', 'tenant');
    o := o || jsonb_build_object(s, public.tenant_empty_service(pg_temp.u('states', 'tenant')) -> 'refused');
  end loop;
  return o;
end $f$;
select is(pg_temp.by_status(), '{"trialing": ["subscription_live"], "active": ["subscription_live"],
  "incomplete": ["subscription_live"], "past_due": ["subscription_live"], "unpaid": ["subscription_live"],
  "paused": ["subscription_live"], "canceled": [], "incomplete_expired": []}'::jsonb, 'case 4: six subscription statuses refuse, two pass');

-- case 21: a text still in the queue may be a stop
select pg_temp.small('queued', '+15550195012');
insert into public.text_senders (scope, tenant_id, messaging_service_sid, state)
  values ('tenant', pg_temp.u('queued', 'tenant'), 'MGq190queued', 'pending');
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, state)
  values ('twilio', 'inbound:q190-queued-sms', 'sms.inbound', '{"messaging_service_sid":"MGq190queued","body":"STOP"}', 'failed');
insert into saved values ('queued', to_jsonb(pg_temp.inbox(array['inbound:q190-queued-sms'])));
select is(pg_temp.attempt('queued'), pg_temp.no('text_proof'), 'case 21: an open Twilio row refuses');
select is(to_jsonb(pg_temp.inbox(array['inbound:q190-queued-sms'])), (select v from saved where k = 'queued'),
  'case 21: and it is unchanged');

-- case 5
select is((select jsonb_build_array(r -> 'ran', r -> 'refused', pg_temp.n('contacts', pg_temp.u('dispute', 'tenant')))
           from public.tenant_empty_service(pg_temp.u('dispute', 'tenant'), true, true) r), '[true, [], 0]'::jsonb,
  'case 5: a dispute that Stripe closed does not stop the run');
select is((select metadata -> 'disputes_closed' from public.audit_log
           where action = 'tenant.emptied' and tenant_id = pg_temp.u('dispute', 'tenant')), 'true'::jsonb,
  'case 5: and the audit row says so');

select * from finish();
rollback;
