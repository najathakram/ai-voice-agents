# Billing (S5): src/modules/billing/, src/integrations/stripe/, migration 20261212050000_billing.sql
Ruling: factory/briefs/2026-12-11-s5/decision.md (O2, "our ledger is the truth"). Stripe test mode only; amounts are config in `billing_plans`.

## Stripe adapter (src/integrations/stripe/)
- client.ts: `STRIPE_API_VERSION` (2026-11-18.endive, stripe@23.3.0 exact), `isUsableStripeKey(key, appEnv)` (refuses live keys off production), `createStripeBilling`, `getStripeBilling`, `constructStripeEvent`, param mappers `toCheckoutSessionParams` `toRefundCreateParams` `toInvoiceItemCreateParams`
- billing.ts: `StripeBilling` interface (customers, checkout, portal, subscriptions incl. listOpen, invoices, invoiceItems, refunds, charges.listForPaymentIntent) and its DTO types; `StripeApiError`, `RequestKey` (Idempotency-Key)
- verify.ts: `verifyStripeWebhook` (raw body + signature). fake.ts: `createStrictStripeFake` (unit tests; no network)

## Module (src/modules/billing/)
- types.ts: status/state enums (`SUBSCRIPTION_STATUSES`, `TERMINAL_SUBSCRIPTION_STATUSES`, `REFUND_STATES`, `HOLD_REASONS`, `OVERAGE_STATES`), row types, `BillingPlan`
- plan.ts: `getActivePlan`, `parsePlanRow`, `includesSetupLine`, `overageStateAtClose`. money.ts: the ONE rounding home (`billableMinutes`, `overageCents`, `periodFigures`, `formatCents`)
- checkout.ts: `createCheckoutSession` (subscription + one-time setup line, no promo codes), `createPortalSession`; routes api/billing/{checkout,portal}
- ingest.ts: `precheckStripeWebhook`, `ingestStripeWebhook` -> `webhook_inbox` (`inbox_enqueue('stripe', event.id)`); route api/webhooks/stripe
- events.ts: `handleStripeInboxRow` (re-fetch then CAS RPC), `syncSubscription`, `recordFirstPaymentForInvoice`, `syncRefunds`, alert hook `setBillingAlert`/`safeAlert`. Dispatch from src/modules/calls/process.ts (`{phonic, stripe}` map under the S7 claim-token fence)
- state.ts: `deriveBillingState` (none/incomplete/active/collection_paused/ending/grace/lapsed), `currentSubscription`, `isStaleSubscriptionUpdate` (twin of SQL CAS: equal key applies)
- usage.ts: `runUsageBooking` (calls.duration_seconds -> usage_entries, rounds of `BOOK_BATCH`), `runUsageAlerts` (80/100)
- overage.ts: `runOverage` (close periods with p_next_state null, one pending invoice item keyed `overage:<period_id>`, list before create)
- refund.ts: D4 state machine steps `stepEligible` `stepAutoApprove` `stepSubmit` (adopts live refunds only; key `refundIdempotencyKey`) `stepAnnounce`
- notifier.ts: `createBillingNotifier` (S4 `notify_service`), `audienceFor`, `createBillingAlert`, `countUndeliveredAlerts`; undelivered alerts kept in `billing_alerts`. A kind told to owner and platform admin keeps two rows (`adminRowKind`: `platform_<kind>`, key `platform:<key>`), so one never marks the other. `OWNER_RETRY_KINDS`. `syncSubscription` skips the lapse alert while another subscription is live. wire.ts: `ensureBillingAlertWired` (called by `processInboxBatch` for every inbox route, and by billing-reconcile)
- job.ts: `runBillingJob` (usage, alerts, overage, refunds, lapse alerts, `runOwnerAlertRetry` (same key, up to `OWNER_RETRY_HOURS` 24), admin emails, heartbeat `partial` when mail fails); route api/jobs/billing (cron `oiee-billing` every 15 min). reconcile.ts: `runBillingReconcile` (sweep + heartbeat cross-check; also sends the admin emails, so a stopped billing job is still reported); route api/jobs/billing-reconcile (cron `oiee-billing-reconcile` hourly :37)
- platform-alerts.ts: `runPlatformAlertEmails` (limit 20), `createPlatformAlertStore`, `createPlatformAlertEmailer(client, env)`; needs `PLATFORM_ALERT_EMAIL`, `RESEND_API_KEY`, `EMAIL_FROM`, else rows wait and count as failed
- queries.ts: `loadBillingPage`, `isBillingConnected`; copy.ts: all shipped billing text. UI: src/app/(app)/billing/, src/components/billing/* (owner only; nav role filter). e2e: billing.spec.ts (incl. Billing in the phone More sheet for the owner only)

## DB (20261212050000_billing.sql)
Tables: billing_plans, billing_customers, billing_subscriptions, billing_payments, usage_periods, usage_entries, setup_fee_refunds, billing_alerts. RPCs: billing_link_customer, billing_record_checkout_terms, billing_apply_subscription (CAS; refuses a second live subscription under the tenant lock: `duplicate_payment`; live copy in 20261213010100), billing_record_first_payment, billing_record_refund_event, billing_approve_refund, billing_decline_refund, billing_release_hold (admin), billing_hold_for_dispute, billing_approve_overage, billing_alert_record, billing_alert_mark_delivered, usage_book_calls, usage_close_period, usage_mark_alert, refund_transition, overage_transition, billing_first_real_call (seam -> private.first_real_call, unknown until S8). pgTAP: supabase/tests/database/050_billing.test.sql
