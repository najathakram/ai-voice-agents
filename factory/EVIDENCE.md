# Evidence index
Record actual results only. Distinguish fixture, local, sandbox and production evidence.
All rows below are LOCAL evidence on a developer machine (Windows 11, Node 24.14.0, pnpm 10.34.9, local Supabase via Docker). No sandbox or production evidence exists yet. No live provider call has been made.

| Task | Commit | Environment | Command/check | Result/exit code | Artifact path | Limitation |
|---|---|---|---|---|---|---|
| A01 | 9e62e69 | local | `bash scripts/preflight.sh` | exit 0 (via Git Bash; WSL bash stub unusable) | - | - |
| A02 | 4f93d5d | desk research | Repo audit of 5 candidates, scored | official with-supabase example chosen (55) | docs/adr/ADR-001-application-foundation.md, factory/reuse-register.csv | Audit read source at pinned SHAs; did not run candidates |
| A03 | 4f93d5d | desk research | Official docs + SDK type inspection | 26 DOCS_VERIFIED, 5 UNVERIFIED | docs/contracts/provider-contracts.md, factory/contract-register.csv | Docs verified only; no live API call |
| A04 | 4f93d5d | local Supabase | `pnpm test:rls` (pgTAP) | 55/55, exit 0 on fresh DB; exit 1 after E2E data (unscoped privileged counts), fixed in ledger commit, re-run exit 0 | factory/evidence/logs/4f93d5d-verify.txt | Local Postgres 17 only |
| A04 | 4f93d5d | local Supabase | RLS mutation check (weakened 2 policies in rolled-back txn) | 11 assertions went `not ok`, policies restored | session record | Manual check, not in CI |
| A04 | 4f93d5d | local | `pnpm lint`, `pnpm typecheck`, `pnpm test` | exit 0, exit 0, 40/40 exit 0 | logs/4f93d5d-verify.txt | - |
| A04 | 4f93d5d | local | `pnpm build`, `pnpm check:env-exposure` | exit 0, exit 0 (negative control with planted token exits 1) | logs/4f93d5d-verify.txt | Checks .env.local values present at run time |
| B01 | 4f93d5d | local Supabase, SYNTHETIC fixtures | `pnpm test:integration` | 12/12 exit 0: signed ingest, duplicate, bad/stale/missing signature, tamper, out-of-order, unmapped agent, project mismatch, concurrent workers, cross-tenant reads/storage/updates, revocation | tests/integration/phonic-ingest.test.ts | FIXTURE ONLY. Not live Phonic evidence (BLK-02, BLK-06) |
| B01 | 4f93d5d | local prod build + Edge, SYNTHETIC | `PW_CHANNEL=msedge pnpm exec playwright test` | 7 passed, 1 skipped (screens once), exit 0; axe wcag2a/aa/21aa/22aa no serious/critical | tests/e2e/*.spec.ts | Edge channel, not pinned Chromium (BLK-08). Seeds through real HTTP webhook + job routes |
| B01 | 4f93d5d | local, SYNTHETIC | Screenshots 360/390/430/768/1280/1440, zero horizontal overflow asserted, inspected by lead | captured | factory/evidence/screenshots/B01/ | Not yet independently reviewed (gate D) |
| B01 | - | Phonic live | direct test DID call -> webhook -> dashboard | NOT RUN | - | BLOCKED: BLK-02 |
| D01 (CI) | f8452d1 | GitHub Actions ubuntu-24.04, hosted | workflow `ci`, run 48273654162: lint, typecheck, unit, local Supabase, build, env exposure, pgTAP, integration, E2E + axe on pinned Chromium | all steps passed, exit 0 | https://github.com/najathakram/ai-voice-agents/actions/runs/48273654162 | Synthetic data on an ephemeral local stack; no provider calls |
| A05/D01 | f8452d1 | independent review (read-only agent) | UI/a11y review vs docs/24 + WCAG 2.2 of screenshots and code | 10 defects, 6 improvements, 7 copy fixes; all accepted, fix batch in progress | session report | Reviewer is a model agent, not a human; human review still required before release |
