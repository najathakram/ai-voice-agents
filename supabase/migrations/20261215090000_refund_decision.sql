-- Q51 | The setup fee refund is decided by a person on today's facts (decision 2026-12-15, ruling 1, option A2b).
-- Forward only; earlier migrations are not edited. The number 20261215080000 named in the brief was already taken.
--  * private.first_real_call_candidates is the one home of the truth table; private.first_real_call answers only
--    none or unknown (never "live": a person names the real call) plus the facts key a decision must carry.
--  * Moves added, all platform admin only (a fresh code) and none of them in refund_transition_allowed, so the job can
--    never make them: billing_confirm_first_call, billing_reopen_refund, billing_approve_refund(id, from, facts key).
--  * platform_refund_review: what the admin card shows. No caller number, summary or transcript.
--  * A new owner notice kind, setup_fee_refund_closed (the copy of 20261213070000 with one kind added).
-- Not covered by a column that does not exist yet: "Details removed" reads recording_state = 'deleted' only; Q58 adds
-- content_removed_at and must add it to the label below.

-- ---------------------------------------------------------------- the truth table
-- One row per call that is a candidate or undecided. W = the window end, M = min_real_call_seconds. A call at or after W,
-- spam (no writer today), a call shorter than M, and a finished call of a business with no refund row are ignored.
create or replace function private.first_real_call_candidates(p_tenant_id uuid)
returns table (call_id uuid, class text, labels text[], sort_at timestamptz, duration_seconds integer, disposition text)
language sql
stable
security definer
set search_path = ''
as $$
  with r as (
    select f.window_ends_at as w, y.paid_at, p.min_real_call_seconds as m
    from public.setup_fee_refunds f
    join public.billing_payments y on y.id = f.payment_id and y.tenant_id = f.tenant_id
    join public.billing_subscriptions s on s.id = y.subscription_id
    join public.billing_plans p on p.code = s.plan_code
    where f.tenant_id = p_tenant_id),
  own as (
    select n.public_number as e from public.phone_numbers n where n.tenant_id = p_tenant_id
    union select n.forwarding_did from public.phone_numbers n where n.tenant_id = p_tenant_id and n.forwarding_did is not null
    union select d.phone_e164 from public.transfer_destinations d where d.tenant_id = p_tenant_id
    union select t.voicemail_number from public.tenants t where t.id = p_tenant_id and t.voicemail_number is not null),
  k as (
    select c.id, c.sort_at, c.duration_seconds, c.disposition, c.started_at, r.paid_at,
           c.caller_e164, c.caller_withheld, c.dialed_e164, c.recording_state,
           case
             when c.disposition = 'spam' then 'ignored'
             when c.status = 'in_progress' then 'undecided'
             when c.started_at is null or c.duration_seconds is null then 'undecided'
             when c.duration_seconds < r.m then 'ignored'
             when c.status = 'failed' then 'undecided'
             else 'candidate'
           end as cls
    from public.calls c, r
    where c.tenant_id = p_tenant_id and c.sort_at < r.w)
  select k.id, k.cls,
         array_remove(array[
           case when k.caller_withheld or k.caller_e164 is null then 'no_caller_id' end,
           case when k.caller_e164 in (select e from own) then 'own_number' end,
           case when k.started_at < k.paid_at then 'before_payment' end,
           case when k.recording_state = 'deleted' then 'details_removed' end,
           case when k.dialed_e164 is null then 'no_number_dialled' end], null),
         k.sort_at, k.duration_seconds, k.disposition
  from k
  where k.cls <> 'ignored';
$$;

