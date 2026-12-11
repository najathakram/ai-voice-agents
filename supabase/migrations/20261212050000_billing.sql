-- S5-A | Billing ledger (Stripe test mode first). Decision: factory/briefs/2026-12-11-s5/decision.md.
-- Requirements: FR09, SRS-14, D4 (setup fee refund), docs/10-economics.md:13.
--
-- Invariants:
--  * Our rows hold every billing fact; Stripe is the till. Money is integer cents everywhere.
--  * Every business table carries tenant_id and unique (tenant_id, id); children use composite foreign
--    keys, so a row can never point at another tenant's record. RLS is on; clients read only, and only
--    the owner of the tenant (or a platform admin) may read.
--  * Every write is one SECURITY DEFINER function (set search_path = ''), compare-and-set, with the
--    audit row in the same transaction (ids and enums only). The customer row of the tenant is locked
--    first in every function (L-017), so parallel callers queue instead of interleaving.
--  * Service role only, except the three admin approvals, which check private.is_platform_admin().
--  * No billing function writes public.tenants (a pgTAP test asserts it).
--  * Every amount, window and switch lives in billing_plans; no amount appears in application code.

-- ---------------------------------------------------------------- helper: bounded integer arrays
create or replace function private.int_array_within(
  p_values integer[], p_min integer, p_max integer, p_max_len integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_values is not null
    and coalesce(cardinality(p_values), 0) <= p_max_len
    and not exists (select 1 from unnest(p_values) v where v is null or v < p_min or v > p_max);
$$;
revoke all on function private.int_array_within(integer[], integer, integer, integer) from public, anon;
grant execute on function private.int_array_within(integer[], integer, integer, integer) to authenticated, service_role;

-- ---------------------------------------------------------------- billing_plans (platform config, no tenant)
create table public.billing_plans (
  code text primary key check (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  currency text not null default 'usd' check (currency = 'usd'),
  monthly_price_id text check (monthly_price_id is null or monthly_price_id ~ '^price_[A-Za-z0-9_]+$'),
  setup_price_id text check (setup_price_id is null or setup_price_id ~ '^price_[A-Za-z0-9_]+$'),
  portal_configuration_id text check (portal_configuration_id is null or portal_configuration_id ~ '^bpc_[A-Za-z0-9_]+$'),
  monthly_cents integer not null check (monthly_cents >= 0),
  setup_cents integer not null check (setup_cents >= 0),
  allowance_minutes integer not null check (allowance_minutes >= 0),
  overage_cents_per_minute integer not null check (overage_cents_per_minute >= 0),
  alert_thresholds integer[] not null default '{80,100}'
    check (private.int_array_within(alert_thresholds, 1, 100, 6)),
  grace_days integer not null default 7 check (grace_days between 0 and 60),
  rounding text not null default 'period_ceil' check (rounding in ('period_ceil', 'per_call_ceil')),
  min_real_call_seconds integer not null default 10 check (min_real_call_seconds between 0 and 600),
  refund_window_hours integer not null check (refund_window_hours between 1 and 2160),
  settle_hours integer not null default 2 check (settle_hours between 0 and 72),
  refund_mode text not null default 'approve' check (refund_mode in ('dry_run', 'approve', 'auto')),
  auto_approve_after_hours integer not null default 72 check (auto_approve_after_hours between 0 and 720),
  overage_mode text not null default 'off' check (overage_mode in ('off', 'review', 'auto')),
  cancel_after_refund boolean not null default false,
  second_setup_fee boolean not null default false,
  excluded_dispositions text[] not null default '{}'
    check (excluded_dispositions <@ array['unknown', 'lead_captured', 'booked', 'callback_requested',
                                          'transferred', 'info_only', 'spam', 'abandoned', 'booking_pending']::text[]),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger billing_plans_updated_at before update on public.billing_plans
  for each row execute function private.set_updated_at();
-- At most one active plan (the pricing addendum); a second plan is a LATER change that replaces this index.
create unique index billing_plans_one_active_idx on public.billing_plans ((true)) where active;

-- ---------------------------------------------------------------- billing_customers
-- The only way a Stripe event finds its tenant.
create table public.billing_customers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  stripe_customer_id text not null unique check (stripe_customer_id ~ '^cus_[A-Za-z0-9_]+$'),
  -- The setup cents the latest Checkout actually sent (0 = no setup line). Written by billing_record_checkout_terms;
  -- billing_record_first_payment routes the D4 row from it. Null = no checkout recorded.
  checkout_setup_cents integer check (checkout_setup_cents is null or checkout_setup_cents >= 0),
  checkout_recorded_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id),
  unique (tenant_id, id)
);

-- ---------------------------------------------------------------- billing_subscriptions
create table public.billing_subscriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  customer_id uuid not null,
  stripe_subscription_id text not null unique check (stripe_subscription_id ~ '^sub_[A-Za-z0-9_]+$'),
  plan_code text not null references public.billing_plans (code),
  status text not null check (status in (
    'trialing', 'active', 'incomplete', 'incomplete_expired', 'past_due', 'canceled', 'unpaid', 'paused')),
  pause_collection boolean not null default false,
  cancel_at_period_end boolean not null default false,
  current_period_start timestamptz,
  current_period_end timestamptz,
  canceled_at timestamptz,
  past_due_since timestamptz,
  -- Compare-and-set key: an apply with an older or equal value changes nothing.
  stripe_updated_at timestamptz not null,
  synced_at timestamptz not null default now(),
  -- Usage booking never scans calls older than usage_start_at. (usage_cursor_at, usage_cursor_id) is a keyset cursor over
  -- (calls.updated_at, calls.id): the scan reads rows strictly after it, so rows sharing one updated_at cannot stall it.
  usage_start_at timestamptz,
  usage_cursor_at timestamptz,
  usage_cursor_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, customer_id) references public.billing_customers (tenant_id, id),
  check ((current_period_start is null) = (current_period_end is null)),
  check (current_period_end is null or current_period_end > current_period_start)
);
create index billing_subscriptions_tenant_idx on public.billing_subscriptions (tenant_id, created_at desc);
create trigger billing_subscriptions_updated_at before update on public.billing_subscriptions
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- billing_payments (first payment per subscription)
create table public.billing_payments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  subscription_id uuid not null,
  stripe_invoice_id text not null unique check (stripe_invoice_id ~ '^in_[A-Za-z0-9_]+$'),
  payment_intent_id text check (payment_intent_id is null or payment_intent_id ~ '^pi_[A-Za-z0-9_]+$'),
  charge_id text check (charge_id is null or charge_id ~ '^(ch|py)_[A-Za-z0-9_]+$'),
  currency text not null check (currency ~ '^[a-z]{3}$'),
  -- null = the setup line was not found on the invoice; 0 = a waived setup fee.
  setup_line_cents integer check (setup_line_cents is null or setup_line_cents >= 0),
  setup_tax_cents integer not null default 0 check (setup_tax_cents >= 0),
  amount_captured_cents integer not null check (amount_captured_cents >= 0),
  amount_refunded_cents integer not null default 0 check (amount_refunded_cents >= 0),
  paid_at timestamptz not null,
  disputed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (subscription_id),
  foreign key (tenant_id, subscription_id) references public.billing_subscriptions (tenant_id, id),
  check (amount_refunded_cents <= amount_captured_cents)
);
create index billing_payments_charge_idx on public.billing_payments (tenant_id, charge_id);
create trigger billing_payments_updated_at before update on public.billing_payments
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- usage_periods
create table public.usage_periods (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  subscription_id uuid not null,
  period_start timestamptz not null,
  period_end timestamptz not null,
  -- Plan terms snapshot at open: a later plan edit never reprices a period that has begun.
  plan_code text not null references public.billing_plans (code),
  allowance_minutes integer not null check (allowance_minutes >= 0),
  overage_cents_per_minute integer not null check (overage_cents_per_minute >= 0),
  rounding text not null check (rounding in ('period_ceil', 'per_call_ceil')),
  excluded_dispositions text[] not null default '{}',
  used_seconds bigint not null default 0,
  alert_sent jsonb not null default '{}'::jsonb,
  closed_at timestamptz,
  overage_minutes integer check (overage_minutes is null or overage_minutes >= 0),
  overage_cents integer check (overage_cents is null or overage_cents >= 0),
  overage_state text not null default 'open' check (overage_state in (
    'open', 'not_charged', 'awaiting_approval', 'billing', 'billed', 'void', 'final_review')),
  stripe_invoice_item_id text check (stripe_invoice_item_id is null or stripe_invoice_item_id ~ '^ii_[A-Za-z0-9_]+$'),
  stripe_invoice_id text check (stripe_invoice_id is null or stripe_invoice_id ~ '^in_[A-Za-z0-9_]+$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (subscription_id, period_start),
  foreign key (tenant_id, subscription_id) references public.billing_subscriptions (tenant_id, id),
  check (period_end > period_start),
  check ((closed_at is null) = (overage_state = 'open')),
  check ((closed_at is null) = (overage_minutes is null)),
  check ((closed_at is null) = (overage_cents is null))
);
create index usage_periods_open_idx on public.usage_periods (period_end) where closed_at is null;
create trigger usage_periods_updated_at before update on public.usage_periods
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- usage_entries (append only)
create table public.usage_entries (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  period_id uuid not null,
  call_id uuid not null,
  kind text not null check (kind in ('call', 'adjustment')),
  billable_seconds integer not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, period_id) references public.usage_periods (tenant_id, id),
  foreign key (tenant_id, call_id) references public.calls (tenant_id, id),
  check (kind = 'adjustment' or billable_seconds >= 0)
);
create unique index usage_entries_one_call_idx on public.usage_entries (call_id) where kind = 'call';
create index usage_entries_call_idx on public.usage_entries (tenant_id, call_id);
create index usage_entries_period_idx on public.usage_entries (tenant_id, period_id);

