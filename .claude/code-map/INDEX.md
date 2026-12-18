# Code map (pointers only)
| Area | Path | Purpose |
|---|---|---|
| Routes (app) | src/app/(app)/ | Shell layout, Today `/`, Calls `/calls`, `/calls/[id]`, Customers `/customers`, Appointments `/appointments`, Billing `/billing` (owner), `error.tsx` |
| Routes (auth) | src/app/auth/ | login, forgot/update password, confirm (safeRedirectPath), error (fixed copy) |
| API | src/app/api/ | health; webhooks phonic, stripe, twilio; billing checkout, portal; bell; exports/calls (CSV); jobs (bearer); tools/*; see ops, billing, texts, receptionist |
| Calls module | src/modules/calls/ | ingest, process, triage (`needReason`, `isHandled`: who needs the owner), queries, actions, outcome-filter, feedback (measurement.md); S7 jobs: ops.md |
| Customers module | src/modules/customers/ | types, triage (`customerNeedsYou`), queries (view `customer_list`), actions (one per audited RPC), result, present |
| Scheduling | src/modules/scheduling/ | Appointments, slots, staff/hours settings, O2 Google sync reconciler (sync.ts). Detail: .claude/code-map/scheduling.md |
| Notifications, texts | src/modules/{notifications,texts}/ | Bell, owner alerts, caller texts, consent, opt-outs, Twilio/Resend adapters. Detail: .claude/code-map/texts.md |
| Receptionist | src/modules/receptionist/, src/modules/pricing/ | knowledge, fixed lines, prices, tools, compile, releases, transfer. Detail: .claude/code-map/receptionist.md |
| Measurement | src/modules/measurement/ | usage signals, call feedback, purge job, Calls Last 7 days strip, calls CSV (src/lib/csv.ts, api/exports). Detail: .claude/code-map/measurement.md |
| Google | src/integrations/google/ | oauth, tokens, calendar provider; src/server/crypto.ts. Detail: .claude/code-map/google.md |
| Billing | src/modules/billing/, src/integrations/stripe/ | S5 Stripe test-mode billing, usage ledger, overage, D4 refund. Detail: .claude/code-map/billing.md |
| Tenancy | src/modules/tenancy/ | model (choose/pickSwitchTarget), context (requireRole, setActiveTenant), actions (switchTenant) |
| Settings | src/app/(app)/settings/, src/modules/settings/ | /settings area, Business and Scheduling sections, shell nav by role. Detail: settings.md |
| Team | src/modules/team/, src/app/join/, settings/team | Invitations, roster, roles, /join, expired-link offer. Detail: team.md |
| Platform admin | src/app/admin/, src/modules/platform/ | Businesses, code check, pilot review, provider keys (/admin/keys), sign-in codes. Detail: platform.md |
| Pause | src/modules/pause/, src/integrations/voice-routing/, settings/pause | Manual and scheduled pause, routing tick (provider seam: not connected until S3/S8), Today banner. Detail: pause.md |
| Phonic adapter | src/integrations/phonic/ | webhook-schema (Zod), normalize, verify (svix), client (get/list, writes, createAgent), reconciled (ops.md) |
| Server-only | src/server/ | config (`getConfig`, platform.md), env (Zod, sk_live_ guard), supabase-admin (service role), bearer, tool-auth, tool-handler |
| PWA | src/app/manifest.ts, public/sw.js, src/components/pwa/ | installable app: manifest, static-only worker, /offline, install item, offline bar. Detail: .claude/code-map/pwa.md |
| Appointments UI | src/app/(app)/appointments/, src/components/appointments/ | P2 calendar: FullCalendar v7 desktop, phone agenda, drawer, moves. Detail: .claude/code-map/appointments-ui.md |
| Marketing site | src/app/site/, src/lib/site-host.ts | oiee.io pages; host decision in proxy. Detail: .claude/code-map/core.md |
| Lib | src/lib/ | signals (`recordSignal`), env.public, supabase clients + proxy, route-access, safe-redirect, format, money (cents), redact-addresses, html-escape |
| UI | src/components/ | app-shell, today (queue, `motion.ts` only GSAP), ops (ops.md), calls (badges, detail, actions, call-feedback, notice-host), customers (screen, detail, dialogs), ui (shadcn) |
| DB | supabase/migrations/ | 0100-0700 core (scheduling, measurement .md); 20261212xx receptionist, texts, ops, billing, db_followups; 20261216 self_signup (team.md) |
| Tests | tests/ | unit, integration (local Supabase), e2e (Playwright + axe + screenshots), supabase/tests (pgTAP), fixtures/contracts (official provider examples, core.md) |
| Scripts | scripts/ | check-env-exposure, db-reset-local, seed-local-users, write-local-env, preflight, audit-gate, check-migrations-immutable, test-tamper-check; supabase/demo/seed-demo.sql |
| CI | .github/workflows/ci.yml | verify: lint/type/unit, Supabase, build+env exposure, pgTAP, integration; e2e: per Playwright project; guards: audit, migrations, tamper |

Detail for the rows above (query params, RPC names, exports): `core.md`.
