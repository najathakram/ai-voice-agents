# S5 billing: options (Architect seat)

Evidence: `pack.md` (pin 4d04470) and `stripe-facts.md`. Money values (prices, setup fee, allowance, overage rate, thresholds, grace days, refund window, refund mode) are owner questions; every option reads them from configuration, never from code.

## Shared ground (O1, O2, O3)

- **One processor, provider branch.** `inbox_claim` claims rows of every provider (`0300:194-220`, no provider filter), so a second processor would steal Phonic rows. Replace the hard reject at `process.ts:42` with a dispatch map `{ phonic, stripe }`; unknown provider stays a PermanentError. One claim loop, one lease, one dead letter.
- **Fence token bundled.** `process.ts` is edited anyway and money effects run through it: `webhook_inbox.claim_token uuid` set by `inbox_claim`; `inbox_complete`/`inbox_fail` take `p_claim_token` and match `(id, state='processing', claim_token)`. About 50 lines. Every Stripe effect is also idempotent on its own (compare-and-set rows, Idempotency-Key), so the token is defence in depth. Tell P14 (S7 panel), which owns the queue ADR.
- **Payload scrub is fine.** Handlers treat the event as a trigger, re-fetch the object and keep what they need in our own rows (L-019), so `inbox_complete` scrubbing (`0200:183`) loses nothing.
- **Webhook.** `src/app/api/webhooks/stripe/route.ts` + `src/modules/billing/ingest.ts`, Phonic shape (`ingest.ts:20-69`): `stripe-signature` precheck, 1 MB cap, raw body, `constructEvent` (`stripe@23.3.0`), 503 `not_configured` without the secret, `inbox_enqueue('stripe', event.id, ...)`, 500 on persist error, then ACK; unknown types ACK `ignored`. Tenant is resolved in the handler from our `billing_customers` row (customer id to tenant), never from Stripe metadata alone.
- **Adapter.** `src/integrations/stripe/{client,billing (interface),fake (strictFake, P28),verify}.ts`. No keys = `not_configured`; the Billing page says billing is not connected, button disabled and explained. `env.ts` gains optional `STRIPE_PRICE_MONTHLY`, `STRIPE_PRICE_SETUP`.
- **Checkout and Portal.** `src/app/api/billing/{checkout,portal}/route.ts`, `requireRole(['owner'])`. Checkout: get or create the Customer (Idempotency-Key `customer:<tenant_id>`), store the mapping, `mode=subscription` with [monthly price, one-time setup price] (setup is "on the initial invoice only", stripe-facts 1), `client_reference_id = tenant_id`, key from tenant, plan and a hash of the params (L-315). Refuse if a non-terminal subscription exists. Retrieve both Prices first and refuse if amount or currency differs from plan config (choke point plus pin test, L-345): the page cannot show an amount Stripe will not charge.
- **Subscription state (b).** On `checkout.session.completed`, `customer.subscription.*`, `invoice.paid`, `invoice.payment_failed`: re-fetch the subscription, then one RPC `billing_apply_subscription` that writes only if the fetch is newer than `synced_at` (compare-and-set). Out-of-order events converge on Stripe's current state; duplicates stop at `unique (provider, dedupe_key)`. Period dates come from the subscription item (`items.data[].current_period_*`); needs a register row first.
- **Entitlement (g).** Billing never writes `tenants.status`: `suspended` makes `is_member`/`has_role` false (`0100:92,111`) and locks the owner out of their own call history. Derived `billing_state`: `none | incomplete | active | grace | lapsed`. `past_due` = `grace` for `grace_days` (config), owner alert `payment_failed` (S4 kind), banner. `unpaid`, `canceled` or grace over = `lapsed`: owner and platform admin alerted; any routing fallback (owner voicemail, as D3) is an audited platform-admin action under SRS-14, never automatic in S5. `incomplete` and `trialing` never count as paying.
- **Migration.** `20261212000100_billing.sql`. Main ends at `20261209000600`; S4 claims `20261209000700`, P26 `20261211000700`, S3 proposes a duplicate 0600. A new date prefix sorts after all and cannot collide.

## O0: do nothing

No billing; the owner invoices by hand outside the product. Diff 0. Fails FR09 P0 (`docs/01-product.md:17`), SRS-12, Gate B (`docs/18-release.md:5`), blocks S6-9. D4 lives in the owner's diary. Comparison only.

