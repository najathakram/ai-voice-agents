# Code map (pointers only)
| Area | Path | Purpose |
|---|---|---|
| Routes (app) | src/app/(app)/ | Shell layout (requireMembership), Overview `/`, Calls `/calls`, detail `/calls/[id]` |
| Routes (auth) | src/app/auth/ | login, forgot/update password, confirm (safeRedirectPath), error (fixed copy) |
| API | src/app/api/ | health; webhooks/phonic (verify, inbox, after()); jobs/process-inbox (bearer) |
| Calls module | src/modules/calls/ | types, ingest (precheck, known types, inbox_enqueue), process (claim/apply/fail), queries (RLS reads, cursor), actions (follow-up via RPC) |
| Tenancy | src/modules/tenancy/ | model (chooseActiveMembership, roleAllows), context (requireMembership/requireRole) |
| Phonic adapter | src/integrations/phonic/ | webhook-schema (Zod), normalize, verify (svix) |
| Server-only | src/server/ | env (Zod, sk_live_ guard), supabase-admin (service role), bearer |
| Lib | src/lib/ | env.public, supabase clients + proxy, route-access, safe-redirect, format |
| UI | src/components/ | app-shell (sidebar, mobile nav), calls (badges, follow-up control), ui (shadcn) |
| DB | supabase/migrations/ | 0100 tenancy/RLS/storage/audit; 0200 agents/calls/turns/inbox + inbox_* and apply_call_snapshot; 0300 hardening: set_follow_up_status RPC (audited), inbox_enqueue (requeue dead), dead-letter scrub, SELECT-only clients |
| Tests | tests/ | unit, integration (local Supabase), e2e (Playwright + axe + screenshots), supabase/tests (pgTAP) |
| Scripts | scripts/ | check-env-exposure, db-reset-local, seed-local-users, write-local-env (env:local), preflight |
| CI | .github/workflows/ci.yml | lint/type/unit, local Supabase, build+env exposure, pgTAP, integration, E2E (pinned Chromium) |
