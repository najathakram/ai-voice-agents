-- Q132: billing_record_first_payment compares the setup line (before discount and tax) with the amount the Checkout
-- recorded, in the transaction that records the payment, so a wrong amount is held / setup_mismatch from the start. The
-- line's subtotal is a new last argument; left out, the recorded line is compared, which can only hold more. Same body
-- otherwise (20261217000000). A new argument means a new function: the old one goes and the grants are written again.
drop function public.billing_record_first_payment(text, text, text, text, text, text, integer, integer, integer, integer, timestamptz);

create function public.billing_record_first_payment(
  p_stripe_customer_id text,
  p_stripe_subscription_id text,
  p_stripe_invoice_id text,
  p_payment_intent_id text,
  p_charge_id text,
  p_currency text,
  p_setup_line_cents integer,
  p_setup_tax_cents integer,
  p_amount_captured_cents integer,
  p_amount_refunded_cents integer,
  p_paid_at timestamptz,
  p_setup_subtotal_cents integer default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_sub public.billing_subscriptions;
  v_plan public.billing_plans;
  v_payment_id uuid;
  v_existing uuid;
  v_d4 public.setup_fee_refunds;
  v_state text;
  v_hold text;
  v_amount integer;
  v_d4_id uuid;
  v_recorded integer;
  v_line_present boolean;
begin
  if p_stripe_customer_id is null or p_stripe_subscription_id is null or p_stripe_invoice_id is null
     or p_currency is null or p_amount_captured_cents is null or p_paid_at is null
     or p_amount_captured_cents < 0 or coalesce(p_amount_refunded_cents, 0) < 0
     or (p_setup_line_cents is not null and p_setup_line_cents < 0) or coalesce(p_setup_tax_cents, 0) < 0
     or coalesce(p_setup_subtotal_cents, 0) < 0 then
    raise exception 'invalid payment' using errcode = '22023';
  end if;

  -- A $0 invoice (a trial) is not a payment: it must never open the spend gate or start the refund window.
  if p_amount_captured_cents = 0 then
    return jsonb_build_object('recorded', false, 'reason', 'zero_amount');
  end if;

  select c.tenant_id into v_tenant from public.billing_customers c where c.stripe_customer_id = p_stripe_customer_id;
  if not found then
    return jsonb_build_object('recorded', false, 'reason', 'unknown_customer');
  end if;
  perform private.billing_lock(v_tenant);
  select c.checkout_setup_cents into v_recorded from public.billing_customers c where c.tenant_id = v_tenant;

  select s.* into v_sub from public.billing_subscriptions s
  where s.stripe_subscription_id = p_stripe_subscription_id and s.tenant_id = v_tenant for update;
  if not found then
    return jsonb_build_object('recorded', false, 'reason', 'unknown_subscription');
  end if;
  select p.* into v_plan from public.billing_plans p where p.code = v_sub.plan_code;

  select y.id into v_existing from public.billing_payments y where y.stripe_invoice_id = p_stripe_invoice_id;
  if found then
    return jsonb_build_object('recorded', false, 'reason', 'duplicate', 'payment_id', v_existing, 'd4', 'exists');
  end if;
  if exists (select 1 from public.billing_payments y where y.subscription_id = v_sub.id) then
    return jsonb_build_object('recorded', false, 'reason', 'not_first_payment');
  end if;

  insert into public.billing_payments (
    tenant_id, subscription_id, stripe_invoice_id, payment_intent_id, charge_id, currency, setup_line_cents,
    setup_tax_cents, amount_captured_cents, amount_refunded_cents, paid_at)
  values (
    v_tenant, v_sub.id, p_stripe_invoice_id, p_payment_intent_id, p_charge_id, lower(p_currency), p_setup_line_cents,
    coalesce(p_setup_tax_cents, 0), p_amount_captured_cents, coalesce(p_amount_refunded_cents, 0), p_paid_at)
  returning id into v_payment_id;

  select r.* into v_d4 from public.setup_fee_refunds r where r.tenant_id = v_tenant;
  if found then
    perform private.billing_audit(v_tenant, null, 'provider', 'billing.first_payment_recorded', 'billing_payment',
      v_payment_id::text, jsonb_build_object('d4', 'exists'));
    return jsonb_build_object('recorded', true, 'payment_id', v_payment_id, 'd4', 'exists', 'd4_id', v_d4.id,
      'd4_state', v_d4.state);
  end if;
  if lower(p_currency) <> v_plan.currency then
    perform private.billing_audit(v_tenant, null, 'provider', 'billing.first_payment_recorded', 'billing_payment',
      v_payment_id::text, jsonb_build_object('d4', 'none', 'reason', 'currency_mismatch'));
    return jsonb_build_object('recorded', true, 'payment_id', v_payment_id, 'd4', 'none',
      'reason', 'currency_mismatch');
  end if;

  -- Routing keys on what Checkout RECORDED it sent (checkout_setup_cents), not on today's plan row, so editing the plan
  -- after a session starts changes nothing for that buyer. An unknown record (null) trusts the invoice.
  v_line_present := coalesce(p_setup_line_cents, 0) > 0;
  if v_recorded = 0 then
    if v_line_present then
      v_state := 'held'; v_hold := 'setup_mismatch'; v_amount := 0;
    else
      v_state := 'not_offered'; v_hold := null; v_amount := 0;
    end if;
  elsif not v_line_present then
    v_state := 'held'; v_hold := 'setup_line_missing'; v_amount := 0;
  elsif coalesce(p_setup_subtotal_cents, p_setup_line_cents) <> v_recorded then
    -- Billed at another amount than the Checkout recorded: a person decides. Not true when nothing was recorded (null).
    v_state := 'held'; v_hold := 'setup_mismatch'; v_amount := p_setup_line_cents + coalesce(p_setup_tax_cents, 0);
  else
    v_state := 'eligible'; v_hold := null; v_amount := p_setup_line_cents + coalesce(p_setup_tax_cents, 0);
  end if;

  v_d4_id := gen_random_uuid();
  insert into public.setup_fee_refunds (
    id, tenant_id, payment_id, state, window_ends_at, amount_cents, hold_reason, idempotency_key)
  values (
    v_d4_id, v_tenant, v_payment_id, v_state, p_paid_at + make_interval(hours => v_plan.refund_window_hours),
    v_amount, v_hold, 'd4:' || v_d4_id::text);

  perform private.billing_audit(v_tenant, null, 'provider', 'billing.first_payment_recorded', 'billing_payment',
    v_payment_id::text, jsonb_build_object('d4', 'created', 'd4_state', v_state));
  return jsonb_build_object('recorded', true, 'payment_id', v_payment_id, 'd4', 'created', 'd4_id', v_d4_id,
    'd4_state', v_state, 'd4_hold_reason', v_hold);
end;
$$;

revoke all on function public.billing_record_first_payment(text, text, text, text, text, text, integer, integer, integer, integer, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.billing_record_first_payment(text, text, text, text, text, text, integer, integer, integer, integer, timestamptz, integer) to service_role;
