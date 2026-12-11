# Code map (pointers only)
| Area | Path | Purpose |
|---|---|---|
| Routes (app) | src/app/(app)/ | Shell layout, Today `/`, Calls `/calls`, `/calls/[id]`, Customers `/customers`, Billing `/billing` (owner), `error.tsx`; query params in each page.tsx |
| Routes (auth) | src/app/auth/ | login, forgot/update password, confirm (safeRedirectPath), error (fixed copy) |
| API | src/app/api/ | health; webhooks/phonic, webhooks/stripe (verify, inbox, after()); billing/{checkout,portal}; jobs/process-inbox, scheduling, maintenance, billing, billing-reconcile (bearer) |
| Calls module | src/modules/calls/ | ingest, process, triage (`needReason`, `isHandled`: the one who-needs-owner rule), queries, actions, outcome-filter, feedback (measurement.md) |
| Customers module | src/modules/customers/ | types, triage (`customerNeedsYou`), queries (view `customer_list`), actions (one per audited RPC), result, present |
| Scheduling | src/modules/scheduling/ | Appointments, slots, staff/hours settings, Google settle jobs. Detail: .claude/code-map/scheduling.md (under redesign on fix/s2) |
| Measurement | src/modules/measurement/ | usage signals, call feedback, purge job. Detail: .claude/code-map/measurement.md |
| Google | src/integrations/google/ | oauth, tokens, calendar provider; src/server/crypto.ts. Detail: .claude/code-map/google.md |
| Billing | src/modules/billing/, src/integrations/stripe/ | S5 Stripe test-mode billing, usage ledger, overage, D4 refund. Detail: .claude/code-map/billing.md |
| Tenancy | src/modules/tenancy/ | model (chooseActiveMembership, roleAllows), context (requireMembership/requireRole) |
| Phonic adapter | src/integrations/phonic/ | webhook-schema (Zod), normalize, verify (svix) |
| Server-only | src/server/ | env (Zod, sk_live_ guard), supabase-admin (service role), bearer |
| Lib | src/lib/ | signals (`recordSignal`), env.public, supabase clients + proxy, route-access, safe-redirect, format |
| UI | src/components/ | app-shell, today (queue, `motion.ts` = only GSAP import), calls (badges, detail, actions, `call-feedback`, `notice-host`), customers (screen, detail, dialogs), ui (shadcn) |
| DB | supabase/migrations/ | 0100 tenancy; 0200 calls/inbox; 0300 hardening; 0400 customers; 0500 scheduling (scheduling.md); 0600 measurement (measurement.md); 20261212050000 billing (billing.md) |
| Tests | tests/ | unit, integration (local Supabase), e2e (Playwright + axe + screenshots), supabase/tests (pgTAP) |
| Scripts | scripts/ | check-env-exposure, db-reset-local, seed-local-users, write-local-env (env:local), preflight |
| CI | .github/workflows/ci.yml | verify: lint/type/unit, Supabase, build+env exposure, pgTAP, integration; e2e: one runner per Playwright project |

Detail for the rows above (query params, RPC names, exports): `core.md`.
