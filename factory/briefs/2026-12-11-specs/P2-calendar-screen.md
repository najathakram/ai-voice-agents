# P2 Calendar screen `/appointments` (TASKS C01-S2-P2): builder spec

Reads: `factory/briefs/2026-12-11-p26/decision.md` (states, words, owner answers 2 and 4), `S2-appointments.md` P2 section and
package set (FullCalendar `@fullcalendar/react@7.1.5` + `temporal-polyfill@1.0.9`, MIT, v7 sub-path imports, no premium
package), prototypes `.scratch/canvas/project/Appointments.dc.html` and `PhoneAgenda.dc.html`, docs/24, `.claude/rules/ui-quality.md`.
Scope is **see and move**. Out of scope (next row, not this one): the New visit form, confirm, cancel, done, give to someone
else, settings. Do not edit `src/modules/scheduling/*`: a gap there goes to the lead.

## Data
Server page `src/app/(app)/appointments/page.tsx`, membership checked like `/calls`. URL is the state:
`?view=day|week|month|list&date=YYYY-MM-DD&v=<visitId>` (bad values fall back to week of today; `v` opens the drawer).
`range.ts` (pure) turns view and date into `[from, to)` in the **tenant time zone** (`tenants.timezone`). Loads
`listAppointments` (500 cap; `truncated`), `listOpenItems`, `loadSetup` (people, colours, types), `listCalendarLeftovers`
(P26), and customer names for the visible ids (one RLS select). Navigation is `router.push`, wrapped in Suspense.

## States the owner sees (one pure function `present.ts`: `{status, calendar, startsAt} -> {label, line, style, group, movable}`)
| Row | Label (STATUS_LABEL) | Second line | Drawn | Group |
|---|---|---|---|---|
| held | Tentative | Waiting for the customer's yes | dashed border | pending |
| pending_external | Not confirmed yet | Waiting for Google Calendar | striped | pending |
| confirmed + syncing | Not confirmed yet | Updating Google Calendar | striped | pending |
| confirmed + synced | Booked | (drawer: On Google Calendar) | solid, person colour | booked |
| confirmed + none | Booked | (drawer: Not on Google Calendar) | solid | booked |
| confirmed + needs_person, reconciliation_required | Needs checking | Google Calendar needs you | amber edge + `TriangleAlert` | needs a person |
| failed / expired (open items only) | Could not book / Hold ran out | | | needs a person |
| completed / no_show | Done / No show | | muted | booked |
"Booked" only for confirmed with calendar synced or none. Colour is never alone: every event carries its label (month
cells: icon plus accessible name). `movable` = status held or confirmed, calendar not needs_person, start in the future.

## Moving a visit
- `lg` (1024 px) and up: drag in Day and Week only (`editable` per event from `movable`; no resize). Drop calls
  `moveSlot`; the event shows "Moving" and `aria-busy` until the answer; the screen then shows the server's ACTUAL state.
- Every size and keyboard: drawer button "Move to another time" opens a dialog: date input, radio list of free times for
  that person and type (thin server action in the route folder calling `freeSlots`), buttons "Move here" and "Cancel".
  If Google did not answer: "Google Calendar did not answer, so busy times there are not shown."
- Toasts (8 s, `role=status`, pause on hover or focus, button "Undo" moves back):
  synced or none: "Moved to {Tue 10 Dec, 11:00}." / syncing or pending: "New time saved. Updating Google Calendar." /
  needs_person: "New time saved. Google Calendar needs you: open the visit." / Undo: "Moved back to {Tue 10 Dec, 10:00}." /
  Undo refused: "Could not undo. {reason}"
