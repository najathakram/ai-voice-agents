# System run (Q39)

One integration test, `tests/integration/system-run.test.ts`, drives a single synthetic business through every flow the product implements, on the local Supabase stack, with every provider a fake. Its point: a platform admin saves provider keys through `saveSecret` (the `/admin/keys` path), and every webhook in the run verifies against that stored value. The run removes the provider values from the environment, so a pass shows that dashboard-entered keys drive the system.

Everything is synthetic: random fake keys per run, 555-01xx numbers, example.com addresses, no network, no real provider. It is not live provider evidence.

## Run it

```
corepack pnpm env:local            # once, against a running local stack
corepack pnpm exec vitest run --project integration tests/integration/system-run.test.ts
```

It runs in the normal integration suite (CI) as well. It restores the billing plan's Price ids, the platform text sender and the environment. It DELETES every stored key (`platform_secrets`) at start and end, so never run it against a stack whose /admin/keys values you want to keep; it also leaves one platform-level `text_consents` row (append-only) on a local stack.

## What it covers

| Step | Flow | Real code driven | Fake / seam |
|---|---|---|---|
| 1 | Admin saves 11 keys, `getConfig` returns them; an owner cannot save | `saveSecret`, `getConfig` | none (real RPC, aal2 session) |
| 2 | Call: signed Phonic `conversation.ended`, then `.analysis` and `.transferred` (official fixtures) give the call, transcript, summary, transfer on the right tenant; wrong signature gives 401 and nothing queued | `ingestPhonicWebhook`, `processInboxBatch` | signed with the saved secret |
| 3 | The caller becomes one customer linked to the call | `link_call_contact` (via process) | none |
| 4 | Owner alert: in-app alert, email once; urgent call: text not sent while TEXTS_LIVE is off, owner emailed instead | `deliverNotificationsBatch`, `sendText` gate | `FakeEmail`, `FakeSms` |
| 5 | Booking (dashboard path): free slots, hold, confirm only after the calendar write; a failed write leaves it not confirmed, no event | `freeSlots`, `holdVisit`, `confirmVisit` | `FakeCalendar` through `defineWorld` |
| 6 | Billing: checkout, signed Stripe webhooks, subscription active, first payment, usage booked for the call minutes | `createCheckoutSession`, `ingestStripeWebhook`, `loadBillingPage`, `usage_book_calls` | strict Stripe fake (the real factory must accept the saved key) |
| 7 | Inbound text signed with the saved Twilio token is stored on the right tenant; its body is not kept in the inbox payload | `ingestTwilioWebhook`, inbox processing | signature made with the saved token |
| 8 | A second business reads none of the first's rows and cannot save keys | RLS | none |

## Not covered (by design)

- Voice booking: not built. Booking happens from the dashboard, so step 5 drives the scheduling module.
- Outbound provider calls with the saved keys (Phonic REST, Twilio send, Resend send, Stripe API, Google OAuth consent): the fakes stand in. Step 1 proves each saved value is read back; step 4 sets the email fake's key state and the text fake's live state from the saved values; step 6 requires the real Stripe factory to accept the saved key. The first real call to each provider needs the live keys.
- Texts while TEXTS_LIVE is on: the gate is covered by existing tests; this run asserts the off behavior only.
- Owner texts for any kind other than an urgent call: by design none are sent (documented in the S4 notification rules).

## Result (3 consecutive runs on a scratch stack)

| Run | Tests | Result |
|---|---|---|
| 1 | 18 | pass |
| 2 | 18 | pass |
| 3 | 18 | pass |

No product defect was found, so no step is skipped.
