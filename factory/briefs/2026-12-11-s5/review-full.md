# Full review of S5 billing (A + B + C + lead edits), adversarial, money class

Reviewer: independent, read only. Worktree `.claude/worktrees/s5`, branch feat/s5, base main 4d04470, uncommitted tree as of
2026-12-11. I read the migration and the pgTAP as Postgres would, and traced every RPC call in TS against its SQL signature
and return shape. All RPC parameter names and return keys match. I compared the notifier with S4's `notify_service`
(`git show feat/s4:supabase/migrations/20261212020100_notifications.sql`).

**Verdict: PASS WITH FIXES** (0 blockers, 6 majors, 9 minors). I found no path that charges or refunds a wrong amount, or
charges or refunds twice. Refund and overage both list before they create, use a keyed Idempotency-Key, and move through
compare-and-set. I found no cross-tenant read or write. Billing never writes `tenants`. Phonic behaviour in `process.ts` is
unchanged; only the dispatch map and the Stripe lease guard were added. Fix every major before merge.

**review-A follow-up:** all 12 fixes are present and correct: M1 (Stripe `subscriptions.list` plus `listOpen` in both
branches, with tests), M2 (state derived in SQL), M3 (service cannot leave `held`), M4 (row id or stored id only), M5
(keyset cursor plus 5 minute lag, pgTAP case), M6 (strict `>`), and m1 through m6. M3 was only half done: see major 3.

## Majors

### 1. The pgTAP file has four syntax errors and one wrong figure, so the money proof never runs (owner: A)
- File: `supabase/tests/database/050_billing.test.sql:137`, `:270-271`, `:274-275`, `:355-356`; figure at `:269`
- Defect: these lines quote with a single `$` (`$values (...)$`, `$select ...$`). That is not a dollar quote. Postgres
  raises `syntax error at or near "$"` at line 135, the transaction aborts, and every later statement fails with "current
  transaction is aborted". Separately, `used_seconds = 60061` is 1,002 billable minutes (ceil(60061/60)), not 1,001. So
  the closes at `:270` and `:274` raise 22023 "does not match the ledger", not the mode guard they claim to test, and
  `:277` (`1, 25, 'awaiting_approval'`) throws.
- Scenario: CI pgTAP goes red at assertion 22 of 101. The RLS, compare-and-set, D4 state machine, cursor and
  `tenants` assertions never execute. If someone "fixes" only the quoting, the two M2 guard tests still pass, for the
  wrong reason.
- Fix: use `$$...$$` at all four places. Set `used_seconds = 60001` at `:269`, which gives 1,001 minutes, overage 1, 25
  cents.

### 2. Retrying a failed D4 refund adopts the failed refund: no money moves, and the owner is told it was sent (owner: C for refund.ts, A for SQL)
- File: `src/modules/billing/refund.ts:363` (adopts any refund carrying our `refund_row_id`, whatever its status),
  `:404` (the key is always `d4:<row id>`); `supabase/migrations/20261212050000_billing.sql:1236-1237`
  (`billing_approve_refund` from `failed` keeps `stripe_refund_id`), `:741` and `:1196` (`coalesce` keeps the old id).
- Defect: the ruling says "a person moves failed -> approved after the list check" so that a NEW refund is made. Instead,
  `stepSubmit` lists refunds, finds the failed R1 (it has our metadata), and moves the row `approved -> submitted` with R1.
  Even without the adoption, the same Idempotency-Key replays R1's failed response for 24 h. After 24 h a new R2 would be
  created, but the row still stores R1. R2's success never matches, and the next reconcile pass (`reconcile.ts:236`)
  replays R1 `failed` and moves the row back to `failed`.
- Scenario: R1 for $606.00 fails (the card is closed). An admin approves the retry. The row shows `submitted`, and the
  owner reads "We sent a $606.00 refund on Dec 30. Your bank shows it when it clears." (`copy.ts:251-254`). No refund
  exists. Reconcile flips the row to `failed`, the admin approves again, and the loop repeats. The setup fee is never
  returned.
- Fix: in `billing_approve_refund` from `failed`, set `stripe_refund_id = null`. In `stepSubmit`, adopt only a refund
  whose status is `pending`, `requires_action` or `succeeded`. Key the create `d4:<row id>:<n>`, where n is the number of
  failed or canceled refunds with our row id. Add a unit test: a failed R1 with our metadata, the row re-approved, gives
  exactly one `refunds.create` with a new key. Add a pgTAP case: after approve-from-failed, an event for R1 does not move
  the row.

### 3. A `held` D4 row can only be declined, so a refund we owe ends as "not approved" (owner: A)
- File: `billing.sql:343-356` (the only exit from `held` is `canceled`), `:1222` (`billing_approve_refund` accepts
  `proposed` or `failed` only)
