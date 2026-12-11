# REVIEW-2: cleanup fix round 1

Reviewer: independent (read only). Range: `git diff 5314c37..fa8caa4` on chore/cleanup, checked against REVIEW-1.md.

## Verdict: PASS

Finding 1 from REVIEW-1 is fixed, and findings 2 and 3 are addressed. Finding 4 (making `guards` a required check) is an owner step after merge, and BUILD-REPORT records it.

## Checks against REVIEW-1

### Finding 1: the audit gate now fails closed (`scripts/audit-gate.mjs`)
- Only these cases warn and exit 0:
  - a known network code (ECONNREFUSED, ECONNRESET, ETIMEDOUT, ENOTFOUND, EAI_AGAIN), whether it comes from the spawn error or from pnpm's JSON `error.code`;
  - `ERR_PNPM_AUDIT_BAD_RESPONSE` with a 5xx status;
  - RouteFlow's outage texts, on output that is not JSON.
- Everything else exits 2: empty output, output that is not JSON, `{}`, other pnpm errors (a lockfile error, a 4xx answer) and spawn errors such as ENOENT.
- The outage shape is the one I saw live in REVIEW-1 (`{"error":{"code":"ECONNREFUSED"}}`), so a real outage is still recognised.
- **Bounded:** at most 2 attempts, each with a 120 s `spawnSync` timeout. The worst case is about 4 minutes, inside the job's 10-minute timeout. Only an outage triggers the retry.
- **Visible:** a skip is written to `$GITHUB_STEP_SUMMARY` as well as a `::warning::`.
- **The tests would fail on the old code:**
  - The old `main()` took no runner, so it ignored the injected answer and ran the real audit, which returns 0 here. The assertions of 1 and 2 and `toHaveBeenCalledTimes(2)` would all fail.
  - The old test that asserted empty output reads as "unavailable" has been removed.

### Finding 2: `toCents` (`src/lib/money.ts`)
- A string must match `^\d+(\.\d+)?$` after trimming, and the result must pass `Number.isSafeInteger`.
- The tests reject `0x10`, `1e3`, `0b11`, `0o7`, signs, `.5`, `5.`, `1,5`, `Infinity`, `1e20` and a 20-digit string. On the old code, `toCents("0x10")` returned 1600 without throwing, so the new test would have failed there.

### Finding 3: IPv6 in the ReDoS test
- The filler list now includes `":".repeat(50_000)` and `"a:".repeat(25_000)`.
- The regex itself is unchanged, so this case guards against a future change rather than reproducing a past bug.

## Residual items (LOW, not blocking)
- **A hung pnpm passes as an outage.** When the spawn times out, `spawnSync` reports ETIMEDOUT, which the gate counts as an outage. A pnpm that hangs for a reason other than the network therefore passes after two attempts, with the warning. This matches RouteFlow. If that is not wanted, split the spawn-timeout case out of `NETWORK_CODES`.
- **Windows only:** with `shell: true`, the timeout kills the shell but not pnpm itself. CI runs on Linux, so this does not affect the gate.
- **Stricter input:** `toCents(".5")` and `toCents("5.")` now throw. That is intended strictness, and no caller is wired yet.

## Hygiene
No en or em dashes in the added lines. No secrets. Only the expected files changed. `supabase/config.jsonc` has an uncommitted edit that is not part of this range.

## Commands run
- `corepack pnpm exec vitest run` on `tests/unit/ci-guards.test.ts`, `money.test.ts` and `redact-addresses.test.ts`: 24 passed, exit 0.
- `node scripts/audit-gate.mjs` against the live registry: 0 high, 0 critical, exit 0.
