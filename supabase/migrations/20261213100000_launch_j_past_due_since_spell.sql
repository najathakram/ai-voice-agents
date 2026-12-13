-- Launch Q29a: past_due_since names a spell of non-payment, so one owner notice can be keyed to it. Forward only.
-- billing_apply_subscription is the same function as in 20261213010100_launch_c_one_live_subscription.sql with one change:
-- past_due_since is set (kept, or now() when none) while the status is past_due or unpaid, kept as it is when the status is
-- canceled or incomplete_expired (null stays null when it ended straight from active), and cleared for any other status, so a
-- real recovery ends the spell. Readers (deriveBillingState, listGraceOver, the Billing page) look at it only for past_due.
-- Grants are unchanged and re-applied.

create or replace function public.billing_apply_subscription(
  p_stripe_customer_id text,
  p_stripe_subscription_id text,
  p_plan_code text,
  p_status text,
  p_pause_collection boolean,
  p_cancel_at_period_end boolean,
  p_current_period_start timestamptz,
  p_current_period_end timestamptz,
  p_canceled_at timestamptz,
  p_stripe_updated_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_customer uuid;
  v_sub public.billing_subscriptions;
  v_plan public.billing_plans;
  v_last_end timestamptz;
  v_past_due timestamptz;
begin
  if p_stripe_customer_id is null or p_stripe_subscription_id is null or p_plan_code is null
     or p_stripe_updated_at is null or p_status is null
     or p_status not in ('trialing', 'active', 'incomplete', 'incomplete_expired', 'past_due', 'canceled', 'unpaid', 'paused') then
    raise exception 'invalid subscription' using errcode = '22023';
  end if;

  select c.id, c.tenant_id into v_customer, v_tenant
  from public.billing_customers c where c.stripe_customer_id = p_stripe_customer_id;
  if not found then
    return jsonb_build_object('applied', false, 'reason', 'unknown_customer');
  end if;
  perform private.billing_lock(v_tenant);

  -- Q07: a second live subscription for the same business is never applied. Checked here, after the tenant lock, so two
  -- webhooks cannot both pass it. The subscription already held is not a second one. Terminal statuses are the same as
  -- isTerminalSubscriptionStatus (src/modules/billing/types.ts). Nothing is canceled, refunded or charged: the caller
  -- raises an alert and a person decides.
  if p_status not in ('canceled', 'incomplete_expired') and exists (
    select 1 from public.billing_subscriptions s
    where s.tenant_id = v_tenant and s.stripe_subscription_id <> p_stripe_subscription_id
      and s.status not in ('canceled', 'incomplete_expired')) then
    return jsonb_build_object('applied', false, 'reason', 'duplicate_payment', 'tenant_id', v_tenant);
  end if;

  select p.* into v_plan from public.billing_plans p where p.code = p_plan_code;
  if not found then
    raise exception 'unknown plan' using errcode = '23503';
  end if;

  select s.* into v_sub from public.billing_subscriptions s
  where s.stripe_subscription_id = p_stripe_subscription_id for update;
  if found then
    if v_sub.tenant_id <> v_tenant then
      raise exception 'subscription belongs to another tenant' using errcode = '23505';
    end if;
    -- Only a strictly older key is stale. Stripe keys are whole seconds and the handler re-fetches the object, so an
    -- equal key is a safe idempotent re-apply that carries the newer truth.
    if v_sub.stripe_updated_at > p_stripe_updated_at then
      return jsonb_build_object('applied', false, 'reason', 'stale', 'tenant_id', v_tenant,
        'subscription_id', v_sub.id);
    end if;
    v_past_due := case when p_status in ('past_due', 'unpaid') then coalesce(v_sub.past_due_since, now())
      when p_status in ('canceled', 'incomplete_expired') then v_sub.past_due_since else null end;
    update public.billing_subscriptions s
    set plan_code = p_plan_code, status = p_status,
        pause_collection = coalesce(p_pause_collection, false),
        cancel_at_period_end = coalesce(p_cancel_at_period_end, false),
        current_period_start = p_current_period_start, current_period_end = p_current_period_end,
        canceled_at = p_canceled_at, past_due_since = v_past_due,
        stripe_updated_at = p_stripe_updated_at, synced_at = now(),
        usage_start_at = coalesce(s.usage_start_at, p_current_period_start),
        usage_cursor_at = coalesce(s.usage_cursor_at, p_current_period_start)
    where s.id = v_sub.id
    returning s.* into v_sub;
  else
    v_past_due := case when p_status in ('past_due', 'unpaid') then now() else null end;
    insert into public.billing_subscriptions (
      tenant_id, customer_id, stripe_subscription_id, plan_code, status, pause_collection, cancel_at_period_end,
      current_period_start, current_period_end, canceled_at, past_due_since, stripe_updated_at,
      usage_start_at, usage_cursor_at)
    values (
      v_tenant, v_customer, p_stripe_subscription_id, p_plan_code, p_status, coalesce(p_pause_collection, false),
      coalesce(p_cancel_at_period_end, false), p_current_period_start, p_current_period_end, p_canceled_at,
      v_past_due, p_stripe_updated_at, p_current_period_start, p_current_period_start)
    returning * into v_sub;
  end if;

  if p_current_period_start is not null and p_status not in ('incomplete', 'incomplete_expired') then
    select max(u.period_end) into v_last_end from public.usage_periods u where u.subscription_id = v_sub.id;
    if v_last_end is not null and v_last_end < p_current_period_start then
      -- A renewal was missed: one period covers the gap, so no call falls between two periods.
      insert into public.usage_periods (
        tenant_id, subscription_id, period_start, period_end, plan_code, allowance_minutes,
        overage_cents_per_minute, rounding, excluded_dispositions)
      values (v_tenant, v_sub.id, v_last_end, p_current_period_start, v_plan.code, v_plan.allowance_minutes,
        v_plan.overage_cents_per_minute, v_plan.rounding, v_plan.excluded_dispositions)
      on conflict (subscription_id, period_start) do nothing;
    end if;
    insert into public.usage_periods as up (
      tenant_id, subscription_id, period_start, period_end, plan_code, allowance_minutes,
      overage_cents_per_minute, rounding, excluded_dispositions)
    values (v_tenant, v_sub.id, p_current_period_start, p_current_period_end, v_plan.code, v_plan.allowance_minutes,
      v_plan.overage_cents_per_minute, v_plan.rounding, v_plan.excluded_dispositions)
    on conflict (subscription_id, period_start) do update
      set period_end = excluded.period_end
      where up.closed_at is null and up.period_end <> excluded.period_end;
  end if;

  perform private.billing_audit(v_tenant, null, 'provider', 'billing.subscription_applied', 'billing_subscription',
    v_sub.id::text, jsonb_build_object('status', p_status, 'plan_code', p_plan_code,
      'pause_collection', coalesce(p_pause_collection, false),
      'cancel_at_period_end', coalesce(p_cancel_at_period_end, false)));
  return jsonb_build_object('applied', true, 'tenant_id', v_tenant, 'subscription_id', v_sub.id);
end;
$$;

revoke all on function public.billing_apply_subscription(text, text, text, text, boolean, boolean, timestamptz,
  timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.billing_apply_subscription(text, text, text, text, boolean, boolean, timestamptz,
  timestamptz, timestamptz, timestamptz) to service_role;
