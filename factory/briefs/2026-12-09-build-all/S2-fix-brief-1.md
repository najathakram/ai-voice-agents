# S2 fix brief 1 (scheduling backend, from the independent review: verdict FAIL, one P0)

Read `RULES.md` and `S2-appointments.md` first. Work only in the product-build worktree. Edit the uncommitted
migration `supabase/migrations/20261209000500_scheduling.sql` in place. These are rulings: implement exactly; do not
redesign anything they do not name. Every ruling needs a test that fails without it; for H1 to H4 and H7, actually
see it fail (write the test first or revert the fix) and say how. Lessons L-016 and L-017 bind you.

The principle behind all of it: **a visit is `confirmed` only on proof.** Proof is either "this person has no
calendar connection, so our calendar is the record" or "the provider answered that the event exists with these
times". Not knowing is never proof, and never a refusal either.

## H1 (P0) One writer per visit, and no confirm without proof
- Per-visit claim: columns `settle_token uuid`, `settle_until timestamptz`. `appointment_claim_settle_service(p_id,
  p_token, p_seconds)` sets them in ONE update `where settle_until is null or settle_until < now()` and returns
  whether it won; `appointment_release_settle_service(p_id, p_token)`. Every code path that talks to the provider
  about a visit (request path in `book.ts` and the job in `reconcile.ts`) claims first (60 s), and every `_service`
  transition it then makes passes the token and is refused without the live claim. A path that fails to claim returns
  the row's current status read-only and does nothing else.
- `appointment_confirm_service` accepts only `pending_external`. `reconciliation_required -> confirmed` exists only
  as `appointment_resolve_found_service(p_id, p_token, p_connection_id, p_event_id)`, called only after `getEvent`
  returned the live event with the expected start and end.
- `settleNew` and friends: no branch may confirm on a status it did not itself just move to.
- Job: table `job_leases (name primary key, token, until)` with `job_lease_acquire_service(p_name, p_seconds)` /
  `_release_`; the scheduling job takes it (90 s) and exits quietly when it cannot. Per run: at most 10 visits, 8 s
  budget per provider call, 50 s overall, then stop and leave the rest. The hold-expiry sweep works in batches of
  500 and returns how many remain.
- Tests: two overlapping job runs and a job run overlapping a slow request, with the fake calendar timing out create
  and lookup for the first writer: the visit is NEVER `confirmed` without an event in the fake, and the fake never
  holds two events for one visit. 20 rounds.

## H2 A write that may have landed is "unknown", not "refused"
- Insert, patch and delete: timeout, network error and ANY 5xx are `unknown`. On `unknown`: look the event up by id.
  New booking: live event with our times means confirm; definite not found (see H6 for what counts) means `failed`
  and the slot is freed; lookup itself unknown means `reconciliation_required`. Patch: compare the event's start with
  the new and old times to decide applied or reverted; anything else is `reconciliation_required`. Delete: not found
  or cancelled means done.
- Only a 4xx that the contracts document records as a refusal is a refusal.
- Tests with the fake: 500 after the write landed (confirmed once, one event); 500 with nothing written (`failed`,
  slot free); patch 500 that landed (new time kept); patch 500 that did not (old time back).

## H3 Three calendar states, and ids only for what was written
- The resolver returns `none` (the person has no connection row: our calendar is the record), `ready` (handle), or
  `unavailable` (a connection row exists but the handle cannot be built: missing env, missing key, read error,
  decrypt failure). `unavailable` is NOT `none`: a new booking stays `pending_external` and the caller is told "not
  confirmed yet"; the job retries later.
- `appointment_apply_change_service` and every other service function receive the connection id and event id that
  were actually written (null when nothing was), never ids inferred from the connection table.

## H4 Nothing gets stuck
- Appointments get `external_connection_id` (FK to `calendar_connections`, nullable) and `external_stale boolean
  default false`. The connection row is never hard deleted while visits point at it: Disconnect sets `revoked`.
- When the connection that holds a visit's event is revoked, in `error`, or `unavailable` for more than the job's
  retry window (30 min): our calendar is the record. Cancel and move proceed in our system, set
  `external_stale = true`, and return `stale: true` so screens can say "This visit could not be updated in Google
  Calendar. Change it there by hand." A move to a person with a healthy connection creates the event there as usual.
- New member function `appointment_resolve(p_tenant_id, p_id, p_choice)` for owner and manager on a
  `reconciliation_required` visit: `keep` (confirmed, `external_stale = true`, audited as a manual decision) or
  `cancel` (cancelled). Server action `resolveSlot`.
- The job moves a NEW booking in `reconciliation_required` whose event is definitely not found to `failed`.
- Deactivating a person counts only visits in active statuses that start in the future.
- Tests: cancel and move after Disconnect; resolve keep and cancel; staff refused; job fails a not-found booking and
  the slot is bookable again.

## H5 Calendars are compared by connection id, never by calendar id string
- Wherever the code decides "same calendar or different", compare `external_connection_id`. The fake calendar gains
  a mode where every person's calendar id is the same string (`primary`) and the move tests run in both modes.

## H6 An event id is used once
- Column `external_seq integer default 0`. Event id = the visit uuid without hyphens plus two hex digits of
  `external_seq`. `external_seq` is incremented and stored BEFORE any call that creates a new event for the visit
  after one was deleted or abandoned (move to another calendar, move back, retry after `failed`).
