VERDICT: PASS

# Review: merge of origin/main 61ae632 (P2 calendar screen) into feat/s6, staged, not committed

Reviewer: independent read-only review, 2026-12-11. Evidence is from `git diff --cached`, `git show origin/main:<path>` and
`git show HEAD:<path>`. No pnpm run (another process owns the folder); the unit and e2e outcomes below come from reading the code.

## Check 1: Appointments reachable for every role; server checks unchanged — PASS
- `src/components/app-shell/nav.ts:24` (staged): `{ href: "/appointments", label: "Appointments", icon: CalendarDays, mobile: false }`,
  no `roles`, so `navFor(role)` (`nav.ts:34-36`) returns it for owner, manager and staff.
- Desktop: `src/components/app-shell/app-sidebar.tsx:38` renders every `navFor(role)` entry, so the sidebar lists it for all roles.
- Phone: `src/components/app-shell/mobile-nav.tsx:14-16` builds `bar = all.filter(i => i.mobile).slice(0, MOBILE_NAV_MAX)`
  and `more = all.filter(i => !bar.includes(i))`; Appointments (mobile false) lands in `more`, which `more-sheet.tsx:43-56`
  renders as a link. Staff, whose More sheet held only Sign out before, now also get Appointments there.
- Bar: Today, Calls, Customers (`nav.ts:21-25`, three `mobile: true`) = `MOBILE_NAV_MAX` 3 (`nav.ts:31`), plus Alerts and
  More = five places.
- Server: `git diff origin/main --quiet -- "src/app/(app)/appointments" src/components/appointments tests/e2e/appointments*.ts`
  shows no difference, so the page and its actions are byte-for-byte main's. `page.tsx:36-37` runs `requireMembership()` and passes
  `role` to the screen; `actions.ts:34` (`freeTimes`) runs `requireMembership()` and Zod-parses the input. The write actions stay in
  the scheduling module as merged in main (role checks there, amendment 1 of the P2 spec), and the merge does not touch them.

## Check 2: no e2e expects Appointments in the phone bar — PASS
- `tests/e2e/appointments.spec.ts` reaches the screen only through `page.goto("/appointments...")` (lines 35, 88, 136, 241, 332,
  344, 363, 370); it never clicks a nav link or counts bar tabs. The mobile-only tests (257, 283) test the strip and agenda layout.
- `tests/e2e/settings-business.spec.ts:165-176, 206-211` open More and check Sign out and the presence or absence of Settings only;
  an added Appointments row does not change them. `billing.spec.ts:87-88, 175` and `notifications.spec.ts:81-83, 262` check
  Billing and the bell only. No spec counts bar items or asserts their order. Nothing should fail on the mobile project.

## Check 3: tests/unit/nav.test.ts not weakened — PASS
- Main's four checks (`git show origin/main:tests/unit/nav.test.ts`): Billing by role, one Billing entry flagged owner only, Billing
  off the bar with at most 5 mobile items, shared entries equal across roles ending in `["/", "/calls", "/appointments", "/customers"]`.
- Staged version keeps all of them in S6 form (`roles: ["owner"]` replaces `ownerOnly: true`, an S6 change already on HEAD), keeps
  S6's stronger `MOBILE_NAV_MAX + 2 <= 5` and `mobile count <= MOBILE_NAV_MAX` checks, puts `/appointments` in main's shared list and
  every role's exact list, and adds a new exact check of the bar: `["/", "/calls", "/customers"]`. Stronger, nothing removed.

## Check 4: conflict-free files that assume Appointments is a bar tab — two stale doc lines (minor)
- No code: `navItemsFor`/`ownerOnly` (main's names) no longer appear anywhere in `src` or `tests`; the only `NAV_ITEMS`/`navFor`
  users are `app-sidebar.tsx`, `mobile-nav.tsx` and `nav.ts`. The layout and header take no route list of their own.
- `docs/24-dashboard-design-system.md:10` names a generic future bar (Home, Calls, Bookings, Leads, More); it does not name
  Appointments and is unchanged by the merge.

## Findings
Blocker: none. Major: none.

Minor 1 — stale code-map line. `.claude/code-map/appointments-ui.md:27` (from main) says
"Appointments entry (mobile bar 4 of max 5)". Fix: replace with
"Appointments entry (`mobile: false`: phone More sheet; the bar is Today, Calls, Customers + Alerts + More)".

Minor 2 — spec line now differs from the code. `factory/briefs/2026-12-11-specs/P2-calendar-screen.md:76` still reads
`mobile: true`. Fix: append to the spec (or its amendment section) one line: "Merge into S6 (2026-12-11): `mobile: false`; on a phone
Appointments is in the More sheet because S6's bar holds three routes plus Alerts and More."

Minor 3 (optional) — `.claude/code-map/settings.md:14` "Appointments: none in the phone bar (More)" reads oddly. Fix:
"Appointments in More on phones".
