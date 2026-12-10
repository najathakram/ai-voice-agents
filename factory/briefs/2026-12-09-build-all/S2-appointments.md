# Slice S2: Appointments and calendar

Requirements: SRS-06, SRS-07, UC05, UC06, UC12, docs/05-booking.md (state machine), docs/14-sds.md "Booking transaction",
docs/contracts/provider-contracts.md section 4 and the later Google sections. Read `RULES.md` first.
Packages, built one after another: P1 database and scheduling engine, P2 calendar screen, P3 scheduling settings and
Google connection, P4 browser tests, screenshots, notes. Do only the package you were given.

## Decisions (do not change)
- **No overlap, ever, for the same person.** The database refuses two active visits for one staff member whose blocked
  time (visit plus buffers) overlaps. The screens never offer "book anyway" for that. They offer the next free times
  or another person instead.
- **Outside calendars warn, they do not block.** A busy time read from Google is a warning the owner may override.
- **Booked means written.** If the staff member has a connected calendar, a visit is `confirmed` only after the event
  is written there. Until then it is `pending_external` and every screen says "Not confirmed yet". If no calendar is
  connected for that person, our own calendar is the record and `held` goes straight to `confirmed`.
- **Tentative visits** are `held` rows with a hold that runs out (default 15 minutes for the receptionist, up to 72
  hours when a person pencils one in). "Customer said yes, book it" confirms one. A hold that runs out becomes `expired`.
- **Moving a visit changes the same row.** The old times are kept in `pending_change` until the outside calendar has
  accepted the change; if it refuses, the old times come back. If the old slot was taken meanwhile, the visit keeps
  the new time, becomes `reconciliation_required`, and shows up under Open items.
- **Cancelling is confirmed in a dialog, not undone with a toast.** A cancelled visit stays in the list with
  "Book again", which opens the new visit form filled in.
- Time zone math uses `temporal-polyfill` (exact pin, MIT). Storage is UTC. Everything shown is in the tenant time zone.
- Calendar UI is FullCalendar Standard only (MIT). Never a premium package (`resource-*`, `scheduler`, timeline).
  Exact package set: see the end of this file.
