-- Billing ledger (migration 20261212050000): RLS on every table, owner-only reads, service-role-only writers, the
-- compare-and-set rules, first payment routing for the D4 row, usage booking and closing, the refund state machine.
-- Synthetic data only. Written for CI (pgTAP); the builder cannot run it locally.
-- NOTE: one connection cannot run two transactions at once, so "parallel" cases are proven by the compare-and-set
-- result of the SECOND call (it must lose) plus the lock order (customer row first) in the function bodies.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(140);

insert into auth.users (id, email, aud, role) values
  ('a0000000-0000-4000-8000-0000000050a1', 'owner-a@synthetic.test', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-0000000050a2', 'manager-a@synthetic.test', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-0000000050a3', 'staff-a@synthetic.test', 'authenticated', 'authenticated'),
  ('b0000000-0000-4000-8000-0000000050b1', 'owner-b@synthetic.test', 'authenticated', 'authenticated'),
  ('d0000000-0000-4000-8000-0000000050d1', 'admin@synthetic.test', 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name, status) values
  ('11111111-1111-4111-8111-1111111150a1', 'bill-alpha', 'Bill Alpha (synthetic)', 'active'),
  ('22222222-2222-4222-8222-2222222250b2', 'bill-bravo', 'Bill Bravo (synthetic)', 'active'),
  ('33333333-3333-4333-8333-3333333350c3', 'bill-charlie', 'Bill Charlie (synthetic)', 'active'),
  ('44444444-4444-4444-8444-4444444450d4', 'bill-delta', 'Bill Delta (synthetic)', 'active'),
  ('55555555-5555-4555-8555-5555555550e5', 'bill-echo', 'Bill Echo (synthetic)', 'active'),
  ('66666666-6666-4666-8666-6666666650f6', 'bill-foxtrot', 'Bill Foxtrot (synthetic)', 'active'),
  ('77777777-7777-4777-8777-7777777750a7', 'bill-golf', 'Bill Golf (synthetic)', 'active'),
  ('88888888-8888-4888-8888-8888888850a8', 'bill-hotel', 'Bill Hotel (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role) values
  ('11111111-1111-4111-8111-1111111150a1', 'a0000000-0000-4000-8000-0000000050a1', 'owner'),
  ('11111111-1111-4111-8111-1111111150a1', 'a0000000-0000-4000-8000-0000000050a2', 'manager'),
  ('11111111-1111-4111-8111-1111111150a1', 'a0000000-0000-4000-8000-0000000050a3', 'staff'),
  ('22222222-2222-4222-8222-2222222250b2', 'b0000000-0000-4000-8000-0000000050b1', 'owner');
insert into public.platform_admins (user_id) values ('d0000000-0000-4000-8000-0000000050d1');

-- Test helper: a business with a customer, a subscription and a first payment. p_terms = the setup cents the Checkout
-- recorded; p_line = the setup line found on the invoice (null = none).
create function pg_temp.setup_paid(p_tenant uuid, p_n text, p_terms integer, p_line integer)
returns jsonb
language plpgsql
as $fn$
begin
  perform public.billing_link_customer(p_tenant, 'cus_' || p_n);
  perform public.billing_record_checkout_terms(p_tenant, p_terms);
  perform public.billing_apply_subscription('cus_' || p_n, 'sub_' || p_n, 'standard', 'active', false, false,
    now() - interval '1 day', now() + interval '29 days', null, now());
  return public.billing_record_first_payment('cus_' || p_n, 'sub_' || p_n, 'in_' || p_n, 'pi_' || p_n, 'ch_' || p_n,
    'usd', p_line, 0, coalesce(p_line, 0) + 29900, 0, now());
end;
$fn$;

-- ------------------------------------------------------------ structure, grants, seed
select is((select count(*)::int from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity
           and relname in ('billing_plans', 'billing_customers', 'billing_subscriptions', 'billing_payments',
                           'usage_periods', 'usage_entries', 'setup_fee_refunds')), 7,
  'RLS is on for all seven billing tables');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and grantee = 'authenticated' and privilege_type <> 'SELECT'
             and table_name in ('billing_plans', 'billing_customers', 'billing_subscriptions', 'billing_payments',
                                'usage_periods', 'usage_entries', 'setup_fee_refunds')), 0,
  'authenticated has SELECT only on every billing table');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and grantee = 'anon'
             and table_name in ('billing_plans', 'billing_customers', 'billing_subscriptions', 'billing_payments',
                                'usage_periods', 'usage_entries', 'setup_fee_refunds')), 0,
  'anon has nothing on the billing tables');
select is((select count(*)::int from public.billing_plans where active), 1, 'exactly one active plan is seeded');
select results_eq($$select code, currency, monthly_cents, setup_cents, allowance_minutes, overage_cents_per_minute,
                          alert_thresholds, grace_days, rounding, refund_window_hours, settle_hours, refund_mode,
                          overage_mode, cancel_after_refund, second_setup_fee, monthly_price_id, setup_price_id
                   from public.billing_plans where active$$,
  $$values ('standard'::text, 'usd'::text, 29900, 59900, 1000, 25, '{80,100}'::integer[], 7, 'period_ceil'::text,
            336, 2, 'approve'::text, 'off'::text, false, false, null::text, null::text)$$,
  'the seeded test plan carries the recommended defaults and no Stripe price ids');
select is((select trial_days from public.billing_plans where active), 0, 'Q99: the active plan has no trial (trial_days 0)');
select throws_ok($$insert into public.billing_plans (code, monthly_cents, setup_cents, allowance_minutes,
                     overage_cents_per_minute, refund_window_hours, trial_days, active)
                   values ('too_long_trial', 1, 1, 1, 1, 1, 31, false)$$,
  '23514', null, 'Q99: a trial longer than 30 days is rejected');