- Refusal: drag reverts; toast "{reason} The visit is back at {Tue 10 Dec, 10:00}." Reasons (`words.ts`, every
  ScheduleError): slot_taken "That time was just taken." outside_hours "That time is outside opening hours." closed_day
  "The business is closed that day." in_past "That time has already passed." too_soon "That is too soon to book." too_far
  "That is too far ahead to book." staff_unavailable "{Alice} is not available then." invalid_state "This visit can no
  longer be moved." changed "Someone changed this visit. The calendar now shows the latest." busy "The calendar is busy.
  Try again in a moment." calendar_unavailable, calendar_failed "Google Calendar did not answer. Try again in a few
  minutes." forbidden "You do not have permission to move visits." not_found "This visit no longer exists." others
  "Could not move the visit."

## Needs a person (drawer card and Open items row; buttons only those `answerCalendarCard` accepts for that problem)
- edited_in_google: "{Alice} moved this visit from {Tue 10:00} to {11:00} in Google Calendar." "Use {11:00}" (a normal
  `moveSlot` to the seen times) / "Put it back". Note: "If nobody answers, we put it back 60 minutes before the visit."
- removed_in_google: "{Alice} removed this visit from Google Calendar." "Put it back" / "Cancel the visit" / "Keep, not on Google".
- stale: "Google Calendar has not caught up with this visit for 30 minutes." "Try again" (put_back) / "Keep, not on Google".
- refused: "Google Calendar would not take more changes to this visit." "Keep, not on Google" / "Cancel the visit".
- duplicate: "This visit shows twice on {Alice}'s Google Calendar. Delete one copy there." "Keep, not on Google".
- Revoked banner (top, phone and desktop): "{N} upcoming visits are not on {Alice}'s Google Calendar. Google Calendar
  access was withdrawn." (1: "1 upcoming visit is"). P3 adds the "Reconnect Google Calendar" link; no dead link here.
- Open items panel (right rail at `lg`, a "Needs a look ({n})" button above the agenda below `lg`): rows of time,
  customer, label, line; Enter opens the drawer. Empty: "Nothing needs a look."

## Layout, loading, empty, error, keyboard
- `lg` and up: toolbar (Today, "Previous week", "Next week" with `aria-label`, range label `aria-live=polite`, view
  buttons with `aria-pressed`, people filter chips with name and colour), FullCalendar Day/Week/Month/List in the tenant
  zone, side drawer (`sheet.tsx`). Below `lg`: week strip (7 day buttons, 44 px, `aria-pressed`, dot plus sr text
  "3 visits"), previous and next week, our own day agenda list (no FullCalendar), drawer as a full-screen sheet, no drag,
  safe-area bottom padding, no horizontal scroll at 360. Pick the layout on the client after mount and render ONE of them
  (L-034: a hidden copy broke a test); the skeleton shows until then.
- Loading: skeleton toolbar and grid or 5 agenda rows, region `aria-busy`, sr text "Loading visits".
- Empty range: "No visits this week." / "No visits on this day." / "No visits this month." No people or no types:
  owner and manager "No one is set up to do visits yet."; staff "Ask an owner to finish scheduling setup."
- Error: "Could not load visits." with button "Try again" (`router.refresh`). Truncated: "Showing the first 500 visits.
  Pick a shorter range to see the rest."
- Keyboard: each event renders a `<button>` named "{Tue 10 Dec, 10:00 to 11:00}, {type}, {customer}, with {Alice},
  {label}, {line}"; Enter or Space opens the drawer; Escape closes it and returns focus to the event; dialog traps focus.
  Drag is never the only way. Visible focus ring; transitions off under `prefers-reduced-motion`.
- Nav: `{ href: "/appointments", label: "Appointments", icon: CalendarDays, mobile: true }` between Calls and Customers.
  Shipped words: plain, no en or em dash.

## Must wait for P26 to merge
Part A can start now on a branch from `feat/product-build`, built against the P26 row shape: install, route, range,
toolbar, views, mobile agenda, drawer read-only, loading, empty, error, keyboard, `present.ts` and `words.ts` with their
tests. Part B waits for the merge: everything reading `calendar`, `moveSlot`'s new answer, Undo, the needs-a-person card
(`answerCalendarCard`, `listCalendarLeftovers` seen times), the revoked banner, and E2E seeds that set sync columns
(migration 0700). **P2 does not merge before P26**: shown without `calendar`, a confirmed visit would read "Booked" too early.

