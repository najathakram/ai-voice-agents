VERDICT: PASS

Reviewer: independent review of the uncommitted diff to `tests/e2e/shell-bugs1.spec.ts` and `.github/workflows/ci.yml`
(worktree `product-build`, branch `feat/product-build`, base 73bd445). Read-only; no browser test, Docker or Supabase run.

## Findings, most severe first (none breaks CI, weakens a test or hides a defect)

1. Process: the builder's report is missing. `factory/briefs/2026-12-10-p09/REPORT-build.md` does not exist (the
   directory holds only `P09-brief.md`). So there is no record of the before/after repeat runs, gate counts or the two
   grep findings the brief asked for (brief section 7). Scenario: the lead closes P09 with no evidence row. Fix: the
   builder (or lead) writes the report; this review supplies the list counts, gates and grep results below.

2. Note, root cause not proven: the fix rests on the brief's diagnosis that the second `<audio>` is a transient hidden
   copy from a streamed (Suspense) response (`tests/e2e/customers.spec.ts:15` documents the same pattern). The CI evidence
   fits (one copy in `main`, one outside, screenshot shows one player), but nobody has reproduced it. If the second copy
   were ever visible, the filtered locators are still strict and would still fail, so a real duplicate-player defect is
   not hidden. Fix: none needed; keep the P09 row open until CI shows the mobile leg green on a few runs.

3. Note, brief wording: the brief asks for "three `getByText` checks that expect text to be visible"; the A8 test has
   only two (`shell-bugs1.spec.ts:155`, `:159`). Both are filtered. Nothing was missed.

4. Note, CI cost: three runners now each pull the Supabase images, install and build (the two e2e legs repeat
   `pnpm install`, `supabase start`, `pnpm build`). Runner minutes rise by roughly one extra setup per run; Docker Hub pulls
   triple but come from separate runner IPs. Acceptable for the wall-clock gain; worth watching in the ledger.

## Checked and sound

Test change (A8, `tests/e2e/shell-bugs1.spec.ts:138-190`):
- `visible` is the pre-existing `{ visible: true } as const` at `:11`, already used with `.filter()` at `:207`, `:214`,
  `:264`. Playwright is 1.65.2 (`package.json:62`); `locator.filter({ visible })` is supported on `getByText`/`getByLabel`
  locators.
- `audio.evaluate((a: HTMLAudioElement) => ...)` at `:180` matches the existing pattern at `:183`, `:185`-`:187`;
  `corepack pnpm typecheck` exit 0, `eslint tests/e2e/shell-bugs1.spec.ts` exit 0.
- Strictness kept: a filtered locator is still strict, so two VISIBLE players or messages still fail. Each `toBeVisible`
  still requires a visible match. No assertion was removed or loosened; no wait or retry was added.
- Every later use of `audio` (`:173`, `:176`, `:180`, `:183`, `:185`, `:186`, `:187`) goes through the filtered locator;
  nothing in A8 can now resolve to the hidden copy except the two count checks.
- The unfiltered `toHaveCount(0)` checks at `:160` and `:189` are stricter than filtered ones (they require no copy at all,
  hidden or not). Neither text can legitimately sit in a hidden copy: `:160` runs after a full `goto` to the `lost` call
  (whose panel never says "No recording exists"), `:189` on the `good` call where the text appears only if the defect
  exists. Leaving them unfiltered is correct.
- `Try again` (`:161`, `:167`) is a role locator; elements under `hidden` are out of the accessibility tree, so it already
  skipped the copy.
- Split `page.evaluate`: `__kept` is set on `window` (`:177`-`:179`) and read back at `:188`; only a navigation or reload
  clears it, so splitting the call into two changes nothing that the test proves. Changing `src` via the located element
  (`:180`-`:182`) is at least as correct as `document.querySelector("audio")`, which took the first in document order.

Workflow (`.github/workflows/ci.yml`):
- Parsed with js-yaml 4.3.3 (found under `node_modules/.pnpm`): jobs `verify`, `e2e`; `e2e` has no `needs`,
  `strategy {fail-fast:false, matrix.project:[desktop,mobile]}`, `name: e2e (${{ matrix.project }})`. Indentation correct.
- `verify` (`:16-48`) keeps every non-browser step: lint, typecheck, unit, check:docs, Supabase, env file, build +
  env exposure, pgTAP, integration. Only the three Playwright steps moved.
- Matrix expressions in job `name`, step `name` and `run` are valid contexts. Artifact names
  `playwright-report-desktop` / `-mobile` are unique per leg (`:84`).
- Pinned SHAs identical to HEAD for checkout, pnpm/action-setup, setup-node, upload-artifact; `persist-credentials:
  false` kept; workflow-level `permissions: contents: read` and `concurrency` unchanged (workflow-level group cancels
  the whole run, both jobs, as before).
- `--project=mobile --list`: 105 tests in 14 files = 10 `[setup]` + 95 `[mobile]`, 0 `[desktop]`; `--project=desktop`:
  105; unfiltered: 200 = 10 + 95 + 95. The `setup` dependency runs in each leg.
- Each leg is self-sufficient: it starts its own Supabase (migrations create the `recordings` bucket,
  `supabase/migrations/20261209000100_tenancy.sql`), writes `.env.local`, builds, and `global-setup.ts` seeds the whole
  world for both projects (`:12-200`). `auth.setup.ts` signs in 5 roles for both `PROJECTS` (`helpers.ts:8,10`) = 10
  sign-ins per leg, under the local 30-per-5-minutes limit. `test:rls` (pgTAP, rolled back), `test:integration` and
  `check:env-exposure` (read-only scan) leave nothing e2e reads; e2e now runs on a cleaner database than before.
- No cross-project data dependency found: project branches in tests (`customers.spec.ts:673`, `today.spec.ts:132`,
  `screenshots.spec.ts:14`, etc.) only choose per-project rows or skip; none reads rows another project writes.
- Nothing depends on the old layout: no branch protection on `main` (`gh api .../branches/main/protection` -> 404 "Branch
  not protected") and no rulesets (`[]`), so no required-check name breaks. `factory/AUTOPILOT.md:27,29` uses
  `gh run list --workflow ci.yml` and `gh run rerun <id> --failed`, both workflow-level and fine with two jobs (rerun
  --failed reruns only the failed leg). No script, hook or doc names the artifact `playwright-report`; `.claude/code-map`
  `core.md:19` / `INDEX.md:20` already describe the split. `.github/workflows/tasks.yml` is independent.

## Could not check

- Did not run any browser test (per instructions); the A8 fix and both e2e legs are unexecuted until CI runs.
- Could not reproduce the hidden copy or prove its source (finding 2).
- Workflow behaviour on a real ubuntu-24.04 runner (image pulls, timing, whether wall-clock actually drops) is unverified.