select throws_ok($$insert into public.billing_plans (code, monthly_cents, setup_cents, allowance_minutes,
                     overage_cents_per_minute, refund_window_hours, trial_days, active)
                   values ('negative_trial', 1, 1, 1, 1, 1, -1, false)$$,
  '23514', null, 'Q99: a negative trial is rejected');
select throws_ok($$insert into public.billing_plans (code, monthly_cents, setup_cents, allowance_minutes,
                     overage_cents_per_minute, refund_window_hours, active)
                   values ('second', 1, 1, 1, 1, 1, true)$$,
  '23505', null, 'a second active billing_plans row is rejected');
select lives_ok($$insert into public.billing_plans (code, monthly_cents, setup_cents, allowance_minutes,
                    overage_cents_per_minute, refund_window_hours, active)
                  values ('inactive_one', 1, 1, 1, 1, 1, false)$$,
  'an inactive plan row is allowed');
select lives_ok($$insert into public.billing_plans (code, monthly_cents, setup_cents, allowance_minutes,
                    overage_cents_per_minute, refund_window_hours, excluded_dispositions, active)
                  values ('inactive_two', 1, 1, 1, 1, 1, '{booking_pending,spam}', false)$$,
  'a plan may exclude booking_pending calls');
select throws_ok($$insert into public.billing_plans (code, currency, monthly_cents, setup_cents, allowance_minutes,
                     overage_cents_per_minute, refund_window_hours, active)
                   values ('eur_plan', 'eur', 1, 1, 1, 1, 1, false)$$,
  '23514', null, 'a plan in another currency is rejected');

select is((select count(*)::int
           from unnest(array[
             'public.billing_link_customer(uuid, text)',
             'public.billing_record_checkout_terms(uuid, integer)',
             'public.billing_apply_subscription(text, text, text, text, boolean, boolean, timestamptz, timestamptz, timestamptz, timestamptz)',
             'public.billing_record_first_payment(text, text, text, text, text, text, integer, integer, integer, integer, timestamptz, integer)',
             'public.billing_record_refund_event(text, text, text, text, integer, uuid)',
             'public.billing_hold_for_dispute(text, text)',
             'public.usage_book_calls(uuid, integer)',
             'public.usage_close_period(uuid, uuid, integer, integer, text)',
             'public.usage_mark_alert(uuid, uuid, integer)',
             'public.overage_transition(uuid, text, text, text, text)',
             'public.refund_transition(uuid, text, text, jsonb, uuid, text, text)',
             'public.billing_first_real_call(uuid)',
             'public.billing_alert_record(text, uuid, text, text)',
             'public.billing_alert_mark_delivered(text)']) f
           where has_function_privilege('authenticated', f, 'execute') or has_function_privilege('anon', f, 'execute')), 0,
  'no billing writer can be run by authenticated or anon');
select is((select count(*)::int
           from unnest(array[
             'public.billing_link_customer(uuid, text)',
             'public.usage_book_calls(uuid, integer)',
             'public.refund_transition(uuid, text, text, jsonb, uuid, text, text)',
             'public.billing_first_real_call(uuid)']) f
           where has_function_privilege('service_role', f, 'execute')), 4, 'the service role can run them');
select is((select array_agg(has_function_privilege(r, f, 'execute') order by r)
           from unnest(array['anon', 'authenticated']) r,
                unnest(array['public.billing_approve_refund(uuid, text, text)']) f),
  array[false, true], 'only authenticated (not anon) can call the admin approval, which checks the platform admin itself');
select is(public.billing_first_real_call('11111111-1111-4111-8111-1111111150a1'), '{"result": "unknown"}'::jsonb,
  'the seam answers unknown until S8 replaces its body');

-- ------------------------------------------------------------ customers
select is(public.billing_link_customer('11111111-1111-4111-8111-1111111150a1', 'cus_synthA1'), 'cus_synthA1',
  'link: the first writer wins');
select is(public.billing_link_customer('11111111-1111-4111-8111-1111111150a1', 'cus_synthA2'), 'cus_synthA1',
  'link: a second id for the same tenant returns the stored one');
select throws_ok($$select public.billing_link_customer('22222222-2222-4222-8222-2222222250b2', 'cus_synthA1')$$,
  '23505', null, 'link: stripe_customer_id belongs to one tenant only');
select is(public.billing_link_customer('22222222-2222-4222-8222-2222222250b2', 'cus_synthB1'), 'cus_synthB1', 'link: tenant B');

-- ------------------------------------------------------------ subscriptions: compare-and-set
select is((public.billing_apply_subscription('cus_synthA1', 'sub_synthA1', 'standard', 'active', false, false,
    now() - interval '1 day', now() + interval '29 days', null, now()))->>'applied', 'true', 'apply: first write');
select is((public.billing_apply_subscription('cus_synthA1', 'sub_synthA1', 'standard', 'past_due', false, false,
    now() - interval '1 day', now() + interval '29 days', null, now() - interval '1 hour'))->>'reason', 'stale',
  'apply: an older stripe_updated_at never overwrites a newer one');
select is((select status from public.billing_subscriptions where stripe_subscription_id = 'sub_synthA1'), 'active',
  'apply: the stale write changed nothing');
select is((public.billing_apply_subscription('cus_synthA1', 'sub_synthA1', 'standard', 'past_due', true, true,
    now() - interval '1 day', now() + interval '29 days', null, now() + interval '1 second'))->>'applied', 'true',
  'apply: a newer write wins');
select results_eq($$select status, pause_collection, cancel_at_period_end, past_due_since is not null
                    from public.billing_subscriptions where stripe_subscription_id = 'sub_synthA1'$$,
  $$values ('past_due'::text, true, true, true)$$, 'apply: the newer fields and the past_due clock are stored');