## Files the builder may touch (disjoint from S8)
`src/app/(app)/appointments/**` (page, loading, actions); `src/components/appointments/**`; `src/components/app-shell/nav.ts`;
`src/app/globals.css` (FullCalendar token block only); `package.json`, `pnpm-lock.yaml`; `tests/unit/appointments-*.test.ts`;
`tests/e2e/appointments.spec.ts`, `tests/e2e/appointments-world.ts`; `.claude/code-map/appointments-ui.md` (new area);
`factory/reuse-register.csv` (two rows). Lead updates code-map `INDEX.md` and `_meta.json` at merge.

## Failing tests first (red now: modules missing)
- `appointments-present.test.ts`: one row per table line above, e.g. confirmed+syncing -> "Not confirmed yet",
  "Updating Google Calendar", striped, pending; confirmed+needs_person -> "Needs checking"; past or needs_person -> not movable.
- `appointments-words.test.ts`: every `SCHEDULE_ERRORS` code has a reason; toast per result kind; card words per problem;
  no string in `src/components/appointments` contains U+2013 or U+2014; "Booked" never for syncing or needs_person.
- `appointments-range.test.ts`: week, month (6 rows) and day ranges in `America/New_York` across 2027-03-14 DST; bad params -> week of today.
- E2E (CI, desktop and mobile): every view shows seeded visits with text labels; keyboard: Tab to event, Enter, Move to
  another time, Move here, toast, Undo; desktop drag and Undo; seeded clash -> "That time was just taken." and the event
  back; edited_in_google card, "Use 11:00"; mobile strip, agenda, full-screen sheet, no overflow at 360; empty week words;
  axe on each view; second tenant sees nothing. Screenshots at six widths to `factory/evidence/screenshots/C02-appointments/`.

