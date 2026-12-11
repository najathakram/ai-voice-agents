# Code map (pointers only)
| Area | Path | Purpose |
|---|---|---|
| Routes (app) | src/app/(app)/ | Shell layout, Today `/`, Calls `/calls`, `/calls/[id]`, Customers `/customers`, `error.tsx`; query params in each page.tsx |
| Routes (auth) | src/app/auth/ | login, forgot/update password, confirm (safeRedirectPath), error (fixed copy) |
| API | src/app/api/ | health; webhooks/phonic (verify, inbox, after()); jobs/* (bearer, POST/GET); webhooks/twilio inbound, status (texts.md) |
| Calls module | src/modules/calls/ | ingest, process, triage (`needReason`, `isHandled`: the one who-needs-owner rule), queries, actions, outcome-filter, feedback (measurement.md) |
| Customers module | src/modules/customers/ | types, triage (`customerNeedsYou`), queries (view `customer_list`), actions (one per audited RPC), result, present |
| Scheduling | src/modules/scheduling/ | Appointments, slots, staff/hours settings, Google settle jobs. Detail: .claude/code-map/scheduling.md (under redesign on fix/s2) |
| Notifications, texts | src/modules/{notifications,texts}/ | Bell, owner alerts, caller texts, consent, opt-outs, Twilio/Resend adapters. Detail: .claude/code-map/texts.md |
| Measurement | src/modules/measurement/ | usage signals, call feedback, purge job. Detail: .claude/code-map/measurement.md |
| Google | src/integrations/google/ | oauth, tokens, calendar provider; src/server/crypto.ts. Detail: .claude/code-map/google.md |
| Tenancy | src/modules/tenancy/ | model (chooseActiveMembership, roleAllows), context (requireMembership/requireRole) |
| Phonic adapter | src/integrations/phonic/ | webhook-schema (Zod), normalize, verify (svix) |
| Server-only | src/server/ | env (Zod, sk_live_ guard), supabase-admin (service role), bearer |
| Lib | src/lib/ | signals (`recordSignal`), env.public, supabase clients + proxy, route-access, safe-redirect, format, money (cents), redact-addresses, html-escape |
| UI | src/components/ | app-shell, today (queue, `motion.ts` = only GSAP import), calls (badges, detail, actions, `call-feedback`, `notice-host`), customers (screen, detail, dialogs), ui (shadcn) |
| DB | supabase/migrations/ | 0100 tenancy; 0200 calls/inbox; 0300 hardening; 0400 customers; 0500 scheduling (scheduling.md); 0600 measurement; 20261212020100/020200 notifications, texts (texts.md) |
| Tests | tests/ | unit, integration (local Supabase), e2e (Playwright + axe + screenshots), supabase/tests (pgTAP) |
| Scripts | scripts/ | check-env-exposure, db-reset-local, seed-local-users, write-local-env (env:local), preflight, audit-gate, check-migrations-immutable, test-tamper-check |
| CI | .github/workflows/ci.yml | verify: lint/type/unit, Supabase, build+env exposure, pgTAP, integration; e2e: per Playwright project; guards: audit, migrations, tamper |

Detail for the rows above (query params, RPC names, exports): `core.md`.
