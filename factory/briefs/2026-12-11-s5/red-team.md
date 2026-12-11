# S5 billing: Red team on O2

Target: O2 (ledger as truth, overage invoice item, D4 row with a first-real-call predicate, refund_mode). Checked at pin 4d04470: `src/modules/calls/process.ts` rejects non-phonic rows as PermanentError; `inbox_enqueue` (0300:167-189) requeues a row only if it is `dead` AND the provider sends the event again; `jobs/process-inbox/route.ts` runs batch 25 behind an external cron; no `vercel.json`.

O2 is the right family. Its failures are not in the ledger. They come from three gaps. First, every money effect depends on a single event, and nothing recovers that event if it is missed. Second, "live" is measured from the payment instead of from the tenant. Third, the state machine only covers states our own code creates.

## Failure 1: one event per money effect, no Stripe reconciler, nothing checks that the job runs

O2 closes and bills overage only on `invoice.created`. It writes the D4 row, `paid_at` and the setup amount only on `invoice.paid` (subscription_create). This is worse than the Bug seat's "late or duplicate" framing because the event can be lost outright. We ACK once the event is in the inbox, so Stripe counts it as delivered. If the inbox row goes `dead` (a PermanentError, `max_attempts`, or a lease that runs out on the last attempt, 0300:201-205), Stripe never sends it again (stripe-facts 6). In sandbox, Stripe's own retries stop after 3 tries over a few hours anyway. `provider_sync_state` (0200:111-118) exists, but O2 never uses it for Stripe.

**Scenario.** The owner replaces the setup Price in the dashboard, so `STRIPE_PRICE_SETUP` no longer matches the invoice line. Customer one pays. The `invoice.paid` handler finds no setup line and throws a PermanentError, and the row goes dead. No `setup_fee_refunds` row ever exists, so the window never opens and the job has nothing to alert on. On day 15 the D4 promise is broken without anyone knowing. A related case: the external cron is never set up on the new host, or runs only once a day. Then the only near-time path is the `after()` nudge, which swallows its errors. The overage falls to `billed_late`, or to nothing if the row dies. If `jobs/billing` never runs, no alert fires at all, because that job is what sends the alerts.

**Tests.**
- `tests/integration/billing-reconcile.test.ts :: dead-lettered invoice.paid(subscription_create) is recovered by the reconcile sweep :: setup_fee_refunds rows 0 -> 1 with window_ends_at = paid_at + window`
- `tests/integration/billing-reconcile.test.ts :: cycle invoice whose invoice.created row is dead is billed once by the sweep :: billed_state 'open' forever -> 'billed_late', one pending item`
- `tests/unit/billing-heartbeat.test.ts :: billing job last_run_at older than 2 x interval raises a platform alert from another route :: alerts 0 -> 1`

**Condition.** Add a step 0 to `jobs/billing`. It lists subscriptions, invoices and refunds for each linked customer since a `provider_sync_state` cursor, and feeds them through the same compare-and-set RPCs the webhooks use. A dead Stripe inbox row alerts a platform admin the same day. A heartbeat on `last_run_at` is checked from a second route. The schedule for every job route is committed to the repo before S5 is accepted.

## Failure 2: "live" is measured from `paid_at`, not from the tenant

The predicate requires `started_at > paid_at`. The Bug seat extends it only to calls made under an earlier subscription. Customer one, though, may already be live before S5 ships: forwarding under a manual arrangement, with no subscription at all. That tenant falls outside the Bug seat's fix, and the predicate ignores every call it has already taken. The Business cross answer makes this worse: it auto-approves on day 17 when there is "no completed call at all after paid_at". Tenants with other habits break this:
- **Forwards only after hours.** It pays on 20 December, holiday overflow is thin, and every call is a 6 s hang-up. A tenant that has been live since November gets an automatic refund.
- **Pauses under D3.** Suppose S3 answers paused calls with a "closed" script. Each of those calls is completed, lasts 10 s or more and hits the forwarding DID, so eligibility ends while the owner believes the service is off. Suppose instead the voicemail path skips Phonic. Then a tenant that pauses for days 1 to 14 is refunded even though forwarding was live. The pause history the window needs does not exist yet (S2-P3).
- **Never forwards.** A refund is correct here. But while S3 and S8 are missing, the predicate returns `unknown`, and the day-17 rule treats `unknown` the same as "never forwarded". It would refund every tenant above.

The same gap hits old data. Step 1 sweeps "ended calls not in `usage_entries`". It filters out calls before `paid_at` but never records that they were seen, so every run rescans the tenant's whole history without limit.