select is((public.billing_apply_subscription('cus_synthA1', 'sub_synthA1', 'standard', 'active', false, false,
    now() - interval '1 day', now() + interval '29 days', null, now() + interval '1 second'))->>'applied', 'true',
  'apply: an equal key is not stale, a re-fetched write in the same second applies');
select is((select status from public.billing_subscriptions where stripe_subscription_id = 'sub_synthA1'), 'active',
  'apply: the equal-key write carried the newer status (incomplete then active in one second)');
select is((public.billing_apply_subscription('cus_unknown9', 'sub_synthX', 'standard', 'active', false, false, null,
    null, null, now()))->>'reason', 'unknown_customer', 'apply: an unknown customer writes nothing');
select is((select count(*)::int from public.usage_periods u join public.billing_subscriptions s on s.id = u.subscription_id
           where s.stripe_subscription_id = 'sub_synthA1'), 1, 'apply: one usage period is opened for the billing period');
select throws_ok($$select public.billing_apply_subscription('cus_synthB1', 'sub_synthA1', 'standard', 'active', false,
    false, null, null, null, now() + interval '1 hour')$$, '23505', null,
  'apply: a subscription cannot move to another tenant');

-- Q07: one live subscription per business, decided under the tenant lock. The same one updating is not a second; an ended
-- one (canceled, incomplete_expired) makes room; a direct call is refused before the plan lookup.
select public.billing_link_customer('88888888-8888-4888-8888-8888888850a8', 'cus_synthH');
select is((public.billing_apply_subscription('cus_synthH', 'sub_synthH1', 'standard', 'active', false, false, null, null, null,
    now()))->>'applied', 'true', 'one live: the first subscription applies');
select is((public.billing_apply_subscription('cus_synthH', 'sub_synthH2', 'standard', 'active', false, false, null, null, null,
    now() + interval '1 second'))->>'reason', 'duplicate_payment', 'one live: a second live subscription is refused');
select is((select count(*)::int from public.billing_subscriptions where stripe_subscription_id = 'sub_synthH2'), 0,
  'one live: the refused subscription writes no row');
select is((public.billing_apply_subscription('cus_synthH', 'sub_synthH1', 'standard', 'past_due', false, false, null, null, null,
    now() + interval '2 seconds'))->>'applied', 'true', 'one live: the same subscription can still be updated');
select is((public.billing_apply_subscription('cus_synthH', 'sub_synthH2', 'no_such_plan', 'active', false, false, null, null, null,
    now() + interval '3 seconds'))->>'reason', 'duplicate_payment', 'one live: a direct call is refused before the plan lookup (the app resolves the plan first)');
select is((public.billing_apply_subscription('cus_synthH', 'sub_synthH3', 'standard', 'canceled', false, false, null, null,
    now(), now() + interval '4 seconds'))->>'applied', 'true', 'one live: an ended subscription is never a second live one');
select is((public.billing_apply_subscription('cus_synthH', 'sub_synthH1', 'standard', 'canceled', false, false, null, null,
    now(), now() + interval '5 seconds'))->>'applied', 'true', 'one live: the first subscription ends');
select is((public.billing_apply_subscription('cus_synthH', 'sub_synthH2', 'standard', 'active', false, false, null, null, null,
    now() + interval '6 seconds'))->>'applied', 'true', 'one live: a new one is allowed after the first ended');

-- ------------------------------------------------------------ first payment routing (D4 row)
select is((pg_temp.setup_paid('33333333-3333-4333-8333-3333333350c3', 'synthC', 0, null))->>'d4_state', 'not_offered',
  'first payment: recorded setup 0 and no setup line -> not_offered');
select is((select r->>'d4_state' || '/' || (r->>'d4_hold_reason') from (select pg_temp.setup_paid('44444444-4444-4444-8444-4444444450d4', 'synthD', 59900, null) r) q), 'held/setup_line_missing',
  'first payment: recorded setup above 0 and no setup line -> held');
select is((select hold_reason from public.setup_fee_refunds where tenant_id = '44444444-4444-4444-8444-4444444450d4'),
  'setup_line_missing', 'first payment: the hold reason is setup_line_missing');
select is((select r->>'d4_state' || '/' || (r->>'d4_hold_reason') from (select pg_temp.setup_paid('55555555-5555-4555-8555-5555555550e5', 'synthE', 0, 59900) r) q), 'held/setup_mismatch',
  'first payment: recorded setup 0 but a setup line is present -> held');
select is((select hold_reason from public.setup_fee_refunds where tenant_id = '55555555-5555-4555-8555-5555555550e5'),
  'setup_mismatch', 'first payment: the hold reason is setup_mismatch');
-- Tenant A: recorded 59900, line 59900, tax 700 -> eligible for exactly line plus tax.
select public.billing_record_checkout_terms('11111111-1111-4111-8111-1111111150a1', 59900);
select is((public.billing_record_first_payment('cus_synthA1', 'sub_synthA1', 'in_synthA1', 'pi_synthA1', 'ch_synthA1', 'usd',
    59900, 700, 90500, 0, now()))->>'d4_state', 'eligible', 'first payment: recorded setup and a setup line -> eligible');
select results_eq($$select state, amount_cents, window_ends_at - (select paid_at from public.billing_payments
                                                                   where stripe_invoice_id = 'in_synthA1'),
                          idempotency_key = 'd4:' || id::text
                    from public.setup_fee_refunds where tenant_id = '11111111-1111-4111-8111-1111111150a1'$$,
  $$values ('eligible'::text, 60600, interval '336 hours', true)$$,
  'first payment: amount is the recorded line plus its tax, the window is the plan hours, the key names the row');
