# Slice S4: Notifications (owner alerts that are delivered or visibly not)

Requirements: SRS-09, SRS-10, UC10, UC11, docs/14-sds.md "Durable jobs", docs/contracts/provider-contracts.md
section 8 (Resend). Read `RULES.md` first. Packages: P1 database, outbox and delivery worker; P2 bell, inbox page and
preferences; P3 browser tests, screenshots, notes. Do only the package you were given.

## Decisions (do not change)
- **Outbox first.** Whatever causes an alert (a call that needs a person, a new job from a call, a visit booked, moved
  or cancelled by the receptionist, a booking that could not be confirmed, a calendar connection that stopped working,
  a webhook backlog) writes an `notification_events` row in the SAME transaction as the change. Delivery happens later
  in a worker. Nothing is sent from inside a request that changes data.
- **Two channels now: in the app, and email.** SMS and push are not built (no contract verified); the preferences
  screen does not show them.
- **In-app is always on.** Email is per person and per kind, default on for owners and managers for the kinds marked
  urgent, off for the rest.
- **Email without a key is "Not connected yet".** Deliveries stay `waiting` with reason `email_not_set_up`; they are
  never marked sent. The inbox shows the alert anyway and the preferences screen says plainly that email is not set up.
- **Email content carries no caller details beyond a first name and the kind of alert**, plus a link into the app.
  No phone numbers, addresses, transcripts or recordings in email. Subject and body from fixed templates in code.
- **Idempotent sends.** `Idempotency-Key` is the delivery id (contracts 8). A retry never sends twice.
- **Retries**: 1 min, 5 min, 30 min, 2 h, then `failed` and shown under "Could not deliver" with "Try again".
  A 4xx that is not 429 fails at once (bad address) and is not retried.
- **Quiet digest is not built.** One alert, one email. Grouping: the same kind for the same subject (call, visit)
  within 10 minutes updates the existing unread alert instead of creating another.

### Measurement (docs/26; binding)
- No open or click tracking: the adapter never sets tracking options; `docs/adr/ADR-007-notifications.md` records
  that the Resend domain's open and click tracking must stay off at hosting time. Usefulness is measured by in-app
  `read_at`, time from event to read for urgent kinds, and email switch-off per kind (from the audit of preference
  changes), aggregate only.
- Do not add a notification for call feedback: it is the person's own action.

### Reuse (from reuse-audit.md, lead ruling)
- Email adapter uses the official `resend` SDK (exact `6.43.1`, MIT) with its idempotency key option, not raw
  `fetch`. Templates stay plain text plus minimal HTML written by us (`react-email` adds 19 dependencies for two
  templates; not worth it). Toasts keep the app's one toast system (`QueueToast`, ADR-003); do not add `sonner`.

### From the UX audit (ux-audit/RANKED.md; binding)
- B2: the kinds that are urgent are listed in the brief (urgent call, failed booking the caller is waiting on);
  the owner's own urgent email carries the caller's number as a tap-to-call link and a one-line reason (it goes
  only to members of that business; nothing else about the caller).
- A7 must land before any email link ships: sign-in returns the person to the page the link named.
- B1: confirmation to the caller is NOT built in this slice until the owner picks the channel (see RANKED.md C1);
  leave a kind `caller_confirmation` reserved and documented, not sent.
- B8: add kinds `usage_80`, `usage_100`, `payment_failed` now (sent by S5).

## P1: database, outbox, worker
Migration `supabase/migrations/20261209000700_notifications.sql`:
- `notification_events`: `kind` (`call_needs_you`, `new_job`, `visit_booked`, `visit_changed`, `visit_cancelled`,
  `booking_not_confirmed`, `calendar_disconnected`, `ingest_delayed`), `subject_type` (`call`, `lead`, `appointment`,
  `calendar_connection`, `system`), `subject_id`, `urgent boolean`, `dedupe_key`, unique `(tenant_id, dedupe_key)`.
- `notifications` (one per recipient): `event_id`, `user_id` (membership FK), `read_at`, `dismissed_at`.
  Members read only their own rows.
