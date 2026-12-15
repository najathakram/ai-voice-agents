# Red team on leading.md (code read only, nothing run)
bill = 20261212050000_billing.sql, rec = 20261212030200_recordings.sql, q56 = r1-data 20261215070000_deleted_calls_stay_deleted.sql (uncommitted)

## Against my own view
Confirming early is a person's named, audited and reversible act, and it tells a live customer the truth on day 2 instead of day 14.
My objection was to a machine doing it. I withdraw the ban: confirm from `eligible` is fine, if fix A3 below is in.

## Draft A: three ways it fails
**A1. `none` is false after a provider outage (must fix: wrong money).**
- Scenario: webhooks are lost on days 12 to 14. Lost webhooks leave no inbox row, so "no unprocessed inbox row" passes. The panel says `none`, the admin approves, and a live business gets $599.
- Code: the draft's `none` checks only calls, deleted_conversations and the inbox. The proof of completeness is `provider_sync_state.cursor_at` (src/modules/calls/reconcile.ts:405-414), which it ignores.
- Test: zero calls, empty inbox, cursor_at one hour before window_ends_at: want `unknown`. Same with no sync row at all.
- Fix: `none` also needs the Phonic reconcile cursor_at >= window_ends_at. Missing row is `unknown`.

**A2. The stale check compares only a count (must fix: wrong money).**
- Scenario: the screen shows 1 candidate, which the admin judges a test. The owner deletes that customer and a real call arrives late. The count is still 1, so Approve passes. A late call with no duration yet is "undecided", not a candidate, so it changes no count either.
- Code: billing_approve_refund checks only the state (bill:1238-1275); deletion removes plain calls (20261215030000_contact_delete_records.sql:170).
- Test: swap one candidate for another between load and approve: want stale. Add one call with null duration: want stale.
- Fix: first_real_call also returns one `facts` hash over candidate ids, undecided ids and the deleted count. Approve takes the hash, from `proposed` and from `failed`.

**A3. The "no refund due" email, then a reopen (should fix).**
- Scenario: the admin confirms the wrong business. The job emails "no refund" within 15 minutes. The admin reopens, then confirms the right call later. If the key names only the row, the second email is never sent; if money is refunded, the customer holds two opposite emails.
- Code: the receiver keeps a key for ever and a key must name the episode (src/modules/billing/refund.ts:343-353); `succeeded` is keyed by row only.
- Test: confirm, reopen in 10 minutes: want no email. Confirm, wait, reopen, confirm another call: want two emails with two dates.
- Fix: announce ended_live only when decided_at is over 1 hour old; key = row id + decided_at. Reopen after an email warns the admin that the customer was told.

**Reopen and double refunds: I could not build one.** stepSubmit re-reads the charge, adopts a live refund with our row id and holds when anything was already refunded (refund.ts:384-433). Two conditions: reopen is refused from submitted and succeeded, and it clears stripe_refund_id, first_real_call_id, proposed_at and decided_*. A stale refund id would make approved -> submitted return false after Stripe paid (bill:1177). A dispute blocks that path today, so this is a guard, not a live bug.

## Draft B: three ways it fails
**B1. Stop on "only 404" plus mark-last stalls the job for ever (must fix if that stop is adopted).**
- Scenario: Phonic deletes 50 calls, then storage is down or the process dies before the mark. The next run picks the same 50 oldest, gets 50 times 404, and stops. So does every later run. One due call that was already deleted does the same.
- Code: draft B "database mark last", "oldest first". Our client reads 404 as not_found, with no reason (src/integrations/phonic/client.ts:96).
- Test: 50 Phonic successes, storage error, next run all 404: want storage removed and rows marked.
- Fix: write provider_deleted_at right after each Phonic answer, before storage. Replace the stop by one check at run start: GET a known agent with the same key; if not found or unauthorized, delete nothing and alert. Then a 404 counts as done.
- Same cause: 50 calls that always fail at the head block all others. Order by last try first, then age.

**B2. `expired` breaks the call page (must fix).**
- Scenario: on day 90 the owner opens an old call. The switch has no case and no default, the panel is undefined, and `panel.kind` throws. If the stage also rewrites `none` or `withheld`, the page says a recording was deleted when none was ever made.
- Code: src/modules/calls/recording.ts:26-36; src/components/calls/call-detail-view.tsx:19-20; the closed type at src/modules/calls/queries.ts:197; the check constraint at 20261209000200_calls_and_inbox.sql:53.
- Good: q56 hides only `deleted` (q56:72-73), the copy function discards any state but pending or failed (rec:60-62), and a replay moves only `none` (rec:197-198). So `expired` is the right choice.
- Test: panel for `expired` shows the sentence; day 90 leaves `none` and `withheld` unchanged; an expired call is still listed for a member.
- Fix: add the value to constraint, type and switch. Set it only from available, pending or failed. Ship that app code before the job can be switched on.

**B3. The wrong environment deletes the real Phonic copies (must fix: irreversible).**
- Scenario 1: variables are copied from staging to production, and `on` comes along on day one. Scenario 2: a production backup is restored in staging with a Phonic key that reaches both projects; staging deletes production conversations, with holds read from an old copy.
- Code: separate projects are only a sentence (docs/09-operations.md:3); keys can be limited to projects (docs/contracts/provider-contracts.md:44); config holds one PHONIC_API_KEY (src/server/config.ts:17) and nothing ties it to the environment.
- Test: value `on`, empty, or another project's ref: zero deletes at Phonic, storage and database.
- Fix: RETENTION_DELETE must equal this deployment's own Supabase project ref, so a copied value stays off. Release check: each environment has its own project-limited Phonic key. Scenario 2 is closed only by that key rule.

## Smaller points
- Holds at twice the period: a job open for 181 days loses its recording while the card says open work is kept. Keep the limit, but the card must say "up to twice as long".
- The dispute hold never ends: `disputed` is set at bill:814 and nothing sets it back. One dispute keeps all calls of that business for ever. Limit it to twice the period too, or count it on /admin.
- A remembered conversation added at day 365 must carry provider_deleted_at, or the delete-on-request step calls Phonic again. It also makes `none` impossible for that business: count only rows deleted on request.
- greatest(sort_at, created_at) never expires a call with a future provider date. Safe direction; count them.
- Deletes on request stay at Phonic while the switch is off. The delete dialog must not claim otherwise.

## Vetoes
- A2a, A3, B3: not in the lead. My vetoes on them stay if they return.
- B conditional veto, three parts: report mode MET; SQL floor MET; replay marker MET by deleted_conversations at day 365 plus sticky `expired`, provided q56 merges first.
- No veto stands against A or B as a direction. I would veto a build that lacks A1, A2 or B3: the first two allow a wrong refund, the third an irreversible delete without a safeguard.
