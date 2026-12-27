# Fix brief: Q138, review round 1 (FAIL at 8c14268c)

PHASE: Fix · Model and effort: Sonnet, high. The migration is not applied anywhere, so it is edited in place.

1. A business that lapsed and starts a new checkout stays lapsed until it pays (`service-state.ts` ignores `incomplete`
   rows), but the new subscription row recorded no lapse. In `private.billing_track_lapse`, a new status `incomplete` also
   opens a lapse when the business has another subscription with status `canceled`. It starts at the earlier of now() and
   the new row's `usage_start_at`, because the webhook comes after the checkout. Turning active closes it.
   A first checkout (no canceled subscription) records nothing.
2. The backfill starts at the earlier of `synced_at` and the end of grace (`past_due_since` plus the active plan's grace
   days, ignored when either is missing). The comment says that the start may be later than the real lapse.
3. No active plan, and the subscription is past_due with a recorded start: `usage_book_calls` books nothing, moves no cursor
   and returns reason `no_plan`, so the calls wait for the plan. This replaces case 14.

Cases added: 15 lapsed, new checkout incomplete, a call, then paid: that call does not count, a later one counts;
16 a first checkout, incomplete then active: nothing recorded; 17 a call between the start of the new period and our row.

Stated limits: a business that pays while no plan is active leaves no record of its lapse; the backfill has no test.
