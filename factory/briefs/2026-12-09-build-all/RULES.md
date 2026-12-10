# Product build: rules that bind every builder (read first, every time)

Owner decision 2026-12-09: build the whole product now. API keys and the setup of outside services (Phonic, Twilio,
Google, Stripe, email, hosting) come later, at hosting time. So every outside service is built as a tested adapter that
reports "not connected" until its keys exist.

## Where and how
- Worktree: `C:\ClaudeCode\ai-voice-agents\.claude\worktrees\product-build`, branch `feat/product-build`. Work only there.
  `cd` to it with an absolute path in every shell command. Never edit the repository root or another worktree.
- Every package command is `corepack pnpm ...` (L-013). No new dependency unless the brief names it with an exact version.
- Do not commit, stash, push, switch branches, or spawn agents. Never use `git add -A`.
- Targeted edits. Do not reformat files you are not changing. Do not touch `.claude/`, `factory/`, `docs/` unless the brief says so.
- Read before you write: `.claude/lessons/LESSONS-DIGEST.md`, `.claude/code-map/INDEX.md`, `CLAUDE.md`,
  `.claude/rules/*.md`, and the files the brief points to. Follow the patterns you find; do not invent a second way.

## Hard rules
- Synthetic data only. No secrets, tokens, real phone numbers or customer facts in code, tests, logs or fixtures.
  Test phone numbers use the 555-01xx range.
- Never call an outside service from code paths that tests run. Never invent a provider API: use only what
  `factory/contract-register.csv` and `docs/contracts/provider-contracts.md` record. If the brief needs a provider fact
  that is not there, stop on that item and report it.
- Outside-service adapters live in `src/integrations/<provider>/` behind a small interface, with a fake used by tests.
  Configuration comes only from the existing server env module (`src/server/env.ts`; see `tests/unit/server-env.test.ts`) and is
  never exposed to the client. When a key is missing the feature must say so in plain words ("Not connected yet")
  and must never pretend to have worked. Nothing may be shown as booked, paid, sent or synced unless it really was.
- Database: every business table has `tenant_id`, `unique (tenant_id, id)`, composite foreign keys, RLS on, and
  SELECT-only grants for `authenticated`. Every write is one `SECURITY DEFINER` function (`set search_path = ''`) that
  checks `auth.uid()`, membership or role, validates input, writes, and inserts the `audit_log` row in the same
  transaction (L-010; pattern: `set_follow_up_status` in `supabase/migrations/20261209000300_security_hardening.sql`).
  Unknown id and other tenant's id give the same answer. Service-role-only functions are revoked from everyone else.
  New migration files only; never edit an existing migration. Audit metadata holds ids and enum values, never free text
  typed by users or callers.
- Server code: `import "server-only"`, Zod on every input, `requireMembership` / `requireRole` from
  `src/modules/tenancy/context.ts`, generic error messages to the client, no raw errors, no logging of payloads.
- UI: `docs/24-dashboard-design-system.md`, shadcn primitives already in `src/components/ui`, semantic tokens only
  (no raw colours), 44 px touch targets, visible focus, labelled controls, one always-mounted `role="status"` per
  screen (L-015), loading / empty / error states, every visible control works. Choose breakpoints from the content
  width left after the 240 px sidebar (L-014). Times and phone numbers are formatted on the server in the tenant
  time zone. GSAP only through `src/components/today/motion.ts`; honour reduced motion; nothing waits on an animation.
  No call or customer data in `localStorage`, `sessionStorage` or a service worker cache.
- Mistake recovery is a feature: every change a person makes can be undone (toast with Undo for 8 seconds, reuse
  `QueueToast`) or reversed later from the same screen. Destructive actions say what will happen in plain words.
- Copy: plain, short, confident. No en or em dashes anywhere in user-visible text. Sentence case.
- Tests: unit (`tests/unit`), integration under a MEMBER session on the test's own synthetic tenant
  (`tests/support/local-db.ts`; assert only on your own rows, L-008), pgTAP for every migration
  (`supabase/tests/database`), E2E with Playwright (`tests/e2e`, seeds in `global-setup.ts` / `world.ts`, order
  independent, L-006, visible elements only, L-005). A test must be able to fail: say in the report which assertion
  you saw fail before the code was right.

## Gates (run from the worktree root; report command, exit code, counts)
`corepack pnpm lint` · `corepack pnpm typecheck` · `corepack pnpm test` · `corepack pnpm test:integration` ·
`corepack pnpm build` · `corepack pnpm check:env-exposure` · when the brief says so:
`PW_CHANNEL=msedge corepack pnpm test:e2e --trace off` (port 3100 must be free before and after) ·
`corepack pnpm test:rls` last. After a migration, apply it locally the way `scripts/db-reset-local.mjs` and the
README "Local development" section describe.

## Report (maximum 350 words)
Files created and edited; each brief item done or blocked with the reason; every deviation from the brief; every gate
with exit code and counts; anything that surprised you. Say plainly when something failed or was skipped.
If the brief is ambiguous or a design does not fit the code, stop on that item and report it. Do not improvise.

## Reuse (owner rule 2026-12-09)
- Before writing any module, component or integration, read `reuse-audit.md` in this folder and the "Reuse" section
  of your brief. Use what they rule INSTALL or REPLACE, at the exact version given. Do not hand-write what a ruled
  package does.
- Do not add any package that is not ruled there. If you find something that would save real work and is not in the
  audit, stop and report it with its license, version and last release; the lead rules on it.
- Every package added goes into `factory/reuse-register.csv` (and `THIRD_PARTY_NOTICES.md` when Apache-2.0).

## Shared context and docs (owner request 2026-12-09)
Every brief starts with: read `.claude/CONTEXT.md` in your worktree, then only the files it points to for your task. Builders report the code they changed; the lead updates the code map, lessons and `factory/CURRENT.md` in the same commit or the next one (the Stop hook `.claude/hooks/docs-sync.mjs` enforces it; `pnpm check:docs` validates).