- Defect: review-A M3 asked that leaving `held` become a platform admin action. The service path was removed, but no
  admin release was added. `held` rows include `setup_line_missing` (a setup line that was not found because
  `setup_price_id` was null or rotated when `invoice.paid` ran), `charge_missing`, `amount_too_large` and `manual`. Red
  F1 made `held` the state where "a person resolves it". The only resolution is decline.
- Scenario: a business paid $599. The plan's `setup_price_id` was edited before `invoice.paid` processed, so the row is
  `held setup_line_missing` with `amount_cents = 0`. Day 14 passes with no real call, and the refund is owed. The admin's
  only move is `billing_decline_refund`. The owner then reads "Your setup fee refund was not approved", and any refund
  happens outside the ledger.
- Fix: add `billing_release_hold(p_id, p_amount_cents)`, platform admin only. It moves `held -> proposed` only when the
  payment is not disputed and `0 < p_amount_cents <= amount_captured - amount_refunded` of the recorded payment, it
  re-checks the window plus settle, and it records `decided_by` and an audit row. Add pgTAP: an owner and the service are
  refused, an admin can release a `setup_line_missing` row with a valid amount, and a disputed row cannot be released.

### 4. Every platform-admin alert is dropped, with no record anywhere (owner: C, with the lead for the S4 contract)
- File: `src/modules/billing/notifier.ts:86` (`tenantId === null` gives `not_connected`), `:126-140` (`billing_attention`,
  `refund_failed`, `refund_proposed`, `setup_fee_refunded`); `job.ts:275-280`; `reconcile.ts:284`, `:291`;
  `wire.ts:10` (claims "no billing alert is a silent no-op"). S4's `notify_service` accepts only `usage_80`, `usage_100`,
  `payment_failed` and `ingest_delayed` (feat/s4 `20261212020100_notifications.sql:507`).
- Defect: `billing_job_stale` and `stripe_inbox_dead` carry no tenant, so they can never be sent: these are red F1's two
  safety nets. Every other admin kind is answered `invalid`, which maps to `not_connected`. Nothing is written to a table
  or a log. The jobs return only counts, which a cron throws away. The D4 human step depends on `refund_proposed`, and
  there is no admin UI (S6).
- Scenario: the reconcile cron stops, or a dead `invoice.paid` row means no D4 row exists. Nobody is told. A refund
  reaches `proposed` on day 14, and no admin hears of it. The owner reads "We are reviewing your setup fee refund and will
  email you" indefinitely. `refund_failed` and `dispute_opened` vanish the same way.
- Fix: until S4 has a platform channel, persist every undelivered billing alert. For example, add a
  `billing_alerts (kind, tenant_id null, dedupe_key unique, created_at, delivered_at)` table written by the notifier on
  any result other than `sent`, plus a pgTAP case. Have both job responses report `undelivered_alerts`. Ask S4 for a
  platform-admin recipient path (no tenant). Correct the `wire.ts` comment. Release check: S9 refuses while undelivered
  `refund_proposed` rows exist.

### 5. `payment_failed` (and, once added, the refund kinds) reach managers: the audience map is never applied (owner: lead, S4/S5 contract)
- File: `notifier.ts:37-51` (`AUDIENCE` says `payment_failed: ["owner"]`, but nothing reads it), `:89-95` (calls
  `notify_service` with no audience). S4's `private.notify` sends to `m.role in ('owner','manager')`, and
  `notify_default_email` turns email on for managers for `payment_failed`.
- Defect: the decision says "Owner only for payment and refund kinds". When S4 merges, the first failed card emails
  every manager and shows in their in-app list. Billing is owner only by ruling (RLS, page, nav and audit were all
  closed for this).
- Scenario: the owner's card is declined. Both managers get "payment failed" by email and in the app, the next day,
  without asking.
- Fix: S4 `notify_service` takes `p_roles member_role[]` (or `p_only_owner boolean`), and private.notify filters on it.
  The billing notifier passes `audienceFor(kind)` minus `platform_admin`. Add pgTAP in S4: `payment_failed` creates no
  manager notification.

### 6. The meter copy says test calls do not count, but the meter counts them (owner: C)
- File: `src/modules/billing/copy.ts:52` ("Test calls and calls before you paid do not count"); SQL
  `usage_book_calls` at `billing.sql:855-893`
- Defect: booking counts every `completed` call with `started_at >= usage_start_at` and only the disposition
  exclusions. Nothing knows a test call (that is the S8 seam). The page states a billing rule the code does not apply.
- Scenario: the owner makes 40 minutes of test calls in week one. They are on the meter, they count toward the 80% and
  100% alerts, and they are billed as overage once the switch is on, while the page says they are free.