- `notification_deliveries`: `notification_id`, `channel` (`email`), `status` (`waiting`, `sending`, `sent`,
  `failed`), `attempts`, `next_attempt_at`, `last_error_code`, `provider_message_id`, `locked_at`.
- `notification_prefs`: `(tenant_id, user_id, kind)`, `email boolean`.
- Private function `private.notify(p_tenant_id, p_kind, p_subject_type, p_subject_id, p_urgent, p_dedupe_key)`:
  inserts the event, fans out `notifications` to the right members (owners and managers; plus the assigned person for
  job and visit kinds), and creates `waiting` email deliveries per preferences. Call it from the existing write
  functions at the points listed under Decisions (calls: when triage makes a call need a person at ingest; S1
  `link_call_contact` when it creates a job; S2 service-side transitions; S3 `callback_request_service`). Changes
  made by a signed-in person do not notify that same person.
- Member functions: `notification_mark_read(ids[])`, `notification_mark_all_read`, `notification_dismiss`,
  `notification_restore` (Undo), `notification_pref_set`. Service: `notification_deliveries_claim_service(limit)`
  (skip locked, sets `sending`), `notification_delivery_finish_service(id, outcome, code, message_id)`,
  `notification_delivery_retry` (member with lead roles, for "Try again").

Code: `src/integrations/email/{provider.ts,resend.ts}` (interface `EmailProvider.send({ to, subject, text, html,
idempotencyKey })` with results `sent`, `retryable`, `rejected`, `not_configured`; Resend adapter via `fetch` exactly
per contracts 8, do not assume an error body shape; fake in `tests/support/fake-email.ts`).
`src/modules/notifications/{types,templates,queries,actions,deliver}.ts`. Templates are plain text plus minimal HTML,
no dashes, no caller details beyond the Decisions. Worker route `src/app/api/jobs/notifications/route.ts` guarded like
`process-inbox`. Env: `RESEND_API_KEY` exists; add optional `EMAIL_FROM` and `APP_BASE_URL` to `src/server/env.ts`.

Tests: pgTAP `007_notifications.test.sql` (own rows only, fan-out by role, dedupe, actor not notified, prefs respected,
claim is exclusive under two concurrent claimers). Unit: templates contain no phone, address or dash characters;
retry schedule. Integration with the fake: sent once under a retried worker run; retryable then sent; rejected fails
at once; no key leaves `waiting` with `email_not_set_up`; each trigger point above produces exactly one event.
Adapter request-shape test against the contract fixture.

## P2: screens
- Bell in the app header (desktop and mobile) with an unread count (cap "9+"), a popover of the latest ten, each row
  one line of plain words ("A caller wants a call back", "Visit booked for Thursday at 9:30 am", "A booking could
  not be confirmed") with relative time, opening the subject. "Mark all as read". Live region announces new count
  politely (L-015: the status region is always mounted). Refreshes on focus and every 60 s; no realtime socket.
- `/notifications`: All / Unread, grouped by day, dismiss with Undo, "Could not deliver" section for lead roles with
  "Try again", empty states.
- `/settings/notifications`: a table of kinds (plain names and one sentence each) with an email switch per kind,
  the email address in use, and the honest email status line. Saves per switch with Undo.
- Today screen: no duplicate alerts; the bell complements the queue.

## P3: browser tests, screenshots, notes
`tests/e2e/notifications.spec.ts` (bell count and popover, open subject, mark read, dismiss and Undo, preferences
switch and Undo, staff sees only own, "Not connected yet" status, keyboard, axe, mobile, second tenant). Screenshots
at six widths into `factory/evidence/screenshots/C04-notifications/`. `docs/adr/ADR-007-notifications.md`. All gates.

## Owner decisions 2026-12-09 (binding)
Read `OWNER-DECISIONS.md` in this folder: D1 texts to owner and caller, D2 Spanish, D3 pause switch and scheduled pauses, D4 setup fee refund. Where this brief says otherwise (for example `caller_confirmation` reserved, not sent), the decisions win.