-- none: nothing to look at and the record is complete. unknown: everything else. "live" is never answered.
-- Complete: no unprocessed Phonic inbox row of this business since payment, and every agent project has a reconcile cursor
-- at or after the window end. facts_key changes when a call arrives, changes or goes, or the amount changes.
create or replace function private.first_real_call(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r public.setup_fee_refunds;
  v_paid timestamptz;
  v_cand uuid[];
  v_und uuid[];
  v_del integer;
  v_complete boolean;
  v_result text;
begin
  select f.* into r from public.setup_fee_refunds f where f.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('result', 'unknown');
  end if;
  select y.paid_at into v_paid from public.billing_payments y where y.id = r.payment_id;
  select coalesce(array_agg(x.call_id order by x.sort_at, x.call_id) filter (where x.class = 'candidate'), '{}'),
         coalesce(array_agg(x.call_id order by x.sort_at, x.call_id) filter (where x.class = 'undecided'), '{}')
    into v_cand, v_und
  from private.first_real_call_candidates(p_tenant_id) x;
  select count(*)::int into v_del
  from public.deleted_conversations d
  where d.tenant_id = p_tenant_id
    and not exists (select 1 from public.calls c where c.provider = d.provider and c.provider_conversation_id = d.provider_conversation_id);
  v_complete := not exists (select 1 from public.webhook_inbox w
                            where w.provider = 'phonic' and w.tenant_id = p_tenant_id and w.state <> 'processed' and w.received_at >= v_paid)
    and not exists (select 1 from public.agents a
                    where a.tenant_id = p_tenant_id
                      and not exists (select 1 from public.provider_sync_state s
                                      where s.provider = 'phonic' and s.scope = 'conversations:' || a.provider_project_id
                                        and s.cursor_at >= r.window_ends_at));
  v_result := case when cardinality(v_cand) = 0 and cardinality(v_und) = 0 and v_del = 0 and v_complete then 'none' else 'unknown' end;
  return jsonb_build_object('result', v_result, 'candidates', to_jsonb(v_cand), 'undecided', to_jsonb(v_und), 'deleted', v_del,
    'complete', v_complete,
    'facts_key', md5(concat_ws('|', v_result, array_to_string(v_cand, ','), array_to_string(v_und, ','), v_del, r.amount_cents)));
end;
$$;

revoke all on function private.first_real_call_candidates(uuid) from public, anon, authenticated;
grant execute on function private.first_real_call_candidates(uuid) to service_role;

-- ---------------------------------------------------------------- the moves (platform admin, fresh code)
-- Lock order: the customer row (billing_lock), then the refund row. A false answer means the screen was stale.
create or replace function public.billing_confirm_first_call(p_id uuid, p_from text, p_call_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  r public.setup_fee_refunds;
  v_settle integer;
begin
  if v_uid is null or not private.is_platform_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_id is null or p_call_id is null or p_from is null or p_from not in ('proposed', 'held') then
    raise exception 'invalid confirmation' using errcode = '22023';
  end if;
  select x.tenant_id into v_tenant from public.setup_fee_refunds x where x.id = p_id;
  if not found then
    return false;
  end if;
  if not private.billing_lock(v_tenant) then
    return false;
  end if;
  select x.* into r from public.setup_fee_refunds x where x.id = p_id for update;
  if r.state <> p_from then
    return false;
  end if;
  select p.settle_hours into v_settle
  from public.billing_plans p
  join public.billing_subscriptions s on s.plan_code = p.code
  join public.billing_payments y on y.subscription_id = s.id
  where y.id = r.payment_id;
  if now() < r.window_ends_at + make_interval(hours => coalesce(v_settle, 0)) then
    return false;
  end if;
  if not exists (select 1 from private.first_real_call_candidates(r.tenant_id) x where x.call_id = p_call_id and x.class = 'candidate') then
    return false;
  end if;
  update public.setup_fee_refunds
  set state = 'ended_live', hold_reason = null, first_real_call_id = p_call_id, decided_by = v_uid, decided_at = now()
  where id = r.id;
  perform private.billing_audit(r.tenant_id, v_uid, 'platform_admin', 'billing.refund_first_call_confirmed', 'setup_fee_refund',
    r.id::text, jsonb_build_object('from', p_from, 'to', 'ended_live', 'call_id', p_call_id));
  return true;
end;
$$;

-- Same as 20261212050000 plus the facts key the screen showed: a call that arrived, changed or went, or a changed amount, gives false.
drop function public.billing_approve_refund(uuid, text);
create function public.billing_approve_refund(p_id uuid, p_from text, p_facts_key text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  r public.setup_fee_refunds;
begin
  if v_uid is null or not private.is_platform_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_id is null or p_from is null or p_from not in ('proposed', 'failed') or p_facts_key is null then
    raise exception 'invalid approval' using errcode = '22023';
  end if;
  select x.tenant_id into v_tenant from public.setup_fee_refunds x where x.id = p_id;
  if not found then
    return false;
  end if;
  if not private.billing_lock(v_tenant) then
    return false;
  end if;
  select x.* into r from public.setup_fee_refunds x where x.id = p_id for update;
  if r.state <> p_from or private.first_real_call(r.tenant_id) ->> 'facts_key' is distinct from p_facts_key then
    return false;
  end if;
  update public.setup_fee_refunds
  set state = 'approved', hold_reason = null, decided_by = v_uid, decided_at = now(),
      -- A retry after a failure must make a NEW refund: forget the failed one so its events can never move this row.
      stripe_refund_id = case when p_from = 'failed' then null else stripe_refund_id end
  where id = r.id;
  perform private.billing_audit(r.tenant_id, v_uid, 'platform_admin', 'billing.refund_approved', 'setup_fee_refund',
    r.id::text, jsonb_build_object('from', p_from, 'to', 'approved'));
  return true;
end;
$$;

-- "Check again": a wrong "no refund" or a wrong close is undone until a refund is submitted. The row goes back to eligible
-- (a disputed payment, a refund already made or an amount of 0 goes to held instead) with the decision's fields cleared;
-- the job proposes it again with a new key.
create or replace function public.billing_reopen_refund(p_id uuid, p_from text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  r public.setup_fee_refunds;
  v_pay public.billing_payments;
  v_to text;
  v_hold text;
begin
  if v_uid is null or not private.is_platform_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_id is null or p_from is null or p_from not in ('ended_live', 'canceled') then
    raise exception 'invalid reopen' using errcode = '22023';
  end if;
  select x.tenant_id into v_tenant from public.setup_fee_refunds x where x.id = p_id;
  if not found then
    return false;
  end if;
  if not private.billing_lock(v_tenant) then
    return false;
  end if;
  select x.* into r from public.setup_fee_refunds x where x.id = p_id for update;
  if r.state <> p_from then
    return false;
  end if;
  select y.* into v_pay from public.billing_payments y where y.id = r.payment_id and y.tenant_id = r.tenant_id for update;
  v_hold := case when v_pay.disputed then 'disputed' when v_pay.amount_refunded_cents > 0 then 'already_refunded'
                 when r.amount_cents = 0 then 'manual' end;
  v_to := case when v_hold is null then 'eligible' else 'held' end;
  update public.setup_fee_refunds
  set state = v_to, hold_reason = v_hold, first_real_call_id = null, stripe_refund_id = null, proposed_at = null,
      decided_by = null, decided_at = null, evidence = '{}'::jsonb
  where id = r.id;
  perform private.billing_audit(r.tenant_id, v_uid, 'platform_admin', 'billing.refund_reopened', 'setup_fee_refund',
    r.id::text, jsonb_build_object('from', p_from, 'to', v_to));
  return true;
end;
$$;

revoke all on function public.billing_confirm_first_call(uuid, text, uuid) from public, anon;
revoke all on function public.billing_approve_refund(uuid, text, text) from public, anon;
revoke all on function public.billing_reopen_refund(uuid, text) from public, anon;
grant execute on function public.billing_confirm_first_call(uuid, text, uuid) to authenticated;
grant execute on function public.billing_approve_refund(uuid, text, text) to authenticated;
grant execute on function public.billing_reopen_refund(uuid, text) to authenticated;

-- ---------------------------------------------------------------- what the admin card reads (today's facts, no caller data)
create or replace function public.platform_refund_review(p_tenant_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  r public.setup_fee_refunds;
  v_paid timestamptz;
  v_answer jsonb;
  v_calls jsonb;
  v_checked timestamptz;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  select f.* into r from public.setup_fee_refunds f where f.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select y.paid_at into v_paid from public.billing_payments y where y.id = r.payment_id;
  v_answer := private.first_real_call(p_tenant_id);
  select coalesce(jsonb_agg(jsonb_build_object('id', x.call_id, 'started_at', x.sort_at, 'seconds', x.duration_seconds,
                                               'disposition', x.disposition, 'labels', to_jsonb(x.labels)) order by x.sort_at, x.call_id), '[]'::jsonb)
    into v_calls
  from (select * from private.first_real_call_candidates(p_tenant_id) c where c.class = 'candidate' order by c.sort_at, c.call_id limit 20) x;
  select max(s.cursor_at) into v_checked
  from public.provider_sync_state s
  join public.agents a on s.scope = 'conversations:' || a.provider_project_id
  where s.provider = 'phonic' and a.tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'platform_admin', 'platform.refund_review_viewed', 'setup_fee_refund', r.id, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'id', r.id, 'state', r.state, 'hold_reason', r.hold_reason, 'amount_cents', r.amount_cents,
    'amount_source', r.amount_source, 'paid_at', v_paid, 'window_ends_at', r.window_ends_at, 'decided_at', r.decided_at,
    'first_real_call_id', r.first_real_call_id,
    'first_real_call_at', (select c.sort_at from public.calls c where c.id = r.first_real_call_id and c.tenant_id = r.tenant_id),
    'first_real_call_seconds', (select c.duration_seconds from public.calls c where c.id = r.first_real_call_id and c.tenant_id = r.tenant_id),
    'result', v_answer ->> 'result', 'complete', (v_answer ->> 'complete')::boolean, 'facts_key', v_answer ->> 'facts_key',
    'undecided', jsonb_array_length(v_answer -> 'undecided'), 'deleted', (v_answer ->> 'deleted')::int,
    'candidates', v_calls, 'last_checked_at', v_checked,
    'forwarding_set', exists (select 1 from public.phone_numbers n where n.tenant_id = p_tenant_id and n.forwarding_did is not null));
end;
$$;

revoke all on function public.platform_refund_review(uuid) from public, anon;
grant execute on function public.platform_refund_review(uuid) to authenticated;

-- ---------------------------------------------------------------- approving is never automatic (ruling 10)
-- The copy of 20261212050000 without proposed -> approved: refund_transition raises for it whatever the plan's refund_mode says, so
-- no job can approve. Only billing_approve_refund (a platform admin) moves a row to approved.
create or replace function private.refund_transition_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (p_from, p_to) in (
    ('eligible', 'ended_live'), ('eligible', 'proposed'), ('eligible', 'held'),
    ('proposed', 'canceled'), ('proposed', 'held'),
    ('approved', 'proposed'), ('approved', 'submitted'), ('approved', 'held'),
    ('submitted', 'submitted'), ('submitted', 'succeeded'), ('submitted', 'failed'), ('submitted', 'held'),
    ('failed', 'approved'), ('failed', 'held'),
    ('held', 'canceled'));
$$;

-- ---------------------------------------------------------------- the start page count
-- Same body as 20261213090000 plus refunds_waiting (proposed, held, failed).
create or replace function public.platform_billing_health()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_undelivered integer;
  v_waiting integer;
  v_billing jsonb;
  v_reconcile jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  select count(*)::int into v_undelivered from public.billing_alerts where delivered_at is null;
  select count(*)::int into v_waiting from public.setup_fee_refunds where state in ('proposed', 'held', 'failed');
  select jsonb_build_object('last_run_at', s.last_run_at, 'last_result', s.last_result) into v_billing
    from public.provider_sync_state s where s.provider = 'stripe' and s.scope = 'billing-job';
  select jsonb_build_object('last_run_at', s.last_run_at, 'last_result', s.last_result) into v_reconcile
    from public.provider_sync_state s where s.provider = 'stripe' and s.scope = 'billing-reconcile-job';
  perform private.write_audit(null, v_uid, 'platform_admin', 'platform.billing_health_viewed', 'platform', null,
    jsonb_build_object('undelivered', v_undelivered, 'refunds_waiting', v_waiting));
  return jsonb_build_object('ok', true, 'undelivered', v_undelivered, 'refunds_waiting', v_waiting, 'billing_job', v_billing, 'reconcile_job', v_reconcile);
end;
$$;

-- ---------------------------------------------------------------- the owner notice kind setup_fee_refund_closed
-- Copy of 20261213070000 with the one kind added everywhere it lists the billing kinds.
-- ---------------------------------------------------------------- the kinds a row may hold
alter table public.notification_events drop constraint notification_events_kind_check;
alter table public.notification_events add constraint notification_events_kind_check check (kind in ('call_needs_you', 'new_job',
  'visit_booked', 'visit_changed', 'visit_cancelled', 'booking_not_confirmed', 'calendar_disconnected', 'ingest_delayed', 'urgent_call',
  'customer_replied', 'caller_text_not_sent', 'texts_not_reaching_you', 'usage_80', 'usage_100', 'payment_failed',
  'billing_lapsed', 'refund_proposed', 'setup_fee_refunded', 'setup_fee_refund_closed'));
alter table public.notification_prefs drop constraint notification_prefs_kind_check;
alter table public.notification_prefs add constraint notification_prefs_kind_check check (kind in ('call_needs_you', 'new_job',
  'visit_booked', 'visit_changed', 'visit_cancelled', 'booking_not_confirmed', 'calendar_disconnected', 'ingest_delayed', 'urgent_call',
  'customer_replied', 'caller_text_not_sent', 'texts_not_reaching_you', 'usage_80', 'usage_100', 'payment_failed',
  'billing_lapsed', 'refund_proposed', 'setup_fee_refunded', 'setup_fee_refund_closed'));

-- ---------------------------------------------------------------- private.notification_kinds
create or replace function private.notification_kinds()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['call_needs_you', 'new_job', 'visit_booked', 'visit_changed', 'visit_cancelled', 'booking_not_confirmed',
    'calendar_disconnected', 'ingest_delayed', 'urgent_call', 'customer_replied', 'caller_text_not_sent',
    'texts_not_reaching_you', 'usage_80', 'usage_100', 'payment_failed', 'billing_lapsed', 'refund_proposed',
    'setup_fee_refunded', 'setup_fee_refund_closed'];
$$;

-- ---------------------------------------------------------------- private.notify_default_email
create or replace function private.notify_default_email(p_kind text, p_role public.member_role)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (p_kind in ('urgent_call', 'usage_100') and p_role in ('owner', 'manager'))
      or (p_kind in ('payment_failed', 'billing_lapsed', 'refund_proposed', 'setup_fee_refunded', 'setup_fee_refund_closed') and p_role = 'owner');
$$;

-- ---------------------------------------------------------------- public.notify_service
create or replace function public.notify_service(
  p_tenant_id uuid, p_kind text, p_subject_type text, p_subject_id uuid, p_dedupe_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_kind is null or p_kind not in ('usage_80', 'usage_100', 'payment_failed', 'ingest_delayed', 'billing_lapsed',
       'refund_proposed', 'setup_fee_refunded', 'setup_fee_refund_closed')
     or p_subject_type is null or p_subject_type not in ('system', 'call', 'lead', 'appointment', 'calendar_connection')
     or p_dedupe_key is null or char_length(p_dedupe_key) not between 1 and 200 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_id := private.notify(p_tenant_id, p_kind, p_subject_type, p_subject_id, p_kind in ('payment_failed', 'usage_100', 'billing_lapsed'), p_dedupe_key);
  return jsonb_build_object('event_id', v_id, 'created', v_id is not null);
end;
$$;

revoke all on function public.notify_service(uuid, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.notify_service(uuid, text, text, uuid, text) to service_role;

-- ---------------------------------------------------------------- private.notify (recipients)
create or replace function private.notify(
  p_tenant_id uuid, p_kind text, p_subject_type text, p_subject_id uuid, p_urgent boolean, p_dedupe_key text,
  p_assignee uuid default null, p_only_user uuid default null, p_conversation_id text default null,
  p_phone_e164 text default null, p_reason text default null)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_event uuid;
  v_open uuid;
  v_note uuid;
  v_email boolean;
  v_sms boolean;
  v_phone_ok boolean;
  v_pref_email boolean;
  v_pref_sms boolean;
  r record;
begin
  if exists (select 1 from public.notification_events e where e.tenant_id = p_tenant_id and e.dedupe_key = p_dedupe_key) then
    return null;
  end if;

  if p_subject_id is not null and p_kind <> 'urgent_call' and p_only_user is null then
    select e.id into v_open
    from public.notification_events e
    where e.tenant_id = p_tenant_id and e.kind = p_kind and e.subject_type = p_subject_type
      and e.subject_id = p_subject_id and e.last_seen_at > now() - interval '10 minutes'
      and exists (select 1 from public.notifications n
                  where n.tenant_id = e.tenant_id and n.event_id = e.id and n.read_at is null and n.dismissed_at is null)
    order by e.last_seen_at desc
    limit 1
    for update of e;
    if v_open is not null then
      update public.notification_events set occurrences = occurrences + 1, last_seen_at = now()
      where id = v_open and tenant_id = p_tenant_id;
      update public.notifications set updated_at = now()
      where tenant_id = p_tenant_id and event_id = v_open and read_at is null and dismissed_at is null;
      return null;
    end if;
  end if;

  insert into public.notification_events (tenant_id, kind, subject_type, subject_id, urgent, dedupe_key,
    provider_conversation_id, phone_e164, reason)
  values (p_tenant_id, p_kind, p_subject_type, p_subject_id, coalesce(p_urgent, false), p_dedupe_key,
          p_conversation_id, p_phone_e164, p_reason)
  on conflict (tenant_id, dedupe_key) do nothing
  returning id into v_event;
  if v_event is null then
    return null;
  end if;

  for r in
    select m.user_id, m.role
    from public.memberships m
    where m.tenant_id = p_tenant_id and m.active
      and (p_only_user is null or m.user_id = p_only_user)
      and (p_only_user is not null or m.user_id = p_assignee
           or (m.role in ('owner', 'manager')
               and (m.role = 'owner' or p_kind not in ('payment_failed', 'billing_lapsed', 'refund_proposed', 'setup_fee_refunded', 'setup_fee_refund_closed'))))
      and m.user_id is distinct from v_actor
    order by m.user_id
  loop
    insert into public.notifications (tenant_id, event_id, user_id)
    values (p_tenant_id, v_event, r.user_id)
    on conflict (event_id, user_id) do nothing
    returning id into v_note;
    if v_note is null then
      continue;
    end if;

    select p.email, p.sms into v_pref_email, v_pref_sms
    from public.notification_prefs p
    where p.tenant_id = p_tenant_id and p.user_id = r.user_id and p.kind = p_kind;
    v_email := coalesce(v_pref_email, private.notify_default_email(p_kind, r.role));
    v_sms := p_kind = 'urgent_call' and coalesce(v_pref_sms, r.role = 'owner');
    v_phone_ok := exists (select 1 from public.member_text_phones ph
                          where ph.tenant_id = p_tenant_id and ph.user_id = r.user_id and ph.state = 'verified');
    -- Wants texts but none can go (no verified phone): the urgent alert goes by email even when email is off.
    if v_sms and not v_phone_ok then
      v_email := true;
    end if;

    if v_email then
      insert into public.notification_deliveries (tenant_id, notification_id, user_id, channel)
      values (p_tenant_id, v_note, r.user_id, 'email');
    end if;
    if v_sms and v_phone_ok then
      insert into public.notification_deliveries (tenant_id, notification_id, user_id, channel)
      values (p_tenant_id, v_note, r.user_id, 'sms');
    end if;
  end loop;
  return v_event;
end;
$$;

-- ---------------------------------------------------------------- notification_prefs_effective (the settings list)
create or replace function public.notification_prefs_effective(p_tenant_id uuid)
returns table (kind text, email boolean, sms boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role public.member_role;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select m.role into v_role from public.memberships m
  where m.tenant_id = p_tenant_id and m.user_id = v_uid and m.active and private.is_member(p_tenant_id);
  if v_role is null then
    return;
  end if;
  return query
    select k.kind,
           coalesce(p.email, private.notify_default_email(k.kind, v_role)),
           coalesce(p.sms, k.kind = 'urgent_call' and v_role = 'owner')
    from unnest(private.notification_kinds()) as k(kind)
    left join public.notification_prefs p
      on p.tenant_id = p_tenant_id and p.user_id = v_uid and p.kind = k.kind
    -- Payment and refund notices are the owner's: a manager is not offered a switch for them. refund_proposed goes to the
    -- platform admin only (the owner is told when it is decided), so nobody is offered a switch that never sends.
    where k.kind <> 'refund_proposed' and (v_role = 'owner' or k.kind not in ('payment_failed', 'billing_lapsed', 'refund_proposed', 'setup_fee_refunded', 'setup_fee_refund_closed'))
    order by k.kind;
end;
$$;
