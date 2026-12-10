VERDICT: FAIL

# Review 2 of P24 (after fix round 1)

Reviewer: independent, read only. Worktree product-build, branch feat/product-build, HEAD 95d9651, change uncommitted.

The rule is now right, and the cost is fixed. Two new defects remain, each with a small fix:
- a loaded-library failure silences the merge check with no output;
- the unit tests run close to vitest's 5 s default timeout, and one timed out in this review.

## Findings, most severe first

### 1. A failure to load the library hides a real gap silently (FAIL: a merge goes unreported with no trace)
- Where: .claude/hooks/docs-sync.mjs:25-31. When the import fails, `unmeasuredMerges` stays `() => []` and the `catch` is empty. Nothing is written to stderr, and no problem is added.
- Evidence: in a scratch clone on main, I added a plain merge with no row (72d6bf0).
  - With the library in place: exit 2, "1 merge(s) without a measured row, e.g. 72d6bf0 Merge plain side".
  - With the library renamed: exit 0, 0 bytes on stderr. The gap disappears without any sign.
- Smallest fix: keep the error, `catch (e) { loadError = e }`. Then, inside the integration-branch block, push a problem such as `merge check could not run: ${loadError.message} (scripts/lib/unmeasured-merges.mjs)`.
  - This blocks once (stop_hook_active stops a loop). It is loud, and it still lets the other four checks run.
  - If a block is judged too strong, at least write the line to stderr. Note that with exit 0, stderr is not shown in a normal session, so the problem line is better.

### 2. Unit tests time out at the default 5 s; one failed in this review (FAIL: the `pnpm test` gate is flaky)
- Where: tests/unit/unmeasured-merges.test.ts. Only the last test has a timeout (`60_000`, line 111). The unit project in vitest.config.ts:15-19 sets no `testTimeout`, so the default 5000 ms applies. The 30_000 at line 30 is for the integration project only. My round-1 report wrongly said 30 s.
- Evidence:
  - `vitest run --project unit tests/unit/unmeasured-merges.test.ts`, first run: exit 1, "TestTimeoutError: Test timed out in 5000ms" on "keeps today's rule: a later metrics row on a branch forked after an older merge clears that merge too" (6512 ms).
  - Other tests in that run took 2.7 to 7.5 s.
  - Two more runs of the file passed (exit 0), and the full `pnpm test` passed. The failure depends on machine load, so CI or a busy laptop will hit it.
- Smallest fix: `describe("unmeasuredMerges", { timeout: 30_000 }, () => ...)`, or set the timeout on each `it`.
- Optional, still open from review 1: add `-c core.hooksPath=` to the test's `git` helper (line 11), so global hooks cannot run inside the temp repositories. That also makes each commit faster.

### 3. Squash and rebase merges are allowed on GitHub, so "never fast-forwards" is a rule nobody enforces (medium, not a regression)
- `gh api repos/{owner}/{repo}` returns `allow_merge_commit: true`, `allow_squash_merge: true`, `allow_rebase_merge: true`. `branches/main/protection` returns 404 (not protected). Rulesets: `[]`.
- After a squash or rebase merge there is no merge commit, so the check reports nothing whether or not a row came with it (probe P: a squash with no row gives `[]`). A squash that carries a row moves the last-change point, so older plain merges are cleared (probe Q gives `[]`).
- The pre-P24 rule behaved the same way, so this is not a weakening. But the amendment (P24-brief.md:52-54) and the hook header (docs-sync.mjs:10-12) state a rule that GitHub does not enforce.
- Fix, for the owner only (a settings change, so not for the builder): turn off squash and rebase merging for this repository, or protect main. Otherwise, reword the amendment to say "merges into main must use the merge-commit button; squash, rebase and fast-forward leave no merge commit, and the check cannot see them".

### 4. The new rule reports one case wrongly, in the safe direction (low)
- Probe N: a branch adds its own row and also removes two duplicate rows (1 added, 2 removed). It is reported as unmeasured. This is a false positive: one block, and appending a row clears it.
- Probe O: a branch adds a row and marks two old rows merged (3 added, 2 removed). It counts as measured, which is right.
- I found no case where a merge without a new row is treated as measured, except shapes B (fast-forward after merging main) and F (octopus). The builder now documents both as undetectable.
- Accept this, and record it in the hook header or L-036 if you want the false positive explained.

## Review 1 findings: status
- R1-1 (delete-only or rewrite-only merges counted as measured): closed. scripts/lib/unmeasured-merges.mjs:20 requires `added > removed`. Shapes D and E are now reported (`["Merge f"]`). Tests at lines 81-99 fail on the round-1 code: round 1 returned `[]` for both shapes in my review-1 runs.
- R1-2 (cost and timeout): closed. One `git log` (line 15) plus `log -1` (line 12) makes 2 processes. 200 merges took 880 ms (round 1: 32014 ms). The call-count test (lines 101-111) would fail on the round-1 code, which used 1 + 1 + 4 = 6 processes.
- R1-3 (fast-forward after merging main): declared undetectable, in the hook header (docs-sync.mjs:10-12), the library comment (unmeasured-merges.mjs:9-10) and the brief amendment. See finding 3: it is not enforced.
- R1-4 (tests): temp folders are still cleaned up. Isolation from global hooks is still not addressed. Timing has become finding 2.
- R1-5 (records): closed.
  - The L-036 lesson now says "lines added greater than removed" and "not whether the event comes after the record in history" (LESSONS.md:196).
  - The core.md row and CHANGELOG line are updated.
  - check:docs: 36/40 lessons, 20.8/40 KB.
  - No en or em dashes in the added lines, the library, the test, the report or the amendment.

## Shapes re-run against the new library (scratch repositories)
A `[]`, B `[]` (documented as undetectable), C `["Merge f"]`, D `["Merge f"]`, E `["Merge f"]`, F `[]` (octopus), G `["Merge main into f (carries row via ^1)"]` (false positive, same as before P24), H `[]`, I `[]`, J `["Merge b"]`, K `[]`, empty repository `[]`, not a repository `[]`. On the real repository the hook still exits 0 for 95d9651 (scratch clone on main, library present).

## What I ran (exit codes)
- `corepack pnpm exec vitest run --project unit tests/unit/unmeasured-merges.test.ts`:
  - run 1: exit 1 (timeout, finding 2);
  - runs 2 and 3: exit 0, 9/9.
- `corepack pnpm test`: exit 0, 28 files, 348 tests.
- `corepack pnpm lint`: exit 0.
- `corepack pnpm typecheck`: exit 0.
- `corepack pnpm check:docs`: exit 0. Warnings were already there before this change: stale mappedSha, and 4 tasks in progress.
- Cost probe, 200 merges after the last row: 880 ms, 200 reported.
- Hook in a scratch clone on main:
  - with an unmeasured merge: exit 2 and the message;
  - with the library missing: exit 0 and empty stderr (finding 1).
- `gh api repos/{owner}/{repo}`: merge commit, squash and rebase all allowed. Main is unprotected, with no rulesets.
- Scripts: scratchpad p24/shapes.mjs, cost.mjs and r2probe.mjs. No repository file changed except this report.
