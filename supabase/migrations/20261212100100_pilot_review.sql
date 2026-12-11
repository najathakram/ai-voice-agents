-- S6 B7 | Pilot review: the weekly measurement page for one business, read by a platform admin.
-- Decision: factory/briefs/2026-12-11-s6/decision.md section 5 (Pilot review). Requirements: docs/26-measurement.md
-- ("Platform admin: weekly pilot review per business with every metric above, its definition, n"), docs/18 Gate E.
--
-- Rules kept (RULES.md, L-010, docs/26 principles 2, 3 and 5):
--  * one SECURITY DEFINER function with an empty search_path, gated by `private.is_platform_admin()` (aal2 and a fresh
--    totp sign-in). A caller who is not an active admin, an unknown tenant and a member of the business all answer
--    {error:'not_found'}. Every successful read is audited as `platform.pilot_viewed` in the same transaction, with ids
--    and the week only (no metric value, no typed text);
--  * counts and enums only. The result holds no user id, no name, no email, no call content. There is no drill-down into
--    records (privileged support access is LATER, docs/07-security.md:2);
--  * `call_feedback` and `usage_signals` cells are about people: a cell built from rows of fewer than 3 distinct people
--    (a row whose person has left the business counts as one more person, never as none) is returned as
--    {suppressed:true} with no value and no n. Two more rules stop a hidden cell being worked out from the ones shown:
--      - complementary suppression: the reason cells are published next to their totals, so a hidden part could be
--        recovered as total minus the shown parts. Family A is the four commitment reasons under false_commitments;
--        family B is all seven reasons under correction_rate (A is inside B, so one rule covers both). If any reason cell
--        is hidden, every reason cell is hidden. The calls flagged with a non-commitment reason only are the difference of
--        the two totals (correction_rate minus false_commitments): judged on their own people, and when they are 1 or 2
--        people false_commitments is hidden too;
--      - zeros: a business with fewer than 3 distinct people who raised any flag or signal this week hides every cell of
--        this kind, zeros included (a plain 0 would say which things those few people did not do). With 3 or more people
--        a cell with no rows is a plain 0;
--  * every metric carries its definition, its value and its n (the cases it was counted over). The page decides how a
--    ratio is shown (counts below 20 cases, percentages from 20);
--  * a metric whose source is not built yet is listed under `not_measured` with what it needs. Nothing is estimated;
--  * the week is Monday to Sunday in the business's own time zone. A null week means the last complete week. Metrics whose
--    window is `now` describe the business at the moment of the read and say so.
--
-- Answers:
--   {ok:true, tenant:{id,name,timezone,status}, week:{start,end,current_start,today}, metrics:[...], not_measured:[...]}
--   {error:'not_found'}  not an active platform admin, or no such business
--   {error:'invalid'}    a week that is not a Monday, before 2026-01-01, or later than the current week

-- ---------------------------------------------------------------- one metric cell
create or replace function private.pilot_metric(
  p_key text, p_uc text, p_kind text, p_label text, p_definition text, p_window text,
  p_value bigint, p_n bigint default null, p_suppressed boolean default false)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'key', p_key, 'uc', p_uc, 'kind', p_kind, 'label', p_label, 'definition', p_definition, 'window', p_window,
    'shape', case when p_n is null then 'count' else 'ratio' end,
    'suppressed', p_suppressed,
    'value', case when p_suppressed then null else p_value end,
    'n', case when p_suppressed then null else p_n end)