- OAuth tokens are encrypted in the application with AES-256-GCM (`node:crypto`), key from `TOKEN_ENCRYPTION_KEY`
  (add to `src/server/env.ts` as optional). The ciphertext lives in a table only the service role can read.
  Without the key or without `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, connecting says "Not connected yet" and
  explains that Google sign-in has not been set up for this workspace.

## P1: database and engine

### Migration `supabase/migrations/20261209000500_scheduling.sql` (needs `btree_gist`)
- `staff`: `user_id` (nullable FK to memberships), `name` (1 to 80), `role_label` (max 60), `color` check in
  (`blue`, `slate`, `green`, `amber`, `violet`), `active`.
- `appointment_types`: `name`, `duration_minutes` (15 to 480), `buffer_before_minutes`, `buffer_after_minutes`
  (0 to 240), `min_lead_minutes` (default 120), `horizon_days` (1 to 180, default 30), `active`.
- `staff_appointment_types` (which person does which type; a type with no rows can be done by any active staff).
- `business_hours` (`tenant_id`, `weekday` 0 to 6, `opens`, `closes`, PK `(tenant_id, weekday)`; no row means closed)
  and `closed_dates` (`tenant_id`, `day`, `reason` max 120).
- `appointments`: `staff_id`, `appointment_type_id`, `contact_id`, `lead_id`, `source_call_id` (composite FKs, the last
  three nullable), `starts_at`, `ends_at`, `block_start`, `block_end` (set by the write function from the type's
  buffers), `status` check in (`held`, `pending_external`, `confirmed`, `reconciliation_required`, `failed`,
  `expired`, `cancelled`, `completed`, `no_show`), `hold_expires_at`, `external_provider` (`google` or null),
  `external_calendar_id`, `external_event_id`, `idempotency_key` (unique per tenant), `site_address` (max 300),
  `notes` (max 1000), `created_by_kind` (`user` or `receptionist`), `created_by_user_id`, `cancel_reason` (max 200),
  `pending_change jsonb`, `external_conflict boolean default false`.
  Exclusion constraint: `(tenant_id =, staff_id =, tstzrange(block_start, block_end) &&)` where status is one of
  `held`, `pending_external`, `confirmed`, `reconciliation_required`. Check `ends_at > starts_at`.
- `calendar_connections`: `staff_id`, `provider` (`google`), `provider_calendar_id`, `account_email`, `status`
  (`connected`, `revoked`, `error`), `last_checked_at`, `last_error_code`. One live connection per staff member.
- `calendar_tokens` (service role only; no grants and no policy for `authenticated`): `connection_id`, `ciphertext`,
  `iv`, `auth_tag`, `expires_at`.
- `contact_events.kind`: add `visit_booked`, `visit_moved`, `visit_cancelled` (new check constraint).

Functions (pattern as in RULES; "member", "lead roles" as in S1; `_service` variants are service role only and record
actor kind `service`). The state machine lives in ONE private function that every transition goes through and that
refuses any edge not in docs/05 plus: `held -> confirmed` (only when the staff member has no connected calendar),
`held -> cancelled`.

| Function | Who | What |
|---|---|---|
| `appointment_hold(...)` / `appointment_hold_service(...)` | member / service | Validates staff, type, that the person does that type, business hours and closed dates in the tenant time zone, lead time and horizon (`min_lead` is skipped for a member, who may book same day), computes end and block, expires that person's stale holds, inserts. Same `idempotency_key` returns the existing row. Returns jsonb `{ id, status }` or `{ error }` with one of `slot_taken`, `outside_hours`, `closed_day`, `in_past`, `too_soon`, `too_far`, `staff_unavailable`, `invalid`. |
| `appointment_begin_external_service(id)`, `appointment_confirm_service(id, calendar_id, event_id)`, `appointment_fail_service(id, code)`, `appointment_reconcile_service(id)` | service | The outside-calendar transitions. |
| `appointment_confirm(p_tenant_id, p_id)` | member | "Customer said yes": `held -> confirmed` when no calendar is connected; otherwise returns `{ needs_external: true }` and the server does the write. |
| `appointment_move(p_tenant_id, p_id, p_starts_at, p_staff_id)` | member | Same validations as hold; in place; saves old values to `pending_change` when a calendar is connected, else applies at once and returns the old values for Undo. `slot_taken` on conflict. |
| `appointment_apply_change_service(id)` / `appointment_revert_change_service(id)` | service | Accept or roll back a pending move (see Decisions). |
| `appointment_cancel(p_tenant_id, p_id, p_reason)` | member | `confirmed` or `held` to `cancelled`. |
| `appointment_finish(p_tenant_id, p_id, p_outcome)` | member | `completed` or `no_show`, only after the start time. Reversible back to `confirmed` with `p_outcome = 'confirmed'` for 24 hours (mistake recovery). |
| `appointments_expire_holds_service()` | service | Sweeps stale holds for all tenants. |
| `staff_save`, `staff_set_active`, `appointment_type_save`, `appointment_type_set_active`, `staff_types_set`, `business_hours_set` (whole week in one call), `closed_date_add`, `closed_date_remove` | lead roles | Settings writes. Deactivating a person with future active visits is refused with `has_future_visits`. |
| `calendar_connection_save_service`, `calendar_connection_set_status_service` | service | Used by the OAuth callback and the checker. |

When a visit becomes `confirmed` and has a `lead_id` whose stage is `new` or `contacted`, set the stage to
`visit_booked` and write the `stage_changed` and `visit_booked` events. Moves and cancels write their events too.

### Engine `src/modules/scheduling/`
- `types.ts`, `status.ts` (labels: Tentative, Not confirmed yet, Booked, Needs checking, Could not book, Hold ran
  out, Cancelled, Done, No show; and which statuses are "open items").
- `slots.ts` (pure, unit tested hard): `computeSlots({ timeZone, hours, closedDates, type, staff, busy, now, from,
  to, stepMinutes = 30, applyLeadTime })` returns free starts per person. Correct across DST changes (a 2 am to 3 am
  gap and the repeated hour in `America/New_York`), month ends, buffers, lead time and horizon. Also
  `nextFreeSlots(..., count)` used for suggestions and `explainConflict(...)`.
- `provider.ts`: `CalendarProvider` interface (`freeBusy`, `createEvent`, `getEvent`, `patchEvent`, `deleteEvent`),
  result types that separate `ok`, `duplicate`, `not_found`, `auth_revoked`, `rate_limited`, `timeout`, `failed`.
- `book.ts`: `bookVisit`, `confirmVisit`, `moveVisit`, `cancelVisit`: the orchestration from docs/14 "Booking
  transaction". Never hold a database transaction across a network call. Event id is the appointment uuid without
  hyphens. On timeout: `getEvent` by id before any retry; unresolved becomes `reconciliation_required`. Returns the
  ACTUAL state so callers never say booked when it is not.
- `reconcile.ts`: settles `pending_external` and `reconciliation_required` rows older than 2 minutes, applies or
  reverts pending moves, expires holds. Route `src/app/api/jobs/scheduling/route.ts`, guarded exactly like
  `src/app/api/jobs/process-inbox/route.ts`.
- `queries.ts` (client injected): `listAppointments(range, staffIds)`, `getAppointment`, `listOpenItems`,
  `getSchedulingSetup` (staff, types, hours, closed dates, connections), `listBusy(staff, range)` (internal blocks
  plus provider free/busy when connected; a provider failure is returned as `externalUnavailable: true`, never hidden).
- `actions.ts`: server actions for every member function, Zod first.
- `src/integrations/google/oauth.ts` and `calendar.ts`: built only from what
  `docs/contracts/provider-contracts.md` records (free/busy, insert with client id, get, patch, delete, OAuth code
  exchange, refresh, revoke). Plain `fetch` with a timeout and bounded retry on the documented retryable errors. No
  Google SDK dependency. `src/server/crypto.ts` for token encryption. `tests/support/fake-calendar.ts` implements
  `CalendarProvider` in memory with switchable failures (timeout, duplicate, revoked).

### Tests for P1
- pgTAP `005_scheduling.test.sql`: RLS and grants; `calendar_tokens` unreadable by members; two concurrent overlapping
  holds: exactly one wins; buffers block; an expired hold no longer blocks; every edge of the state machine allowed or
  refused as specified; staff cannot change settings; cross tenant; one audit row per write.
- Unit: `slots.test.ts` (table driven, including both DST days, closed dates, buffers, lead time, horizon, a fully
  busy day, two people), crypto round trip and tamper.
- Integration `scheduling.test.ts` (member session, fake calendar): book with no calendar connected goes straight to
  confirmed; with a connected fake: pending then confirmed; provider timeout then found by id: confirmed once, one
  event; provider failure: `failed` and the slot is free again; 20 parallel `bookVisit` calls for one slot: exactly
  one confirmed; move accepted; move refused by provider: old times back; move with old slot taken:
  `reconciliation_required`; cancel deletes the event; replayed idempotency key creates nothing new; lead stage moves
  to `visit_booked`; tenant scope.
- Google adapter contract tests with recorded-shape fixtures from the contracts document (no network): request URL,
  method, headers, body; mapping of 409 duplicate, 401 or `invalid_grant`, 429, 5xx, timeout.

Gates for P1: lint, typecheck, unit, integration, build, env exposure, pgTAP.

## P2: calendar screen `/appointments`
Design reference for behaviour and wording: `.scratch/canvas/project/Appointments.dc.html` and `PhoneAgenda.dc.html`
in the repository root. Differences from the prototype are the Decisions above (no "anyway" for our own overlaps; one
shared day column with people shown by colour and filter chips instead of one column per person).

- Views Day, Week, Month, List (FullCalendar), Today / previous / next, a range label, people filter chips, colour and
  a text label per person (never colour alone), statuses drawn differently (tentative dashed, not confirmed striped,
  cancelled struck through in List only).
- "Open items" panel: tentative visits waiting for a yes, not confirmed yet, needs checking, could not book, holds
  that ran out, each with its one next action.
- "New visit": customer (search existing or add name and phone inline through `contact_save`), type, who goes, date,
  time, address, note. Suggested free times (tap to fill). Inline validation in plain words for each refusal code.
  A clash names the other visit and offers the next three free times and other people who are free. An outside
  calendar clash is a warning with "Book anyway". Choice between "Book it" and "Pencil it in" (tentative, hold 24 h).
- Visit drawer: who, when, where, who goes, status in words, linked customer and call, history of changes.
  Actions by status: "Customer said yes, book it", "Move to another time" (same validation and suggestions),
  "Give to someone else", "Cancel visit" (dialog, reason optional), "Mark done", "Did not happen", "Book again".
  Moving on the calendar by drag and drop is allowed only on `lg` and up, uses the same validation, and can be undone.
- Undo toast (8 s) for: new visit (cancels it), move, give to someone else, mark done / did not happen.
- After any attempt the screen shows the ACTUAL state returned by the server ("Booked", "Not confirmed yet: we are
  still waiting for Google Calendar", "Could not book: that time was just taken").
- Below `lg`: agenda list by day with a week strip (as in `PhoneAgenda.dc.html`), same drawer as a full-screen sheet.
- Links: from a customer "Book a visit" (`/appointments?new=1&c=<id>`); from a visit to its customer and call; nav
  item "Appointments" (lucide `CalendarDays`), `mobile: true`, between Calls and Customers.
- Empty and error states: no staff or no visit types yet ("Add who does visits and what kinds of visits you offer"
  with a link to scheduling settings, owner and manager only; staff see "Ask an owner to finish scheduling setup");
  calendar unavailable banner when `externalUnavailable`.

## P3: scheduling settings `/settings/scheduling` (owner and manager)
Create the `/settings` area (layout with a section list; other sections arrive in later slices) and nav item
"Settings" (lucide `Settings`), not in the mobile bar (reach it from a "More" sheet in the mobile nav; build that sheet).
- People who do visits: add, rename, colour, role label, which visit types, link to a team member, deactivate
  (refused with a plain message when they have future visits).
- Visit types: name, length, buffer before and after, how soon and how far ahead the receptionist may book.
- Opening hours for the week (one click "Standard hours: Monday to Friday, 8 am to 5 pm") and closed days.
- Google Calendar per person: status in words (Connected as <email>, Not connected yet, Access was withdrawn,
  Sign-in not set up for this workspace), "Connect" (OAuth start route, owner only, signed `state`, PKCE if the
  contracts document records it), "Disconnect" (revokes and deletes the tokens, confirm dialog), "Check now".
  Routes `src/app/api/integrations/google/{start,callback}/route.ts`.
- Every save has Undo where the previous value can be restored; destructive ones use a confirm dialog.

## P4: browser tests, screenshots, notes
Seeds per project (staff, types, hours, visits in every status, a customer). `tests/e2e/appointments.spec.ts` and
`settings-scheduling.spec.ts`: each view; new visit with every validation message; clash offers alternatives and never
books; pencil in then confirm; move and Undo; cancel dialog then "Book again"; mark done and reverse; open items;
staff role cannot reach settings; keyboard path; reduced motion; second tenant sees nothing; axe; mobile agenda and
sheet. Screenshots at the six widths for `/appointments` in each view, the new visit form, a visit drawer, and
`/settings/scheduling`, into `factory/evidence/screenshots/C02-appointments/`, with geometric checks at 768.
`docs/adr/ADR-005-scheduling.md` records the Decisions above. All gates, E2E, pgTAP last.

## Package set (filled in by the lead from the contracts research)
Install exactly: `@fullcalendar/react@7.1.5` and `temporal-polyfill@1.0.9` (both MIT). In version 7 the day grid, time
grid, list and interaction features are imported from `@fullcalendar/react/daygrid`, `/timegrid`, `/list` and
`/interaction`; do NOT install the separate 6.x view packages. Before writing code, read the installed package
(its README, `package.json` exports and type definitions) and `docs/contracts/provider-contracts.md` section on
FullCalendar; the interaction docs page could not be fetched, so the installed types are the authority.
If version 7 cannot do something the brief needs, stop and report; the recorded fallback is the 6.1.22 set
(`core`, `react`, `daygrid`, `timegrid`, `list`, `interaction`), which only the lead may switch to.
Add both packages to `factory/reuse-register.csv`. PKCE is not recorded as verified for Google: do not use it;
use a signed, single-use `state` bound to the session.