## Gates and estimate
Local: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm check:docs` (Docker is down: no local DB or
browser tests). CI runs integration, pgTAP and E2E desktop and mobile; CI green is the proof. Record command, exit code, commit.
One Sonnet builder: Part A 3 h, Part B 2.5 h, buffer 0.5 h = **6 h**. If v7 FullCalendar cannot do a listed thing, stop
and report (the 6.1.22 fallback is the lead's call).

## Amendment 1 (2026-12-11, after P26 merged at 0f5d302): the contract as merged
Checked against `src/modules/scheduling/{types,queries,actions,book,status,result}.ts` on main. Part A/B split is void: build all of it.
- Rows carry `calendar: CalendarState` and `externalStale`. `moveSlot` answers `VisitOk {status, calendar, pending, stale, startsAt, endsAt, staffId}`
  or `VisitFail {code}`. The toast picks words from the ANSWER: `calendar` synced or none -> "Moved to"; syncing (or status
  pending_external) -> "New time saved. Updating Google Calendar."; needs_person -> "New time saved. Google Calendar needs you: open the visit."
- `answerCalendarCard` and `resolveSlot` are owner and manager only. Staff see the card words plus "Ask an owner or manager
  to answer this." and no buttons. `reconciliation_required` with no leftover card: buttons "Keep the visit" / "Cancel the
  visit" (`resolveSlot` keep / cancel).
- `listCalendarLeftovers` rows with problem `no_calendar` feed the revoked banner (count per `staffName`); those visits read
  `calendar` none, so "Booked" with drawer line "Not on Google Calendar".
- Free times: the route action `src/app/(app)/appointments/actions.ts` (`"use server"`) checks `requireMembership`, Zod-parses
  `{visitId, staffId, appointmentTypeId, day}`, builds deps the same way as `deps()` in `src/modules/scheduling/actions.ts`
  (user client as `db`, `googleResolver(createServiceClient(), googleConfigFrom(serverEnv()))` as resolve) and calls
  `freeSlots` with `ignoreAppointmentId: visitId`, `applyLeadTime: true`, from/to = that day in the tenant zone. Answers
  `{ok: true, slots: string[], externalUnavailable}` or `{ok: false}`; never a raw error.
- `visitAction` revalidates `/calendar`, not `/appointments`: the client calls `router.refresh()` after every action
  (lead follow-up: fix the path inside the scheduling module, which P2 may not edit).
- Codes not named above (invalid, hold_expired, too_early, has_future_visits, user_in_use, failed) -> "Could not move the visit."
- Dates use the app's en-US style (`src/lib/format.ts`): "Tue, Dec 10, 11:00 AM"; the "Tue 10 Dec" samples above are
  placeholders. Weeks start Sunday (weekday 0, as in scheduling). `temporal-polyfill@1.0.9` is already installed: add only
  `@fullcalendar/*` 7.1.5. The prototypes are not on main: follow docs/24 and the Calls and Customers screens.
- Lessons from this work take ids L-055 onward.

### Module signatures (builder L writes them, builder U imports them; do not change without telling the lead)
```ts
// src/components/appointments/range.ts (pure)
export type View = "day" | "week" | "month" | "list";
export interface CalendarQuery { view: View; date: string; visitId: string | null }        // date = YYYY-MM-DD, tenant zone
export function parseQuery(sp: Record<string, string | string[] | undefined>, timeZone: string, now: Date): CalendarQuery;
export function rangeFor(view: View, date: string, timeZone: string): { from: string; to: string }; // ISO UTC, [from, to)
export function shiftDate(view: View, date: string, dir: -1 | 1): string;
export function rangeLabel(view: View, date: string, timeZone: string): string;               // "Dec 8 to 14, 2027"
export function todayIn(timeZone: string, now: Date): string;
export function dayOf(iso: string, timeZone: string): string;                                  // YYYY-MM-DD in zone
// src/components/appointments/present.ts (pure)
export type EventStyle = "dashed" | "striped" | "solid" | "alert" | "muted";
export type EventGroup = "pending" | "booked" | "needs_person";
export interface Presented { label: string; line: string | null; drawerLine: string | null; style: EventStyle; group: EventGroup; movable: boolean }
export function present(v: { status: AppointmentStatus; calendar: CalendarState; startsAt: string }, now: Date): Presented;
// src/components/appointments/words.ts (pure; every shipped string of the screen lives here)
export function whenLabel(iso: string, timeZone: string): string;                              // "Tue, Dec 10, 11:00 AM"
export function spanLabel(startIso: string, endIso: string, timeZone: string): string;         // "Tue, Dec 10, 10:00 to 11:00 AM"
export function reasonFor(code: ScheduleError, staffName?: string): string;
export function movedToast(r: VisitOk, timeZone: string): string;
export function undoneToast(r: VisitOk, timeZone: string): string;
export function undoRefusedToast(code: ScheduleError, staffName?: string): string;
export function refusedToast(code: ScheduleError, backAtIso: string, timeZone: string, staffName?: string): string;
export type CardAction = { kind: "use_seen"; label: string; startsAt: string } | { kind: "put_back" | "keep" | "cancel"; label: string };
export interface CardWords { text: string; note: string | null; actions: CardAction[] }
export function cardWords(l: CalendarLeftover, timeZone: string): CardWords;                   // problems except no_calendar/off
export function revokedBannerText(count: number, staffName: string): string;
export function eventAccessibleName(a: { startsAt: string; endsAt: string; typeName: string; customerName: string | null; staffName: string }, p: Presented, timeZone: string): string;
export const EMPTY: { day: string; week: string; month: string; list: string; noSetupManager: string; noSetupStaff: string; openItems: string };
export const SCREEN: Record<string, string>;  // remaining fixed strings (errors, truncated, buttons, dialog, staff-ask line)
```