$$;
revoke all on function private.pilot_metric(text, text, text, text, text, text, bigint, bigint, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------- platform_pilot_review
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
  v_reason_hit boolean;
  v_fc_calls bigint;
  v_fc_hide boolean;
  v_cr_calls bigint;
  v_cr_hide boolean;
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

  -- ---------------------------------------------------------- the people rule, worked out once for every cell below
  -- How many distinct people raised any flag or signal this week. A person who has left (user_id null) counts as one more,
  -- never as none; a withdrawn flag is not counted. Under 3 hides every cell of this kind, zeros included.
  select count(distinct x.user_id) + case when coalesce(bool_or(x.user_id is null), false) then 1 else 0 end
    into v_active_people
  from (
    select f.user_id
    from public.call_feedback f
    join public.calls c on c.tenant_id = f.tenant_id and c.id = f.call_id
    where f.tenant_id = p_tenant_id and f.withdrawn_at is null and c.sort_at >= v_from and c.sort_at < v_to
    union all
    select s.user_id
    from public.usage_signals s
    where s.tenant_id = p_tenant_id and s.created_at >= v_from and s.created_at < v_to
  ) x;
  v_few := v_active_people < 3;

  -- Complementary suppression, family B (all seven reasons; family A, the four commitment reasons, is inside it): does any
  -- reason have rows from fewer than 3 people? Then every reason cell is hidden, so none can be recovered as a total
  -- minus the parts that are shown.
  select coalesce(bool_or(x.n > 0 and x.people < 3), false)
    into v_reason_hit
  from (
    select count(*) as n, count(distinct f.user_id) + case when bool_or(f.user_id is null) then 1 else 0 end as people
    from public.call_feedback f
    join public.calls c on c.tenant_id = f.tenant_id and c.id = f.call_id
    where f.tenant_id = p_tenant_id and f.withdrawn_at is null and c.sort_at >= v_from and c.sort_at < v_to
    group by f.reason
  ) x;

  -- The false commitments: judged on their own people, then on the people of what is left when they are taken away from
  -- the correction rate (the calls flagged with a non-commitment reason only). 1 or 2 people there hides this total too.
  select count(*), count(distinct f.call_id), count(distinct f.user_id) + case when bool_or(f.user_id is null) then 1 else 0 end
    into v_rows, v_fc_calls, v_people
  from public.call_feedback f
  join public.calls c on c.tenant_id = f.tenant_id and c.id = f.call_id
  where f.tenant_id = p_tenant_id and f.withdrawn_at is null and c.sort_at >= v_from and c.sort_at < v_to
    and f.reason in ('wrong_information', 'promised_something', 'wrong_price', 'booking_problem');
  v_fc_hide := v_few or (v_rows > 0 and v_people < 3);
  select count(*), count(distinct f.user_id) + case when bool_or(f.user_id is null) then 1 else 0 end
    into v_rows, v_people
  from public.call_feedback f
  join public.calls c on c.tenant_id = f.tenant_id and c.id = f.call_id
  where f.tenant_id = p_tenant_id and f.withdrawn_at is null and c.sort_at >= v_from and c.sort_at < v_to
    and f.reason not in ('wrong_information', 'promised_something', 'wrong_price', 'booking_problem')
    and not exists (select 1 from public.call_feedback g
                     where g.tenant_id = f.tenant_id and g.call_id = f.call_id and g.withdrawn_at is null
                       and g.reason in ('wrong_information', 'promised_something', 'wrong_price', 'booking_problem'));
  v_fc_hide := v_fc_hide or (v_rows > 0 and v_people < 3);
  -- A hidden false_commitments is a hidden member of the reason family: the four commitment reason cells add up to it, so
  -- shown beside it they would give it back (and, taken from correction_rate, the 1 or 2 person cell it hides). Hide all
  -- seven reason cells with it.
  v_reason_hit := v_reason_hit or v_fc_hide;

  select count(*), count(distinct f.call_id), count(distinct f.user_id) + case when bool_or(f.user_id is null) then 1 else 0 end
    into v_rows, v_cr_calls, v_people
  from public.call_feedback f
  join public.calls c on c.tenant_id = f.tenant_id and c.id = f.call_id
  where f.tenant_id = p_tenant_id and f.withdrawn_at is null and c.sort_at >= v_from and c.sort_at < v_to;
  v_cr_hide := v_few or (v_rows > 0 and v_people < 3);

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

  -- call_feedback: the false commitments and the correction rate (their people rule is worked out above).
  v_m := v_m || jsonb_build_array(
    private.pilot_metric('false_commitments', 'All', 'counter', 'Calls flagged for a false commitment',
      'Calls this week that someone at the business flagged as wrong information, a promise it should not have made, a wrong price or a booking problem. The target is 0.',
      'week', v_fc_calls, null, v_fc_hide),
    private.pilot_metric('correction_rate', 'All', 'counter', 'Calls flagged as wrong',
      'Calls this week that someone at the business flagged with Something was wrong, of all calls recorded this week. This is the counter-measure for the whole product.',
      'week', v_cr_calls, v_received, v_cr_hide));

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
        where a.tenant_id = p_tenant_id and a.external_stale
          and a.status in ('confirmed', 'pending_external', 'reconciliation_required'))),
    private.pilot_metric('visits_external', 'UC12', 'success', 'Visits that are on the calendar',
      'Of the confirmed or completed visits that start this week for people with a connected calendar, those with an event in that calendar.',
      'week',
      (select count(*) from public.appointments a
        where a.tenant_id = p_tenant_id and a.status in ('confirmed', 'completed') and a.starts_at >= v_from and a.starts_at < v_to
          and a.external_event_id is not null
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
      'Of the times a call was marked done this week, the times a call was moved back out of done in the same week.', 'week',
      (select count(*) from public.audit_log al
        where al.tenant_id = p_tenant_id and al.action = 'call.follow_up_status_set' and al.created_at >= v_from and al.created_at < v_to
          and al.metadata ->> 'from' = 'done' and al.metadata ->> 'to' <> 'done'),
      v_done));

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
         and not exists (select 1 from public.transcript_turns tt where tt.tenant_id = c.tenant_id and tt.call_id = c.id)),
      (select count(*) from public.calls c where c.tenant_id = p_tenant_id and c.sort_at >= v_from and c.sort_at < v_to
         and c.status = 'completed' and coalesce(c.ended_at, c.created_at) < v_now - interval '1 hour')),
    private.pilot_metric('exports_run', 'UC21', 'info', 'Calls exports run',
      'Times someone downloaded the calls list this week.', 'week',
      (select count(*) from public.audit_log al
        where al.tenant_id = p_tenant_id and al.action = 'calls.exported' and al.created_at >= v_from and al.created_at < v_to)));

  -- ---------------------------------------------------------- owner flags by reason (one cell each, hidden together)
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
    -- v_reason_hit already holds this reason's own people rule (true when any reason, this one included, is under 3 people)
    -- and the hidden false_commitments (see above).
    v_m := v_m || jsonb_build_array(
      private.pilot_metric('feedback_' || r.k, 'Screens', 'counter', r.l,
        'Calls this week that someone at the business flagged with this reason. Counted for the whole business, never per person.',
        'week', v_flagged, null, v_few or v_reason_hit));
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
        (11, 'subscriptions', 'UC13', 'Active subscriptions and recovered failed payments', 'S5'),
        (12, 'knowledge_publish', 'UC14', 'Days since the last publish', 'S3'),
        (13, 'provisioning', 'UC16', 'Provisioning checklist complete', 'a new record'),
        (14, 'releases', 'UC17', 'Releases with an evaluation run, and rollbacks', 'S3'),
        (15, 'ingest_lag', 'UC18', 'Ingest lag and failed jobs', 'S7'),
        (16, 'duplicates_refused', 'UC19', 'Duplicate events refused', 'a new record'),
        (17, 'deletion_requests', 'UC20', 'Export and deletion requests completed', 'a new record'),
        (18, 'forwarding_mode', 'UC22', 'Forwarding mode and the date it was tested', 'live calls')
      ) as t (ord, k, uc, l, needs)));
end;
$$;
revoke all on function public.platform_pilot_review(uuid, date) from public, anon;
grant execute on function public.platform_pilot_review(uuid, date) to authenticated;
