# Leading options after blind scoring (chair's draft, for the one cross round and the red team)

Scores: A2b 4.00 (all five seats), A1 2.55, A3 1.85, A2a 0.45 VETO, A0 0.40. B1 3.85, B2 2.30, B0 1.35, B3 0 VETO.

## New fact, found after the seats scored
The Q56 builder's uncommitted migration (worktree r1-data, supabase/migrations/20261215070000_deleted_calls_stay_deleted.sql) does NOT put a marker on calls. It adds a table `public.deleted_conversations (provider, provider_conversation_id, tenant_id, deleted_at)`, makes `apply_call_snapshot` return null for a remembered conversation, refuses inserts naming one by trigger, and changes the RLS policy `calls_select` to HIDE every call with `recording_state = 'deleted'`. So a retention job that sets recording_state 'deleted' would make every 90 day old call disappear from the call list.

## A (draft ruling): A2b amended
- `private.first_real_call(tenant)` keeps its signature, returns `{result, candidate_calls, candidate_call_id}`; result is only `none` or `unknown`. It never says `live`. Only an admin naming one call makes the business live.
- Candidate: started before window_ends_at (any time in history), status completed, duration at least min_real_call_seconds, disposition not spam. Own-number, withheld, before-payment and blanked calls stay candidates with a label (a carrier may pass the business's own number on a forwarded call).
- `none` only with zero candidates, zero undecided calls (in progress, or no start or duration), no deleted_conversations row of the business, and no unprocessed phonic inbox row of the business or of no business since payment.
- New admin functions: `billing_confirm_first_call(p_id, p_call_id)` from eligible, proposed or held to ended_live; `billing_reopen_refund(p_id)` from ended_live or canceled back to eligible (amount above 0; the job proposes again with fresh evidence) or to held 'manual' (amount 0). Approve gets the candidate count the screen showed and answers stale if it changed.
- stepEligible loses its `live` branch. Refund mode stays approve.
- When in doubt the customer gets the refund: on a proposed row the two choices are "Approve refund" and "No refund: this was a real call" (needs a named call). Plain Decline is only for held rows.
- At `proposed` only the platform admin is alerted; the customer's Billing page says the window ended and a person is checking. Customer is emailed on the result: refunded, or ended with the call's date (one new notification kind).
- A real call before payment means already live, no refund (D4 "no refund once live", M6). The Billing page says so before payment.

## B (draft ruling): B1 amended, no setting
- Recording and the whole Phonic conversation: 90 days. Transcript, summary, caller numbers, intents, tool calls and bell entries of the call: 365 days. The call row (time, length, result, customer link) stays.
- Day 90 sets a NEW recording_state value `expired` (not `deleted`) and `calls.provider_deleted_at`. Day 365 blanks the row, sets `calls.content_removed_at`, deletes turns, intents, tool calls, notification events, and adds the conversation to deleted_conversations.
- Conversations deleted on request are also deleted at Phonic by the same step (nothing does that today).
- Holds: needs_action, open job or future visit from the call (both stop counting at twice the period); refund row not final and payment disputed (no limit). Phonic inbox payloads that never processed are scrubbed at 365 days.
- Order: Phonic, storage, database mark last. All steps repeat-safe. 50 calls per stage per hourly run, oldest first by greatest(sort_at, created_at). SQL refuses under 90 and 365 days.
- Off unless env RETENTION_DELETE is exactly `on`; otherwise counts only. Last counts shown on /admin. At least 7 days of counts before production is switched on, by release sign-off.
- The Business settings page shows a read-only card only when it is on. recording.ts:9 says "This recording was deleted." from now on.
