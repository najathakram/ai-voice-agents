# S4 Red team seat: how O2 fails in practice

Read: pack.md, twilio-docs.md, options.md, seat-architect.json, seat-business.json, seat-user.json. Product @4d04470.
O2 is still the right shape. These are the three places where it breaks a caller or an owner on day one.

## F1. An opt-out that is not a Twilio keyword is lost, and O2 has thrown away the only copy

Scenario: Maria books in Spanish with tenant A and agrees to texts. She gets a confirmation, then replies "PARAR",
or "no me manden mas mensajes", or "stop texting me please". The Spanish keyword set is an outside setting on each
Messaging Service (twilio-docs s3, s8), and per-tenant services are created by hand at onboarding. Tenant A's service
has no Spanish set. Twilio sends no `OptOutType`. Next week a reschedule text goes out to her anyway.

Why O2 misses it: the inbound webhook stores "only sids, From, To, OptOutType, MessageStatus, ErrorCode (never
Body)". Suppression is inserted only on `OptOutType=STOP` or on 21610. So the app relies entirely on per-service
configuration that nobody can check from code (twilio-docs s3: "Console and API cannot list blocked numbers"). A
plain-words opt-out is never seen by anyone, and the owner cannot reply to the caller either. Seat-user flags the
keyword setting; the gap is that O2 has no second check when the setting is missing or the words are free text.

Smallest change: in the inbound route, before the body is dropped, run a pure `matchOptOut(body)` in memory
(en and es list: STOP, PARAR, ALTO, DETENER, CANCELAR, BAJA, plus "stop" or "no" with "text" or "mensaje"). On a
match, store only `opt_out_match=keyword_app` in the inbox row. The processor inserts a `text_suppressions` row with
reason `app_keyword` and the same scope as the sender. Body is still never stored. Add "Spanish opt-out words on
this sender" as a required item before `tenant_text_senders.state` can be set to `ready`.

Red-first test: `tests/unit/texts-inbound.test.ts`, "PARAR with no OptOutType suppresses the tenant scope".
Wrong value today: suppressions for (tenant A, +1555010xxxx, tenant) = 0, so `decideText()` returns `send`.

## F2. Queued and held texts describe an appointment that has since changed

Scenario: at 9:40 pm the owner moves Maria's visit to Tuesday 3 pm. At 9:41 pm the owner cancels it. Both
`caller_moved` and `caller_cancelled` rows are enqueued in their transitions and both are `held` until 8 am by quiet
hours. At 8 am one worker batch claims both. Maria gets "moved to Tuesday 3 pm" and "cancelled" in either order, or
only the move if the cancel row hits a skip. Same failure with no hold: two job runs, or one retry after a 1 min
backoff, reorder them. A second case: a confirmation held until 8 am for a 7:30 am visit arrives after the visit.

Why O2 misses it: each `caller_texts` row is a frozen snapshot with its own dedupe key. Nothing links rows for the
same appointment, the gate never rechecks the appointment at send time, and the claim has no per-appointment order.
"Pending is not success" is checked at enqueue, not at send.

Smallest change: (a) `private.enqueue_caller_text` marks any unsent row for the same (tenant_id, appointment_id)
as `skipped`, reason `superseded`, in the same transaction; (b) store `appointment_version` on the row and add a
gate step "still current": skip with `superseded` if the appointment version moved or the visit start has passed;
(c) the claim takes at most one row per appointment, oldest first. The dashboard shows "Replaced by a later text".

Red-first test: `tests/integration/texts-supersede.test.ts`, "move then cancel inside quiet hours sends only the
cancel". Wrong value today: fake-sms sent count = 2, and the first body contains "Tuesday".

## F3. Owner urgent texts can fail silently and all at once: landlines and one shared campaign

Scenario A: the owner enters the shop landline at setup and ticks the consent box. Every urgent text ends
`undelivered` (error 30006 class). The owner turned email off because "texts are enough". Nobody tells them.
Scenario B: carriers suspend or filter the single platform campaign (one owner reports spam, or a re-vet fails).
Every tenant's urgent texts fail at once. Each delivery runs its own retries at 1 m, 5 m, 30 m, 2 h against a dead
sender, and each tenant sees a scattered "could not deliver" or nothing.

Why O2 misses it: the gate's "sender ready" step reads `tenant_text_senders.state`, but the platform scope has no
state row, only env plus `TEXTS_LIVE`. No error at the platform level flips anything. Owner consent is a setup
checkbox, so nothing proves the number can receive texts. "Raise the in-app alert anyway" does not help an owner on
a job site who relies on the text.

Smallest change: (a) add a platform row to sender state (scope `platform`) that the gate reads like any tenant row,
and a breaker in `text_status_record_service`: 3 campaign-level errors (30034, 30007 class) in 10 min set it
`suspended` and raise one platform-admin alert; (b) owner phone opt-in is a verify text with a 6-digit code typed in
settings, which proves the line takes texts and gives a dated consent row; (c) an urgent sms delivery that ends
skipped, undelivered, failed or unknown enqueues an email delivery for the same event even if the owner turned
email off, and sets a bell banner "Text alerts are not reaching you".

Red-first test: `tests/integration/notifications-urgent-fallback.test.ts`, "undelivered urgent sms falls back to
email when email is off". Wrong value today: email deliveries for the event = 0. Second case in the same file:
"three 30007 callbacks suspend the platform sender", wrong value: platform state = `ready`.

## Lesser risks
- Status callback with `delivered` lands before `messages.create` returns; `sendText` then writes `sent` over it
  unless the record step uses the same monotonic function as the callback.
- A Twilio call slower than the claim lease lets a second job run reclaim a `sending` row and send twice; claim must
  never take `sending` rows, only expire them to `unknown`.
- Consent "latest row wins" has no end date; a number given in 2026 and reassigned later still gets a move or cancel
  text months on. Tie caller text consent to the call's appointment, not to the phone forever.
- S3 promise passes, then the sender is suspended or the caller STOPs before the confirm; a skipped promised text
  should open a follow-up "Call the customer: text not sent" so P26 stays true.

## Does O1 or O3 do better?
No. O1 is worse on all three: one shared service makes F3 a single point of failure for caller texts too, and a
STOP or PARAR spreads across businesses. O3 shares O2's gate, senders and inbound path, so F1 and F3 are identical;
one claim function does not fix F2 because the missing piece is per-appointment ordering and a send-time recheck,
which both need. All three fixes fit inside O2 without changing its shape.