create or replace function private.usage_entries_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'usage_entries is append-only' using errcode = '42501';
end;
$$;
create trigger usage_entries_no_update before update on public.usage_entries
  for each row execute function private.usage_entries_immutable();
create trigger usage_entries_no_truncate before truncate on public.usage_entries
  for each statement execute function private.forbid_truncate();

-- ---------------------------------------------------------------- setup_fee_refunds (D4, one window per business, ever)
create table public.setup_fee_refunds (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  payment_id uuid not null,
  state text not null check (state in (
    'eligible', 'ended_live', 'proposed', 'approved', 'submitted', 'succeeded', 'failed', 'canceled', 'held',
    'not_offered')),
  window_ends_at timestamptz not null,
  first_real_call_id uuid,
  -- Ids and counts only: completed calls ever, the first completed call time.
  evidence jsonb not null default '{}'::jsonb,
  -- Recorded from the invoice (setup line after discount plus its tax); never from configuration.
  amount_cents integer not null check (amount_cents >= 0),
  -- 'admin' once a platform admin released a hold with a stated amount (billing_release_hold); the submit step then
  -- refunds that amount instead of re-checking the invoice's setup line.
  amount_source text not null default 'setup_line' check (amount_source in ('setup_line', 'admin')),
  hold_reason text check (hold_reason is null or hold_reason in (
    'setup_line_missing', 'setup_mismatch', 'already_refunded', 'disputed', 'amount_too_large', 'charge_missing',
    'manual')),
  stripe_refund_id text unique check (stripe_refund_id is null or stripe_refund_id ~ '^(re|pyr)_[A-Za-z0-9_]+$'),
  idempotency_key text not null unique,
  proposed_at timestamptz,
  decided_by uuid references auth.users (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id),
  unique (tenant_id, id),
  foreign key (tenant_id, payment_id) references public.billing_payments (tenant_id, id),
  foreign key (tenant_id, first_real_call_id) references public.calls (tenant_id, id),
  check ((state = 'held') = (hold_reason is not null))
);
create index setup_fee_refunds_state_idx on public.setup_fee_refunds (state, window_ends_at)
  where state in ('eligible', 'proposed', 'approved', 'submitted');
create trigger setup_fee_refunds_updated_at before update on public.setup_fee_refunds
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- RLS: the owner reads, a platform admin reads
alter table public.billing_plans enable row level security;
alter table public.billing_customers enable row level security;
alter table public.billing_subscriptions enable row level security;
alter table public.billing_payments enable row level security;
alter table public.usage_periods enable row level security;
alter table public.usage_entries enable row level security;
alter table public.setup_fee_refunds enable row level security;