select is((public.billing_record_first_payment('cus_synthA1', 'sub_synthA1', 'in_synthA1', 'pi_synthA1', 'ch_synthA1', 'usd',
    59900, 700, 90500, 0, now()))->>'reason', 'duplicate', 'first payment: a replay of the invoice books nothing');
select is((select count(*)::int from public.billing_payments where tenant_id = '11111111-1111-4111-8111-1111111150a1'), 1,
  'first payment: one payment row after the replay');
-- Returning business: a second subscription pays, the payment is recorded, the one D4 row stays untouched.
select is((pg_temp.setup_paid('66666666-6666-4666-8666-6666666650f6', 'synthF', 59900, 59900))->>'d4_state', 'eligible',
  'returning: the first payment creates the one D4 row');
select public.billing_record_checkout_terms('66666666-6666-4666-8666-6666666650f6', 0);
select public.billing_apply_subscription('cus_synthF', 'sub_synthF', 'standard', 'canceled', false, false,
  now() - interval '1 day', now() + interval '29 days', now(), now() + interval '1 second');
select public.billing_apply_subscription('cus_synthF', 'sub_synthF2', 'standard', 'active', false, false,
  now() - interval '1 day', now() + interval '29 days', null, now() + interval '2 seconds');
select is((public.billing_record_first_payment('cus_synthF', 'sub_synthF2', 'in_synthF2', 'pi_synthF2', 'ch_synthF2', 'usd',
    null, 0, 29900, 0, now()))->>'d4', 'exists', 'returning tenant first payment books and leaves the D4 row alone');
select is((select count(*)::int from public.setup_fee_refunds where tenant_id = '66666666-6666-4666-8666-6666666650f6')
          || '/' || (select count(*)::int from public.billing_payments where tenant_id = '66666666-6666-4666-8666-6666666650f6'),
  '1/2', 'returning: D4 rows stay 1, payments are 2');
select is((public.billing_record_first_payment('cus_synthF', 'sub_synthF2', 'in_synthF3', null, null, 'eur', null, 0, 1, 0,
    now()))->>'reason', 'not_first_payment', 'a second payment on one subscription is not a first payment');
select is((public.billing_record_first_payment('cus_synthF', 'sub_synthF2', 'in_synthZ', null, null, 'usd', null, 0, 0, 0, now()))->>'reason',
  'zero_amount', 'first payment of 0 is refused');
select is((public.billing_record_first_payment('nobody', 'sub_synthF2', 'in_synthZ', null, null, 'usd', null, 0, 0, 0, now()))->>'reason',
  'zero_amount', 'a zero amount is refused before anything else is looked up');
select is((select count(*)::int from public.billing_payments where stripe_invoice_id = 'in_synthZ'), 0, 'a refused zero payment writes no row');
select is((pg_temp.setup_paid('77777777-7777-4777-8777-7777777750a7', 'synthG', 59900, 59900))->>'d4_state', 'eligible',
  'a seventh business with a setup line is eligible');

-- ------------------------------------------------------------ RLS reads
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000050a1","role":"authenticated"}';
select is((select count(*)::int from public.billing_customers), 1, 'owner A sees only A''s customer');
select ok((select count(*)::int from public.audit_log where action like 'billing.%' or action like 'usage.%') > 0,
  'owner A reads the billing audit rows');
select is((select count(*)::int from public.setup_fee_refunds where tenant_id = '22222222-2222-4222-8222-2222222250b2'), 0,
  'owner A cannot see tenant B''s refund row');
select is((select count(*)::int from public.billing_plans), 0, 'owner A cannot read plan config');
select throws_ok($$insert into public.billing_customers (tenant_id, stripe_customer_id)
                   values ('11111111-1111-4111-8111-1111111150a1', 'cus_hack1')$$, '42501', null,
  'a client cannot write a billing table');
select throws_ok($$select public.refund_transition('00000000-0000-4000-8000-000000000000', 'eligible', 'held')$$,
  '42501', null, 'a client cannot run a billing writer');
select throws_ok($$select public.billing_approve_refund('00000000-0000-4000-8000-000000000000', 'proposed', 'k')$$, '42501', null,
  'an owner is not a platform admin: the approval is refused');
select throws_ok($$select public.billing_approve_overage('00000000-0000-4000-8000-000000000000')$$, '42501', null,
  'an owner cannot approve an overage charge');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000050a2","role":"authenticated"}';
select is((select count(*)::int from public.billing_customers) + (select count(*)::int from public.billing_subscriptions)
          + (select count(*)::int from public.usage_periods) + (select count(*)::int from public.setup_fee_refunds), 0,
  'a manager reads no billing row');
select is((select count(*)::int from public.audit_log where action like 'billing.%' or action like 'usage.%'), 0,
  'a manager reads no billing audit row (billing is owner-only)');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000050a3","role":"authenticated"}';
select is((select count(*)::int from public.billing_customers) + (select count(*)::int from public.billing_payments), 0,
  'staff read no billing row');
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-0000000050d1', 'role', 'authenticated', 'iat', extract(epoch from now())::bigint, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true); -- S6 B4: a platform admin needs aal2 and a fresh totp
select is((select count(*)::int from public.billing_customers), 8, 'a platform admin reads every tenant''s customer');
select is((select count(*)::int from public.billing_plans where active), 1, 'a platform admin reads plan config');
reset role;

-- ------------------------------------------------------------ usage booking and closing
-- Move tenant A's period into the past so it can close, and book some calls into it.
update public.usage_periods set period_start = now() - interval '31 days', period_end = now() - interval '3 days'
  where tenant_id = '11111111-1111-4111-8111-1111111150a1';
update public.billing_subscriptions set usage_start_at = now() - interval '32 days', usage_cursor_at = now() - interval '32 days'
  where tenant_id = '11111111-1111-4111-8111-1111111150a1';
