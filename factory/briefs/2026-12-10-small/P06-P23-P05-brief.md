# Brief: P06, P23, P05 three small tasks, one builder, in this order

PHASE: Build · LABEL: small-3 · Model and effort: Sonnet, medium
Spawn as: `general-purpose`.
Worktree: `C:\ClaudeCode\ai-voice-agents\.claude\worktrees\product-build`, branch `feat/product-build`. No local
database is available (Docker is down): do not run integration, pgTAP or browser tests. CI judges those.
Read `.claude/CONTEXT.md` first, then only what this brief names.

## P06 lint warning in the Today toast
`corepack pnpm lint` prints one warning in `src/components/today/queue-toast.tsx` (a hook dependency, "pause").
Fix the cause, not the rule: no eslint-disable. Behaviour of the toast must not change (pause on hover or focus,
resume, auto-dismiss). If the correct fix changes behaviour, stop and report instead.
Done: `corepack pnpm lint` prints 0 warnings and 0 errors; `corepack pnpm typecheck` clean;
`corepack pnpm test` (unit) passes.

## P23 keep the Playwright browser between CI runs
File: `.github/workflows/ci.yml`, job `e2e` only. Evidence: in run 48624877905 the desktop leg spent 3 min 26 s in
"Install pinned Playwright Chromium" against about 40 s normally.
- Add one cache step with the official `actions/cache`, pinned to a full commit SHA with the version in a comment,
  like every other action in the file. Get the SHA from GitHub (`gh api repos/actions/cache/git/ref/tags/<tag>`,
  and dereference an annotated tag). Never invent a SHA.
- Cache path `~/.cache/ms-playwright`; key from the runner OS and the Playwright version in `pnpm-lock.yaml`
  (`hashFiles('pnpm-lock.yaml')` is acceptable).
- On a cache hit run only `pnpm exec playwright install-deps chromium`; on a miss run
  `pnpm exec playwright install --with-deps chromium` as today.
- Change nothing else in the file: pins, permissions, concurrency, the matrix, job `verify`.
Done: the YAML parses (`node -e` with `js-yaml` from node_modules); a `git diff` that touches only the e2e job.

## P05 bring the 90 s test timeouts down
`playwright.config.ts` sets `timeout: 90_000` and `expect: { timeout: 10_000 }` for a shared, loaded machine.
CI now gives clean timings. Get the slowest single test from the two latest green CI runs
(`gh run view 48626876244 --log` and `48624877905`, lines with a duration in the E2E step). Set `timeout` to a
round number at least 4 times the slowest test and never below 30 s; leave `expect.timeout` alone unless the
logs prove it can go down. Fix the comment above it to say what the number is based on. Also grep
`vitest*.config.*` and `tests/` for other 90 s limits raised for the same reason and treat them the same way,
citing the measured slowest case for each.
Done: the numbers and the measurements they rest on, in the report.

## Never
Commit, stash, push, switch branches, `git add -A`, stage `supabase/config.jsonc` or `.env.local`, edit
`.claude/` or `factory/TASKS.*`, touch any other worktree, start Docker or Supabase.

## Report
Write `factory/briefs/2026-12-10-small/REPORT.md`, and hand back at most 150 words: per task, done or not,
the proof (counts, numbers, the SHA and where it came from), changed files, anything skipped.