- Fix: remove the test-call clause until S8 implements it. For example: "A minute counts while our receptionist is on a
  completed call for you, from answer to hang up, including after it transfers a caller to you. Calls before your plan
  started do not count." Add a `billing-copy` assertion that the definition does not mention test calls while
  `first_real_call` is the S5 body.

## Minors

### m1. The overage close sends a TS-derived state from the ACTIVE plan; SQL derives it from the PERIOD's plan and refuses a mismatch (owner: C)
- File: `src/modules/billing/overage.ts:304-309`; SQL `billing.sql:996-1009`
- Defect: the lead made `p_next_state` nullable for exactly this case, but `closeDuePeriods` still passes `next`. After a
  plan switch (a new code active, `standard` inactive with a different `overage_mode`), every old period raises 22023 on
  every run and never closes. `listClosable` also uses the active plan's `settle_hours`.
- Fix: pass `null` and count the summary from the returned `state`. Read `settle_hours` per period's plan, or let SQL
  decide (`not_settled` is already returned).

### m2. The compare-and-set "twin" pins the old rule (owner: B)
- File: `src/modules/billing/state.ts:86-88`, `tests/unit/billing-state.test.ts:89`
- Defect: the twin says an equal key is stale (`>=`). The SQL (M6 fix) applies an equal key. The test passes on a rule
  the database does not use.
- Fix: change it to `>` and flip the equal-key expectation, or delete the twin and its test.

### m3. Grace expiry alerts nobody, and lapse alerts only the platform admin (owner: B for events, C for job)
- File: `events.ts:403-415` (says the grace clock "belongs to the billing job"); `job.ts` has no such step;
  `notifier.ts:134` maps `billing_lapsed` to the admin only
- Defect: the ruling says "unpaid, canceled or grace over -> lapsed, owner and platform admin alerted". M4 box (owner
  emailed day 0, 3, 6) is not built either. Service is not changed, so nothing is suspended, but the owner is never told.
- Fix: add a job step that alerts the owner and the admin once when `past_due_since + grace_days` passes (dedupe
  `lapsed:<sub id>`). Send `billing_lapsed` to the owner too. Add a LATER row for day 3 and day 6 if the owner keeps M4.

### m4. Grace and ending copy imply the receptionist stops; S5 changes no routing (owner: C)
- File: `copy.ts:159-170` ("keeps answering until {date}. Update your card to keep it running.")
- Fix: state only what is true in S5. For example: "Your last payment did not go through. Update your card by {date}."
  Keep the stop wording for S6, when an audited fallback exists. This copy is marked OWNER.

### m5. "We email you at 80% and 100%" is not true by default (owner: C, lead for S4)
- File: `copy.ts:72`; S4 `notify_default_email` turns email on only for `urgent_call`, `usage_100` and `payment_failed`.
- Fix: use "We let you know at ..." or ask S4 to default `usage_80` email on for owners.

### m6. A lapsed (canceled) business has no Subscribe button (owner: C)
- File: `src/components/billing/billing-actions.tsx:155` (`canSubscribe = state === "none"`)
- Defect: Checkout allows a new subscription after a terminal one (returning business, M8), but the page offers only
  "Manage billing". The Portal cannot start a subscription.
- Fix: also allow Subscribe when the current subscription is terminal (`canceled`), and pass that from `queries.ts`.

### m7. The announce step can starve: terminal rows fill the 200 row page (owner: C)
- File: `refund.ts:111-117` (`order("window_ends_at").limit(200)`), `:418`
- Defect: `succeeded`, `failed` and `held` rows never leave those states. Oldest first, they eventually fill the page,
  and a new `proposed` row is never announced.
- Fix: list `proposed` separately, and list the others with `updated_at >= now - ANNOUNCE_DAYS`, newest first.

### m8. The page says "connected" for a key the adapter refuses (owner: C)
- File: `src/modules/billing/queries.ts:78-80`
- Defect: it checks only that the key exists. With `rk_live_` or `sk_live_` on staging, Subscribe is enabled and every
  click returns 503 `not_configured`.
- Fix: use `isUsableStripeKey(key, APP_ENV)` from `client.ts`.

### m9. `excluded_dispositions` cannot name `booking_pending` (owner: A)
- File: `billing.sql:55-56` versus `20261209000500_scheduling.sql:234-235`
- Fix: add `'booking_pending'` to the allowed list.

## Gaps against the ruling (not money risk; LATER rows or lead decisions)
- `cancel_after_refund` is stored and shown, but nothing acts on it. It defaults to false, so this is harmless.
- `refund_mode='auto'` and `overage_mode` other than `off` rest on contract rows still marked UNVERIFIED (pending item
  attachment, line amount after discount). Nothing stops a person switching them on. Add a release check.
- The decision says the lease guard releases "with no attempt penalty". The implementation costs one attempt (the code
  comment says so). Record it as a decision deviation.