## O1: smallest change (Checkout, Portal, subscription state, meter display; overage and D4 by runbook)

- **Home:** `src/modules/billing/{subscription,usage,events}.ts` + `src/integrations/stripe/*`. **Files:** shared ground, `src/app/(app)/billing/page.tsx`, `nav.ts`, a small `src/app/api/jobs/billing/route.ts`, `docs/runbooks/billing-overage-and-setup-refund.md`.
- **Migration:** `billing_plans` (platform config: code, price ids, allowance_minutes, overage_cents_per_minute, thresholds int[], grace_days, refund_window_days), `billing_customers`, `billing_subscriptions`, `billing_payments` (first invoice, PaymentIntent, setup line cents, paid_at, refunded_cents), fence token; RPCs `billing_link_customer`, `billing_apply_subscription`, `billing_record_payment`; owner-only SELECT (`has_role(owner)`) plus platform admin.
- **Diff:** about 1,400 lines incl. tests. **Sizing:** about 7 h, one brief.
- (a), (b), (g) as shared. (c) no automatic signal: the job alerts the platform admin at day 12 and 14 after `paid_at`; a person decides. (d) runbook: refund exactly `setup_fee_cents` against the recorded PaymentIntent, check `amount_refunded` first, keep the subscription; typed into the dashboard by hand. (e) platform admin only, by hand; `refund.*` events update `refunded_cents` so the page stays honest. (f) meter shows completed-call seconds since period start, rounded up at the total; no alerts, no overage charged.
- **Replaces later:** nothing in code; O2 builds on these files and the runbook becomes the fallback.
- **Weak spot:** a person copies an overage figure into Stripe every month (where a wrong money figure enters); 80/100% alerts (M-measurement:77-80) not met.

## O2: our ledger as the truth (recommended)

- **Home:** `src/modules/billing/*` for every billing rule; `src/integrations/stripe/*` for the wire; one job route `src/app/api/jobs/billing/route.ts` (bearer pattern of `process-inbox`).
- **Migrations:** `20261212000100_billing.sql` (O1's tables plus below) and `20261212000200_billing_go_live.sql` (real-call predicate, lands after S3's `phone_numbers`).
- **Tables** (tenant_id, `unique (tenant_id, id)`, composite FKs, RLS, SELECT-only, owner read):
  - `usage_periods`: subscription id, `period_start/end`, snapshot of plan terms taken at open (allowance, rate, thresholds, rounding), `used_seconds`, per-threshold `alert_sent_at`, `closed_at`, `overage_minutes`, `overage_cents`, `stripe_invoice_item_id`, `billed_state (open|billed|billed_late|none)`.
  - `usage_entries`: `call_id` (FK to `calls`), `period_id`, `billable_seconds`, `kind (call|adjustment)`, unique `call_id` for `kind='call'` (docs/03 "unique source event"). Append-only; a duration that changes after close becomes an adjustment in the open period.
  - `setup_fee_refunds`: `payment_id` (unique), `state (eligible|ended_live|due|proposed|approved|submitted|succeeded|failed|canceled)`, `window_ends_at`, `first_real_call_id`, `amount_cents`, `stripe_refund_id`, `idempotency_key`, `decided_by`.
  - RPCs, each a compare-and-set with an audit row, parent locked first (L-010, L-017): `usage_book_calls`, `usage_close_period`, `usage_mark_alert`, `refund_transition(p_id, p_from, p_to, ...)`; `billing_approve_refund(p_id)` for platform admins.
