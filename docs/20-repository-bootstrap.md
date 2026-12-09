# 20 | Repository bootstrap and reuse contract
## Decisions
Use a single Next.js app at repository root by default, preserving documentation alongside it. If the audited existing foundation already has apps/web, keep it rather than reorganizing for aesthetics. Start with a modular monolith and internal src/modules; extract packages only when a second consumer or build boundary justifies it. Use Supabase Auth only, not duplicate auth. The prior monorepo tree was illustrative.

```text
app/ or src/app/             Next.js routes and HTTP adapters
src/modules/                tenants, calls, contacts, leads, bookings, pricing, knowledge, billing, usage, audit
src/integrations/           phonic, twilio, stripe, google, notifications
src/lib/                    auth, config, contracts, observability
components/ or src/components/  shared UI and feature components
runtime/                    prompt sources, compiler, safety policies, releases
supabase/                   CLI config, migrations, local seed, RLS tests
tests/                      unit, integration, contract, e2e
.claude/                    concise project rules and agents
factory/                    task ledger, ADR index, evidence, cost notes
scripts/                    reproducible local automation
.github/workflows/          verification CI and gated deploy
```
Do not create empty layers, duplicate components, or placeholder implementations. Record the chosen directory convention and aliases before splitting work.

## Audit and source reuse
Read docs/00-decisions.md and docs/17-reuse-implementation.md. For candidates, retrieve exact source and license in a disposable folder outside the product. Inspect package scripts, transitive licenses, maintenance, auth/RLS, actual working flows and data migrations. Build only after reviewing install hooks in an isolated environment with no provider secrets. Compare with the official Supabase starter. Time-box the audit: maximum one working day as a planning target, stop earlier if clearly no advantage. Do not copy unknown-license assets/code. Reject critical tenancy issues and incompatible license even if fast. Use factory/reuse-register.csv to record commit/tag, license, action, evidence, adaptation effort and owner. Record a single decision in an ADR. Use official SDKs instead of vendoring them. Never merge multiple starter repos wholesale.

## Bootstrap steps and evidence
- Inspect existing Git root, worktree status, platform, Node/pnpm, Git, Docker, Supabase CLI, Claude CLI. Choose an active Node LTS supported by all selected dependencies; record exact version in `.node-version` and `engines`. Pin pnpm in `packageManager`; pin dependencies/lockfile, CI runner and third-party action SHAs. Do not claim installed tools are available unless measured.
- If starting from documentation only, scaffold the audited template in an adjacent scratch directory (not inside the product). The documented Supabase quickstart is `npx create-next-app -e with-supabase`; verify current options, pin generator version, choose compatible package manager, review scaffold contents, then merge only selected files without copying `.git` or overwriting docs/rules. Do not run a blind generator in a nonempty directory. Prefer the existing working code if present. Remove unrelated demo routes/data only after tests establish baseline.
- Add scripts `dev`, `build`, `lint`, `typecheck`, `test`, `test:integration`, `test:e2e`, `test:rls` and `check` to the actual package manifest. Use the chosen tool versions, not assumed commands. `check` runs lint, typecheck and unit tests. Use targeted checks per task, full checks per gate. No silent skip; integration tests may report blocked until Docker or credentials available.
- Install Supabase CLI as a pinned dev dependency; initialize the local stack only if config absent. `pnpm exec supabase init` and `pnpm exec supabase start` are candidate commands; verify local CLI and Docker. One shared local DB writer by default. No linked cloud database during tests; use distinct per-worker projects/ports only if deliberately configured. `db reset` is local disposable environment only and requires validation of target. Use migrations, synthetic seed, generated DB types and negative RLS tests. Create two fictional tenants and owner/staff accounts via local supported API; no hardcoded production passwords.
- Add local config schema separating public and server values, strict startup checks, test fixture adapters and typed contracts. Avoid root credentials in browser bundles. Add CI checks for import boundaries and env exposure. See docs/22-environments.md.
- Add UI shell using audited shadcn blocks, then install needed individual components only. Test auth redirect, logout, invitation, revoked membership, role access and protected routes. Keep fixtures synthetic and clearly labeled.
- Set up CI and branch policy following docs/23-ci-release.md. Do not push, create cloud resources or alter remote settings without owner approval.

## Foundation gate
A local reproducible install (frozen lockfile after initial lock creation); app starts and build/typecheck/lint/unit tests succeed; RLS denial tests for two tenants actually run; no plaintext secrets or live providers; canonical route structure and shared contracts accepted; migration ownership and test DB policy set; reuse ADR and register committed. Missing Docker/provider evidence = BLOCKED, not PASS. UI can advance against fixtures while integration blocks, but release cannot pass. Record commands, exit codes, timestamps, commit and artifacts.

## Reference sources checked for bootstrap (9 December 2026)
- https://supabase.com/docs/guides/getting-started/quickstarts/nextjs
- https://supabase.com/docs/guides/local-development/cli/getting-started
- https://ui.shadcn.com/blocks/sidebar
- https://code.claude.com/docs/en/sub-agents
- https://code.claude.com/docs/en/agent-teams
- https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches
