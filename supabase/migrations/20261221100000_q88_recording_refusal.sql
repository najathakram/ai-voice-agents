-- Q88: a caller's refusal to be recorded is captured and kept (owner ruling 2026-12-21).
--
--  * The decline_recording tool writes a 'recording_refused' conversation intent through recording_refuse_service. It works
--    before the calls row exists (ingest runs after the call).
--  * A refused call keeps its row, times, duration, job, callback and notes. It keeps no transcript, no model summary and no
--    audio. The database enforces that for every writer (ingest, reconcile, replay); the text is still in memory at ingest, so
--    checks that read what the caller said run first.
--  * Refused is final.
--  * Phonic has already recorded the call and cannot be told to stop (docs/contracts/provider-contracts.md): once the call
--    has ended (or its full snapshot is in), one job deletes the conversation there. Its dedupe key is not the copy job's, so
--    deleting a customer (which drops queued copies) does not drop it.

-- ---------------------------------------------------------------- the refusal
alter table public.conversation_intents drop constraint conversation_intents_kind_check;
alter table public.conversation_intents add constraint conversation_intents_kind_check
  check (kind in ('callback', 'urgent', 'text_consent', 'recording_refused'));
create unique index conversation_intents_refused_uidx on public.conversation_intents (tenant_id, provider_conversation_id)
  where kind = 'recording_refused';

-- ---------------------------------------------------------------- what a refused call may keep
create or replace function private.calls_keep_refusal()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_marked boolean := exists (
    select 1 from public.conversation_intents i
    where i.tenant_id = new.tenant_id and i.provider_conversation_id = new.provider_conversation_id
      and i.kind = 'recording_refused');
  v_was boolean := false;
begin
  if tg_op = 'UPDATE' then
    v_was := old.consent_state = 'refused';
  end if;
  if not (v_marked or v_was or new.consent_state = 'refused') then
    return new;
  end if;
  new.consent_state := 'refused';
  new.summary := null;
  -- 'deleted' (a blank row kept for billing, hidden from members) stays as it is.
  if v_marked and new.recording_state <> 'deleted' then
    new.recording_state := 'withheld';
    new.audio_object_key := null;
  end if;
  return new;
end;
$$;
revoke all on function private.calls_keep_refusal() from public, anon, authenticated;
create trigger calls_keep_refusal before insert or update on public.calls
  for each row execute function private.calls_keep_refusal();

create or replace function private.refused_call_has_no_transcript()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.calls c
             where c.id = new.call_id and c.tenant_id = new.tenant_id and c.consent_state = 'refused') then
    return null;
  end if;
  return new;
end;
$$;
revoke all on function private.refused_call_has_no_transcript() from public, anon, authenticated;
create trigger transcript_turns_keep_refusal before insert or update on public.transcript_turns
  for each row execute function private.refused_call_has_no_transcript();

-- ---------------------------------------------------------------- delete it at the phone service
create or replace function private.forget_refused_call()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Ids only. 50 attempts with the queue's backoff (capped at an hour) rides out about two days of provider trouble.
  insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, lane, max_attempts)
  values ('phonic', 'recording.forget:' || new.provider_conversation_id, 'recording.copy',
          jsonb_build_object('tenant_id', new.tenant_id, 'call_id', new.id,
                             'conversation_id', new.provider_conversation_id, 'forget', true),
          'job', 50)
  on conflict (provider, dedupe_key) do nothing;
  return null;
end;
$$;
revoke all on function private.forget_refused_call() from public, anon, authenticated;
-- Not while the call runs (the provider answers 409, and the job would retry). A call that only ever gets a partial record
-- still counts once it has ended.
create trigger calls_forget_refused after insert or update on public.calls
  for each row when (new.consent_state = 'refused' and (new.has_full_snapshot or new.ended_at is not null))
  execute function private.forget_refused_call();

-- ---------------------------------------------------------------- the one writer
-- p_source says who decided, for the audit row: the tool, the after-call word check, or a person in the SQL editor.
create or replace function public.recording_refuse_service(p_tenant_id uuid, p_conversation_id text, p_source text default 'manual')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_call_id uuid;
  v_intent uuid;
begin
  if p_tenant_id is null or p_conversation_id is null or char_length(p_conversation_id) not between 1 and 200
     or p_source is null or p_source not in ('tool', 'words', 'manual') then
    raise exception 'invalid_refusal' using errcode = '22023';
  end if;
  -- The lock apply_call_snapshot takes: a snapshot running now either lands first (cleared below) or sees the refusal.
  perform pg_advisory_xact_lock(hashtextextended('conversation:' || p_conversation_id, 0));
  select c.id into v_call_id from public.calls c
  where c.tenant_id = p_tenant_id and c.provider = 'phonic' and c.provider_conversation_id = p_conversation_id;

  insert into public.conversation_intents (tenant_id, provider_conversation_id, call_id, kind)
  values (p_tenant_id, p_conversation_id, v_call_id, 'recording_refused')
  on conflict (tenant_id, provider_conversation_id) where kind = 'recording_refused' do nothing
  returning id into v_intent;

  if v_call_id is not null then
    update public.calls set consent_state = 'refused' where tenant_id = p_tenant_id and id = v_call_id;
    delete from public.transcript_turns where tenant_id = p_tenant_id and call_id = v_call_id;
  end if;
  if v_intent is not null then
    perform private.write_audit(p_tenant_id, null, 'service', 'call.recording_refused', 'conversation_intent', v_intent,
      jsonb_build_object('source', p_source));
  end if;
end;
$$;
revoke all on function public.recording_refuse_service(uuid, text, text) from public, anon, authenticated;
grant execute on function public.recording_refuse_service(uuid, text, text) to service_role;

-- ---------------------------------------------------------------- the tool
alter table public.tool_calls drop constraint tool_calls_tool_check;
alter table public.tool_calls add constraint tool_calls_tool_check
  check (tool in ('knowledge', 'pricing', 'lead', 'callback', 'emergency', 'check_availability', 'book_visit', 'decline_recording'));

-- Same body as 20261215110000_r2_backend.sql with decline_recording added to the list. Grants are kept by "or replace".
create or replace function public.tool_call_begin_service(
  p_tenant_id uuid, p_conversation_id text, p_tool text, p_request_key text, p_lang text, p_topic text)