revoke all on public.billing_plans, public.billing_customers, public.billing_subscriptions,
  public.billing_payments, public.usage_periods, public.usage_entries, public.setup_fee_refunds
  from anon, authenticated;
grant select on public.billing_plans, public.billing_customers, public.billing_subscriptions,
  public.billing_payments, public.usage_periods, public.usage_entries, public.setup_fee_refunds
  to authenticated;

create policy billing_plans_select on public.billing_plans for select to authenticated
  using ((select private.is_platform_admin()));
create policy billing_customers_select on public.billing_customers for select to authenticated
  using ((select private.has_role(tenant_id, array['owner']::public.member_role[]))
         or (select private.is_platform_admin()));
create policy billing_subscriptions_select on public.billing_subscriptions for select to authenticated
  using ((select private.has_role(tenant_id, array['owner']::public.member_role[]))
         or (select private.is_platform_admin()));
create policy billing_payments_select on public.billing_payments for select to authenticated
  using ((select private.has_role(tenant_id, array['owner']::public.member_role[]))
         or (select private.is_platform_admin()));
create policy usage_periods_select on public.usage_periods for select to authenticated
  using ((select private.has_role(tenant_id, array['owner']::public.member_role[]))
         or (select private.is_platform_admin()));
create policy usage_entries_select on public.usage_entries for select to authenticated
  using ((select private.has_role(tenant_id, array['owner']::public.member_role[]))
         or (select private.is_platform_admin()));
create policy setup_fee_refunds_select on public.setup_fee_refunds for select to authenticated
  using ((select private.has_role(tenant_id, array['owner']::public.member_role[]))
         or (select private.is_platform_admin()));

-- Billing is owner-only. The shared audit_log_select policy admits managers, so billing audit rows (subscription state,
-- refund transitions, approvals) would leak to them. Recreate it: a billing or usage row needs the owner role; every
-- other row keeps the rule it had (owner or manager, or a platform admin).
drop policy audit_log_select on public.audit_log;
create policy audit_log_select on public.audit_log for select to authenticated
  using (
    (tenant_id is not null
      and (
        (select private.has_role(tenant_id, array['owner']::public.member_role[]))
        or (
          resource_type not in ('billing_customer', 'billing_subscription', 'billing_payment', 'usage_period',
                                'setup_fee_refund')
          and action !~ '^(billing|usage)\.'
          and (select private.has_role(tenant_id, array['owner', 'manager']::public.member_role[]))
        )
      ))
    or (select private.is_platform_admin())
  );

-- ---------------------------------------------------------------- billing_alerts
-- A record of every billing alert that could not be delivered (a platform admin alert has no tenant channel yet).
-- Ids, enums and counts only: no payload, no caller data. dedupe_key makes a repeat a no-op.
create table public.billing_alerts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (char_length(kind) between 1 and 60),
  tenant_id uuid references public.tenants (id) on delete cascade,
  dedupe_key text not null unique check (char_length(dedupe_key) between 1 and 200),
  result text not null check (char_length(result) between 1 and 60),
  created_at timestamptz not null default now(),
  delivered_at timestamptz
);
create index billing_alerts_undelivered_idx on public.billing_alerts (created_at) where delivered_at is null;
alter table public.billing_alerts enable row level security;
revoke all on public.billing_alerts from anon, authenticated;
grant select on public.billing_alerts to authenticated;
create policy billing_alerts_select on public.billing_alerts for select to authenticated
  using ((select private.is_platform_admin()));

-- ---------------------------------------------------------------- seed: ONE test-mode plan, PROPOSED
-- Proposed offer from docs/10-economics.md:13, awaiting the owner's answers to money boxes M1 to M8. Price ids stay
-- null until Stripe test keys exist (BLK-03). Every value below is configuration: change the row, not the code.
insert into public.billing_plans (
  code, currency, monthly_price_id, setup_price_id, portal_configuration_id, monthly_cents, setup_cents,
  allowance_minutes, overage_cents_per_minute, alert_thresholds, grace_days, rounding, min_real_call_seconds,
  refund_window_hours, settle_hours, refund_mode, auto_approve_after_hours, overage_mode, cancel_after_refund,
  second_setup_fee, excluded_dispositions, active)
values (
  'standard', 'usd', null, null, null, 29900, 59900,
  1000, 25, '{80,100}', 7, 'period_ceil', 10,
  336, 2, 'approve', 72, 'off', false,
  false, '{}', true);

-- ---------------------------------------------------------------- shared private helpers
create or replace function private.billing_audit(
  p_tenant_id uuid, p_actor uuid, p_actor_kind text, p_action text, p_resource_type text,
  p_resource_id text, p_metadata jsonb)
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, action, resource_type, resource_id, metadata)
  values (p_tenant_id, p_actor, p_actor_kind, p_action, p_resource_type, p_resource_id, coalesce(p_metadata, '{}'::jsonb));
end;
$$;

-- Locks the tenant's customer row: the parent of every billing row (L-017). False when the tenant has none.
create or replace function private.billing_lock(p_tenant_id uuid)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select c.id into v_id from public.billing_customers c where c.tenant_id = p_tenant_id for update;
  return found;
end;
$$;

create or replace function private.refund_transition_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (p_from, p_to) in (
    ('eligible', 'ended_live'), ('eligible', 'proposed'), ('eligible', 'held'),
    ('proposed', 'approved'), ('proposed', 'canceled'), ('proposed', 'held'),
    ('approved', 'proposed'), ('approved', 'submitted'), ('approved', 'held'),
    ('submitted', 'submitted'), ('submitted', 'succeeded'), ('submitted', 'failed'), ('submitted', 'held'),
    ('failed', 'approved'), ('failed', 'held'),
    -- A held row leaves only by an admin decline (billing_decline_refund); the service can never release a hold.
    ('held', 'canceled'));
$$;

