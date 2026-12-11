# REVIEW-1: cleanup P27 and P28

Reviewer: independent (read only). Range: `git diff 4d04470..5314c37` on chore/cleanup.

## Verdict: FAIL (one must-fix, then PASS)

The audit gate passes CI on any failure, not only on a registry outage. Everything else checks out.

## Findings (ranked)

### 1. MEDIUM, must fix: the audit gate passes when it fails for any reason
`scripts/audit-gate.mjs:158-170` and `:178-181`. `judge()` returns `unavailable` for any output it cannot read, and `main()` then prints a warning and exits 0. Evidence: pnpm 10.34.9 run against an unreachable registry prints `{"error":{"code":"ECONNREFUSED",...}}` and exits 1. The gate reads that as unavailable and exits 0, so the job is green with only a warning annotation, which nobody reads on a green job. The same path passes on empty stdout (pnpm missing, spawn error in `r.error`), lockfile errors (`ERR_PNPM_*`) and any other non-JSON output.

The RouteFlow source (`scripts/ci-audit-critical.mjs`) does three things this copy does not:
- treats only recognised outage patterns as an outage, and fails closed on anything else (its "branch D");
- retries;
- sets a timeout on each attempt.

pnpm 10.34.9 also calls `/-/npm/v1/security/audits/quick`, the endpoint RouteFlow records as being retired with HTTP 500. Once it is retired, this gate becomes a permanent green no-op.

The fix:
- Classify `error.code` and only warn for transport codes: ECONNREFUSED, ECONNRESET, ETIMEDOUT, ENOTFOUND, EAI_AGAIN, and a 5xx `ERR_PNPM_AUDIT_BAD_RESPONSE`.
- Exit 2 (fail) on everything else: empty stdout, `r.error`, other codes, and non-JSON output.
- Add a `timeout` to `spawnSync` (about 120 s) and one retry.
- Write the skip to `$GITHUB_STEP_SUMMARY` so it can be seen.
- Add `ci-guards.test.ts` cases for an outage code (warn, 0), an `ERR_PNPM_LOCKFILE` code (2) and empty stdout (2). The current test asserts that `""` is "unavailable", which bakes in the fail-open behavior.

### 2. LOW: `toCents` accepts hex and exponent strings and unsafe magnitudes
`src/lib/money.ts:613`. `Number("0x10")` is 16, so `toCents("0x10")` returns 1600. `"1e3"` is also accepted, and there is no `Number.isSafeInteger` check on the result. This is inherited from RouteFlow and is not wired yet, so it does not block. Fix: for strings, require `/^\d+(\.\d{1,})?$/` after trim, and assert `Number.isSafeInteger` on the result. Add tests for both.

### 3. LOW: the ReDoS test does not cover the IPv6 pattern
`tests/unit/redact-addresses.test.ts` (the 50k case). On analysis every quantifier is bounded, so the run time is linear in practice. Still, add `":".repeat(50_000)` and `"a:".repeat(25_000)` to the filler list. Note: the IPv6 pattern also masks clock times such as `10:30:00`. That over-redaction is documented and accepted.

### 4. LOW, process: the guards job is not a required check yet
`.github/workflows/ci.yml:62-86`. The job is added beside verify and the e2e matrix and changes neither. It only blocks a merge if branch protection lists it as required. Add `guards (audit, migrations, test tamper)` to the required checks after merge, or record that it is advisory. The migration and tamper steps run on `pull_request` only, which is fine with PR-only merges to main.

### 5. NIT
- The guards job runs a full `pnpm install`, but its three scripts use only Node built-ins and `pnpm audit` reads the lockfile. The install could be dropped to save time. Optional.
- `scripts/check-migrations-immutable.mjs:232` trims each line, which changes a filename with trailing whitespace. Harmless.

## Confirmed
- **Removed packages:** nothing imports `phonic` or `next-themes`; `src/integrations/phonic/*` is local code. The lockfile drops both packages and `ws@8.23.1`, which only phonic used.
- **Faithful copies:** checked by diff against RouteFlow `ca92155ba`.
  - `redact-addresses`, `strict-fake` and `scrubbed-git-env` differ only in comments and the ESM export.
  - `test-tamper-check` changes only the base-ref order and the import path.
  - `money` is identical to `cents.ts` plus `roundMoney`.
  - `html-escape` drops the Nest logger, the counter and the `where` parameter, as justified in the reuse register.
- **html-escape:** covers `& < > " '`, and `&` is escaped first.
- **Money:** the result is always integer cents (`Math.round` after `toFixed(4)` noise removal). A round trip over all 10,001 cent values from $0 to $100 is tested.
- **Redact regexes:** every quantifier is bounded, there is a 64 KB pre-cap, and the output is capped after masking.
- **Migration check:**
  - `--no-renames` turns a rename into D plus A, so it is caught.
  - M, D and T statuses fail; a new file passes.
  - An unresolvable base, `--base` with no value, or a failed merge-base or diff exits 2.
  - CI passes an explicit `origin/<base_ref>` with `fetch-depth: 0`.
  - The planted-repo test covers pass, fail and exit 2.
- **Tamper check:** report only (exit 0), and every git child gets `scrubbedGitEnv()` (L-037).
- **CI YAML:** valid. The action SHAs match the existing jobs, and verify, e2e desktop and e2e mobile are untouched.
- **Tests fail on a wrong value:** they assert exact values such as 1999, 1235, 101, exact escaped strings, exact miss paths and exit codes 0, 1 and 2.
- **Records:** 7 reuse-register rows are present. The code map has INDEX, core.md rows, CHANGELOG and `_meta.json`.
- **Hygiene:** no secrets and no en or em dashes in the added lines.

## Commands run
- `corepack pnpm exec vitest run` on the 6 new test files: 65 passed, exit 0.
- `corepack pnpm typecheck`: no errors.
- `corepack pnpm audit --prod --audit-level high --json`: 0 high, 0 critical; `node scripts/audit-gate.mjs` exit 0.
- `corepack pnpm audit ... --registry http://127.0.0.1:9/`: exit 1 with the ECONNREFUSED JSON error (the evidence for finding 1).
