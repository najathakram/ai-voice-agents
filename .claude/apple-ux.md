# apple-ux adapter: oiee (AI overflow receptionist dashboard)
Verified: 2026-12-13 ae80858 (origin/main).

## 1 Target
`http://localhost:{port}`, port from 3460-3469 (apple-ux only; e2e 3100). Fail closed unless localhost/127.0.0.1. Source: `src/app/(app)/page.tsx` (Today), `src/app/layout.tsx` (title). Fingerprint: `http://localhost:{port}/auth/login::<title>oiee</title>`.

## 2 Bring-up (clean worktree at origin/main; always `corepack pnpm`)
1. `corepack pnpm install --frozen-lockfile --prefer-offline`
2. DB: copy `supabase/` outside the repo with its own `project_id` and free ports (556xx); `corepack pnpm exec supabase start --workdir <scratch>`. Never touch another stack.
3. `SUPABASE_WORKDIR=<scratch> node scripts/write-local-env.mjs --force` (refuses non-loopback).
4. `corepack pnpm build`, then `corepack pnpm exec next start -p {port}` with `playwright.config.ts` webServer.env (synthetic). Health: `/api/health`.

## 2b Sessions
multi: one server, one sign-in per agent.

## 3 Sign-in (never type a login)
Copy `ux-seed.spec.ts` + `ux.config.ts` (kept in the evidence root `C:/Users/nakram/apple-ux-evidence/oiee/`, not in Git) into `local-data/ux/` (ignored), then `UX_BASE=http://localhost:{port} UX_STATE_DIR=<run>/state corepack pnpm exec playwright test --config local-data/ux/ux.config.ts`. Reuses e2e sign-in/TOTP helpers; writes `<run>/state/<agentId>.json`; credentials stay in memory; needs `channel: "chrome"` (no bundled browser build). Local Auth: 30 sign-ins / 5 min / IP; mail 2 / hour.

## 4 Test data (synthetic only)
Business "Harbor Roofing (synthetic)" (createApptWorld + seed). Roles: owner Olive, manager Mona, staff Sam, platform admin (TOTP). Fixtures: `UX-rita-*` callers Ruth Ramos (booked, transcript, yesterday), Omar Ali (flagged), Gina Shaw (callback), Tom Reyes (lead) + 2 unnamed unsorted calls; `UX-kofi-*` customers Kim Lowe (job, no next step), Kim Lowell (near-namesake, quoted), Ben Ortiz (overdue), visits Mo Mover (confirmed, movable) and Eddie Edited (edited in Google, +3 days); active test-mode subscription; `UX-pat-Bayside Gutters` (setting up, open owner invitation) and one unsent billing alert. Fake outputs (fixture, never judged): `tests/support/phonic-fixtures.ts`.

## 5 Personas
- rita: owner, rushed expert, 1440, mouse, low patience. Jobs today-act, call-transcript.
- kofi: manager, phone-only 390 (desktop UA), touch one hand, medium. Jobs calendar-move, customer-next-step.
- dana: owner, first-day novice, 1440, keyboard only, high. Jobs invite-member, billing-status.
- pat: platform admin, returning-forgot, 1440, mouse, medium. Job admin-alert.

## 6 Jobs (expert N from the e2e specs)
| id | role | goal | success on screen | start | N | freq | data check |
|---|---|---|---|---|---|---|---|
| today-act | owner | see which calls need me today and act on one | toast "Marked done." | / | 2 (today.spec) | daily | Needs you list non-empty |
| call-transcript | owner | find Ruth Ramos's call and read what she said | Transcript list shows "Hi, my roof is leaking." | /calls | 3 (calls.spec) | daily | call has transcript |
| customer-next-step | manager | find Kim Lowe and add a next step | toast "Next step saved." | /customers | 4 (customers.spec) | weekly | Kim Lowe has an open job |
| calendar-move | manager | move or confirm a visit | toast "Moved to ..." | /appointments | 4 desktop, 5 phone (+day tap) (appointments.spec) | daily | Mo Mover visit on the week view |
| billing-status | owner | check billing status | Billing h2 state (active) | / | 1 (billing.spec) | rare | subscription active |
| invite-member | owner | invite a team member | invite dialog filled, Send invite visible (no send) | / | 4 (team.spec) | rare | Team page loads |
| admin-alert | admin | activate a business or answer a billing alert | "Activate UX-pat-Bayside Gutters?" dialog, then Cancel | /admin | 2 (admin.spec) | weekly | billing line "1 billing alert has not been sent." |

## 7 No-go (look only, never submit)
Anything that sends a text or email; Send invite and resend/withdraw invitations; Stripe checkout or portal (Subscribe, Manage billing); Google connect; pause and forwarding controls; admin Activate, Suspend, New business, Withdraw.

## 8 Known issues
`known.json`: open UX rows in `factory/TASKS.csv` + the last run's `final.json` vitalFew as `PRIOR <date> <id>`.

## 9 Evidence
`C:/Users/nakram/apple-ux-evidence/oiee/<date>-<slug>/`, `personas/` beside it.

## 10 Host
Windows laptop: `--parallel 2` (at most 2 browsers); one Supabase stack per run.

## 11 Not covered
PWA install, WebKit, real Phonic/Twilio/Google/Stripe/email, staff walks, caller voice.

## 12 Screens
Today `/`, Call detail `/calls/[id]`, Calls `/calls`, Customers `/customers` (detail pane = "Customer detail"), Calendar `/appointments`, Billing `/billing`, Team `/settings/team`, Settings `/settings`, Admin `/admin`, Admin business `/admin/tenants/[id]`.

## 13 Domain facts
Plan "standard": $299/month, $599 setup, 1000 minutes, overage off (`supabase/migrations/20261212050000_billing.sql:332-333`).
