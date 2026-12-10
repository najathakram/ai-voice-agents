# 26 | Measurement: how we know the receptionist works, and what we refuse to optimize

Status: decided 2026-12-09 (lead), applies to every slice from S1 on. Source requirements: docs/15 (UC01 to UC22),
docs/13 (SRS), docs/06 (call feedback, KPI counts, "no fabricated metrics"), docs/18 Gate E (weekly pilot review of
call quality, lead conversion, corrections and false commitments).

## Principles
1. **First-party data only.** Every number is computed from our own tables (calls, transcript turns, tool calls,
   leads, appointments, notifications, subscriptions, audit log). No third-party analytics script, no tracking
   pixel, no email open or click tracking, no session recording. Nothing here needs a key.
2. **Ids and enums, never content.** Measurement tables hold ids, enum values, counts, durations and dates. Never
   caller words, notes, search text or addresses.
3. **Every number has a definition and a way down to its records.** A count on screen links to the filtered list
   that produced it. Below 20 cases we show "3 of 7", not "43%".
4. **The AI's own claim is not an outcome.** "Booked" means a confirmed appointment row. "Lead" means a job row.
   "Transferred" means a transfer was attempted (Phonic does not report whether it connected). A summary written by
   the model is never counted as a result.
5. **No metric about a person.** Undo use, failed saves and response times are reported per business and in
   aggregate only. They are never shown per team member and never used to rank staff.
6. **Every success metric has a counter-metric.** If the success metric improves while its counter-metric worsens,
   treat it as a problem, not a win (Goodhart check at every weekly review).

## Product goal and the one number
Goal: calls the business would have missed become handled outcomes, without false promises and without more work
for the owner. **North star: share of overflow calls that end in a verified outcome** (confirmed visit, job created,
callback recorded, question answered from approved facts) with **zero false commitments** (owner flags of
`promised_something`, `wrong_price`, `wrong_information`, `booking_problem`). The counter-metric for the whole
product is the **owner correction rate**: calls flagged as wrong per 100 calls.

## Use cases: goal, signal, metric, counter-metric, status
Status: **Now** (computable from built tables), **S#** (after that slice), **Live** (needs real calls or provider
data; cannot be faked on fixtures), **No** (not measurable; say so on screen).

| UC | Signal of success | Metric (definition) | Counter-metric (what must not get worse) | Status |
|---|---|---|---|---|
| UC01 Reach business | Overflow calls are picked up | Answered rate = completed calls / calls received on the forwarding number per week | Abandoned within 10 s; calls that never reached us (carrier side, not visible to us) | Live; carrier side No |
| UC02 FAQ | Answer from approved facts | Answered from facts = knowledge tool `ok` / knowledge tool calls | Unanswered topics (tool `unavailable` by topic); owner flags `wrong_information` | S3 |
| UC03 Qualify | Job created with enough detail to act | Jobs from calls; completeness = share of jobs with work, site address and a callback number | Caller hang-up during intake (abandoned after lead tool started); intake length (median turns) must not grow | S3 |
| UC04 Price | Approved range given or honest no-price | Price answers = pricing `ok`; no-price by reason (`no_rule`, `unapproved`, `out_of_date`, `out_of_bounds`, `discount_request`) | Owner flags `wrong_price`; a price answer with no approved rule must be 0 (backend refuses) | S3 |
| UC05 Book | Confirmed visit | Booked = confirmed appointments created by the receptionist / calls asking to book (availability tool called) | Receptionist visits cancelled within 48 h or marked "Did not happen"; pending older than 1 h; owner flags `booking_problem` | S2 + S3 |
| UC06 Reschedule or cancel | Change reconciled | Changes applied / changes requested; `reconciliation_required` count and age | Visits with `external_stale`; owner hand fixes | S2 |
| UC07 Transfer or callback | Caller reaches a person or a callback is recorded | Callbacks recorded; transfers attempted | Callbacks not acted on within 1 business day; owner flags `should_have_transferred` | S3; transfer success No |
| UC08 Existing project | Approved status or referral | Referrals recorded (callback with reason) | Owner flags `wrong_information` | S3 |
| UC09 Complaint or urgent | Safe escalation | Urgent callbacks; time to owner action | Any commitment flagged on an urgent call (target 0) | S3 + S4 |
| UC10 Review call | Owner understands the call fast | Time from call end to first open; share of calls needing you that are done within 1 business day | Calls marked done then reopened within 7 days | Now |
| UC11 Manage job | Jobs move forward | Stage changes per job; jobs from calls reaching `won`; overdue next steps | Jobs with no next step for 7 days; lost with no reason is allowed (no forced reason) | Now |
| UC12 Manage booking | Calendar and app agree | Visits confirmed with an external event / visits for connected people | Disagreements found by reconcile; manual resolves | S2 |
| UC13 Billing | Paying without friction | Active subscriptions; failed payments recovered in grace | Cancellation must stay one click in the Stripe portal (no retention flow); involuntary loss of service (target 0) | S5 |
| UC14 Knowledge | Facts current and approved | Days since last publish; unanswered topics resolved by a later publish | Drafts published without "Try it" use (informational only, never blocking) | S3 |
| UC15 Users and settings | Right people have access | Pending invites older than 7 days; removed users still active (target 0) | Owner-only actions done by others (target 0) | S6 |
| UC16 Provision | Tenant ready | Provisioning checklist complete | Steps skipped | S6 |
| UC17 Publish or roll back | Safe releases | Releases with an evaluation run; rollbacks | Correction rate in the 7 days after a release versus before | S3 + S6 |
| UC18 Incident | Fast, honest recovery | Ingest lag P95; failed jobs; time to recover | Calls with missing transcript after 1 h | S7 |
| UC19 Process event | Nothing lost, nothing doubled | Inbox `failed` count; duplicates refused | Calls without a full snapshot after 1 h | Now |
| UC20 Export or delete | Request done with evidence | Requests completed; time to complete | Deletion verified in every provider (Live) | S6 |
| UC21 ERP export | CSV export first | Exports run | Not built beyond CSV (docs/16) | S6 |
| UC22 Forwarding modes | Tested mode active | Mode recorded with test date | Calls reaching voicemail instead of us (Live, carrier) | Live |