- **Job route steps**, each idempotent: (1) book usage by sweeping ended calls not in `usage_entries` (derived from our rows, Phonic path untouched); (2) threshold alerts via S4 `private.notify`, dedupe `usage_<n>:<period_id>`; (3) end or advance D4 rows; (4) submit approved refunds.
- **Diff:** about 3,200 lines incl. tests (about 1,300 product, 450 SQL).
- **(a)** as shared. **(b)** subscriptions as shared; Refund objects re-fetched by id and state moves only forward (`submitted` to `succeeded|failed`); overage invoice item keyed `overage:<period_id>`, id stored on the period, replay is a no-op.
- **(c) first real call:** the first call with `status='completed'`, `duration_seconds >= min_real_call_seconds` (config, default 10), `started_at > paid_at`, `dialed_e164` = a tenant `phone_numbers.forwarding_did` whose forwarding is verified (`forwarding_verified_at`, which S3 or S8 must add) and `started_at >= forwarding_verified_at`, and `caller_e164` not in the tenant's test callers (member phones from onboarding; S8 owns the list). Test-DID calls never match: the test DID is no tenant's `forwarding_did`. One SQL function `private.first_real_call(p_tenant)`. Until S3 and S8 feed it, it returns "unknown", and unknown never refunds automatically (forces approval). The job re-checks at execution, under the row lock, after `settle_hours` (config, default 2) past `window_ends_at`, so a day-13 call whose webhook lands late still ends eligibility (L-020). D3 pause: whether paused days extend the window is an owner box; `window_ends_at` is stored, so either answer changes one computation (needs pause history from S2-P3).
- **(d) amount:** on `invoice.paid` with `billing_reason=subscription_create`, record from the re-fetched invoice the setup line (matched by setup price id) amount plus its tax, the PaymentIntent (via `invoice_payments`, stripe-facts 4) and `paid_at`. Refund exactly that recorded figure as a partial refund, never recomputed from config, never the whole first payment (month one was real service). Before submitting, re-fetch the charge and refuse if `amount_refunded + amount > amount_captured`. Key `d4:<refund row id>`, reason `requested_by_customer`, metadata ids only. Keep the subscription; `cancel_after_refund` is an owner config flag.
- **(e) failure and who:** `refund_mode` config: `dry_run` (default in test: record `proposed`, alert platform admin, move no money), `approve` (platform admin via `billing_approve_refund`; S6 adds the button, until then a documented call), `auto`. `refund.failed` or a Stripe error sets `failed` and alerts the platform admin (alerts never throw; provider error text redacted, L-407). No automatic retry with a new key: a retry first lists refunds on the PaymentIntent (L-027), then moves `failed` to `approved` by hand. The business owner cannot trigger a refund in the app; support uses the same RPC so it is recorded. S4 needs kinds `setup_fee_refunded`, `refund_failed`.
- **(f) usage:** billable seconds = `calls.duration_seconds` (whole seconds, `normalize.ts:60`) of `completed` calls; `failed` calls and `exclude_dispositions` (config, default empty) left out; transferred calls count their full recorded duration (no AI versus post-transfer split exists, pack 4; stated in the definition); calls before `paid_at` or from test callers left out. Rounding `period_ceil` (sum, round the total up to minutes) by default, `per_call_ceil` as config; the page states the rule. A call belongs to the period containing `started_at`; periods from the Stripe subscription item. Thresholds are a config list (75/90/100 or 80/100: owner picks).
- **Overage:** on `invoice.created` with `billing_reason=subscription_cycle`, close the ended period and add one invoice item (`overage_minutes x` the snapshot rate) to that draft. If it is no longer a draft, create a pending invoice item for the next invoice and mark `billed_late`. After cancel: compute and alert the platform admin; no automatic charge. The draft window and invoice items on a draft subscription invoice are NOT in the register: add rows before brief B.
- **Replaces later:** nothing planned. If Stripe should own metering later, a pusher reads the ledger (`identifier = usage_entries.id`, reuse-audit :47-56); no table is thrown away.
- **Sizing:** about 15 h, three briefs with disjoint files:
  - **A (6 h):** migration 0100 (all tables, RPCs, fence token), adapter and fake, webhook route and ingest, `process.ts` dispatch, `billing/events.ts` registry (entries call `overage.ts` and `refund.ts`, created as stubs returning `skipped`), `subscription.ts`, checkout and portal routes, env keys. This is O1's code without the page.
  - **B (5 h, after A):** `usage.ts`, `overage.ts`, `jobs/billing/route.ts` steps 1 and 2, Billing page, `nav.ts`.
  - **C (4 h, after A and S3's `phone_numbers`, parallel with B):** migration 0200, `refund.ts`, `jobs/billing/refund-steps.ts` (steps 3 and 4, imported by B's route).

## O3: Stripe Billing Meters for overage, plus the automatic refund

As O2 for (a) to (e) and (g). Overage moves to Stripe: a metered Price (`recurring[usage_type]=metered`, `recurring[meter]`, register :48) with a free first tier equal to the allowance, added at Checkout; the job pushes one meter event per `usage_entries` row (`identifier` = row id, within 35 days, one concurrent call per customer per meter) and handles `v1.billing.meter.error_report_triggered` thin events.

