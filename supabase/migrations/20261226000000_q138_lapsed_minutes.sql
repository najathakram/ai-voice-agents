-- Q138 | Minutes of calls that began after a business lapsed never count as usage, so they can never be charged as overage.
-- Whether a call was made during a lapse is judged from its own start time against what was recorded, never from the state the
-- business is in when the billing job runs: it may have paid again by then, or lapsed only after the call.
--  * billing_subscriptions.lapsed_during: every time range in which this subscription was lapsed, the open one included. Written
--    by a trigger in the statement that changes the status or past_due_since, under the lock that booking takes too.
--  * Lapsed means the same as deriveBillingState in src/modules/billing/state.ts: unpaid or canceled from the moment we recorded
--    it, past_due once the active plan's grace days are over. The end of grace is no write, so it is worked out when read.
--    With no active plan the end of grace is unknown, so booking for a past_due subscription waits for one.
--  * A canceled business that starts a new checkout stays lapsed until it pays (service-state.ts ignores incomplete rows),
--    so the new incomplete row records that too, never earlier than the canceled subscriptions' own lapse.
--  * A subscription first seen as canceled (a refused duplicate) is never metered: as the newest row it would take over.
--  * canceled_at is not used: Stripe sets it when a cancellation is asked for, which can be weeks before the service ends.
-- A call that began in service and was stored later still counts. Suspension is not a billing state and is not covered here.

alter table public.billing_subscriptions add column lapsed_during tstzmultirange not null default '{}';

-- What is recorded, plus the lapse of a past_due subscription whose grace is over (open ended). Without an active plan nothing
-- is added (booking waits for one, below); without a recorded start of past_due it is grace, as in state.ts.
create function private.billing_lapsed_ranges(p_recorded tstzmultirange, p_status text, p_past_due_since timestamptz)
returns tstzmultirange
language sql
stable
set search_path = ''
as $$
  select p_recorded + coalesce(
    (select pg_catalog.tstzmultirange(pg_catalog.tstzrange(p_past_due_since + p.grace_days * interval '24 hours', null))
     from public.billing_plans p
     where p.active and p_status = 'past_due' and p_past_due_since is not null),
    '{}'::tstzmultirange);
$$;

create function private.billing_track_lapse()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- First seen as canceled: no usage start, so never metered. The apply function sets one again on every apply.
  if new.status = 'canceled' then
    if tg_op = 'INSERT' then
      new.usage_start_at := null;
    elsif old.usage_start_at is null then
      new.usage_start_at := null;
    end if;
  end if;
  -- What held until now ends now; a status that is itself a lapse goes on from now, and the two join into one range.
  if tg_op = 'UPDATE' then
    new.lapsed_during := private.billing_lapsed_ranges(old.lapsed_during, old.status, old.past_due_since)
      * pg_catalog.tstzmultirange(pg_catalog.tstzrange(null, now()));
  end if;
  if new.status in ('unpaid', 'canceled') then
    new.lapsed_during := new.lapsed_during + pg_catalog.tstzmultirange(pg_catalog.tstzrange(now(), null));
  elsif new.status = 'incomplete' then
    -- The business is lapsed only while all its canceled rows are (no such row: nothing). Taken from the checkout on, which
    -- is before our row: the webhook comes after it. least ignores a null usage_start_at.
    new.lapsed_during := new.lapsed_during + (
      coalesce((select pg_catalog.range_intersect_agg(s.lapsed_during) from public.billing_subscriptions s
                where s.tenant_id = new.tenant_id and s.id <> new.id and s.status = 'canceled'), '{}'::tstzmultirange)
      * pg_catalog.tstzmultirange(pg_catalog.tstzrange(least(now(), new.usage_start_at), null)));
  end if;
  return new;
end;
$$;
revoke all on function private.billing_lapsed_ranges(tstzmultirange, text, timestamptz) from public, anon, authenticated;
revoke all on function private.billing_track_lapse() from public, anon, authenticated;

-- Rows that are already over start at the earlier of the last sync and the end of grace (least ignores it when past_due_since
-- or an active plan is missing). That start may be later than the real lapse.
update public.billing_subscriptions
set lapsed_during = pg_catalog.tstzmultirange(pg_catalog.tstzrange(
  least(synced_at, past_due_since + (select p.grace_days from public.billing_plans p where p.active) * interval '24 hours'),
  null))
where status in ('unpaid', 'canceled');

create trigger billing_subscriptions_track_lapse before insert or update of status, past_due_since
  on public.billing_subscriptions for each row execute function private.billing_track_lapse();

-- Checkouts that are unpaid right now: writing the same status again lets the trigger record their lapse.
update public.billing_subscriptions set status = status where status = 'incomplete';

-- The same function as in 20261212050000_billing.sql with two changes: a call that began during a lapse books no seconds, and a
-- past_due subscription with no active plan books nothing yet (reason no_plan, the cursor stays).
create or replace function public.usage_book_calls(p_tenant_id uuid, p_limit integer default 200)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 1000);
  v_sub public.billing_subscriptions;
  v_period public.usage_periods;
  v_target public.usage_periods;
  r record;
  v_desired integer;
  v_booked bigint;
  v_entries integer;
  v_delta integer;
  v_scanned integer := 0;
  v_new integer := 0;
  v_adjusted integer := 0;
  v_waiting integer := 0;
  v_lag_limit timestamptz := now() - interval '5 minutes';
  v_stop boolean := false;
  v_prev_at timestamptz;
  v_prev_id uuid;
  v_cur_at timestamptz;
  v_cur_id uuid;
  v_lapsed tstzmultirange;
  v_nil constant uuid := '00000000-0000-0000-0000-000000000000';