**Tests.**
- `tests/integration/billing-refund.test.ts :: tenant with a forwarded real call before paid_at and no earlier subscription is not eligible :: state 'eligible' -> 'ended_live', first_real_call_id = the pre-payment call`
- `tests/integration/billing-refund.test.ts :: auto-approve never fires while first_real_call is unknown :: 'approved' -> 'proposed'`
- `tests/unit/first-real-call.test.ts :: call answered under a D3 pause script does not count as live :: ended_live -> eligible (owner box)`
- `tests/integration/billing-usage-book.test.ts :: second sweep reads no call older than the tenant cursor :: calls scanned 10,000 -> 0`

**Condition.** Search the tenant's whole history from `forwarding_verified_at`, not from `paid_at`. A tenant that was already live sees "no setup fee refund applies" before it pays. `unknown` never auto-approves, whatever N is. The pause effect stays an owner box, and the code covers both answers. Booking keeps a per-tenant cursor that starts at the subscription start.

## Failure 3: Stripe states our rows do not model

O2 derives `billing_state` from `subscription.status`. It treats overage as `billed` once the item id is stored. The Portal can pause and resume (stripe-facts 5). A paused collection keeps the status `active` while invoices are voided or held. That has three effects. The page and admin metrics count a non-paying tenant as paying, which M-measurement forbids. The overage item sits on a voided invoice while our period reads `billed`, so it is never collected or retried. Service stays on for free.

Cancel at period end means no `invoice.created` for that cycle. O2's "after cancel: compute and alert" names no trigger. A `billed_late` pending item left after an immediate cancel stays on the Customer. A re-subscribe months later puts that old overage on the new first invoice, next to the setup fee, and the page never showed it.

Cancel, then reactivate, must undo any lapse or "cancel after refund" path that has already started. On currency, the Checkout guard checks the Price but not the session or invoice currency. With localized pricing or a second currency, the overage item's config currency will not match, Stripe rejects it, and the row dies (Failure 1 again).

**Tests.**
- `tests/integration/stripe-ingest.test.ts :: pause_collection set derives billing_state collection_paused and is not counted as paying :: 'active' -> 'collection_paused'`
- `tests/integration/billing-overage.test.ts :: overage item on an invoice later voided returns the period to unbilled and alerts :: billed_state 'billed' -> 'void' + 1 alert`
- `tests/integration/billing-overage.test.ts :: pending overage item left after an immediate cancel never reaches a re-subscription invoice :: pending items on customer 1 -> 0`
- `tests/integration/stripe-ingest.test.ts :: cancel_at_period_end then reactivate leaves no lapse alert :: lapse alerts 1 -> 0`
- `tests/integration/stripe-checkout.test.ts :: session currency differing from plan currency opens no D4 row and alerts :: D4 rows 1 -> 0`

**Condition.** For S5, the Portal offers only the payment method, invoices and cancel at period end. Pause and plan switching stay off, and each configuration field gets a register row first. `billing_state` reads `pause_collection` and `cancel_at_period_end` as well as `status`. `billed_state` follows the invoice status (`paid`, `void`, `uncollectible`) through the sweep. Each plan has one currency in config, checked on the session and on the invoice, and localized pricing stays off.

## Smaller fixes as conditions of O2

1. **Period close against booking.** The `invoice.created` handler and job step 1 both write one `usage_periods` row at the boundary. Both lock the row first. `usage_book_calls` never writes to a closed period: a late call becomes an adjustment. Bill overage in arrears at close plus `settle_hours` (as in the Bug cross answer). Test: `007_billing.test.sql :: parallel close and book on one period :: closed used_seconds changes -> never`.
2. **Disputes.** A `charge.dispute.created` on the first charge holds the D4 row, so the customer is never paid back twice, once by the chargeback and once by the refund. Test: `billing-refund.test.ts :: open dispute blocks D4 :: submitted -> held`.
3. **Tax.** Stripe Tax stays off in S5. The setup figure is read from the invoice line after discount and tax, never from config.
4. **Mobile, never suspend silently.** The mobile bar holds 5 items at most (`nav.ts:8`), so Billing may not show on a phone. Show the grace and lapsed state within one tap of Today on mobile, and send an email. `lapsed` never changes routing. Test: mobile e2e `:: owner in grace sees payment-failed from Today :: hidden -> visible`.
5. **Period dates.** Periods follow the billing anchor in UTC, not the calendar month. The page shows them in `tenants.timezone` and labels them "billing period", not "this month".
