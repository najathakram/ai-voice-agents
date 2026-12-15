# Cross round: Bug skeptic
Read from code only; nothing was run. "bill" = 20261212050000_billing.sql.

**1. `none` without the reconcile cursor: conceded, with two conditions.** Nothing automatic uses `none` while refund_mode is `approve`, and unknown and `none` both go to a person.
- Inbox rows cannot show a webhook that never reached us. In an outage `none` can be false, so the card says "No calls found in our records", never "No calls".
- The card shows the last phone service check (provider_sync_state). It warns when the row is missing, the last run is over 2 hours old or ended in an error, or `cursor_at` is before window end + 2 h: "Calls may be missing. Compare with the phone service's own call list before you decide." It also warns about waiting or dead events and deleted conversations.
- Still rejected: turning refund_mode to `auto` on this `none`. stepAutoApprove would then refund on it. Say so in the function comment; the cursor condition must come first.

**2. Transcript at 180 days: conceded.** 365 is fine. I have no correctness case for 180, and one blanking stage has fewer half-done states. A lawyer still confirms the periods.

**3. Approve check on the count alone: not enough.** The admin sees calls X and Y. The owner deletes X's customer (-1) and a late call Z arrives (+1). The count is still 2, but nobody judged Z, and Z may be the real call.
- Fix of equal size: send one `candidate_key`, an md5 of the candidate ids in order, instead of the count. Use it for approval from `failed` too.

**4a. Reopen to `eligible`: right idea, four gaps.**
- Dispute: billing_hold_for_dispute does not hold ended_live or canceled rows, it only sets `payment.disputed`. Reopen must go to held `disputed` when that is true. stepSubmit would still stop the money, but only after a useless approval.
- Already refunded: when `amount_refunded_cents` > 0, go to held `already_refunded`.
- Old values: clear first_real_call_id (refund_transition coalesces it, so the wrong call would stay), stripe_refund_id, proposed_at, decided_by, decided_at and evidence. With an old stripe_refund_id, refund_transition answers false after Stripe has made the new refund (bill:1145), and the row stays approved. Today I only see that id survive through a dispute, so this is a cheap guard, not a live bug.
- Notices: the new "ended" notice needs a dedupe key with decided_at, or a second ending after a reopen is silent.
- Safe as drafted: refund events move only submitted rows; a new proposed_at gives a new alert; before window end the job waits; an admin amount is kept; held `manual` leaves through release, which re-checks dispute and amount. Do not add the new moves to refund_transition_allowed, so the job can never make them.

**4b. `expired`: safe after three changes.**
- Widen the check on calls.recording_state, the CallDetail type and the switch in recording.ts. That switch has no default, so an unknown value returns undefined and the call page fails.
- Set `expired` only from `available`. From `none`, `failed` or `withheld` it would claim a recording that never existed. Still remove any file at the fixed key.
- Copy, stored, failed and sweep functions already ignore other states. The calls export does not read the column. The Q56 policy hides only `deleted`, so expired calls stay listed.

**4c. Deleting notification_events at day 365: safe.** Notifications and deliveries cascade. No pilot or export code reads them. The lost dedupe key matters only if the event is raised again, and deleted_conversations stops replays first.

**4d. New gaps from the Q56 table.**
- Calls deleted on request may have no calls row, so `calls.provider_deleted_at` cannot track them. Put `provider_deleted_at` on deleted_conversations too, and copy it at day 365, or the job calls Phonic for the same ones for ever.
- Insert into deleted_conversations and blank the row in one transaction. Otherwise a replay in between refills it.
- An event already in flight must find the marker: take the call row lock first, insert the marker, then blank. apply_call_snapshot reads the marker before it waits for that lock, so it must check again after the lock. Q56 has the same race today for kept blank calls.

**Still rejected:** A2a, B3, the count-only approve check, reopen without 4a, and `auto` mode on this `none`.