begin
  if p_tenant_id is null then
    raise exception 'invalid tenant' using errcode = '22023';
  end if;
  if not private.billing_lock(p_tenant_id) then
    return jsonb_build_object('scanned', 0, 'booked', 0, 'adjusted', 0, 'waiting', 0, 'has_more', false,
      'reason', 'no_customer');
  end if;

  select s.* into v_sub from public.billing_subscriptions s
  where s.tenant_id = p_tenant_id and s.usage_start_at is not null and s.status not in ('incomplete', 'incomplete_expired')
  order by s.created_at desc limit 1 for update;
  if not found then
    return jsonb_build_object('scanned', 0, 'booked', 0, 'adjusted', 0, 'waiting', 0, 'has_more', false,
      'reason', 'no_subscription');
  end if;
  if v_sub.status = 'past_due' and v_sub.past_due_since is not null
     and not exists (select 1 from public.billing_plans p where p.active) then
    return jsonb_build_object('scanned', 0, 'booked', 0, 'adjusted', 0, 'waiting', 0, 'has_more', false,
      'reason', 'no_plan');
  end if;
  v_lapsed := private.billing_lapsed_ranges(v_sub.lapsed_during, v_sub.status, v_sub.past_due_since);

  for r in
    select c.id, c.started_at, c.duration_seconds, c.disposition, c.status, c.updated_at
    from public.calls c
    where c.tenant_id = p_tenant_id
      and c.started_at is not null
      and c.started_at >= v_sub.usage_start_at
      and (c.updated_at, c.id) > (v_sub.usage_cursor_at, coalesce(v_sub.usage_cursor_id, v_nil))
    order by c.updated_at, c.id
    limit v_limit
  loop
    v_scanned := v_scanned + 1;
    -- The cursor trails the rows handled so far: it stops at the first row that waits or sits inside the lag.
    if not v_stop and v_prev_id is not null then
      v_cur_at := v_prev_at;
      v_cur_id := v_prev_id;
    end if;
    v_prev_at := r.updated_at;
    v_prev_id := r.id;
    if r.updated_at > v_lag_limit then
      v_stop := true;
    end if;

    select u.* into v_period from public.usage_periods u
    where u.subscription_id = v_sub.id and u.period_start <= r.started_at and r.started_at < u.period_end;
    if not found then
      v_waiting := v_waiting + 1;
      v_stop := true;
      continue;
    end if;

    -- A call bills only when completed with a known duration; a null duration waits (it books nothing yet). A call that
    -- began while the business was lapsed never bills (Q138).
    if r.status = 'completed' and r.duration_seconds is not null
       and not (r.disposition = any (v_period.excluded_dispositions))
       and not (v_lapsed @> r.started_at) then
      v_desired := case v_period.rounding
        when 'per_call_ceil' then ((r.duration_seconds + 59) / 60) * 60
        else r.duration_seconds end;
    else
      v_desired := 0;
    end if;

    select coalesce(sum(e.billable_seconds), 0), count(*) into v_booked, v_entries
    from public.usage_entries e where e.tenant_id = p_tenant_id and e.call_id = r.id;
    v_delta := v_desired - v_booked;
    if v_delta = 0 then
      continue;
    end if;

    if v_period.closed_at is null then
      v_target := v_period;
    else
      select u.* into v_target from public.usage_periods u
      where u.subscription_id = v_sub.id and u.closed_at is null
      order by (u.period_start <= now() and now() < u.period_end) desc, u.period_start desc
      limit 1;
      if not found then
        v_waiting := v_waiting + 1;
        v_stop := true;
        continue;
      end if;
    end if;

    insert into public.usage_entries (tenant_id, period_id, call_id, kind, billable_seconds)
    values (p_tenant_id, v_target.id, r.id,
            case when v_entries = 0 and v_target.id = v_period.id then 'call' else 'adjustment' end, v_delta);
    update public.usage_periods set used_seconds = used_seconds + v_delta where id = v_target.id;
    if v_entries = 0 and v_target.id = v_period.id then
      v_new := v_new + 1;
    else
      v_adjusted := v_adjusted + 1;
    end if;
  end loop;

  if not v_stop and v_prev_id is not null then
    v_cur_at := v_prev_at;
    v_cur_id := v_prev_id;
  end if;
  if v_cur_id is not null then
    update public.billing_subscriptions
    set usage_cursor_at = v_cur_at, usage_cursor_id = v_cur_id
    where id = v_sub.id and (v_cur_at, v_cur_id) > (usage_cursor_at, coalesce(usage_cursor_id, v_nil));
  end if;
  if v_new + v_adjusted > 0 then
    perform private.billing_audit(p_tenant_id, null, 'service', 'usage.calls_booked', 'billing_subscription',
      v_sub.id::text, jsonb_build_object('booked', v_new, 'adjusted', v_adjusted, 'waiting', v_waiting));
  end if;
  return jsonb_build_object('scanned', v_scanned, 'booked', v_new, 'adjusted', v_adjusted, 'waiting', v_waiting,
    'has_more', v_scanned = v_limit and v_cur_id is not null);
end;
$$;

revoke all on function public.usage_book_calls(uuid, integer) from public, anon, authenticated;
grant execute on function public.usage_book_calls(uuid, integer) to service_role;
