VERDICT: FAIL

# Review of P24 (stop check and merges that carry their own measured row)

Reviewer: independent, read only. Worktree product-build, branch feat/product-build, HEAD 95d9651 (same commit as main and origin/main), change uncommitted.

The intended fix works: 95d9651 and c2aa477 are now measured, the hook on a main checkout goes from exit 2 to exit 0, and nothing that used to be reported for a plain merge is lost. It fails on one rule "a merge wrongly treated as measured": a merge whose branch only deletes or rewrites rows counts as measured. The cause is the brief's literal rule ("file differs"), so the brief needs the same one-line amendment as the code.

## Findings, most severe first

### 1. A merge that deletes or rewrites rows, and adds none, is treated as measured (FAIL)
- Where: scripts/lib/unmeasured-merges.mjs:7. `carriesRow` is true for any difference between M^1 and M, whatever the direction.
- Evidence (throwaway repos, old rule against new):
  - D, the branch only deletes the last row: old `["Merge f"]`, new `[]`.
  - E, the branch only corrects the wording of an old row: old `["Merge f"]`, new `[]`.
- This is realistic here. Records pull requests edit existing rows: 3e853b7 "wording fixes from the records review" touched factory/metrics.jsonl. A pull request whose only metrics change is a correction would merge with no row of its own and no warning.
- Smallest fix: count a merge as measured only when its first-parent diff adds more lines than it removes. Use `git diff --numstat M^1 M -- file` and require added > removed. Add one test with a rewrite-only branch, which must be reported. The real merges still pass: numstat gives 95d9651 `2 0` and c2aa477 `9 0`.
- Amend the brief's rule text to match.

### 2. Cost: one git process per merge. Many merges can overrun the hook's 20 s timeout and hide the gap (medium)
- Where: scripts/lib/unmeasured-merges.mjs:20 runs `git diff` once for every merge in range. The timeout is in .claude/settings.json:9 (`"timeout": 20`).
- Measured on this machine: 200 merges after the last row took 32014 ms (about 160 ms per git process on Windows). The old code used 2 processes whatever the count. The real repository today takes 367 ms, and the whole hook about 2.5 s.
- Past roughly 110 to 120 unmeasured merges the hook is killed at 20 s. A timed-out Stop hook does not block, so the check goes quiet exactly when the gap is largest.
- Smallest fix, which also covers finding 1: one process.
  `git log --merges --full-history --sparse --diff-merges=first-parent --numstat --format=@%h %s <mSha>..HEAD -- <file>`
  Parse it: a merge whose added lines are not more than its removed lines is unmeasured. A sketch was checked against every shape below and gives the same answers, except that D and E are now reported. Measured: 200 merges in 622 ms. On the real HEAD it returns `[]`.