## Screen actions: what each records, and the honest mistake signals
| Screen and action | Recorded as (existing) | Mistake or quality signal |
|---|---|---|
| Today and Calls: Mark done, Flag, Reopen | audit `call.follow_up_status_set` with `from`, `to` | Reopen within 7 days; Undo use |
| Call detail: "Something was wrong" (NEW, M1) | `call_feedback` row with a reason enum | Correction rate (the product counter-metric) |
| Customers: every write | audit per RPC (S1) | Undo use; failed saves; merges undone |
| Appointments: book, move, cancel, done | audit per transition (S2) | Undo of a move; cancel within 48 h of booking |
| Receptionist: save, publish, restore | audit (S3) | Restores after a publish (a release that went wrong) |
| Notifications: read, dismiss, prefs | `read_at`, `dismissed_at`, audit on prefs (S4) | Email switched off per kind |
| Any Undo or failed save | `usage_signals` (NEW, M2), ids and enums only | Aggregate per business only |

## Manipulation risks we design against
| If we optimized... | ...we would be tempted to... | Guard |
|---|---|---|
| Booking rate | Have the agent push visits | Prompt rule: offer a visit once, accept no; evaluation scenario "caller declines twice"; counter: cancel within 48 h and no-show |
| Calls "handled" | Count model claims or hide unknown calls | Handled requires a verified outcome (M3); unknown stays in Today |
| Lead count | Force intake on price shoppers | UC04 rule: never force intake; counter: hang-up during intake |
| Minutes (billing) | Longer calls | We never reward duration; report median duration per outcome; `max_conversation_duration_sec` stays at the documented default unless the owner changes it |
| Email engagement | Open tracking, more emails | No open or click tracking; one alert per event; switch-off rate reviewed |
| Retention | Cancellation friction | Stripe hosted portal only; no save offers or extra steps |
| Owner response time | Mark done without acting | Report only, never a target; reopen rate is its counter |
| Undo and error counts | Blame people | Aggregate only, never per person |

## Where it is shown
- **Owners**: Calls page "Last 7 days" strip (S6): answered, needed you, done, jobs from calls, confirmed visits, each
  a link to the filtered list; plus "Questions it could not answer" on the Receptionist page (S3). No scores, no
  rankings, no percentages under 20 cases.
- **Platform admin**: weekly pilot review per business (S6) with every metric above, its definition, n, and links.
- **Not anywhere**: per-person activity, call "sentiment" scores, model-written quality grades.

## Learning plan
Day 1 of a pilot: every call compared by hand with the dashboard (docs/18 Gate D). Week 1 and every week: pilot
review (Gate E), owner correction rate, unanswered topics, false commitments (target 0). Month 1: decide what to
change in facts and prompts from unanswered topics and corrections; no A/B tests (volume is far too low for
significance; at a few calls a day an experiment would need months per variant). Quarter 1: compare jobs from calls
that reach `won` against the owner's own estimate of missed-call losses, as a conversation, not a dashboard claim.

## Measurement fixes decided with this document
M1 call feedback; M2 usage signals; M3 verified outcomes (disposition from our own records, "booked" only with a
confirmed visit); M4 Calls outcome filter and honest counts; plus brief items for S3 to S7. Brief:
`.claude/pipeline/2026-12-09-build-all/M-measurement.md` (not in Git).
