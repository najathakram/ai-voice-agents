# Cleanup build report (P27, P28), branch chore/cleanup

RouteFlow source: C:\ClaudeCode\routeflow at ca92155ba (read only).

## P27 packages
- `phonic` removed. The SDK does export `ConversationEndedWebhookPayload` and friends (dist/cjs/api/types/overrides.d.ts), but they do not match what we parse: the SDK types require fields (for example a full `Conversation` with a required `project`) that our tolerant Zod schema treats as optional, and types alone do not validate a body. The Zod schema in `src/integrations/phonic/webhook-schema.ts` stays the single source. Its comment still names the SDK as a documentation source, which stays true.
- `next-themes` removed. docs/24-dashboard-design-system.md says "dark mode optional after light mode passes", so no theme switch is required.
- package.json and pnpm-lock.yaml updated with `pnpm remove`. Nothing imported either package.

## P28 pieces (each with a row in factory/reuse-register.csv)
| Piece | From | To | Tests |
|---|---|---|---|
| money in cents | packages/pricing/src/cents.ts, roundMoney in pricing.ts | src/lib/money.ts | tests/unit/money.test.ts |
| redact addresses | apps/api/src/email/redact-addresses.ts (redactAddresses only) | src/lib/redact-addresses.ts | tests/unit/redact-addresses.test.ts |
| html escape | apps/api/src/common/html-escape.ts (escapeHtml, safeLinkHref; Nest logger, counter, env check left out) | src/lib/html-escape.ts | tests/unit/html-escape.test.ts |
| strict fake | apps/api/src/testing/strict-fake.ts | tests/support/strict-fake.ts | tests/unit/strict-fake.test.ts |
| test tamper check | scripts/test-tamper-check.mjs and scripts/lib/scrubbed-git-env.cjs | scripts/test-tamper-check.mjs, scripts/lib/scrubbed-git-env.mjs (+ .d.mts types) | tests/unit/test-tamper-check.test.ts (self test converted, plus CLI case in a planted repo) |

Changes on copy: default base ref is origin/main then main. The git env scrub is an ES module; every git child in the tamper script, the migration check and the tests runs with all GIT_* variables removed (L-037). In my test I first wrote that `tests/unit/a.test.ts` is not a test file; that was my mistake (the regex rightly treats `.test.ts` as a test) and I fixed the expectation, not the script.

## CI (job `guards` in .github/workflows/ci.yml, no new service, account or key)
- `pnpm audit:gate` (scripts/audit-gate.mjs): `pnpm audit --prod --audit-level high --json`. Fails on a high or critical finding. An unreadable answer (registry outage) warns and passes, as RouteFlow's lesson says a gate must fail on a finding, never on the registry being down.
- `scripts/check-migrations-immutable.mjs`: fails when a PR modifies, deletes or renames a file in supabase/migrations that is already on the base branch. RouteFlow's lint is squawk over Prisma folders; squawk needs a tuned rule set for our RLS and function heavy SQL and a downloaded binary, so I wrote the smallest plain node check that protects history. Squawk for new files can follow as its own task.
- `scripts/test-tamper-check.mjs`: runs report only (mode dark, always exit 0), PR only.
- Not touched: src/modules/scheduling, src/integrations/google, supabase/migrations.

## Gates (run in the worktree, corepack pnpm)
- lint: exit 0
- typecheck: exit 0 (first run failed on my .d.mts env type, fixed)
- check:docs: exit 0 (warning: mappedSha is stale vs HEAD, lead refreshes at commit)
- unit tests (pnpm test): exit 1 on the full run, 414 of 415 passed. The one failure is the existing tests/unit/unmeasured-merges.test.ts timing out at 30 s because git is slow on this Windows machine under parallel load (my git based tests ran in the same run). Run alone it passes: exit 0, 11 of 11. All new tests pass.
- build: exit 0
- `pnpm audit --prod --audit-level high`: 0 high, 0 critical

## Code map
INDEX.md rows (Lib, Scripts, CI) edited, four rows added to core.md, CHANGELOG line, _meta.json note. mappedSha left for the lead.

## Wiring list for later (not done, per instructions)
- toCents / fromCents: Stripe amounts when billing exists (S5); a setup fee or overage price.
- redactAddresses: any provider error text stored for a screen, first in src/integrations/google/** (Google error bodies carry emails) and the Twilio adapter (P15).
- escapeHtml / safeLinkHref: owner alert and customer message emails or texts once those templates exist.
- strictFake: tests/support/fake-calendar.ts consumers and future Stripe, Twilio and Google fakes (assert `misses` empty in afterEach).
- test tamper check: switch TAMPER_MODE to "enforced" only on ledger evidence of useful hits.

## Not done
- No squawk migration lint (reason above).
- Integration, e2e and the CI job itself were not run locally (CI only).
- supabase/config.jsonc shows as modified in this worktree; I did not touch it and it must not be staged.

## Fix round 1 (REVIEW-1)
- scripts/audit-gate.mjs now fails closed. Only network codes (ECONNREFUSED, ECONNRESET, ETIMEDOUT, ENOTFOUND, EAI_AGAIN), a 5xx audit response, or RouteFlow's outage texts warn and pass, after one retry; the skip is also written to $GITHUB_STEP_SUMMARY. Unparseable or empty output, other pnpm errors (for example a lockfile error), a spawn error and a 4xx answer exit 2. 120 s timeout per attempt. `main` takes an injectable runner so tests need no network.
- tests/unit/ci-guards.test.ts: outage code warns and retries once, retry success is judged, non network error and garbage and empty output and spawn error fail. The old test that treated empty output as unavailable is replaced.
- toCents: strings must match plain decimal digits (rejects 0x10, 1e3, 0b11, signs, ".5"); result must be a safe integer. Tests added.
- redact-addresses ReDoS test now includes ":" x 50000 and "a:" x 25000.
- Gates: lint exit 0, typecheck exit 0, ci-guards + money + redact-addresses tests 24 passed. Not committed. Finding 4 (make `guards` a required check) is an owner step after merge.
