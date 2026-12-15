# Cross round: Architect
Read, not run. "Q56" = r1-data/supabase/migrations/20261215070000_deleted_calls_stay_deleted.sql (uncommitted). "bill" = 20261212050000_billing.sql.

## 1. Marker and blanking
**Concede:** my content_deleted_at marker, "never delete a call row", and the shared erase function. Q56 already has the marker, its three readers (snapshot, process, reconcile) and its tests.
- Shared function: not worth it now. The two callers want different results (delete on request clears contact_id and hides the row; day 365 keeps both). It would save about 8 lines and re-issue a 180 line function a third time. Guard instead: one test that fills every personal column and child row, runs both paths, and checks the same list is empty.
- The draft is the smallest shape that works, with **one missing column: deleted_conversations.provider_deleted_at**. A deleted call has no calls row, so "also delete it at Phonic" has nowhere to record done and would repeat for ever. The day 365 insert must copy the value from the call.
- Keep calls.content_removed_at: members cannot read deleted_conversations, and the call page must say why the transcript is gone.
- **'expired' breaks nothing that runs.** Stored gives discard, failed gives false, copy skips, the sweep reads pending only, snapshot moves only 'none', calls_select still shows it, delete on request still overwrites it with 'deleted'. Must change: the check at 20261209000200:53, the type at calls/queries.ts:197, COPY and the switch in calls/recording.ts. Only available, pending and failed become 'expired'; 'none' and 'withheld' stay, or the page claims a recording that never existed.
- **The six BEFORE INSERT triggers do not break day 365.** They fire on insert only, so editing an old job or visit is fine. The inserts that carry a conversation id are the live-call tools, the lead and callback functions, and urgent alerts. Visit and job alerts pass none (20261212020100:574-635); a job made by hand has none.
- Day 365 must also: set has_full_snapshot true; set follow_up_status 'done' and follow_up_need null when a needs_action hold ran out, or an empty call sits in Needs you; insert the marker in the same transaction as the blanking.
- Billing is safe: blanking moves updated_at, usage_book_calls reads the row again and finds no difference.
- Merge Q56 first; retention is a later migration that does not redefine Q56's functions.

## 2. Reopen to 'eligible'
**Concede:** better than my 'held'. Held alerts as refund_failed, needs a typed amount, and cannot be released before the window ends. No check constraint blocks it. **Four conditions, or it breaks:**
1. Set stripe_refund_id null. A row held after submit, then declined, keeps the old id; the next approved to submitted returns false (bill:1145-1235, "differs from the stored one") after Stripe already made the refund. stepSubmit looks up refunds by our row id first, so clearing it cannot pay twice.
2. If billing_payments.disputed, go to held 'disputed', not eligible. billing_hold_for_dispute skips ended_live and canceled rows, so a dispute that landed there never held the row. Submit would still stop it (refund.ts), so this is a wrong promise and a loop, not lost money.
3. Clear hold_reason (the check needs it), first_real_call_id, proposed_at, decided_by and decided_at. A new proposed_at gives a new alert key, so the admin is told again.
4. The new customer notice "ended" needs decided_at in its dedupe key, or a second ending after a reopen is never sent.
Refuse reopen from submitted and succeeded. Amount 0 to held 'manual' is right.

## 3. Foreign keys that block the day 365 delete
**None.** Every reference in the migrations:
- notification_events: only notifications (20261212020100:178), CASCADE; then notification_deliveries (:210), CASCADE.
- conversation_intents: nothing points at it. Its own call_id to calls is SET NULL and the call stays.
- tool_calls: nothing points at it, and it has no key to calls.
Their triggers block truncate, not delete. Text opt-in proof is in text_consents, not in intents, so it survives. The NO ACTION keys into calls (leads, appointments, call_feedback, caller_texts, text_consents, usage_entries, setup_fee_refunds) do not matter because no call row is deleted.

## Still reject
- A `none` that depends on unprocessed inbox rows of **no** business: one stuck row turns every customer to unknown. With refund mode 'approve' it protects no money. Count this business's rows only; show the rest on /admin.
- 50 calls per stage per hour is 1,200 a day for all customers together. Fine for launch; show the backlog count on /admin and keep the number one constant.
- greatest(sort_at, created_at) cannot use the plain index. Use created_at alone: our clock, never early.