returns table (id uuid, existing_result jsonb, is_new boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_id uuid;
begin
  if p_conversation_id is null or char_length(p_conversation_id) not between 1 and 200
     or p_request_key is null or char_length(p_request_key) not between 1 and 200
     or p_tool is null or p_tool not in ('knowledge', 'pricing', 'lead', 'callback', 'emergency', 'check_availability', 'book_visit', 'decline_recording')
     or p_lang is null or p_lang not in ('en', 'es') then
    raise exception 'invalid_tool_call' using errcode = '22023';
  end if;
  insert into public.tool_calls as t (tenant_id, provider_conversation_id, tool, request_key, lang, topic)
  values (p_tenant_id, p_conversation_id, p_tool, p_request_key, p_lang, left(p_topic, 40))
  on conflict (tenant_id, provider_conversation_id, tool, request_key) do nothing
  returning t.id into v_id;
  if v_id is null then
    update public.tool_calls t
    set status = null, reason = null, result = null, duration_ms = null, completed_at = null
    where t.tenant_id = p_tenant_id and t.provider_conversation_id = p_conversation_id
      and t.tool = p_tool and t.request_key = p_request_key
      and t.completed_at is not null
      and (t.status = 'error'
           or (p_tool = 'check_availability' and t.completed_at < now() - interval '60 seconds')
           or (p_tool = 'book_visit' and t.status in ('unavailable', 'needs_info')))
    returning t.id into v_id;
  end if;
  if v_id is not null then
    return query select v_id, null::jsonb, true;
    return;
  end if;
  return query
    select t.id, t.result, false from public.tool_calls t
    where t.tenant_id = p_tenant_id and t.provider_conversation_id = p_conversation_id
      and t.tool = p_tool and t.request_key = p_request_key;
end;
$$;

-- ---------------------------------------------------------------- the pilot review
-- A refused call has no transcript on purpose, so "Finished calls with no transcript" leaves it out. Same body as
-- 20261213060100_pilot_reopened_plain_count.sql otherwise; grants are restated at the end of it.
create or replace function public.platform_pilot_review(p_tenant_id uuid, p_week_start date default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant public.tenants;
  v_now timestamptz := now();
  v_today date;
  v_current date;
  v_week date;
  v_from timestamptz;
  v_to timestamptz;
  v_m jsonb := '[]'::jsonb;
  v_received bigint;
  v_answered bigint;
  v_jobs bigint;
  v_open_jobs bigint;
  v_booked bigint;
  v_callbacks bigint;
  v_done bigint;
  v_rows bigint;
  v_flagged bigint;
  v_people bigint;
  v_active_people bigint;
  v_few boolean;
  v_fc_calls bigint;
  v_cr_calls bigint;
  r record;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null or not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_tenant from public.tenants t where t.id = p_tenant_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;

  -- The week: Monday to Sunday in the business's zone.
  v_today := (v_now at time zone v_tenant.timezone)::date;
  v_current := v_today - (extract(isodow from v_today)::int - 1);
  if p_week_start is null then
    v_week := v_current - 7;
  elsif extract(isodow from p_week_start) <> 1 or p_week_start < date '2026-01-01' or p_week_start > v_current then
    return jsonb_build_object('error', 'invalid');
  else
    v_week := p_week_start;
  end if;
  v_from := v_week::timestamp at time zone v_tenant.timezone;
  v_to := (v_week + 7)::timestamp at time zone v_tenant.timezone;

  -- Shared counts.
  select count(*), count(*) filter (where c.status = 'completed' and c.disposition <> 'spam')
    into v_received, v_answered
  from public.calls c
  where c.tenant_id = p_tenant_id and c.sort_at >= v_from and c.sort_at < v_to;
  select count(*) into v_jobs from public.leads l
  where l.tenant_id = p_tenant_id and l.source_call_id is not null and l.created_at >= v_from and l.created_at < v_to;
  select count(*) into v_open_jobs from public.leads l
  where l.tenant_id = p_tenant_id and l.stage not in ('won', 'lost');
  -- A visit the receptionist made that was ever confirmed (the audit row is the proof, not the current status).
  select count(*) into v_booked from public.appointments a
  where a.tenant_id = p_tenant_id and a.created_by_kind = 'receptionist' and a.created_at >= v_from and a.created_at < v_to
    and exists (select 1 from public.audit_log al where al.tenant_id = p_tenant_id and al.action = 'appointment.confirmed'
                  and al.resource_id = a.id::text);
  select count(*) into v_callbacks from public.calls c
  where c.tenant_id = p_tenant_id and c.sort_at >= v_from and c.sort_at < v_to and c.disposition = 'callback_requested';
  select count(*) into v_done from public.audit_log al
  where al.tenant_id = p_tenant_id and al.action = 'call.follow_up_status_set' and al.created_at >= v_from and al.created_at < v_to
    and al.metadata ->> 'to' = 'done';

  -- ---------------------------------------------------------- the people rule for usage signals, worked out once
  -- How many distinct people raised any signal this week. A person who has left (user_id null) counts as one more, never
  -- as none. Under 3 hides every signal cell, zeros included.
  select count(distinct s.user_id) + case when coalesce(bool_or(s.user_id is null), false) then 1 else 0 end
    into v_active_people
  from public.usage_signals s
  where s.tenant_id = p_tenant_id and s.created_at >= v_from and s.created_at < v_to;
  v_few := v_active_people < 3;

  -- Calls flagged by someone at the business: false commitments are the four commitment reasons; the correction rate is any.
  select count(distinct f.call_id) filter (where f.reason in ('wrong_information', 'promised_something', 'wrong_price', 'booking_problem')),
         count(distinct f.call_id)
    into v_fc_calls, v_cr_calls
  from public.call_feedback f
  join public.calls c on c.tenant_id = f.tenant_id and c.id = f.call_id
  where f.tenant_id = p_tenant_id and f.withdrawn_at is null and c.sort_at >= v_from and c.sort_at < v_to;

  -- ---------------------------------------------------------- the product goal and its counter
  v_m := v_m || jsonb_build_array(
    private.pilot_metric('calls_answered', 'UC01', 'success', 'Calls answered',
      'Calls that finished and were not spam, of all calls we recorded this week. A call that never reached us (carrier side) is not visible to us.',
      'week', v_answered, v_received),
    private.pilot_metric('verified_outcomes', 'All', 'success', 'Answered calls with a verified outcome',
      'Answered calls that ended in a confirmed visit, a job, or a recorded callback, read from our own records. What the receptionist says about a call is never counted as an outcome.',
      'week',
      (select count(*) from public.calls c
        where c.tenant_id = p_tenant_id and c.sort_at >= v_from and c.sort_at < v_to
          and c.status = 'completed' and c.disposition <> 'spam'
          and (c.disposition = 'callback_requested'
               or exists (select 1 from public.leads l where l.tenant_id = c.tenant_id and l.source_call_id = c.id)
               or exists (select 1 from public.appointments a where a.tenant_id = c.tenant_id and a.source_call_id = c.id
                            and a.status in ('confirmed', 'completed')))),
      v_answered));

  -- call_feedback: the false commitments and the correction rate (call counts, no people rule).
  v_m := v_m || jsonb_build_array(
    private.pilot_metric('false_commitments', 'All', 'counter', 'Calls flagged for a false commitment',
      'Calls this week that someone at the business flagged as wrong information, a promise it should not have made, a wrong price or a booking problem. The target is 0.',
      'week', v_fc_calls),
    private.pilot_metric('correction_rate', 'All', 'counter', 'Calls flagged as wrong',
      'Calls this week that someone at the business flagged with Something was wrong, of all calls recorded this week. This is the counter-measure for the whole product.',
      'week', v_cr_calls, v_received));

  -- ---------------------------------------------------------- UC01 reach, UC03 and UC11 jobs
  v_m := v_m || jsonb_build_array(
    private.pilot_metric('abandoned_fast', 'UC01', 'counter', 'Calls under 10 seconds',
      'Calls this week that lasted under 10 seconds, of all calls recorded. A caller who gave up at once.',
      'week',
      (select count(*) from public.calls c where c.tenant_id = p_tenant_id and c.sort_at >= v_from and c.sort_at < v_to
         and c.duration_seconds is not null and c.duration_seconds < 10),
      v_received),
    private.pilot_metric('jobs_from_calls', 'UC03', 'success', 'Jobs from calls',
      'Jobs created this week that have a call as their source.', 'week', v_jobs),
    private.pilot_metric('jobs_complete', 'UC03', 'success', 'Jobs with enough detail to act on',
      'Of the jobs from calls this week, those with the work described, a site address and a callback number.',
      'week',
      (select count(*) from public.leads l
        where l.tenant_id = p_tenant_id and l.source_call_id is not null and l.created_at >= v_from and l.created_at < v_to
          and nullif(btrim(l.scope), '') is not null and nullif(btrim(l.site_address), '') is not null
          and exists (select 1 from public.contacts k where k.tenant_id = l.tenant_id and k.id = l.contact_id and k.phone_e164 is not null)),
      v_jobs),
    private.pilot_metric('jobs_won', 'UC11', 'success', 'Jobs from calls that were won',
      'Of the jobs created from calls this week, those now marked won.', 'week',
      (select count(*) from public.leads l
        where l.tenant_id = p_tenant_id and l.source_call_id is not null and l.created_at >= v_from and l.created_at < v_to
          and l.stage = 'won'),
      v_jobs),
    private.pilot_metric('stage_changes', 'UC11', 'info', 'Job stage changes',
      'Times a job moved to another stage this week, for the whole business.', 'week',
      (select count(*) from public.contact_events e
        where e.tenant_id = p_tenant_id and e.kind = 'stage_changed' and e.deleted_at is null
          and e.created_at >= v_from and e.created_at < v_to)),
    private.pilot_metric('jobs_overdue_next_step', 'UC11', 'counter', 'Open jobs with an overdue next step',
      'Right now: open jobs whose next step was due before today, of all open jobs.', 'now',
      (select count(*) from public.leads l
        where l.tenant_id = p_tenant_id and l.stage not in ('won', 'lost') and l.next_step_due is not null and l.next_step_due < v_today),
      v_open_jobs),
    private.pilot_metric('jobs_no_next_step', 'UC11', 'counter', 'Open jobs with no next step for 7 days',
      'Right now: open jobs created more than 7 days ago that have no next step, of all open jobs.', 'now',
      (select count(*) from public.leads l
        where l.tenant_id = p_tenant_id and l.stage not in ('won', 'lost') and l.next_step is null
          and l.created_at < v_now - interval '7 days'),
      v_open_jobs));

  -- ---------------------------------------------------------- UC05, UC06, UC12 visits
  v_m := v_m || jsonb_build_array(
    private.pilot_metric('visits_confirmed', 'UC05', 'success', 'Visits the receptionist booked',
      'Visits the receptionist created this week that were confirmed in the calendar. A visit that is only pending is not counted. The calls that asked to book are not measured yet.',
      'week', v_booked),
    private.pilot_metric('visits_cancelled_48h', 'UC05', 'counter', 'Booked visits cancelled within 48 hours',
      'Of the visits the receptionist booked this week, those cancelled within 48 hours of being created.', 'week',
      (select count(*) from public.appointments a
        where a.tenant_id = p_tenant_id and a.created_by_kind = 'receptionist' and a.created_at >= v_from and a.created_at < v_to
          and exists (select 1 from public.audit_log al where al.tenant_id = p_tenant_id and al.action = 'appointment.confirmed'
                        and al.resource_id = a.id::text)
          and exists (select 1 from public.audit_log al where al.tenant_id = p_tenant_id and al.action = 'appointment.cancelled'
                        and al.resource_id = a.id::text and al.created_at <= a.created_at + interval '48 hours')),
      v_booked),
    private.pilot_metric('visits_no_show', 'UC05', 'counter', 'Booked visits marked did not happen',
      'Of the visits the receptionist booked this week, those marked as not happening.', 'week',
      (select count(*) from public.appointments a
        where a.tenant_id = p_tenant_id and a.created_by_kind = 'receptionist' and a.created_at >= v_from and a.created_at < v_to
          and a.status = 'no_show'
          and exists (select 1 from public.audit_log al where al.tenant_id = p_tenant_id and al.action = 'appointment.confirmed'
                        and al.resource_id = a.id::text)),
      v_booked),
    private.pilot_metric('visits_pending_1h', 'UC05', 'counter', 'Visits pending for over an hour',
      'Right now: visits still waiting for the calendar to confirm, last changed over an hour ago.', 'now',
      (select count(*) from public.appointments a
        where a.tenant_id = p_tenant_id and a.status = 'pending_external' and a.updated_at < v_now - interval '1 hour')),
    private.pilot_metric('reconciliation_waiting', 'UC06', 'counter', 'Visits that need a person to fix',
      'Right now: visits where the calendar and the app disagree and nobody has settled it.', 'now',
      (select count(*) from public.appointments a where a.tenant_id = p_tenant_id and a.status = 'reconciliation_required')),
    private.pilot_metric('reconciliation_oldest_hours', 'UC06', 'counter', 'Oldest visit waiting to be fixed, in hours',
      'Right now: whole hours since the oldest visit that needs a person was last changed. 0 when none are waiting.', 'now',
      (select coalesce(floor(extract(epoch from (v_now - min(a.updated_at))) / 3600), 0)::bigint
         from public.appointments a where a.tenant_id = p_tenant_id and a.status = 'reconciliation_required')),
    private.pilot_metric('visits_stale_external', 'UC06', 'counter', 'Visits the calendar could not be told about',
      'Right now: live visits whose outside calendar could not be updated because its connection is gone.', 'now',
      (select count(*) from public.appointments a
        where a.tenant_id = p_tenant_id and a.sync_problem = 'stale'
          and a.status in ('confirmed', 'pending_external', 'reconciliation_required'))),
    private.pilot_metric('visits_external', 'UC12', 'success', 'Visits that are on the calendar',
      'Of the confirmed or completed visits that start this week for people with a connected calendar, those with an event in that calendar.',
      'week',
      (select count(*) from public.appointments a
        where a.tenant_id = p_tenant_id and a.status in ('confirmed', 'completed') and a.starts_at >= v_from and a.starts_at < v_to
          and public.appointment_calendar_state(a) = 'synced'
          and exists (select 1 from public.calendar_connections cc
                       where cc.tenant_id = a.tenant_id and cc.staff_id = a.staff_id and cc.status = 'connected')),
      (select count(*) from public.appointments a
        where a.tenant_id = p_tenant_id and a.status in ('confirmed', 'completed') and a.starts_at >= v_from and a.starts_at < v_to
          and exists (select 1 from public.calendar_connections cc
                       where cc.tenant_id = a.tenant_id and cc.staff_id = a.staff_id and cc.status = 'connected'))));

  -- ---------------------------------------------------------- UC07 callbacks and transfers, UC10 review
  v_m := v_m || jsonb_build_array(
    private.pilot_metric('callbacks_recorded', 'UC07', 'success', 'Callbacks recorded',
      'Calls this week that ended with a callback request.', 'week', v_callbacks),
    private.pilot_metric('transfers_attempted', 'UC07', 'info', 'Transfers attempted',
      'Calls this week where a transfer was attempted. The provider does not say whether it connected.', 'week',
      (select count(*) from public.calls c where c.tenant_id = p_tenant_id and c.sort_at >= v_from and c.sort_at < v_to
         and c.disposition = 'transferred')),
    private.pilot_metric('callbacks_not_acted', 'UC07', 'counter', 'Callbacks not marked done after a day',
      'Of the callback calls this week that are more than 24 hours old, those not marked done. A business day is not modelled yet, so this uses 24 hours.',
      'week',
      (select count(*) from public.calls c where c.tenant_id = p_tenant_id and c.sort_at >= v_from and c.sort_at < v_to
         and c.disposition = 'callback_requested' and c.sort_at < v_now - interval '24 hours' and c.follow_up_status <> 'done'),
      (select count(*) from public.calls c where c.tenant_id = p_tenant_id and c.sort_at >= v_from and c.sort_at < v_to
         and c.disposition = 'callback_requested' and c.sort_at < v_now - interval '24 hours')),
    private.pilot_metric('marked_done', 'UC10', 'info', 'Calls marked done',
      'Times a call was marked done this week, for the whole business.', 'week', v_done),
    private.pilot_metric('reopened_after_done', 'UC10', 'counter', 'Calls set back from done',
      'Times a call was moved back out of done this week, whichever week it was marked done in.', 'week',
      (select count(*) from public.audit_log al
        where al.tenant_id = p_tenant_id and al.action = 'call.follow_up_status_set' and al.created_at >= v_from and al.created_at < v_to
          and al.metadata ->> 'from' = 'done' and al.metadata ->> 'to' <> 'done')));

  -- ---------------------------------------------------------- UC15, UC18, UC19, UC21 running the system
  v_m := v_m || jsonb_build_array(
    private.pilot_metric('invites_stale', 'UC15', 'counter', 'Invitations unanswered after 7 days',
      'Right now: invitations sent more than 7 days ago that were neither accepted nor withdrawn.', 'now',
      (select count(*) from public.invitations i
        where i.tenant_id = p_tenant_id and i.accepted_at is null and i.revoked_at is null and i.created_at < v_now - interval '7 days')),
    private.pilot_metric('inbox_failed', 'UC19', 'counter', 'Call events that failed to process',
      'Right now: events from the voice provider for this business that failed or were given up on.', 'now',
      (select count(*) from public.webhook_inbox w where w.tenant_id = p_tenant_id and w.state in ('failed', 'dead'))),
    private.pilot_metric('calls_no_snapshot', 'UC19', 'counter', 'Calls without a full record after an hour',
      'Calls this week older than an hour that still have no full snapshot from the provider, of all calls recorded.', 'week',
      (select count(*) from public.calls c where c.tenant_id = p_tenant_id and c.sort_at >= v_from and c.sort_at < v_to
         and c.created_at < v_now - interval '1 hour' and not c.has_full_snapshot),
      v_received),
    private.pilot_metric('calls_no_transcript', 'UC18', 'counter', 'Finished calls with no transcript after an hour',
      'Of the calls this week that finished more than an hour ago, those with no transcript.', 'week',
      (select count(*) from public.calls c where c.tenant_id = p_tenant_id and c.sort_at >= v_from and c.sort_at < v_to
         and c.status = 'completed' and coalesce(c.ended_at, c.created_at) < v_now - interval '1 hour'
         and c.consent_state is distinct from 'refused'
         and not exists (select 1 from public.transcript_turns tt where tt.tenant_id = c.tenant_id and tt.call_id = c.id)),
      (select count(*) from public.calls c where c.tenant_id = p_tenant_id and c.sort_at >= v_from and c.sort_at < v_to
         and c.status = 'completed' and coalesce(c.ended_at, c.created_at) < v_now - interval '1 hour'
         and c.consent_state is distinct from 'refused')),
    private.pilot_metric('exports_run', 'UC21', 'info', 'Calls exports run',
      'Times someone downloaded the calls list this week.', 'week',
      (select count(*) from public.audit_log al
        where al.tenant_id = p_tenant_id and al.action = 'calls.exported' and al.created_at >= v_from and al.created_at < v_to)));

  -- ---------------------------------------------------------- owner flags by reason (one cell each)
  for r in
    select * from (values
      (1, 'wrong_information', 'Flags: wrong information'),
      (2, 'promised_something', 'Flags: promised something'),
      (3, 'wrong_price', 'Flags: wrong price'),
      (4, 'booking_problem', 'Flags: booking problem'),
      (5, 'should_have_transferred', 'Flags: should have transferred'),
      (6, 'hard_to_understand', 'Flags: hard to understand'),
      (7, 'other', 'Flags: other')) as t (ord, k, l)
    order by t.ord
  loop
    select count(distinct f.call_id) into v_flagged
    from public.call_feedback f
    join public.calls c on c.tenant_id = f.tenant_id and c.id = f.call_id
    where f.tenant_id = p_tenant_id and f.withdrawn_at is null and c.sort_at >= v_from and c.sort_at < v_to and f.reason = r.k;
    v_m := v_m || jsonb_build_array(
      private.pilot_metric('feedback_' || r.k, 'Screens', 'counter', r.l,
        'Calls this week that someone at the business flagged with this reason. Counted for the whole business, never per person.',
        'week', v_flagged));
  end loop;

  -- ---------------------------------------------------------- usage signals (one cell each; no total is published beside them)
  for r in
    select * from (values
      (1, 'undo_used', 'Undo used'),
      (2, 'undo_refused', 'Undo refused'),
      (3, 'save_failed', 'Saves that failed')) as t (ord, k, l)
    order by t.ord
  loop
    select count(*), count(distinct s.user_id) + case when bool_or(s.user_id is null) then 1 else 0 end
      into v_rows, v_people
    from public.usage_signals s
    where s.tenant_id = p_tenant_id and s.signal = r.k and s.created_at >= v_from and s.created_at < v_to;
    v_m := v_m || jsonb_build_array(
      private.pilot_metric('signal_' || r.k, 'Screens', 'counter', r.l,
        'Times this happened in the app this week, for the whole business. Never shown per person.',
        'week', v_rows, null, v_few or (v_rows > 0 and v_people < 3)));
  end loop;

  perform private.write_audit(p_tenant_id, v_uid, 'platform_admin', 'platform.pilot_viewed', 'tenant', p_tenant_id,
    jsonb_build_object('week_start', v_week));

  return jsonb_build_object(
    'ok', true,
    'tenant', jsonb_build_object('id', v_tenant.id, 'name', v_tenant.name, 'timezone', v_tenant.timezone, 'status', v_tenant.status),
    'week', jsonb_build_object('start', v_week, 'end', v_week + 6, 'current_start', v_current, 'today', v_today),
    'metrics', v_m,
    'not_measured', (
      select coalesce(jsonb_agg(jsonb_build_object('key', t.k, 'uc', t.uc, 'label', t.l, 'needs', t.needs) order by t.ord), '[]'::jsonb)
      from (values
        (1, 'carrier_side', 'UC01', 'Calls that never reached us', 'live calls'),
        (2, 'knowledge_answered', 'UC02', 'Answers given from approved facts', 'S3'),
        (3, 'unanswered_topics', 'UC02', 'Topics the receptionist could not answer', 'S3'),
        (4, 'intake_hangups', 'UC03', 'Callers who hung up during intake', 'S3'),
        (5, 'price_answers', 'UC04', 'Price answers and honest no-price answers', 'S3'),
        (6, 'booking_asks', 'UC05', 'Booked visits of calls that asked to book', 'S3'),
        (7, 'changes_applied', 'UC06', 'Changes applied of changes requested', 'S3'),
        (8, 'urgent_callbacks', 'UC09', 'Urgent callbacks and time to owner action', 'S3 and S4'),
        (9, 'time_to_first_open', 'UC10', 'Time from the end of a call to the first open', 'a new record'),
        (10, 'done_in_a_day', 'UC10', 'Calls that needed you and were done within a business day', 'a new record'),
        (12, 'knowledge_publish', 'UC14', 'Days since the last publish', 'S3'),
        (13, 'provisioning', 'UC16', 'Provisioning checklist complete', 'a new record'),
        (14, 'releases', 'UC17', 'Releases with an evaluation run, and rollbacks', 'S3'),
        (16, 'duplicates_refused', 'UC19', 'Duplicate events refused', 'a new record'),
        (17, 'deletion_requests', 'UC20', 'Export and deletion requests completed', 'a new record'),
        (18, 'forwarding_mode', 'UC22', 'Forwarding mode and the date it was tested', 'live calls')
      ) as t (ord, k, uc, l, needs)));
end;
$$;
revoke all on function public.platform_pilot_review(uuid, date) from public, anon;
grant execute on function public.platform_pilot_review(uuid, date) to authenticated;
