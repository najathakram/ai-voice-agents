-- Q189 | Minutes of calls that began while staff had a business suspended never count as usage, so they can never be charged
-- as overage. Like a lapse (Q138), this is judged from the call's own start time against recorded ranges: the business may be
-- active again when the billing job runs.
--  * On the tenant, not the subscription: a suspension outlives a subscription and can come before one.
--  * A trigger records it, so a status changed by hand is recorded too.
--  * No lock on the tenant in booking: a call that began after the suspension is younger than it, and the cursor stays 5
--    minutes behind, so a booking that ran at the same moment is corrected by the next scan.

alter table public.tenants add column suspended_during tstzmultirange not null default '{}';

-- History from the audit log: each suspension runs to the next status change of that business, or is still open.
update public.tenants t
set suspended_during = h.ranges
from (
  select s.tenant_id, pg_catalog.range_agg(pg_catalog.tstzrange(s.created_at, s.until_at)) as ranges
  from (
    select a.tenant_id, a.metadata ->> 'to' as to_status, a.created_at,
      lead(a.created_at) over (partition by a.tenant_id order by a.created_at, a.id) as until_at
    from public.audit_log a
    where a.action = 'platform.tenant_status_changed'
  ) s
  where s.to_status = 'suspended'
  group by s.tenant_id
) h
where t.id = h.tenant_id;

create function private.tenant_track_suspension()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'suspended' then
    -- The union keeps the first start when suspended is written again.
    new.suspended_during := new.suspended_during + pg_catalog.tstzmultirange(pg_catalog.tstzrange(now(), null));
  else
    new.suspended_during := new.suspended_during * pg_catalog.tstzmultirange(pg_catalog.tstzrange(null, now()));
  end if;
  return new;
end;
$$;
revoke all on function private.tenant_track_suspension() from public, anon, authenticated;

create trigger tenants_track_suspension before insert or update of status
  on public.tenants for each row execute function private.tenant_track_suspension();

-- Records a suspension that has no audit row from now on, and closes the open range of a business made active by hand.
update public.tenants set status = status where status = 'suspended' or upper_inf(suspended_during);

-- The same function as in 20261226000000_q138_lapsed_minutes.sql with one change: the suspended ranges are left out too.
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
  -- Lapsed or suspended: neither is ever metered.
  v_lapsed := private.billing_lapsed_ranges(v_sub.lapsed_during, v_sub.status, v_sub.past_due_since)
    + (select t.suspended_during from public.tenants t where t.id = p_tenant_id);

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