insert into public.calls (id, tenant_id, provider_conversation_id, started_at, duration_seconds, status, disposition) values
  ('c5000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-1111111150a1', 'conv_bill-1', now() - interval '10 days', 130, 'completed', 'info_only'),
  ('c5000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-1111111150a1', 'conv_bill-2', now() - interval '10 days', 50, 'failed', 'unknown'),
  ('c5000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-1111111150a1', 'conv_bill-3', now() - interval '10 days', null, 'completed', 'unknown'),
  ('c5000000-0000-4000-8000-000000000004', '11111111-1111-4111-8111-1111111150a1', 'conv_bill-4', now() - interval '9 days', 61, 'completed', 'spam'),
  ('c5000000-0000-4000-8000-000000000005', '22222222-2222-4222-8222-2222222250b2', 'conv_bill-5', now() - interval '9 days', 999, 'completed', 'info_only');
select is((public.usage_book_calls('11111111-1111-4111-8111-1111111150a1', 100))->>'booked', '2',
  'booking: completed calls with a duration are booked; failed and null-duration calls are not');
select is((select used_seconds from public.usage_periods where tenant_id = '11111111-1111-4111-8111-1111111150a1')::int, 191,
  'booking: the period holds 130 + 61 seconds');
select is((public.usage_book_calls('11111111-1111-4111-8111-1111111150a1', 100))->>'booked', '0',
  'booking: running it again books nothing (idempotent)');
select is((select count(*)::int from public.usage_entries where tenant_id = '22222222-2222-4222-8222-2222222250b2'), 0,
  'booking never books another tenant''s calls');
update public.calls set duration_seconds = 200 where id = 'c5000000-0000-4000-8000-000000000001';
select is((public.usage_book_calls('11111111-1111-4111-8111-1111111150a1', 100))->>'adjusted', '1',
  'booking: a changed duration books an adjustment for the difference');
select is((select used_seconds from public.usage_periods where tenant_id = '11111111-1111-4111-8111-1111111150a1')::int, 261,
  'booking: the period now holds 200 + 61 seconds');
select throws_ok($$update public.usage_entries set billable_seconds = 1$$, '42501', null, 'usage_entries is append-only');

select is((public.usage_mark_alert('11111111-1111-4111-8111-1111111150a1',
  (select id from public.usage_periods where tenant_id = '11111111-1111-4111-8111-1111111150a1'), 80))::text, 'true',
  'alert: the first mark of a threshold returns true');
select is((public.usage_mark_alert('11111111-1111-4111-8111-1111111150a1',
  (select id from public.usage_periods where tenant_id = '11111111-1111-4111-8111-1111111150a1'), 80))::text, 'false',
  'alert: the same threshold in the same period never fires twice');

select throws_ok($$select public.usage_close_period('11111111-1111-4111-8111-1111111150a1',
  (select id from public.usage_periods where tenant_id = '11111111-1111-4111-8111-1111111150a1'), 1, 25, 'billing')$$,
  '22023', null, 'close: a hand-typed overage that does not match the ledger is refused');
select is((public.usage_close_period('11111111-1111-4111-8111-1111111150a1',
  (select id from public.usage_periods where tenant_id = '11111111-1111-4111-8111-1111111150a1'), 0, 0, 'not_charged'))->>'closed',
  'true', 'close: a settled period closes with figures that match the ledger');
select is((public.usage_close_period('11111111-1111-4111-8111-1111111150a1',
  (select id from public.usage_periods where tenant_id = '11111111-1111-4111-8111-1111111150a1'), 0, 0, 'not_charged'))->>'reason',
  'already_closed', 'close: a closed period cannot be closed again');
-- The closing state comes from the plan, never from the caller. Tenant C has a settled period with 1 minute of overage.
update public.usage_periods set period_start = now() - interval '31 days', period_end = now() - interval '3 days',
  used_seconds = 60001 where tenant_id = '33333333-3333-4333-8333-3333333350c3';
select throws_ok($$select public.usage_close_period('33333333-3333-4333-8333-3333333350c3',
  (select id from public.usage_periods where tenant_id = '33333333-3333-4333-8333-3333333350c3'), 1, 25, 'billing')$$,
  '22023', null, 'close: with overage_mode off a caller cannot close a period into billing');
update public.billing_plans set overage_mode = 'review' where code = 'standard';
select throws_ok($$select public.usage_close_period('33333333-3333-4333-8333-3333333350c3',
  (select id from public.usage_periods where tenant_id = '33333333-3333-4333-8333-3333333350c3'), 1, 25, 'billing')$$,
  '22023', null, 'close: with overage_mode review a caller cannot skip the approval');
select is((public.usage_close_period('33333333-3333-4333-8333-3333333350c3',
  (select id from public.usage_periods where tenant_id = '33333333-3333-4333-8333-3333333350c3'), 1, 25, null))->>'state',
  'awaiting_approval', 'close: with no state passed (the job path) overage_mode review gives awaiting_approval');
update public.billing_plans set overage_mode = 'off' where code = 'standard';
-- A renewal opens the next period; a change to an old call now books into the OPEN period, never the closed one.
select public.billing_apply_subscription('cus_synthA1', 'sub_synthA1', 'standard', 'active', false, false,
  now() - interval '3 days', now() + interval '27 days', null, now() + interval '1 minute');
update public.calls set duration_seconds = 300 where id = 'c5000000-0000-4000-8000-000000000001';
select is((public.usage_book_calls('11111111-1111-4111-8111-1111111150a1', 100))->>'adjusted', '1',
  'booking after close: the change is an adjustment');
