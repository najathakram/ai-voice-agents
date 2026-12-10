# UX audit brief (shared by every seat; read all of it)

## Product
A managed AI receptionist for small home-service contractors (roofers, plumbers, electricians). When the contractor
cannot pick up, the call overflows to a voice agent that answers, takes details, quotes only approved price ranges,
books a site visit on the contractor's calendar, or promises a callback. The contractor (owner, often on a job site
with a phone, one or two office staff on a desktop) uses a web app to see what happened and act on it. First paying
customer is the goal; reliability and honesty over features. The AI may never invent prices; "booked" is only said
once the calendar write is confirmed.

## Where to read (READ-ONLY; do not edit anything there)
Worktree `C:\ClaudeCode\ai-voice-agents\.claude\worktrees\product-build` (commit 230ae31):
- Specs: `docs/00-decisions.md`, `docs/13-srs.md`, `docs/15-use-cases.md` (UC01 to UC22), `docs/06-*.md` (UI spec),
  `docs/24-dashboard-design-system.md`, `docs/26-measurement.md`, `docs/adr/`.
- State of the build: `factory/CURRENT.md`, `factory/TASKS.csv`.
- Built screens: Today (`src/app/(app)/page.tsx`, `src/components/today/`), Calls and call detail
  (`src/app/(app)/calls/`, `src/components/calls/`, `src/modules/calls/`), Customers (`src/components/customers/`,
  `src/modules/customers/`), sign-in (`src/app/auth/`), app shell (`src/components/app-shell*`, `src/app/(app)/layout.tsx`).
- Screenshots of the real app (open them with Read; they are evidence): `factory/evidence/screenshots/` (Today, Calls,
  Customers at 360 to 1440 wide, with empty, loading and error states).
- Plans for what is not built yet: `C:\ClaudeCode\ai-voice-agents\.claude\pipeline\2026-12-09-build-all\S2-appointments.md`,
  `S3-receptionist.md`, `S4-notifications.md`, `M-measurement.md`. Slices S5 billing, S6 team/admin/export,
  S7 health and reconciliation, S8 installable app, S9 voice evaluation are planned but not yet briefed.

## Already known or being fixed right now (do NOT report these again)
- Today detail pane can show a different call than the highlighted one under load.
- A call could say "Booked" without a confirmed visit (becoming "Asked to book, not confirmed yet").
- No way to say the receptionist got a call wrong (a "Something was wrong" button is being built).
- No outcome filter on Calls (being built). Call outcomes are only set for transfers until slice S3.
- "Visit booked" wraps on phones; mobile header truncates; loading skeleton has an invalid aria-label.
- Scheduling backend review fixes (Google errors, token refresh, double booking under race).
- Undo is last-change-wins (accepted and documented).
- Not built yet, and planned: appointments calendar screen, Google Calendar connect, receptionist knowledge editor,
  price rules, notifications and email, billing, team invitations and roles, data export and deletion, installable app.
For planned-but-unbuilt areas, report a gap ONLY if the plan itself misses something a real person will need.

## What counts as a finding
- MISSING-USE-CASE: something a real person in this product's world will need to do, soon and often enough to matter,
  that is neither in `docs/15-use-cases.md` nor in any plan above. Say who, when, and what they do today instead.
- BUG: the built app does something wrong or misleading. Needs file:line or a screenshot path and the exact text shown.
- FRICTION: it works but costs the person extra steps, doubt or a mistake that is hard to undo.
Every finding must name its evidence (doc section showing absence, file:line, or screenshot path). No evidence, no
finding. Do not pad: a seat with six strong findings beats twelve weak ones. Synthetic data only; never invent
that something was observed live. Use plain words; no en or em dashes.

## Output
Write ONE file: `C:\ClaudeCode\ai-voice-agents\.claude\pipeline\2026-12-09-build-all\ux-audit\<your seat name>.md`
(the only file you may write). At most 12 findings, ranked, each as:

`### <seat>-NN <short title>` then lines: Type · Who it hurts · Scenario (in that person's words) · Evidence ·
Severity 0 to 4 (4 = loses a customer, money or trust) · How often (daily / weekly / rare) · Smallest fix ·
Effort S/M/L · Planned already? (slice or "no") · Confidence (high / medium / low, and what would change your mind).
End with "Keep": up to three things that already work well and must not be broken.
Final message to the lead, maximum 250 words: your top five, one line each, and anything you could not check.
