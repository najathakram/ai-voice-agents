# ADR-007: Alerts and texts screens

Status: Accepted (2026-12-11). Extends ADR-003 and docs/24-dashboard-design-system.md. Decision record: factory/briefs/2026-12-11-s4/decision.md (option O2, chair rulings 3 to 7).

## Context
Today answers "which call needs me". The owner also needs to hear about an urgent call when the app is closed, and to know when a text to a customer did or did not go. S4 adds alerts (one per person), email and text delivery, and a consent and opt-out ledger. The database and the senders are in `20261212020100_notifications.sql` and `20261212020200_texts.sql` and `src/modules/texts`. This record covers the screens and the rules they follow.

## Decision
- **Where alerts live.** A bell in the desktop sidebar opens a popover of the latest ten alerts with a count (1 to 9, then "9+"). On a phone the bell is a tab in the bottom bar that opens `/notifications`: a popover over a bottom bar is awkward with a thumb, and the page has everything the popover has. `/notifications` lists All or Unread (the choice is in the URL, L-024), grouped by day in the business time zone, with Dismiss and Undo. `/settings/notifications` holds the email status, the text switch and one email switch per kind.
- **No realtime socket.** The bell asks again on mount, when the window gets focus or becomes visible, and every 60 seconds. A failed ask keeps what was shown. Reason: one customer, a minute is fast enough for an alert that also arrives by email or text, and a socket is one more thing to secure and keep alive.
- **Announcements.** One `role="status"` element per bell, always mounted (L-015); only its text changes ("3 unread alerts", spoken as the real number, not the cap). The Alerts and Settings screens each own one status region for undo toasts, rendered with the same `QueueToast` as Today and Customers. The bell's region is `aria-live="polite"` with no `role`, so each screen still has exactly one `role="status"`.
- **One text switch.** "Text me about urgent calls" is the only text control. Turning it on asks for a mobile number, sends a 6 digit code (valid 10 minutes, 5 tries) and checks it: one step, once, and it proves the line takes texts. A new code is offered after 30 seconds, and the screen counts it down. A number that cannot get texts, or one that replied STOP, gets a plain sentence (see `verifyStartError`). Only owners and managers see the switch; staff see one sentence saying why not.
- **Honest states.** Email says "Not connected yet" until a key and a sender address exist; the switches still save. The text sender shows one of four labels: "Texts not set up yet", "Waiting for carrier approval, usually up to 5 business days", "Texts on", "Texts paused by the carrier, contact us". While it is not "Texts on" the switch is off and disabled and the line beside it says why. Screens never name registration programs, campaigns, brands or messaging services. The line "If a text cannot reach you, we email you instead." sits under the switch.
- **Who to call.** Rows that say to call someone (a customer replied, a promised text was not sent, an urgent call) show the number as a tap-to-call link for owners and managers only; staff never receive the number. Customer rows under Could not deliver link to the call when there is one.
- **Could not deliver.** Owners and managers see their own alerts that failed, were undelivered or may have been sent, and caller texts that did not go. Try again exists for the person's own alerts only; a text shows "This may send a second text." A caller text never offers Try again: "May have been sent. Call the customer if you are not sure."
- **A text status on the call.** The call page shows "Customer texted" only when the caller text is sent or delivered. Otherwise the line gives the reason in plain words (the customer opted out, did not agree, the number cannot get texts, and so on). Caller texts are readable by owners and managers only (RLS), so staff see nothing there.
- **Words.** Plain, sentence case, no en or em dashes. The product name in our own texts and email sender is "oiee"; caller and owner alert texts keep the business name as written. All wording is in `src/modules/notifications/present.ts` and its unit test checks for jargon and dashes.

## Measurement rule
No open tracking and no click tracking, anywhere. Emails carry no tracking pixel and no rewritten links. Resend's domain tracking is switched off when the sending domain is set up (hosting time, H01). The only things we count are things we already know without tracking: an alert's own read and dismiss state, and a delivery's provider status (sent, delivered, failed). Reading an alert in the app is the only "opened" we record, and only for the person it belongs to.

## Quiet hours
Caller texts are held between 9 pm and 8 am. "Local time" is the business time zone (`tenants.timezone`), used as the caller's time zone because a caller reaches a local business; the tenant zone is also the zone every screen already shows. Owner urgent texts are never held. The rule lives in `src/modules/texts/gate.ts` (B2); the screens only describe it ("The text will go out in the morning.").

## Consequences
- Two bells exist in the page when both layouts are mounted (sidebar and bottom bar); only the visible one is read by assistive technology because the other is hidden with CSS. Each polls once a minute.
- A skip reason this build does not know shows "This text was not sent." and never the raw code.
- Email and text switches are saved per switch with Undo; Undo is "last change wins", as elsewhere.
- Live text sending needs the owner's approval of the sender setup and `TEXTS_LIVE=on`; until then the screens say "Texts not set up yet" and nothing is sent.

## Not built
- Quiet hours for owner alerts and a per business alert schedule. (Push alerts were built in P61: see "Push alerts" below.)
- A "could not confirm" text to the caller and Try again for caller texts (needs a provider lookup by number and date).
- A page for visits and calendars: those alerts open Today until it exists.

## Push alerts (P61)
- Push is a third outbox channel, `push`, sent with `web-push` 4.0.0 (`src/modules/notifications/push.ts`). An AFTER INSERT trigger on `notifications` queues the row for an active owner or manager who has a device in that business, for three kinds only: `urgent_call`, `call_needs_you`, `visit_booked`. Staff never get push.
- The lock screen shows the alert line and the business name. A device whose person turned on "Show who called on the lock screen" (per device, off by default, stored on its subscription row) also gets the caller's name or number and the one-line reason. Nothing is cached by the service worker or logged.
- The claim takes `p_channels` (default email and sms), so a build that does not know push never claims a push row. A push row is skipped as `too_late` after 1 hour, the same hour as the TTL given to the push service.
- Only a 404 or 410 from the push service removes a device. Apple documents 410 for an expired subscription but does not guarantee it, so a device that signed out can keep its row for a while.
- One VAPID private key per environment, pasted on /admin/keys (`VAPID_PRIVATE_KEY`); the public key is derived from it. Changing it turns push off on every device until each person turns it on again.