select results_eq($$select (period_end <= now())::boolean, used_seconds::int from public.usage_periods
                    where tenant_id = '11111111-1111-4111-8111-1111111150a1' order by period_start$$,
  $$values (true, 261), (false, 100)$$,
  'a closed period never changes; the open period gets the +100 second adjustment');

-- ------------------------------------------------------------ overage transitions
update public.usage_periods set overage_minutes = 5, overage_cents = 125
  where tenant_id = '11111111-1111-4111-8111-1111111150a1' and closed_at is not null;
select is(public.overage_transition((select id from public.usage_periods where tenant_id = '11111111-1111-4111-8111-1111111150a1'
                                       and closed_at is not null), 'not_charged', 'billing'), false,
  'overage: with overage_mode off nothing moves to billing');
update public.billing_plans set overage_mode = 'auto' where code = 'standard';
select is(public.overage_transition((select id from public.usage_periods where tenant_id = '11111111-1111-4111-8111-1111111150a1'
                                       and closed_at is not null), 'awaiting_approval', 'billing'), false,
  'overage: compare-and-set, the state was not the one the caller expected');
select is(public.overage_transition((select id from public.usage_periods where tenant_id = '11111111-1111-4111-8111-1111111150a1'
                                       and closed_at is not null), 'not_charged', 'billing'), true,
  'overage: auto mode moves not_charged to billing');
select is(public.overage_transition((select id from public.usage_periods where tenant_id = '11111111-1111-4111-8111-1111111150a1'
                                       and closed_at is not null), 'billing', 'billing', 'ii_synth1', 'in_synth9'), true,
  'overage: the Stripe ids are recorded once the item exists');
select is(public.overage_transition((select id from public.usage_periods where tenant_id = '11111111-1111-4111-8111-1111111150a1'
                                       and closed_at is not null), 'billing', 'billed'), true, 'overage: billing to billed');
select throws_ok($$select public.overage_transition((select id from public.usage_periods
    where tenant_id = '11111111-1111-4111-8111-1111111150a1' and closed_at is not null), 'billed', 'void')$$,
  '22023', null, 'overage: billed is final');
update public.billing_plans set overage_mode = 'off' where code = 'standard';

-- ------------------------------------------------------------ D4 refund state machine (tenant A, amount 60600)
select is(public.refund_transition((select id from public.setup_fee_refunds where tenant_id = '11111111-1111-4111-8111-1111111150a1'),
  'eligible', 'ended_live'), false, 'refund: eligible to ended_live needs the seam to say live (it says unknown)');
select is(public.refund_transition((select id from public.setup_fee_refunds where tenant_id = '11111111-1111-4111-8111-1111111150a1'),
  'eligible', 'proposed', '{"completed_calls": 0}'::jsonb), false, 'refund: no proposal before window_ends_at plus settle time');
update public.setup_fee_refunds set window_ends_at = now() - interval '3 hours'
  where tenant_id = '11111111-1111-4111-8111-1111111150a1';
select is(public.refund_transition((select id from public.setup_fee_refunds where tenant_id = '11111111-1111-4111-8111-1111111150a1'),
  'eligible', 'proposed', '{"completed_calls": 0}'::jsonb), true, 'refund: after the window and settle time it is proposed with evidence');
select throws_ok($$select public.refund_transition((select id from public.setup_fee_refunds
    where tenant_id = '11111111-1111-4111-8111-1111111150a1'), 'proposed', 'approved')$$, '22023', null,
  'refund: the service cannot approve in approve mode; a person must');
update public.billing_plans set refund_mode = 'auto' where code = 'standard';
select throws_ok($$select public.refund_transition((select id from public.setup_fee_refunds
    where tenant_id = '11111111-1111-4111-8111-1111111150a1'), 'proposed', 'approved')$$, '22023', null,
  'refund: nor in auto mode (Q51 ruling 10: approving is never automatic)');
update public.billing_plans set refund_mode = 'approve' where code = 'standard';
select throws_ok($$select public.refund_transition((select id from public.setup_fee_refunds
    where tenant_id = '11111111-1111-4111-8111-1111111150a1'), 'proposed', 'canceled')$$, '22023', null,
  'refund: declining is for a platform admin, not the service function');
select set_config('t.key_a', private.first_real_call('11111111-1111-4111-8111-1111111150a1') ->> 'facts_key', false);
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-0000000050d1', 'role', 'authenticated', 'iat', extract(epoch from now())::bigint, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true); -- S6 B4: a platform admin needs aal2 and a fresh totp
select is(public.billing_approve_refund((select id from public.setup_fee_refunds where tenant_id = '11111111-1111-4111-8111-1111111150a1'), 'proposed', current_setting('t.key_a')),
  true, 'refund: a platform admin approves');
reset role;
select results_eq($$select state, decided_by::text from public.setup_fee_refunds where tenant_id = '11111111-1111-4111-8111-1111111150a1'$$,
  $$values ('approved'::text, 'd0000000-0000-4000-8000-0000000050d1'::text)$$, 'refund: approved, with the admin recorded');
update public.billing_plans set refund_mode = 'dry_run' where code = 'standard';
select is(public.refund_transition((select id from public.setup_fee_refunds where tenant_id = '11111111-1111-4111-8111-1111111150a1'),
  'approved', 'submitted'), false, 'refund: dry_run never submits');
update public.billing_plans set refund_mode = 'approve' where code = 'standard';
select is(public.refund_transition((select id from public.setup_fee_refunds where tenant_id = '11111111-1111-4111-8111-1111111150a1'),
  'approved', 'submitted'), true, 'refund: approved to submitted');
select is(public.refund_transition((select id from public.setup_fee_refunds where tenant_id = '11111111-1111-4111-8111-1111111150a1'),
  'approved', 'submitted'), false, 'refund: the second approved to submitted loses (succeeds once)');