- **Home:** split: our ledger for display and alerts, Stripe's meter for money, plus a reconciliation job. Two homes for one number.
- **Contracts:** metered plus licensed in one Checkout is UNVERIFIED (register :49); a free first tier not found (stripe-facts 7); Stripe now points new builds to Metronome (stripe-facts 7, register :48); the Portal cannot update usage-based subscriptions (stripe-facts 5), which blocks plan switching later.
- **(f):** rounding partly moves to the meter aggregation formula (register :26, enum not fully listed).
- **Migration:** O2 minus overage columns plus `usage_entries.meter_pushed_at`. **Diff:** about 2,900 lines. **Sizing:** about 14 h, three briefs as O2.
- **Replaces later:** likely a move to Metronome or invoice items; the meter wiring is thrown away.

## Test strategy (h), all options

- **Unit (builders run these plus lint and typecheck):** strict fake Stripe adapter (unknown method throws, L-409); table-driven state machines (`setup_fee_refunds`, `billing_state`); usage maths (both rounding modes, a call at exactly `period_end`, late adjustment, exclusions); webhook precheck (401, 413, 503); signature with real HMAC over the raw body (L-003); checkout refuses on price mismatch; each test shown able to fail.
- **Integration (CI only):** `stripe-mock` for request shapes, MSW for event sequences: duplicate, `updated` before `created`, `invoice.paid` replay, refund failed then manual retry, `invoice.created` after the draft window (`billed_late`), cross-tenant (tenant A's customer never writes tenant B's rows), non-owner 403 on checkout and portal. A billing PR does not merge on the unit lane alone (RouteFlow L-409).
- **pgTAP:** RLS on new tables (`000_rls_all_tables`), owner reads, manager and staff do not, platform admin reads; RPCs revoked from `authenticated`; stale `synced_at` and backward refund transition rejected; one usage entry per call; parallel `usage_book_calls` never double count (L-017).
- **Not in CI:** test clocks on a real test account wait for BLK-03; recorded fixtures land with P15. Mock evidence is never reported as live.

## Architect seat scores

0 to 4. Criteria: pattern (P), one home (H), simplicity (S), future-proofing (F), scale (Sc), diff size (D).

| Option | P | H | S | F | Sc | D | Score | Evidence |
|---|---|---|---|---|---|---|---|---|
| O0 | 0 | 2 | 4 | 0 | 0 | 4 | 1 | Fails FR09 P0 and Gate B (`docs/18-release.md:5`); blocks S6-9. |
| O1 | 3 | 4 | 4 | 3 | 1 | 3 | 2 | Standard hosted pages plus re-fetch, but overage typed by hand monthly; 80/100% alerts (M-measurement:77-80) not met. |
| O2 | 3 | 4 | 2 | 4 | 4 | 1 | 3 | Matches M-measurement:90 "our usage ledger is the source of truth" and docs/14 `reportOverage`; every money effect is a compare-and-set or keyed request; largest diff. |
| O3 | 2 | 1 | 2 | 1 | 3 | 2 | 1 | Two truths for one number; register :49 UNVERIFIED; Stripe steers new builds to Metronome (stripe-facts 7). |

**Top option:** O2 as briefs A, B, C. Brief A alone is O1's code, so stopping after A leaves the product at O1 with nothing to undo.

**Give up:** automatic refund execution in S5. Ship `refund_mode` `dry_run` and `approve` only; `auto` waits until S8 writes `forwarding_verified_at` and one real customer has passed the window. Eligibility row, predicate and job still ship.

**Hard veto:** O3, "breaks a CLAUDE.md never rule": the money path rests on a contract the register marks UNVERIFIED (:49) on a Stripe line no longer recommended for new builds, which a later move to Metronome or invoice items would replace (also the plaster test).

**Risks for the chair:**
1. Register rows missing before build: Refunds create, invoice items on a draft subscription invoice and the draft window, `invoice_payments`, period dates on the subscription item under 2026-11-18.endive, `invoice.paid` and `charge.refunded` fields.
2. D4 cannot be automatic until S3 (`phone_numbers`) and S8 (`forwarding_verified_at`, test callers) exist.
3. S3's proposed `20261209000600` collides with main; S5 uses `20261212000100` and `...0200`.
4. The fence token edits `inbox_*` functions that P14 may replace; coordinate in the S7 panel.
5. Late webhooks near `period_end` and `window_ends_at`; settle windows are config.
6. Owner boxes: prices, setup fee, allowance, overage rate, thresholds, grace days, refund window, pause effect on the window, refund mode, cancel after refund, counted dispositions.
