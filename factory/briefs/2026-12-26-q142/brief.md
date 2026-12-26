# Brief: Q142 A trial canceled at its end is never charged the pending setup fee

Goal: a customer who cancels during the trial pays nothing, as the Billing page says. Trials are off today
(`trial_days` 0), so nobody is affected; this must be in place before they are switched on. Money: the owner merges.

## The fault
The setup fee waits as a pending invoice item on the trialing subscription (`ensureSetupItem`, Q99). A portal cancel
means "end when the trial does". `cleanUpSetupItemAfterCancel` runs on `customer.subscription.deleted`, after the end.
- https://docs.stripe.com/billing/invoices/subscription.md : for a subscription set to cancel at the end of the period,
  Stripe includes its pending invoice items in the final invoice it makes when the period ends.
- https://docs.stripe.com/billing/subscriptions/cancel.md : to prevent that, delete the pending items yourself.
So the final invoice carries the setup fee. This comes from the docs; no test clock has run (that needs the owner, P68).

## Rules
1. Trialing and set to end with the trial: our pending setup item for that subscription is deleted. This is in
   `syncSubscription`, so the webhook does it at once and the hourly sweep does it when the webhook was lost.
2. While that cancel stands, `ensureSetupItem` makes nothing and alerts nobody.
3. The customer keeps the plan after all: the next hourly sweep makes the item again, once, with the rules it has today
   (recorded amount, 3 hours left). Under 3 hours: `setup_item_late`, as today.
4. Stripe answers a repeated idempotency key with the first response for 24 hours, also after that item was deleted
   (https://docs.stripe.com/api/idempotent_requests.md ; header `Idempotent-Replayed: true`,
   https://docs.stripe.com/error-low-level.md ). A replayed answer whose item is gone is asked for again under a key
   made from the deleted item's id, so runs at the same time still share one key.

## Cases
| Case | Result |
|---|---|
| cancel at trial end, webhook arrives | pending item deleted, no alert |
| webhook lost | the sweep deletes it, and makes no new one |
| another subscription's item, an overage item, an item already on an invoice | left alone |
| not trialing (active, ends at period end) | no item list, nothing deleted |
| cancel_at later than the trial end | not a cancel at trial end (Q140): the fee stays |
| older state, a newer webhook won | nothing deleted; the newer one decides |
| delete fails | throws, the inbox retries |
| keeps the plan, cancels, keeps it again inside 24 hours | one item at the end |
| a replayed answer whose item still exists | no second item |

## Limits that stay
- A cancel in the last hour of the trial whose webhook is lost or late can still be billed: `cleanUpSetupItemAfterCancel`
  voids the final invoice while it is open; one already paid needs a refund by hand.
- A customer who keeps the plan again after the last sweep before the end pays no setup fee; staff get `setup_line_missing`.
- A setup item added by hand (docs/09) is not made again after a cancel that is taken back; docs/09 says to add it again.
- The key does not name the Price: a cancel taken back within 24 hours of the item being made, with the setup Price swapped for another
  of the same amount in between, is refused by Stripe until the key expires. The sweep counts that business as failed.