select is(public.refund_transition((select id from public.setup_fee_refunds where tenant_id = '11111111-1111-4111-8111-1111111150a1'),
  'submitted', 'submitted', null, null, 're_synth1'), true, 'refund: the Stripe refund id is recorded on the submitted row');
select is((public.billing_record_refund_event('cus_synthA1', 'ch_synthA1', 're_synth1', 'succeeded', 60600))->>'d4_state',
  'succeeded', 'refund event: a succeeded refund moves the submitted row to succeeded');
select is((select amount_refunded_cents from public.billing_payments where stripe_invoice_id = 'in_synthA1'), 60600,
  'refund event: the payment records what Stripe says was refunded');
-- Dispute holds a row that has not finished (tenant G is eligible).
select is((public.billing_hold_for_dispute('cus_synthG', 'ch_synthG'))->>'held', 'true', 'dispute: an eligible row is held');
select results_eq($$select state, hold_reason from public.setup_fee_refunds where tenant_id = '77777777-7777-4777-8777-7777777750a7'$$,
  $$values ('held'::text, 'disputed'::text)$$, 'dispute: held with the reason disputed');

select throws_ok($$select public.refund_transition((select id from public.setup_fee_refunds where tenant_id = '77777777-7777-4777-8777-7777777750a7'),
  'held', 'proposed', '{"completed_calls": 0}'::jsonb)$$, '22023', null,
  'held to proposed: the service cannot release a hold (a disputed row stays held)');

-- A submitted row (tenant F) is left to its refund events: a dispute does not hold it, and a refund that is not ours
-- (no metadata match, no stored id) changes only the payment figure.
update public.setup_fee_refunds set state = 'submitted', stripe_refund_id = null where tenant_id = '66666666-6666-4666-8666-6666666650f6';
select is((public.billing_hold_for_dispute('cus_synthF', 'ch_synthF'))->>'held', 'false',
  'dispute: a submitted row is not held, its refund is already at Stripe');
select is((public.billing_record_refund_event('cus_synthF', 'ch_synthF', 're_foreign1', 'succeeded', 1000))->>'d4_state',
  'submitted', 'refund event: a refund with no metadata match does not move the submitted row');
select is((select stripe_refund_id from public.setup_fee_refunds where tenant_id = '66666666-6666-4666-8666-6666666650f6'), null,
  'refund event: the foreign refund id is not adopted as ours');
select is((public.billing_record_refund_event('cus_synthF', 'ch_synthF', 're_ours1', 'succeeded', 59900,
    (select id from public.setup_fee_refunds where tenant_id = '66666666-6666-4666-8666-6666666650f6')))->>'d4_state', 'succeeded',
  'refund event: a refund whose metadata names our row moves it');

-- Usage cursor: three calls share one updated_at and the batch is 2; two runs book all three (no stall).
insert into public.calls (id, tenant_id, provider_conversation_id, started_at, duration_seconds, status, disposition, updated_at) values
  ('c5000000-0000-4000-8000-0000000000e1', '55555555-5555-4555-8555-5555555550e5', 'conv_bill-e1', now() - interval '12 hours', 60, 'completed', 'info_only', now() - interval '1 hour'),
  ('c5000000-0000-4000-8000-0000000000e2', '55555555-5555-4555-8555-5555555550e5', 'conv_bill-e2', now() - interval '12 hours', 60, 'completed', 'info_only', now() - interval '1 hour'),
  ('c5000000-0000-4000-8000-0000000000e3', '55555555-5555-4555-8555-5555555550e5', 'conv_bill-e3', now() - interval '12 hours', 60, 'completed', 'info_only', now() - interval '1 hour');
select is((public.usage_book_calls('55555555-5555-4555-8555-5555555550e5', 2))->>'booked', '2',
  'cursor: the first run books two of three calls that share one updated_at');
select is((public.usage_book_calls('55555555-5555-4555-8555-5555555550e5', 2))->>'booked', '1',
  'cursor: the second run books the third (the keyset cursor moved past the first two)');

-- ------------------------------------------------------------ retry after a failed refund (tenant E)
-- The failed refund R1 is forgotten when a person re-approves; its events never move the row again, a new R2 does.
update public.setup_fee_refunds set state = 'failed', hold_reason = null, stripe_refund_id = 're_old1'
  where tenant_id = '55555555-5555-4555-8555-5555555550e5';
select set_config('t.key_e', private.first_real_call('55555555-5555-4555-8555-5555555550e5') ->> 'facts_key', false);
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-0000000050d1', 'role', 'authenticated', 'iat', extract(epoch from now())::bigint, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true); -- S6 B4: a platform admin needs aal2 and a fresh totp
select is(public.billing_approve_refund((select id from public.setup_fee_refunds
    where tenant_id = '55555555-5555-4555-8555-5555555550e5'), 'failed', current_setting('t.key_e')), true,
  'retry: a platform admin approves a failed refund again');
reset role;
select is((select stripe_refund_id from public.setup_fee_refunds where tenant_id = '55555555-5555-4555-8555-5555555550e5'), null,
  'retry: approving from failed forgets the failed refund id');
select is(public.refund_transition((select id from public.setup_fee_refunds
    where tenant_id = '55555555-5555-4555-8555-5555555550e5'), 'approved', 'submitted'), true,
  'retry: the re-approved row is submitted again');
select is((public.billing_record_refund_event('cus_synthE', 'ch_synthE', 're_old1', 'failed', 0,
    (select id from public.setup_fee_refunds where tenant_id = '55555555-5555-4555-8555-5555555550e5')))->>'d4_state',
  'submitted', 'retry: an event for the old failed refund does not move the row');
