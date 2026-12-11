# S4 cross-examination (one round, no rebuttals). Every seat's top is O2.

## Architect
Objection (seat-bug.json:29): "The caller_confirmation and caller_moved enqueue must sit in P26's record RPC
(synced generation stored), not in today's appointment_confirm_service ... P26 took number 0700". Line 28 adds
that a hook on transitions into confirmed fires on undo and on the move revert path.
Answer: ACCEPT. options.md:70-71 already ties the enqueue to "the transition that confirms the calendar write",
and under P26 that point is the record RPC, not a status change. Smallest change: `private.enqueue_caller_text` is
an explicit function call inside P26's record RPC, on first sync and on move synced only. No trigger on
appointments status, because a trigger cannot tell first confirm from undo or revert. The S4 migrations take the
next free numbers after 0700, and the S4 hook package depends on P26 having merged. Red team F2 (a), skip older
unsent rows for the same appointment, goes into the same function.
Score: unchanged (4).

## Bug skeptic
Objection (seat-user.json:32): "the 'Try again' button on unknown must warn 'This may send a second text'". So a
warning is enough, and options.md:19-20 even turns unknown into failed with Try again after 15 min.
Answer: REJECT for caller texts, ACCEPT for owner texts. Twilio has no idempotency key (options.md:17), and L-027
says a begun write with no outcome is unknown: wait, then look up (pack.md:77). A warning moves the double-text
risk onto a stressed owner. Smallest change: a caller text stays `unknown` ("May have been sent"), is never
auto-failed, and has no Try again. Instead it opens "Call the customer: text may not have arrived" (the red team
follow-up, red-team.md:79). Try again comes back only once a Messages lookup by To and date is written into
provider contracts and finds none. An owner urgent text may use Try again with the warning, because a second alert
to the owner harms no one.
Score: unchanged (4).

## User advocate
Objection (red-team.md:63): "owner phone opt-in is a verify text with a 6-digit code typed in settings, which
proves the line takes texts and gives a dated consent row". This adds a step to my one-switch setup.
Answer: ACCEPT. A checkbox on a landline means every urgent text silently fails (red-team.md:50). That costs the
owner far more than one 30-second step. Smallest change: the code step lives inside the "Text me about urgent
calls" switch: enter number, get code, type 6 digits, done. Resend after 30 s. If the number cannot get texts, say
"This number can't get texts. Use a mobile number." The code goes out through sendText on the platform sender
(kind owner_verify). Twilio Verify is not used, because twilio-docs.md holds no Verify contract.
Score: unchanged (4).

## Business
Objection (red-team.md:65 and :61-62): an urgent sms that ends "skipped, undelivered, failed or unknown enqueues
an email delivery ... even if the owner turned email off", plus a platform sender breaker (3 campaign errors in
10 min set it suspended). The fallback overrides a per-kind email switch the brief gives the owner (pack.md:24).
Answer: ACCEPT both, with a narrower fallback. My own risk (seat-business.json:18) says one platform suspension
stops every owner's alerts and asks for email as backup, and the breaker is that backup's trigger. Smallest change:
the fallback applies to urgent_call only, at most one email per event, and the switch says it plainly ("If a text
can't reach you, we'll email you instead"), so overriding the owner's choice is disclosed, not hidden. A platform
row in sender state is read by the gate. The breaker numbers (3 in 10 min) are a starting guess, logged as a
knob. Cost: no new fee, Resend is already in the brief.
Score: unchanged (4).

Score changes: Architect unchanged (4), Bug unchanged (4), User unchanged (4), Business unchanged (4).
