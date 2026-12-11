# Review of brief S5-A (ledger and wire), adversarial, money class

Reviewer: independent, read only. Base main 4d04470, worktree `.claude/worktrees/s5`, uncommitted S5-A files as listed in the brief.
I read the SQL the way Postgres 15 would and traced all 87 pgTAP assertions by hand. I found no syntax error, no missing
column, no unqualified name under `search_path = ''` and no missing grant. The plan count (87) matches. `authenticated`
can write only through the three admin RPCs. No RPC writes `public.tenants`. The required unique constraints are present.
Money is integer everywhere, and the parent (customer) row is locked first in every writer. The findings below are
defects I verified in the code.

**Verdict: PASS WITH FIXES** (0 blockers, 6 majors, 6 minors; fix every major before merge)

## Majors

### M1. Checkout's "already subscribed" check reads only our webhook mirror, so a second Checkout can double-charge
- File: `src/modules/billing/checkout.ts:157-158`, `:174-187`
- Defect: the refusal checks only `billing_subscriptions`. That table fills only when the durable job processes the
  webhook. `listOpen` covers `status=open` sessions only. A session that is complete but not yet processed is neither,
  so nothing refuses it. In the new-customer branch (`:175-180`) the open-session check is skipped entirely. Stripe's
  own `subscriptions.list` is already in the adapter (`billing.ts:181`) and is never called.
- Scenario: the owner pays (Stripe creates the subscription at once) and lands on `/billing?checkout=success`. The
  inbox job has not run yet, so the page still offers Subscribe. The owner clicks again: no row, no open session. A
  second session is created and paid, a second 599 + 299. S5-B's `duplicate_payment` only records the harm. As a side
  effect, `recordCheckoutTerms` overwrites the first session's terms, so if the plan changed in between, the first
  payment is routed wrong.
- Fix: after the customer is resolved, in both branches, call `stripe.subscriptions.list({ customerId })` and refuse
  `already_subscribed` if any status is not terminal. Run `listOpen` in both branches. Add the contract register row
  for subscriptions list. Add a unit test: Stripe lists an `incomplete` subscription and the store lists none, so the
  call is refused and `checkoutSessions.create` is called 0 times.

### M2. `usage_close_period` lets the caller close straight into `billing` whatever `overage_mode` says
- File: `supabase/migrations/20261212050000_billing.sql:914-916`, `:945-951`
- Defect: `p_next_state` may be `billing` or `awaiting_approval` with no check against `v_plan.overage_mode`. The
  comment at `:992-993` ("under 'review' only billing_approve_overage can do it") is false for this path, because
  `overage_transition`'s mode guard is never reached.
- Scenario: the job reads the plan with `overage_mode='auto'`. The owner then answers M3 and sets `off` or `review`.
  The job, still holding the stale plan (or any caller bug), closes with `'billing'`, and the next step creates a
  pending invoice item. The customer is charged overage with no approval, or with the switch off.
- Fix: derive the state in SQL. If `p_overage_cents = 0` or the mode is `off`, the state is `not_charged`; `review`
  gives `awaiting_approval`; `auto` gives `billing`. Raise 22023 when `p_next_state` differs, or drop the parameter.
  Add pgTAP: with mode `off` and `overage_cents > 0`, a close with `'billing'` is refused.

### M3. A `held` D4 row can be released to `proposed` with no guard
- File: `billing.sql:334` (allowed pair `('held','proposed')`), `:1108-1128` (no branch for it)
- Defect: `refund_transition(id,'held','proposed')` runs as the service role and skips the guards that
  `eligible -> proposed` has: window plus settle passed, evidence present. It also does not check that the payment is
  not disputed or that `amount_cents > 0`. It wipes `hold_reason` (`:1135`). `setup_line_missing` and `setup_mismatch`
  rows carry `amount_cents = 0`.
- Scenario: a row is held for `disputed` (or `setup_line_missing`) on day 2. A job step or retry moves it
  `held -> proposed` on day 3 with no evidence. The admin queue then shows a normal proposal: the hold reason is gone
  and the window has not ended. The admin approves a refund for a disputed charge, or a zero or unknown amount. The
  only remaining guard is S5-C code that is not written yet.
- Fix: remove `('held','proposed')` from `refund_transition_allowed`, or give it the full `eligible -> proposed`
  guards plus `amount_cents > 0` and `not y.disputed`. Make leaving `held` a platform-admin action (like decline), in
  `billing_approve_refund` or a new `billing_release_hold`. Add pgTAP: a held disputed row cannot be moved to
  `proposed` by the service.