### 3. Sync merge then fast-forward: a merge is treated as measured because of another task's row (medium, cannot be fully fixed from the graph)
- Shape B: main gets a row for another task. The feature branch runs "Merge main into f" (first parent is f), adds no row, and main is fast-forwarded to it. The diff of M^1 against M shows the other task's row, so new reports `[]` and old reported `["Merge main into f"]`.
- If the branch is merged with a merge commit instead (shape C, which is what GitHub's merge button does: first parent is the base branch, second is the pull request head), the outer merge is still reported, by both old and new code.
- This history shape looks exactly like a real merge of a branch that carried a row, so no diff rule can tell them apart. Mitigation: state in the process (factory/process.json or the hook header) that merges into main use a merge commit (`--no-ff` or the GitHub button), never a fast-forward. Fast-forwards already escaped the old check (shape A), so the old rule caught B only by accident.
- Related, low: an octopus merge where one branch carries a row and another does not (shape F) is measured as a whole (old reported it). Octopus merges into main are not used here, so record it and do not fix it.

### 4. Tests: sound but slow, and not isolated from git hooks (low)
- tests/unit/unmeasured-merges.test.ts:11 sets the identity and `commit.gpgsign=false`, but not `core.hooksPath`. A global `core.hooksPath` or `init.templateDir` hook on a developer machine would run inside the temp repositories during `commit` and `merge`. GIT_DIR or GIT_WORK_TREE inherited from a git hook would also redirect `-C`.
- Fix: add `-c core.hooksPath=` plus an empty-template init (`git init --template=`), and strip `GIT_*` from env.
- Speed: 3.3 to 5.2 s per test, 26 s for the file (vitest timeout is 30 s, vitest.config line 30). Acceptable, but slow.
- Would each test fail on the old rule? Tests 1, 3 and 5 fail on the old rule, as the builder reported (old returns "Merge feat", "Merge two", and both merges). Tests 2, 4 and 6 pass on both rules. They guard against regressions and cannot catch this defect, which is fine for their purpose.
- No temp folders are left: 0 `unmeasured-merges-*` folders in os.tmpdir() after the runs. `afterEach` removes the folder even when a test fails.

### 5. Records (low)
- LESSONS.md L-036 "Lesson" says "not the order of commit dates". The old rule used a graph range (`mSha..HEAD`), not dates. Suggested: "not whether the merge comes after the record in history". If finding 1 is fixed, mention "adds rows" rather than "changed".
- .claude/code-map/core.md "Docs gate" row is now 366 bytes. The validator's 200-byte cap applies only to INDEX.md, so check:docs passes, but the row could be shorter. Its text "did not bring in a metrics change (diff of first parent vs merge)" must change with finding 1.
- CHANGELOG line, digest line L-036 and _meta.json (activeCount 36, nextId 37) are consistent. validate-lessons reports 36/40, 20.7/40 KB. No en or em dashes in any added line.

## Answers to the questions

1. Shapes (old -> new, from scratch-repo runs):
   - Branch added a row: reported -> not reported (intended).
   - Plain merge: reported -> reported.
   - Fast-forward with no merge commit: not reported -> not reported (unchanged blind spot).
   - GitHub merge button: the first parent is the base, so M^1 against M is "what the pull request brought in". Correct.
   - First parent is the side branch (shape G): reported -> reported. A false positive, unchanged from old.
   - Row added directly on main after merges: cleared -> cleared.
   - Revert of a row on main: the revert is the last change, so older merges are cleared, in both old and new.
   - Merge that carried a row, then a revert on main, then a plain merge: the plain merge is reported in both.
   - Row edited inside the merge commit itself: the merge is the last change, so nothing is reported, in both.
   - Delete-only and rewrite-only: reported -> NOT reported (finding 1).
   - The builder's "a later row clears older merges only if it descends from them or is a direct commit" is exactly the old behaviour. The range is still `<last change>..HEAD` (unmeasured-merges.mjs:12-15). It is neither stricter nor looser, and it is right.
2. Weaker: yes, in D and E (finding 1), in B (finding 3), in octopus F, and when the 20 s timeout is hit (finding 2). Otherwise nothing is lost.
3. Robustness:
   - Empty repository: `[]`. Not a repository: `[]`. Git missing: spawnSync gives status null, so `[]`.
   - Shallow clones: depth 1 and depth 2 both give `[]`. In depth 1 the last change is the grafted merge itself. The old rule behaved the same.
   - A missing parent makes `git diff` exit 128, which counts as unmeasured. That fails loud: one block, and `stop_hook_active` stops a loop.
   - Detached HEAD: `rev-parse --abbrev-ref HEAD` gives "HEAD", which is not "main", so the check is skipped (unchanged).
   - CRLF: output is split with `\r?\n`. Blob comparison ignores autocrlf.
   - New dependency: the static import at .claude/hooks/docs-sync.mjs:23 means a missing or broken lib makes the whole hook exit 1. Exit 1 does not block, but it silences all five checks. Low risk, because the hook and the lib travel in the same commit.
   - No path makes the hook exit 2 wrongly.
4. and 5. Gate results and hook runs are below.

## What I verified (commands and exit codes)
- `corepack pnpm exec vitest run --project unit tests/unit/unmeasured-merges.test.ts --reporter=verbose`: 6/6 pass, exit 0, 26 s.
- `corepack pnpm test`: 28 files, 345 tests passed, exit 0.
- `corepack pnpm lint`: exit 0.
- `corepack pnpm typecheck`: exit 0.
- `corepack pnpm check:docs`: exit 0. The warnings were already there before this change: mappedSha c2aa477 != HEAD, and 4 tasks in progress.
- In this worktree (branch feat/product-build, so the metrics check is skipped):
  - `node .claude/hooks/docs-sync.mjs < /dev/null` gives exit 0.
  - The same command with a Stop JSON on stdin (`{"hook_event_name":"Stop","stop_hook_active":false,"cwd":...}`) gives exit 0.
- Function on the real repository (HEAD = origin/main = 95d9651): `unmeasuredMerges(".")` returns `[]` in 367 ms. The old rule on the same history lists `95d9651 Merge pull request #2`.
  - `git diff --quiet X^1 X -- factory/metrics.jsonl` exits 1 for both 95d9651 and c2aa477. Numstat is `2 0` and `9 0`.
- Throwaway clone on branch main, in the scratchpad, with the new hook and lib copied in:
  - New hook exits 0.
  - The old hook (HEAD version) exits 2 with "1 merge(s) without a measured row, e.g. 95d9651 ...".
- Shape and cost scripts: scratchpad p24/shapes.mjs, cost.mjs and alt-lib.mjs, results quoted above. No repository file was changed apart from this report.