create or replace function private.overage_transition_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (p_from, p_to) in (
    ('not_charged', 'awaiting_approval'), ('not_charged', 'billing'),
    ('awaiting_approval', 'billing'), ('awaiting_approval', 'void'), ('awaiting_approval', 'final_review'),
    ('billing', 'billing'), ('billing', 'billed'), ('billing', 'void'), ('billing', 'final_review'),
    ('final_review', 'void'));
$$;

-- The seam. S5 cannot tell a live receptionist from a test call, so it answers "unknown". S8 replaces the BODY
-- (phone_numbers, forwarding_verified_at, test callers, the pause rule) and keeps this signature. Result is one of
-- {"result":"live"}, {"result":"none"}, {"result":"unknown"}; "unknown" never auto-approves a refund.
create or replace function private.first_real_call(p_tenant_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('result', 'unknown');
$$;

revoke all on function private.billing_audit(uuid, uuid, text, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function private.billing_lock(uuid) from public, anon, authenticated;
revoke all on function private.refund_transition_allowed(text, text) from public, anon, authenticated;
revoke all on function private.overage_transition_allowed(text, text) from public, anon, authenticated;
revoke all on function private.first_real_call(uuid) from public, anon, authenticated;
revoke all on function private.usage_entries_immutable() from public, anon, authenticated;
grant execute on function private.billing_audit(uuid, uuid, text, text, text, text, jsonb) to service_role;
grant execute on function private.billing_lock(uuid) to service_role;
grant execute on function private.refund_transition_allowed(text, text) to service_role;
grant execute on function private.overage_transition_allowed(text, text) to service_role;
grant execute on function private.first_real_call(uuid) to service_role;

-- Service-role wrapper so server code can read the seam (the private schema is not exposed to the Data API).
create or replace function public.billing_first_real_call(p_tenant_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select private.first_real_call(p_tenant_id);
$$;

-- ---------------------------------------------------------------- billing_link_customer
-- Maps a Stripe customer to a tenant. First writer wins: the caller adopts the id that comes back.
create or replace function public.billing_link_customer(p_tenant_id uuid, p_stripe_customer_id text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing text;
  v_other uuid;
begin
  if p_tenant_id is null or p_stripe_customer_id is null or p_stripe_customer_id !~ '^cus_[A-Za-z0-9_]+$' then
    raise exception 'invalid customer' using errcode = '22023';
  end if;
  -- No row exists yet to lock on the first link, so serialize concurrent first links per tenant.
  perform pg_advisory_xact_lock(hashtextextended('billing_link:' || p_tenant_id::text, 0));

  select c.stripe_customer_id into v_existing from public.billing_customers c where c.tenant_id = p_tenant_id;
  if found then
    return v_existing;
  end if;
  select c.tenant_id into v_other from public.billing_customers c where c.stripe_customer_id = p_stripe_customer_id;
  if found then
    raise exception 'customer belongs to another tenant' using errcode = '23505';
  end if;

  insert into public.billing_customers (tenant_id, stripe_customer_id) values (p_tenant_id, p_stripe_customer_id);
  perform private.billing_audit(p_tenant_id, null, 'service', 'billing.customer_linked', 'billing_customer',
    p_tenant_id::text, '{}'::jsonb);
  return p_stripe_customer_id;
end;
$$;

-- ---------------------------------------------------------------- billing_record_checkout_terms
-- Records the setup cents the Checkout session just created really sent (0 when only the monthly line was sent).
create or replace function public.billing_record_checkout_terms(p_tenant_id uuid, p_setup_cents integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_tenant_id is null or p_setup_cents is null or p_setup_cents < 0 then
    raise exception 'invalid checkout terms' using errcode = '22023';
  end if;
  if not private.billing_lock(p_tenant_id) then
    return false;
  end if;
  update public.billing_customers
  set checkout_setup_cents = p_setup_cents, checkout_recorded_at = now()
  where tenant_id = p_tenant_id;
  perform private.billing_audit(p_tenant_id, null, 'service', 'billing.checkout_terms_recorded', 'billing_customer',
    p_tenant_id::text, jsonb_build_object('setup_sent', p_setup_cents > 0));
  return true;
end;
$$;

-- ---------------------------------------------------------------- billing_apply_subscription
-- Writes only if p_stripe_updated_at is newer than the stored key. Opens the usage period for the current billing
-- period, and fills a gap if a renewal was missed. The tenant comes from billing_customers, never from the caller.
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
    v_past_due := case when p_status = 'past_due' then coalesce(v_sub.past_due_since, now()) else null end;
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
    v_past_due := case when p_status = 'past_due' then now() else null end;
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

-- ---------------------------------------------------------------- billing_record_first_payment
-- One payment per invoice (a replay books nothing twice). Creates the D4 row in the same transaction, so the window
-- always exists: a missing setup line gives a HELD row, never no row (red F1). One window per business, ever.
create or replace function public.billing_record_first_payment(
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
  p_paid_at timestamptz)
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
     or (p_setup_line_cents is not null and p_setup_line_cents < 0) or coalesce(p_setup_tax_cents, 0) < 0 then
    raise exception 'invalid payment' using errcode = '22023';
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
    'd4_state', v_state);
end;
$$;

-- ---------------------------------------------------------------- billing_record_refund_event
-- Records what Stripe says about a charge's refunds and moves a SUBMITTED D4 row. p_charge_refunded_cents is the
-- charge's current amount_refunded from a fresh re-fetch (it can fall again if a refund fails), so it is set, not maxed.
create or replace function public.billing_record_refund_event(
  p_stripe_customer_id text,
  p_stripe_charge_id text,
  p_stripe_refund_id text,
  p_refund_status text,
  p_charge_refunded_cents integer,
  p_row_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_pay public.billing_payments;
  v_row public.setup_fee_refunds;
  v_to text;
  v_has_row boolean;
begin
  if p_stripe_customer_id is null or p_stripe_charge_id is null or p_stripe_refund_id is null
     or p_refund_status is null or p_charge_refunded_cents is null or p_charge_refunded_cents < 0
     or p_refund_status not in ('pending', 'requires_action', 'succeeded', 'failed', 'canceled') then
    raise exception 'invalid refund event' using errcode = '22023';
  end if;

  select c.tenant_id into v_tenant from public.billing_customers c where c.stripe_customer_id = p_stripe_customer_id;
  if not found then
    return jsonb_build_object('applied', false, 'reason', 'unknown_customer');
  end if;
  perform private.billing_lock(v_tenant);

  select y.* into v_pay from public.billing_payments y
  where y.tenant_id = v_tenant and y.charge_id = p_stripe_charge_id for update;
  if not found then
    return jsonb_build_object('applied', false, 'reason', 'unknown_payment');
  end if;
  update public.billing_payments
  set amount_refunded_cents = least(p_charge_refunded_cents, v_pay.amount_captured_cents)
  where id = v_pay.id;

  select r.* into v_row from public.setup_fee_refunds r
  where r.tenant_id = v_tenant and r.payment_id = v_pay.id for update;
  v_has_row := found;
  -- A refund is ours only when its metadata names our row (while our refund id is still unknown) or its id is the one
  -- we stored. Any other refund on the charge (a Dashboard refund, say) moves amount_refunded_cents and nothing else.
  if v_has_row and v_row.state = 'submitted'
     and ((v_row.stripe_refund_id is null and p_row_id is not null and p_row_id = v_row.id)
          or (v_row.stripe_refund_id is not null and v_row.stripe_refund_id = p_stripe_refund_id)) then
    -- Our refund id is still unknown: only a live refund can be adopted. A failed or canceled one is an old attempt.
    if v_row.stripe_refund_id is null and p_refund_status in ('failed', 'canceled') then
      return jsonb_build_object('applied', true, 'd4_id', v_row.id, 'd4_state', v_row.state);
    end if;
    v_to := case p_refund_status
      when 'succeeded' then 'succeeded'
      when 'failed' then 'failed'
      when 'canceled' then 'failed'
      else 'submitted' end;
    update public.setup_fee_refunds
    set state = v_to, stripe_refund_id = coalesce(stripe_refund_id, p_stripe_refund_id)
    where id = v_row.id;
    if v_to <> 'submitted' then
      perform private.billing_audit(v_tenant, null, 'provider', 'billing.refund_transition', 'setup_fee_refund',
        v_row.id::text, jsonb_build_object('from', 'submitted', 'to', v_to));
    end if;
    return jsonb_build_object('applied', true, 'd4_id', v_row.id, 'd4_state', v_to);
  end if;
  return jsonb_build_object('applied', true, 'd4_id', case when v_has_row then v_row.id else null end,
    'd4_state', case when v_has_row then v_row.state else null end);
end;
$$;

-- ---------------------------------------------------------------- billing_hold_for_dispute
create or replace function public.billing_hold_for_dispute(p_stripe_customer_id text, p_stripe_charge_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_pay public.billing_payments;
  v_row public.setup_fee_refunds;
  v_held boolean := false;
begin
  if p_stripe_customer_id is null or p_stripe_charge_id is null then
    raise exception 'invalid dispute' using errcode = '22023';
  end if;
  select c.tenant_id into v_tenant from public.billing_customers c where c.stripe_customer_id = p_stripe_customer_id;
  if not found then
    return jsonb_build_object('applied', false, 'reason', 'unknown_customer');
  end if;
  perform private.billing_lock(v_tenant);

  select y.* into v_pay from public.billing_payments y
  where y.tenant_id = v_tenant and y.charge_id = p_stripe_charge_id for update;
  if not found then
    return jsonb_build_object('applied', false, 'reason', 'unknown_payment');
  end if;
  update public.billing_payments set disputed = true where id = v_pay.id;

  select r.* into v_row from public.setup_fee_refunds r
  where r.tenant_id = v_tenant and r.payment_id = v_pay.id for update;
  -- A submitted row is left to its refund events: our refund is already at Stripe and must be able to finish.
  if found and v_row.state in ('eligible', 'proposed', 'approved', 'failed') then
    update public.setup_fee_refunds set state = 'held', hold_reason = 'disputed' where id = v_row.id;
    v_held := true;
    perform private.billing_audit(v_tenant, null, 'provider', 'billing.refund_transition', 'setup_fee_refund',
      v_row.id::text, jsonb_build_object('from', v_row.state, 'to', 'held', 'reason', 'disputed'));
  end if;
  return jsonb_build_object('applied', true, 'held', v_held);
end;
$$;

-- ---------------------------------------------------------------- usage_book_calls
-- Books completed calls into the period that contains their start. At most p_limit calls per run, oldest change first,
-- read with a keyset cursor (updated_at, id). The cursor never passes now() minus 5 minutes (calls.updated_at is the
-- start time of the writing transaction, so a slower transaction can commit a row with an older stamp after a scan);
-- rows inside that lag are simply read again, which is free because booking compares against what is already booked.
-- Idempotent: a call is compared with what it already booked, and only the difference is written. A call that
-- changes after its period closed books an ADJUSTMENT in the open period (a closed period never changes). A call
-- that fits no period waits (the cursor does not pass it).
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

    -- A call bills only when completed with a known duration; a null duration waits (it books nothing yet).
    if r.status = 'completed' and r.duration_seconds is not null
       and not (r.disposition = any (v_period.excluded_dispositions)) then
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

-- ---------------------------------------------------------------- usage_close_period
-- Closes a period once period_end + settle_hours has passed. The figures come from src/modules/billing/money.ts (the one
-- rounding function set); this function re-derives them from used_seconds and refuses a mismatch, so a hand-typed
-- amount cannot enter the ledger. After this a closed period never changes.
create or replace function public.usage_close_period(
  p_tenant_id uuid, p_period_id uuid, p_overage_minutes integer, p_overage_cents integer, p_next_state text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_period public.usage_periods;
  v_plan public.billing_plans;
  v_minutes bigint;
  v_over bigint;
  v_state text;
begin
  if p_tenant_id is null or p_period_id is null or p_overage_minutes is null or p_overage_cents is null
     or p_overage_minutes < 0 or p_overage_cents < 0
     or (p_next_state is not null and p_next_state not in ('not_charged', 'awaiting_approval', 'billing')) then
    raise exception 'invalid period close' using errcode = '22023';
  end if;
  if not private.billing_lock(p_tenant_id) then
    return jsonb_build_object('closed', false, 'reason', 'not_found');
  end if;

  select u.* into v_period from public.usage_periods u
  where u.id = p_period_id and u.tenant_id = p_tenant_id for update;
  if not found then
    return jsonb_build_object('closed', false, 'reason', 'not_found');
  end if;
  if v_period.closed_at is not null then
    return jsonb_build_object('closed', false, 'reason', 'already_closed', 'state', v_period.overage_state);
  end if;

  select p.* into v_plan from public.billing_plans p where p.code = v_period.plan_code;
  if not found then
    raise exception 'plan not found' using errcode = '23503';
  end if;
  if now() < v_period.period_end + make_interval(hours => v_plan.settle_hours) then
    return jsonb_build_object('closed', false, 'reason', 'not_settled');
  end if;

  v_minutes := (greatest(v_period.used_seconds, 0) + 59) / 60;
  v_over := greatest(0, v_minutes - v_period.allowance_minutes);
  if p_overage_minutes <> v_over or p_overage_cents::bigint <> v_over * v_period.overage_cents_per_minute then
    raise exception 'overage does not match the ledger' using errcode = '22023';
  end if;
  -- The closing state is derived here, never chosen by the caller: nothing to charge or the switch off -> not_charged,
  -- review -> awaiting_approval (a person approves), auto -> billing. A stale plan in the caller cannot charge a customer.
  v_state := case
    when p_overage_cents = 0 or v_plan.overage_mode = 'off' then 'not_charged'
    when v_plan.overage_mode = 'review' then 'awaiting_approval'
    else 'billing' end;
  -- A finished subscription is never charged automatically: a person decides (decision.md, Overage).
  if v_state = 'billing' and exists (
    select 1 from public.billing_subscriptions s
    where s.id = v_period.subscription_id and s.status in ('canceled', 'incomplete_expired')) then
    v_state := 'awaiting_approval';
  end if;
  -- The caller may pass null (the usual case) and read the derived state back; a non-null value must agree.
  if p_next_state is not null and p_next_state <> v_state then
    raise exception 'closing state does not match the plan overage mode' using errcode = '22023';
  end if;

  update public.usage_periods
  set closed_at = now(), overage_minutes = p_overage_minutes, overage_cents = p_overage_cents,
      overage_state = v_state
  where id = v_period.id;
  perform private.billing_audit(p_tenant_id, null, 'service', 'usage.period_closed', 'usage_period',
    v_period.id::text, jsonb_build_object('state', v_state));
  return jsonb_build_object('closed', true, 'state', v_state, 'overage_minutes', p_overage_minutes,
    'overage_cents', p_overage_cents);
end;
$$;

-- ---------------------------------------------------------------- usage_mark_alert
-- True the first time a threshold is marked for a period (the caller sends the alert only then).
create or replace function public.usage_mark_alert(p_tenant_id uuid, p_period_id uuid, p_threshold integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_period public.usage_periods;
begin
  if p_tenant_id is null or p_period_id is null or p_threshold is null or p_threshold < 1 or p_threshold > 100 then
    raise exception 'invalid alert' using errcode = '22023';
  end if;
  if not private.billing_lock(p_tenant_id) then
    return false;
  end if;
  select u.* into v_period from public.usage_periods u
  where u.id = p_period_id and u.tenant_id = p_tenant_id for update;
  if not found or v_period.alert_sent ? p_threshold::text then
    return false;
  end if;
  update public.usage_periods
  set alert_sent = alert_sent || jsonb_build_object(p_threshold::text, now())
  where id = v_period.id;
  perform private.billing_audit(p_tenant_id, null, 'service', 'usage.alert_marked', 'usage_period',
    v_period.id::text, jsonb_build_object('threshold', p_threshold));
  return true;
end;
$$;

-- ---------------------------------------------------------------- overage_transition
-- Compare-and-set on the overage state. ('billing','billing') only records the Stripe ids. Moving to "billing"
-- needs overage_mode 'auto' here; under 'review' only billing_approve_overage (a platform admin) can do it.
create or replace function public.overage_transition(
  p_period_id uuid, p_from text, p_to text, p_invoice_item_id text default null, p_invoice_id text default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_period public.usage_periods;
  v_plan public.billing_plans;
begin
  if p_period_id is null or p_from is null or p_to is null then
    raise exception 'invalid transition' using errcode = '22023';
  end if;
  select u.tenant_id into v_tenant from public.usage_periods u where u.id = p_period_id;
  if not found then
    return false;
  end if;
  if not private.billing_lock(v_tenant) then
    return false;
  end if;
  select u.* into v_period from public.usage_periods u where u.id = p_period_id for update;
  if v_period.overage_state <> p_from then
    return false;
  end if;
  if not private.overage_transition_allowed(p_from, p_to) then
    raise exception 'transition not allowed' using errcode = '22023';
  end if;
  select p.* into v_plan from public.billing_plans p where p.code = v_period.plan_code;
  if not found then
    raise exception 'plan not found' using errcode = '23503';
  end if;

  if p_to = 'billing' and p_from <> 'billing' then
    if v_plan.overage_mode <> 'auto' or coalesce(v_period.overage_cents, 0) = 0 then
      return false;
    end if;
  elsif p_to = 'awaiting_approval' and v_plan.overage_mode = 'off' then
    return false;
  elsif p_from = 'billing' and p_to = 'billing' and p_invoice_item_id is null and p_invoice_id is null then
    raise exception 'nothing to record' using errcode = '22023';
  end if;

  update public.usage_periods
  set overage_state = p_to,
      stripe_invoice_item_id = coalesce(p_invoice_item_id, stripe_invoice_item_id),
      stripe_invoice_id = coalesce(p_invoice_id, stripe_invoice_id)
  where id = v_period.id;
  perform private.billing_audit(v_tenant, null, 'service', 'usage.overage_transition', 'usage_period',
    v_period.id::text, jsonb_build_object('from', p_from, 'to', p_to));
  return true;
end;
$$;

-- ---------------------------------------------------------------- refund_transition
-- Compare-and-set on the D4 state, parent (customer) row locked first. Guards that protect money:
--  * eligible -> ended_live only while the seam says "live".
--  * eligible -> proposed only after window_ends_at + settle_hours, with evidence.
--  * proposed -> approved here is the AUTOMATIC path: refund_mode 'auto', the seam says "none" (never "unknown"),
--    and auto_approve_after_hours have passed. A person approves through billing_approve_refund instead.
--  * approved -> submitted is refused in dry_run mode.
--  * failed -> approved and the decline moves belong to the platform admin functions below.
create or replace function public.refund_transition(
  p_id uuid, p_from text, p_to text,
  p_evidence jsonb default null,
  p_first_real_call_id uuid default null,
  p_stripe_refund_id text default null,
  p_hold_reason text default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  r public.setup_fee_refunds;
  v_plan public.billing_plans;
  v_seam text;
begin
  if p_id is null or p_from is null or p_to is null then
    raise exception 'invalid transition' using errcode = '22023';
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
  -- A refund id that differs from the stored one belongs to another attempt: it never moves this row.
  if p_stripe_refund_id is not null and r.stripe_refund_id is not null and r.stripe_refund_id <> p_stripe_refund_id then
    return false;
  end if;
  if not private.refund_transition_allowed(p_from, p_to)
     or (p_from, p_to) in (('failed', 'approved'), ('proposed', 'canceled'), ('held', 'canceled')) then
    raise exception 'transition not allowed' using errcode = '22023';
  end if;
  if p_to = 'held' and (p_hold_reason is null or p_hold_reason not in (
       'setup_line_missing', 'setup_mismatch', 'already_refunded', 'disputed', 'amount_too_large',
       'charge_missing', 'manual')) then
    raise exception 'a hold needs a reason' using errcode = '22023';
  end if;

  select p.* into v_plan
  from public.billing_plans p
  join public.billing_subscriptions s on s.plan_code = p.code
  join public.billing_payments y on y.subscription_id = s.id
  where y.id = r.payment_id;
  if not found then
    raise exception 'plan not found' using errcode = '23503';
  end if;
  v_seam := private.first_real_call(r.tenant_id) ->> 'result';

  if p_from = 'eligible' and p_to = 'ended_live' then
    if v_seam is distinct from 'live' then
      return false;
    end if;
  elsif p_from = 'eligible' and p_to = 'proposed' then
    if p_evidence is null then
      raise exception 'a proposal needs evidence' using errcode = '22023';
    end if;
    if now() < r.window_ends_at + make_interval(hours => v_plan.settle_hours) then
      return false;
    end if;
  elsif p_from = 'proposed' and p_to = 'approved' then
    if v_plan.refund_mode <> 'auto' or v_seam is distinct from 'none' or r.proposed_at is null
       or now() < r.proposed_at + make_interval(hours => v_plan.auto_approve_after_hours) then
      return false;
    end if;
  elsif p_from = 'approved' and p_to = 'submitted' then
    if v_plan.refund_mode = 'dry_run' then
      return false;
    end if;
  end if;

  update public.setup_fee_refunds x
  set state = p_to,
      evidence = case when p_evidence is not null then p_evidence else x.evidence end,
      first_real_call_id = coalesce(p_first_real_call_id, x.first_real_call_id),
      stripe_refund_id = coalesce(x.stripe_refund_id, p_stripe_refund_id),
      hold_reason = case when p_to = 'held' then p_hold_reason else null end,
      proposed_at = case when p_to = 'proposed' then now() else x.proposed_at end,
      decided_at = case when p_to = 'approved' then now() else x.decided_at end
  where x.id = r.id;
  perform private.billing_audit(r.tenant_id, null, 'service', 'billing.refund_transition', 'setup_fee_refund',
    r.id::text, jsonb_build_object('from', p_from, 'to', p_to));
  return true;
end;
$$;

-- ---------------------------------------------------------------- platform admin approvals (the only grants to authenticated)
create or replace function public.billing_approve_refund(p_id uuid, p_from text default 'proposed')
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
  if p_id is null or p_from is null or p_from not in ('proposed', 'failed') then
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
  if r.state <> p_from then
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

-- Releases a held row to proposed so a person can approve the refund we owe. Platform admin only. The service can never
-- do this (a held row stays held until a person looks at it). The admin states the amount; it must fit what the recorded
-- payment still has (captured minus refunded), the payment must not be disputed, and the same eligibility as the
-- propose step must hold: window plus settle time passed and the seam does not say the business went live.
create or replace function public.billing_release_hold(p_id uuid, p_amount_cents bigint)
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
  v_plan public.billing_plans;
begin
  if v_uid is null or not private.is_platform_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_id is null or p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'invalid release' using errcode = '22023';
  end if;
  select x.tenant_id into v_tenant from public.setup_fee_refunds x where x.id = p_id;
  if not found then
    return false;
  end if;
  if not private.billing_lock(v_tenant) then
    return false;
  end if;
  select x.* into r from public.setup_fee_refunds x where x.id = p_id for update;
  if r.state <> 'held' then
    return false;
  end if;
  select y.* into v_pay from public.billing_payments y where y.id = r.payment_id and y.tenant_id = r.tenant_id for update;
  if not found or v_pay.disputed then
    return false;
  end if;
  if p_amount_cents > v_pay.amount_captured_cents::bigint - v_pay.amount_refunded_cents::bigint then
    raise exception 'amount is more than the payment still holds' using errcode = '22023';
  end if;
  select p.* into v_plan
  from public.billing_plans p
  join public.billing_subscriptions s on s.plan_code = p.code
  where s.id = v_pay.subscription_id;
  if not found then
    raise exception 'plan not found' using errcode = '23503';
  end if;
  if now() < r.window_ends_at + make_interval(hours => v_plan.settle_hours)
     or private.first_real_call(r.tenant_id) ->> 'result' = 'live' then
    return false;
  end if;
  update public.setup_fee_refunds
  set state = 'proposed', hold_reason = null, amount_cents = p_amount_cents::integer, amount_source = 'admin',
      stripe_refund_id = null, proposed_at = now(), decided_by = v_uid, decided_at = now()
  where id = r.id;
  perform private.billing_audit(r.tenant_id, v_uid, 'platform_admin', 'billing.refund_hold_released', 'setup_fee_refund',
    r.id::text, jsonb_build_object('from', 'held', 'to', 'proposed'));
  return true;
end;
$$;

create or replace function public.billing_decline_refund(p_id uuid, p_from text default 'proposed')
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
  if p_id is null or p_from is null or p_from not in ('proposed', 'held') then
    raise exception 'invalid decline' using errcode = '22023';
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
  update public.setup_fee_refunds
  set state = 'canceled', hold_reason = null, decided_by = v_uid, decided_at = now()
  where id = r.id;
  perform private.billing_audit(r.tenant_id, v_uid, 'platform_admin', 'billing.refund_declined', 'setup_fee_refund',
    r.id::text, jsonb_build_object('from', p_from, 'to', 'canceled'));
  return true;
end;
$$;

create or replace function public.billing_approve_overage(p_period_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_period public.usage_periods;
begin
  if v_uid is null or not private.is_platform_admin() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_period_id is null then
    raise exception 'invalid approval' using errcode = '22023';
  end if;
  select u.tenant_id into v_tenant from public.usage_periods u where u.id = p_period_id;
  if not found then
    return false;
  end if;
  if not private.billing_lock(v_tenant) then
    return false;
  end if;
  select u.* into v_period from public.usage_periods u where u.id = p_period_id for update;
  if v_period.overage_state <> 'awaiting_approval' or coalesce(v_period.overage_cents, 0) = 0 then
    return false;
  end if;
  update public.usage_periods set overage_state = 'billing' where id = v_period.id;
  perform private.billing_audit(v_tenant, v_uid, 'platform_admin', 'billing.overage_approved', 'usage_period',
    v_period.id::text, jsonb_build_object('from', 'awaiting_approval', 'to', 'billing'));
  return true;
end;
$$;

-- ---------------------------------------------------------------- billing_alert_record
-- True when the alert was recorded, false when the same dedupe_key was already there.
create or replace function public.billing_alert_record(
  p_kind text, p_tenant_id uuid, p_dedupe_key text, p_result text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_kind is null or p_dedupe_key is null or p_result is null
     or char_length(p_kind) not between 1 and 60 or char_length(p_dedupe_key) not between 1 and 200
     or char_length(p_result) not between 1 and 60 then
    raise exception 'invalid alert' using errcode = '22023';
  end if;
  insert into public.billing_alerts (kind, tenant_id, dedupe_key, result)
  values (p_kind, p_tenant_id, p_dedupe_key, p_result)
  on conflict (dedupe_key) do nothing
  returning id into v_id;
  return v_id is not null;
end;
$$;

-- ---------------------------------------------------------------- billing_alert_mark_delivered
-- True when an undelivered alert with this key was marked delivered (a later send of the same alert reached someone).
create or replace function public.billing_alert_mark_delivered(p_dedupe_key text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_dedupe_key is null or char_length(p_dedupe_key) not between 1 and 200 then
    raise exception 'invalid alert' using errcode = '22023';
  end if;
  update public.billing_alerts set delivered_at = now()
  where dedupe_key = p_dedupe_key and delivered_at is null
  returning id into v_id;
  return v_id is not null;
end;
$$;

-- ---------------------------------------------------------------- grants: service role runs the writers
revoke all on function public.billing_link_customer(uuid, text) from public, anon, authenticated;
revoke all on function public.billing_record_checkout_terms(uuid, integer) from public, anon, authenticated;
grant execute on function public.billing_record_checkout_terms(uuid, integer) to service_role;
revoke all on function public.billing_apply_subscription(text, text, text, text, boolean, boolean, timestamptz,
  timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.billing_record_first_payment(text, text, text, text, text, text, integer, integer,
  integer, integer, timestamptz) from public, anon, authenticated;
revoke all on function public.billing_record_refund_event(text, text, text, text, integer, uuid)
  from public, anon, authenticated;
revoke all on function public.billing_hold_for_dispute(text, text) from public, anon, authenticated;
revoke all on function public.usage_book_calls(uuid, integer) from public, anon, authenticated;
revoke all on function public.usage_close_period(uuid, uuid, integer, integer, text) from public, anon, authenticated;
revoke all on function public.usage_mark_alert(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.overage_transition(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.refund_transition(uuid, text, text, jsonb, uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.billing_first_real_call(uuid) from public, anon, authenticated;
revoke all on function public.billing_approve_refund(uuid, text) from public, anon;
revoke all on function public.billing_decline_refund(uuid, text) from public, anon;
revoke all on function public.billing_release_hold(uuid, bigint) from public, anon;
revoke all on function public.billing_alert_record(text, uuid, text, text) from public, anon, authenticated;
revoke all on function public.billing_alert_mark_delivered(text) from public, anon, authenticated;
revoke all on function public.billing_approve_overage(uuid) from public, anon;

grant execute on function public.billing_link_customer(uuid, text) to service_role;
grant execute on function public.billing_apply_subscription(text, text, text, text, boolean, boolean, timestamptz,
  timestamptz, timestamptz, timestamptz) to service_role;
grant execute on function public.billing_record_first_payment(text, text, text, text, text, text, integer, integer,
  integer, integer, timestamptz) to service_role;
grant execute on function public.billing_record_refund_event(text, text, text, text, integer, uuid) to service_role;
grant execute on function public.billing_hold_for_dispute(text, text) to service_role;
grant execute on function public.usage_book_calls(uuid, integer) to service_role;
grant execute on function public.usage_close_period(uuid, uuid, integer, integer, text) to service_role;
grant execute on function public.usage_mark_alert(uuid, uuid, integer) to service_role;
grant execute on function public.overage_transition(uuid, text, text, text, text) to service_role;
grant execute on function public.refund_transition(uuid, text, text, jsonb, uuid, text, text) to service_role;
grant execute on function public.billing_first_real_call(uuid) to service_role;
-- The three approvals check private.is_platform_admin() themselves.
grant execute on function public.billing_approve_refund(uuid, text) to authenticated;
grant execute on function public.billing_decline_refund(uuid, text) to authenticated;
grant execute on function public.billing_release_hold(uuid, bigint) to authenticated;
grant execute on function public.billing_alert_record(text, uuid, text, text) to service_role;
grant execute on function public.billing_alert_mark_delivered(text) to service_role;
grant execute on function public.billing_approve_overage(uuid) to authenticated;
