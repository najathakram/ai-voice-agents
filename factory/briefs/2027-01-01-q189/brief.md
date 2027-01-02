# Brief: Q189 minutes of calls made while a business is suspended never count as usage

PHASE: Build · LABEL: q189 · Model and effort: Sonnet, high (money and database)
Worktree: `.claude/worktrees/t-q189`, branch `task/q189`. No local database (Docker does not start on this machine): the proof is the CI run.

1. Goal: overage billing is off. If it is ever switched on, no business pays for minutes of calls that began while staff had it
   suspended. The same minutes also stay out of the usage meter and the 80 and 100 percent alerts. This completes Q138.
2. Reuse: `usage_book_calls` and the range pattern of `20261226000000_q138_lapsed_minutes.sql`; the helpers of
   `059_q138_lapsed_minutes.test.sql`; the admin claims helper of `010_s6_platform_admin.test.sql`. Nothing new is installed.
3. The rule: a call is judged by its own start time against recorded ranges, never by the state of the business when the job runs.

## Design
- `public.tenants.suspended_during tstzmultirange not null default '{}'`: every time range in which the business was suspended, the
  open one included. On the tenant, not the subscription: a suspension outlives a subscription and can come before one.
- A before insert or update of `status` trigger on `public.tenants` writes it, so a status changed by hand is recorded too:
  suspended adds `[now(), )` to what is there (written twice, the first start stays); any other status cuts the range at `now()`.
- `usage_book_calls`: same body as in 20261226000000 with one change, `v_lapsed` also holds the tenant's `suspended_during`.
- History: the migration fills the ranges from the audit log (`platform.tenant_status_changed`, metadata `to`; each `suspended`
  row runs to the next row of that action of that tenant, whatever its `to`, or is open; ordered by `created_at, id`). Then
  `update public.tenants set status = status where status = 'suspended' or upper_inf(suspended_during)` records a suspension
  without an audit row from the migration on, and closes the open range of a business that was made active by hand.
- Members cannot write `tenants` (no insert, update or delete grant). Every active member, staff too, can read the column
  of their own business through `tenants_select` (audit rows are owner and manager only). Accepted: it holds dates only, no
  reason, and hiding one column means replacing the grant on the whole table.
- No lock on the tenant in booking: a call that began after the suspension is younger than it, and the cursor stays 5 minutes
  behind, so a booking that ran at the same moment is corrected by the next scan.

## Case list (every one is tested)
| # | Case | Call minutes |
|---|---|---|
| 1 | Suspended through `platform_tenant_set_status`, call began after | do not count |
| 2 | Call began before the suspension, stored after it | counts |
| 3 | As 1, then resumed through the same function before the billing job runs | still do not count |
| 4 | New call at the instant of resuming or later | counts |
| 5 | As 3, then the stored call changes (a new duration) and is scanned again | still do not count |
| 6 | `suspended` written twice | the range keeps its first start |
| 7 | Suspended, resumed, suspended again | two ranges, a call in the gap counts |
| 8 | Suspended and lapsed at the same time, or one after the other | calls in either do not count |
| 9 | Suspended before its subscription exists, resumed after | calls during the suspension do not count |
| 10 | Another business, never suspended | counts as before, nothing recorded |
| 11 | Onboarding to active | nothing recorded |
| 12 | The history statements of the migration on seeded audit rows: a closed one, an open one, suspended with no audit row, and an open one of a business that is active now | ranges as described |
| 13 | Client roles cannot run the trigger function; only the service role can book | refused |

Not covered, on purpose: minutes booked by a past job before this migration are corrected only if the call is scanned again
(overage has never been on); a suspension by hand before the migration without an audit row starts at the migration.

Spec review (Opus, 2027-01-01): FAIL, two findings (a business made active by hand stayed suspended for ever; who can read the
column). Both are in the text above.

For the tests: now() is fixed in pgTAP, so a suspension in the past is made by setting `suspended_during` directly between the
suspend and the resume (that does not fire the trigger); otherwise the range is empty.