- "Definite not found": only what the contracts document records (section 13 is being added now by a research
  agent; read the file when you start). A cancelled event counts as not found for lookups. A patch answer whose
  event is cancelled is not success. Where the document says UNVERIFIED, treat the outcome as `unknown`.
- The adapter classifies errors only by facts the contracts document records. Remove every reliance on an
  unrecorded body shape or status code; unknown shapes are `unknown`.

## H7 One lock order: customer, then visit, then person
- `appointment_hold_core` locks the contact (and job) row before `private.lock_staff`. Every function follows
  contact or job, then appointment, then staff.
- A deadlock (40P01) or serialization failure is never `slot_taken`: map it to a new code `busy`; the server action
  retries once, then returns `busy` ("That did not go through. Try again.").
- Test: 20 parallel rounds of hold for a customer against move of that customer's other visit: no `slot_taken`
  unless the slot really is taken, no raw error.

## H8 The status guard is real
- The private transition function sets a transaction-local flag (`set_config(..., true)`); the trigger refuses ANY
  change of `status`, the time columns, `staff_id` or the external columns without it, for every role including the
  service role. pgTAP: a direct service-role update of an ALLOWED edge is refused.

## H9 Sweep before judging a slot
- Revert of a pending move and reversal of "done" expire that person's stale holds first (same helper as hold).

## H10 Tokens bound to their connection
- AES-GCM additional data is `tenant:connection_id`. A blob copied to another connection fails to decrypt (test).

## H11 Hours and suggestions
- `closes` is at most `23:59` and `opens < closes` in the database check, Zod, and `computeSlots` (which must never
  throw on stored data: skip a bad row and report it). Overnight hours are not supported; say so in the ADR notes
  for P4.
- Suggested times (`freeSlots`, `nextFreeSlots`) leave out outside-calendar busy time when it can be read, and
  return `externalUnavailable: true` when it cannot. A time the person picks by hand that clashes with an outside
  event still only warns.

## H12 What section 13 of the contracts document now settles, and what it does not
- Settled: the Calendar error envelope (`error.code`, `error.errors[].reason`); `rateLimitExceeded` may be 403 or
  429; `events.get` returns a deleted event with `status: "cancelled"` (so "cancelled" is the definite not-found
  for our purposes, and 404 `notFound` is too); delete of a deleted event is 410.
- Not settled, so treat as `unknown` and look up: `events.patch` on a cancelled event; reuse of an event id after
  delete (H6 avoids it); the success status codes (accept any 2xx whose body parses as an event with the id we sent).
- Token refresh: Google's pages do not show the error body. On a refresh that fails with 400 or 401, read an
  `error` string if the body is JSON and has one (RFC 6749 section 5.2; record that source in a code comment), but
  never depend on it: the connection becomes `error` ("Access may have been withdrawn") only after three failed
  refreshes at least 10 minutes apart, and visits follow the `unavailable` path of H3 meanwhile. One refresh at a
  time per connection (claim on the connection row, same pattern as H1).
## H13 A call says "booked" only when its visit is confirmed (measurement M3, database half)
- Add `booking_pending` to the `calls.disposition` check (alter the constraint in this migration).
- `private.refresh_call_booking(p_tenant_id, p_call_id)`: `booked` when any appointment with that
  `source_call_id` is `confirmed` or `completed`; else `booking_pending` when any is `held`,
  `pending_external` or `reconciliation_required`; else, when the call was `booked` or `booking_pending`, back to
  `unknown` (the owner must look). Called by the private transition function whenever a visit with a
  `source_call_id` changes status. Never touches `follow_up_status`.
- `apply_call_snapshot` must never set `booked` or `booking_pending` from provider data (check; it does not today).
- pgTAP: each status of a linked visit gives the right disposition; cancel of the only visit returns the call to
  `unknown`. (The Today triage half is done later by the measurement builder; do not edit `src/modules/calls/`.)

## H14 Reuse (from reuse-audit.md, lead ruling)
- Replace the hand-written OAuth code in `src/integrations/google/oauth.ts` with the official
  `google-auth-library` (install exact `11.4.0`, Apache-2.0): its OAuth2 client builds the consent URL, exchanges
  the code, refreshes and revokes. Keep our own signed single-use `state`; do not add PKCE (not documented for this
  flow). The installed package's type definitions are the authority for its API; use nothing that is not in them.
  Our claim (one refresh per connection), the three-strikes rule of H12, encryption and "never log a token" stay ours.
  Disable the library's automatic retries on the token endpoint if its options allow it, so our rules decide.
- Keep `calendar.ts` on `fetch` (we must control retries of writes and look up by id first), but take request and
  response types from `@googleapis/calendar` (exact `20.2.0`) with `import type { calendar_v3 }` only.
- Record both in `factory/reuse-register.csv` (Apache-2.0: add both to a `THIRD_PARTY_NOTICES.md` at the root).

Gates: lint, typecheck, test, test:integration (three times), build, check:env-exposure, test:rls. Report in at most
400 words: each of H1 to H11 as done or not done, how you saw the tests for H1 to H4 and H7 fail first, gate exit
codes and counts, changed function and action names and result shapes that the screens (P2, P3) must know.