select is((public.billing_record_refund_event('cus_synthE', 'ch_synthE', 're_new2', 'pending', 0,
    (select id from public.setup_fee_refunds where tenant_id = '55555555-5555-4555-8555-5555555550e5')))->>'d4_state',
  'submitted', 'retry: the new refund is adopted while it is pending');
select is((select stripe_refund_id from public.setup_fee_refunds where tenant_id = '55555555-5555-4555-8555-5555555550e5'), 're_new2',
  'retry: the new refund id is stored');
select is(public.refund_transition((select id from public.setup_fee_refunds
    where tenant_id = '55555555-5555-4555-8555-5555555550e5'), 'submitted', 'submitted', null, null, 're_other3'), false,
  'retry: a different refund id never moves the row');
select is((public.billing_record_refund_event('cus_synthE', 'ch_synthE', 're_new2', 'succeeded', 0,
    (select id from public.setup_fee_refunds where tenant_id = '55555555-5555-4555-8555-5555555550e5')))->>'d4_state',
  'succeeded', 'retry: the new refund finishing moves the row to succeeded');

-- ------------------------------------------------------------ releasing a hold (admin only)
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000050a1","role":"authenticated"}';
select throws_ok($$select public.billing_release_hold('00000000-0000-4000-8000-000000000000', 100)$$, '42501', null,
  'release: an owner is refused');
reset role;
set local request.jwt.claims = '{"role":"service_role"}';
select throws_ok($$select public.billing_release_hold('00000000-0000-4000-8000-000000000000', 100)$$, '42501', null,
  'release: the service is refused (a held row waits for a person)');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-0000000050d1', 'role', 'authenticated', 'iat', extract(epoch from now())::bigint, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true); -- S6 B4: a platform admin needs aal2 and a fresh totp
select is(public.billing_release_hold((select id from public.setup_fee_refunds
    where tenant_id = '44444444-4444-4444-8444-4444444450d4'), 29900), false,
  'release: refused while the refund window plus settle time has not passed');
reset role;
update public.setup_fee_refunds set window_ends_at = now() - interval '3 hours'
  where tenant_id = '44444444-4444-4444-8444-4444444450d4';
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-0000000050d1', 'role', 'authenticated', 'iat', extract(epoch from now())::bigint, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true); -- S6 B4: a platform admin needs aal2 and a fresh totp
select throws_ok($$select public.billing_release_hold((select id from public.setup_fee_refunds
    where tenant_id = '44444444-4444-4444-8444-4444444450d4'), 29901)$$, '22023', null,
  'release: an amount above captured minus refunded is refused');
select is(public.billing_release_hold((select id from public.setup_fee_refunds
    where tenant_id = '77777777-7777-4777-8777-7777777750a7'), 100), false,
  'release: a disputed row is refused');
select is(public.billing_release_hold((select id from public.setup_fee_refunds
    where tenant_id = '44444444-4444-4444-8444-4444444450d4'), 29900), true,
  'release: an admin releases a setup_line_missing row with a valid amount');
reset role;
select results_eq($$select state, amount_cents, hold_reason, decided_by::text, amount_source, stripe_refund_id
                    from public.setup_fee_refunds where tenant_id = '44444444-4444-4444-8444-4444444450d4'$$,
  $$values ('proposed'::text, 29900, null::text, 'd0000000-0000-4000-8000-0000000050d1'::text, 'admin'::text, null::text)$$,
  'release: the row is proposed with the stated amount, the admin recorded, the amount marked admin, no old refund id');

-- ------------------------------------------------------------ undelivered alerts
select is(public.billing_alert_record('refund_proposed', null, 'refund_proposed:synth1', 'not_connected'), true,
  'alerts: the service records an undelivered alert');
select is(public.billing_alert_record('refund_proposed', null, 'refund_proposed:synth1', 'not_connected'), false,
  'alerts: the same dedupe key is recorded once');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000050a1","role":"authenticated"}';
select is((select count(*)::int from public.billing_alerts), 0, 'alerts: an owner reads none');
select throws_ok($$select public.billing_alert_record('x', null, 'k', 'r')$$, '42501', null,
  'alerts: an owner cannot record one');
select set_config('request.jwt.claims', json_build_object('sub', 'd0000000-0000-4000-8000-0000000050d1', 'role', 'authenticated', 'iat', extract(epoch from now())::bigint, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true); -- S6 B4: a platform admin needs aal2 and a fresh totp
select is((select count(*)::int from public.billing_alerts where delivered_at is null), 1,
  'alerts: a platform admin reads the undelivered one');
reset role;
set local request.jwt.claims = '{"role":"service_role"}';
select is(public.billing_alert_mark_delivered('refund_proposed:synth1'), true,
  'alerts: a later delivery marks the alert delivered');
select is(public.billing_alert_mark_delivered('refund_proposed:synth1'), false,
  'alerts: marking it again changes nothing');
select is((select count(*)::int from public.billing_alerts where delivered_at is null), 0,
  'alerts: nothing is left undelivered');

-- ------------------------------------------------------------ audit and the tenants table
select is((select count(*)::int from public.audit_log
           where (action like 'billing.%' or action like 'usage.%')
             and metadata::text ~ '(\m(cus|pi|in|sub|ch|re)_[A-Za-z0-9]|@)'), 0,
  'audit metadata holds ids and enums only, never a Stripe id or an email');
select ok((select count(*) from public.audit_log where action in ('billing.refund_approved', 'billing.refund_transition', 'usage.period_closed')) >= 3,
  'the writers left audit rows');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname in ('public', 'private') and p.proname ~ '^(billing_|usage_|overage_|refund_|first_real_call)'
             and p.prosrc ~* '(update|insert\s+into|delete\s+from)\s+(public\.)?tenants\M'), 0,
  'no billing function writes public.tenants');

select * from finish();
rollback;
