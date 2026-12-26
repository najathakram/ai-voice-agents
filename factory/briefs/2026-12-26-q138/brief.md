# Brief: Q138 minutes of calls made after a business lapsed never count as usage

PHASE: Build · LABEL: q138-tests · Model and effort: Sonnet, high (money and database)
Worktree: `.claude/worktrees/t-q138`, branch `task/q138`, one local Supabase stack on the default ports.

1. Goal: overage billing is off. If it is ever switched on, no business pays for minutes of calls that began while it was
   lapsed. The same minutes also stay out of the usage meter and the 80 and 100 percent alerts.
2. Reuse: `usage_book_calls`, `billing_apply_subscription`, `deriveBillingState` (the one meaning of lapsed), test support in
   `tests/support/local-db.ts`. Nothing new is installed.
3. The rule: a call is judged by its own start time against the recorded ranges in `billing_subscriptions.lapsed_during`,
   never by the state of the business when the billing job runs.

## Case list (every one is tested)
| # | Case | Call minutes |
|---|---|---|
| 1 | Active, trial, ending, paused, in grace | count |
| 2 | Past due, call began before the grace days ended, stored after | count |
| 3 | Past due, call began after the grace days ended | do not count |
| 4 | As 3, then the business pays before the billing job runs | still do not count |
| 5 | After it paid, a new call | counts |
| 6 | As 4, then the stored call changes (a new duration) and is scanned again | still do not count |
| 7 | Unpaid or canceled, call began after we recorded it | do not count |
| 8 | Canceled now, call began before, stored after | counts |
| 9 | Canceled at period end: Stripe's `canceled_at` is weeks old, call began before the end | counts |
| 10 | Past due past grace, then canceled | one range without a gap |
| 11 | The same status applied twice | the range keeps its first start |
| 12 | Past due and paid inside the grace days | nothing recorded |
| 13 | A business in service booked as before; another business's lapse changes nothing | counts |
| 14 | No active plan, past due | wait, nothing is booked until there is a plan |
| 15 | Canceled, then a new checkout not paid yet, call, then paid | that call does not count, a later one counts |
| 16 | A first checkout, not paid yet, then paid | nothing recorded |
| 17 | As 15, call between the start of the new period and our row, after the cancellation | does not count |
| 18 | Paying, a duplicate subscription is canceled and recorded | the paying business's calls count |
| 19 | A checkout whose period began before we recorded the cancellation, call before that record | counts |

Not covered, on purpose:
- A suspended business (not a billing state; own task row).
- Minutes booked before we learned of the lapse from Stripe.
- A past due business that pays, is canceled or turns unpaid while no plan is active: the time from the end of grace until
  then is not recorded.
- A new checkout that we first see as already paid: calls between the start of its period and our row count (normally seconds).
- Rows that were already over when the migration ran get a start that may be later than the real one.
- A subscription we first see as canceled is never metered, also when it did serve calls and every earlier event was lost.
- Canceled duplicates stored before the migration ran keep their usage start and could hide a paying row. Production does not
  exist yet, so only staging can hold one: check it before the push there.
- A first checkout is stored unpaid, then a canceled duplicate is recorded: calls until the checkout is paid may count.
- A canceled duplicate recorded between the start of a new checkout and our row for it: the lapse starts at that later time.