### M4. `billing_record_refund_event` adopts any refund on the charge while our refund id is unknown
- File: `billing.sql:713-723`
- Defect: when `v_row.stripe_refund_id is null` and `p_row_id is null`, any refund id on that charge moves the
  `submitted` row and is stored as ours. That happens in the window between `approved -> submitted` and the
  `submitted -> submitted` id record (a crash, or the job's next step).
- Scenario: the job moves the row to `submitted` and crashes before `refunds.create`. A person makes an unrelated
  partial refund on the same charge in the Dashboard (no metadata). Its `refund.updated` succeeded event moves our row
  to `succeeded` with the wrong refund id. The retry sees `succeeded` and never creates the D4 refund. The customer is
  shown "refunded" but never receives the setup fee.
- Fix: when `v_row.stripe_refund_id is null`, require `p_row_id = v_row.id` (the handler passes metadata
  `refund_row_id`). Otherwise require `v_row.stripe_refund_id = p_stripe_refund_id`. A refund matching neither updates
  only `amount_refunded_cents`. Add a pgTAP case.

### M5. The usage cursor loses calls and can stall forever
- File: `billing.sql:821-829`, `:884-887`
- Defect 1: `calls.updated_at` is `now()`, the writing transaction's start time (`private.set_updated_at`). The
  cursor moves to the largest `updated_at` seen. A call whose update committed after the scan but started before it
  carries an older `updated_at` and is never scanned again.
- Defect 2: the scan is `updated_at >= cursor order by updated_at, id limit N`. If more than N calls share one
  `updated_at` (one statement updates many calls; see `20261209000400_customers.sql:876`, the contact merge, and the
  bulk follow-up at `20261209000300_security_hardening.sql:123`), every run rescans the same N rows. The cursor never
  moves and `has_more` stays true.
- Scenario: merging a frequent caller's contact with 250 calls stops booking for that tenant for good. The meter
  freezes, the 80% and 100% alerts never fire, and the overage figure is wrong. Separately, a webhook transaction that
  commits 300 ms after a booking run leaves one completed call unbilled.
- Fix: use a keyset cursor `(usage_cursor_at, usage_cursor_id)` with `(c.updated_at, c.id) > (cursor_at, cursor_id)`,
  and never advance it past `now() - interval '5 minutes'`. Rescans are idempotent by delta, so the lag costs nothing.
  Add a pgTAP case: 3 calls with one `updated_at` and `p_limit = 2` book all 3 over two runs.

### M6. Compare-and-set refuses an equal key, and Stripe keys are whole seconds
- File: `billing.sql:495`
- Defect: `v_sub.stripe_updated_at >= p_stripe_updated_at` returns `stale`. Stripe subscriptions have no updated
  timestamp, so the key can only be a whole-second time such as `event.created`. The decision has handlers re-fetch
  the object, so a second write with an equal key carries newer truth and is dropped.
- Scenario: at Checkout, `customer.subscription.created` (re-fetched while still `incomplete`) and
  `customer.subscription.updated` (re-fetched `active`) share the same second. The second write is refused. The ledger
  stays `incomplete` until the renewal a month later. The owner sees "Your payment did not finish", usage is not
  booked (`:814` skips incomplete), and Checkout refuses (`incomplete` is not terminal).
- Fix: count a write as stale only when it is strictly older (`>`). With re-fetch, an equal key is a safe idempotent
  re-apply. Keep the pgTAP "older never overwrites" case and add "an equal key with a re-fetched newer status applies".

## Minors

### m1. The live-key refusal misses restricted live keys
- File: `src/server/env.ts:42` (outside the S5-A list); the guard belongs in `src/integrations/stripe/client.ts:336-339`
- Defect: only `sk_live_` is refused. `rk_live_` (restricted live key) passes outside production, so a staging deploy
  with a restricted live key creates real charges and refunds. The comment at `client.ts:23` claims a refusal that
  does not cover this.
- Fix: in `getStripeBilling`, outside `APP_ENV=production`, accept only `sk_test_` or `rk_test_` prefixes and
  otherwise return `not_configured`. Add a unit test.

### m2. With no configuration id, the Portal falls back to the account default
- File: `src/modules/billing/checkout.ts:236`
- Defect: with `portal_configuration_id` null, the session uses the account default configuration, which may allow
  immediate cancel, plan switching or pause. The ruling allows exactly one configuration.
- Fix: return `not_configured` when `plan.portalConfigurationId` is null.

### m3. Managers can read billing state through `audit_log`
- File: `billing.sql:295-306` together with `20261209000100_tenancy.sql:202-206`
- Defect: billing audit rows carry the tenant id, and `audit_log_select` admits managers. They see
  `billing.subscription_applied {status: past_due}`, refund transitions and `refund_approved`. Billing is owner-only by
  ruling.
- Fix: in this migration, drop and recreate `audit_log_select` so rows with `resource_type` in (`billing_customer`,
  `billing_subscription`, `billing_payment`, `usage_period`, `setup_fee_refund`) need the owner role. Add a pgTAP case
  that a manager sees 0 billing audit rows.

### m4. A dispute can strand a submitted refund in `held`
- File: `billing.sql:766`
- Defect: `submitted` rows are moved to `held`. Our refund is already at Stripe, and `billing_record_refund_event`
  then ignores its success (state is no longer `submitted`). An admin decline would mark `canceled` a refund that was
  paid.
- Fix: leave `submitted` rows to the refund events. Set only `disputed = true` on the payment and hold the other
  states.

### m5. The pgTAP "no billing function writes public.tenants" skips the private helpers
- File: `supabase/tests/database/050_billing.test.sql:339-342`
- Defect: the scan covers only `public` functions. It misses `private.billing_audit`, `private.billing_lock` and
  `private.first_real_call`, whose body S8 will replace.
- Fix: include `n.nspname = 'private' and p.proname ~ '^(billing_|first_real_call|refund_|overage_)'`.

### m6. Contract and idempotency gaps
- Files: `factory/contract-register.csv`, `scripts/stripe-portal-config.mjs:129`
- Defect: `prices.retrieve` (the Checkout price check) and `subscriptions.retrieve/list` are used but have no
  register row, which breaks the brief's "record each new Stripe operation before coding it". The portal
  configuration create sends no Idempotency-Key, so a double run makes two configurations.
- Fix: add the rows. Pass `{ idempotencyKey: "portal-config:v1" }` to the create.
