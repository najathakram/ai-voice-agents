# Brief: P09 fix the recording test's double match, then split the browser suite in CI

PHASE: Build · LABEL: p09-ci · Model and effort: Sonnet, medium
Worktree: `C:\ClaudeCode\ai-voice-agents\.claude\worktrees\product-build`, branch `feat/product-build`, local
Supabase stack on its default ports. Read `.claude/CONTEXT.md` first, then only what this brief names.

## 1. Goal
CI on pull request 1 went red on a commit with no product change (run 48617806538, 73bd445). One browser test
failed twice on the phone layout: `tests/e2e/shell-bugs1.spec.ts:139` (A8 recording panel), line 173,
`getByLabel('Call recording')` matched 2 elements. The screenshot shows one player and a correct page. The second
match is a hidden copy that streamed pages hold for a moment (see the comment at `tests/e2e/customers.spec.ts:15`).
Role locators skip hidden elements; `getByLabel`, `getByText`, `getByTestId` and CSS locators do not.

Done is: (A) the A8 test only ever looks at what a person can see, and (B) CI runs the browser suite on two
runners at once, one per Playwright project, so the workflow finishes sooner (today: about 7 min 10 s in one job,
4 min 20 s of it the browser suite).

## 2. Reuse
- `const visible = { visible: true } as const;` already exists at `tests/e2e/shell-bugs1.spec.ts:11`. Use it.
- The existing steps and pinned action SHAs in `.github/workflows/ci.yml`. Copy them; add no new action.
- Playwright's own `--project`. No new package, no new script.

## 3. Rules that bind
Files you may change: `tests/e2e/shell-bugs1.spec.ts` (the A8 test only, lines 138 to 190) and
`.github/workflows/ci.yml`. Nothing under `src/`. Do not change `playwright.config.ts` unless part B cannot work
without it; if so, stop and say why in the report.

Part A, the test:
- Every locator in the A8 test that is not a role locator gets `.filter(visible)`: the three `getByText` checks
  that expect text to be visible, and both `getByLabel("Call recording")` uses (lines 168 and 172).
  `toHaveCount(0)` checks stay unfiltered unless the note below applies.
- Line 179 uses `document.querySelector("audio")`, which can pick the hidden copy. Change the `src` on the
  located player instead (`audio.evaluate(...)`), and keep setting `window.__kept` in `page.evaluate`.
- Do not weaken any assertion. Do not add waits or retries. Note for the two `toHaveCount(0)` lines (160, 188):
  if a hidden copy can legitimately hold that text, filter them too and say so in the report; otherwise leave them.

Part B, the workflow:
- Job `verify` keeps everything up to and including `Integration (local Supabase)`. It loses the three
  Playwright steps.
- New job `e2e`, no `needs`, so it runs beside `verify`. `strategy: fail-fast: false`, `matrix: project:
  [desktop, mobile]`, `name: e2e (${{ matrix.project }})`, same runner, `timeout-minutes: 30`, `CI: "true"`.
  Steps: checkout, pnpm setup, node setup, install, start Supabase (same flags), write `.env.local`,
  `pnpm build`, install the pinned Chromium, then
  `pnpm exec playwright test --project=${{ matrix.project }} --trace off`, then the failure upload with
  `name: playwright-report-${{ matrix.project }}` (artifact names must differ per leg).
- Keep `permissions`, `concurrency`, `persist-credentials: false` and every SHA pin as they are.
- Check that nothing needs both projects on one database: grep `tests/e2e` for a test in one project that reads
  the other project's rows. The setup project (`auth.setup.ts`) runs as a dependency of either project. Report
  what you find; do not change tests for it.
- Grep `scripts/`, `tests/` and `factory/AUTOPILOT.md` for anything that names the job `verify` or the artifact
  `playwright-report` and would break. Report it; change nothing outside the two files.

## 4. Tests first
Part A: if Docker is running (`docker ps` works; the lead started Docker Desktop, give it up to 3 minutes), bring
the stack up only if it is not already up (`corepack pnpm exec supabase status`, else
`corepack pnpm exec supabase start -x vector,logflare,studio,imgproxy,edge-runtime`). If `.env.local` does not
exist, run `node scripts/write-local-env.mjs`; if it exists, leave it. `corepack pnpm build`, then before your edit:
`PW_CHANNEL=msedge corepack pnpm exec playwright test tests/e2e/shell-bugs1.spec.ts -g "A8" --project=mobile --repeat-each 8`
Paste the failing assertion if it fails; if it passes 8 of 8, say so (the fault is rare). After the edit the same
command must pass 8 of 8, and the same on `--project=desktop`.
If Docker does not come up, skip the browser runs, say so plainly, and CI will judge.

Part B cannot run locally. Prove what can be proved: the YAML parses (a Node one-liner with the `yaml` package if
it is installed, else say it was not checked), and
`corepack pnpm exec playwright test --project=mobile --list` lists only setup and mobile tests (give the count),
same for desktop.

## 5. Gates
`corepack pnpm lint`, `corepack pnpm typecheck`. Not the full suite; the lead's push runs it in CI.

## 6. Never
Commit, stash, push, switch branches, `git add -A`, stage `supabase/config.jsonc` or `.env.local`, edit `.claude/`,
stop containers you did not start, touch any other worktree.

## 7. Report
Write `factory/briefs/2026-12-10-p09/REPORT-build.md` and hand back at most 250 words: the before and after
repeat results, gates with counts, changed files, the two grep findings, anything you could not do.
