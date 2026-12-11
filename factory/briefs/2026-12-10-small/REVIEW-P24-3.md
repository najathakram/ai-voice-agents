VERDICT: PASS

# Review 3 of P24 (after fix round 2), limited to the review 2 findings and what the change touched

Reviewer: independent, read only. Worktree product-build, HEAD 95d9651, change uncommitted.

Both review 2 FAIL findings are closed with evidence. Nothing found now meets the FAIL bar. Three low findings follow, each with the smallest fix. None blocks.

## Review 2 findings: status
1. A load failure hid a gap silently: closed.
   - The import error is kept (.claude/hooks/docs-sync.mjs:25-32). On the integration branch it becomes a problem line (docs-sync.mjs:122-128), so the hook exits 2 with "The merge check could not run (<error>); fix scripts/lib/unmeasured-merges.mjs.".
   - Scratch clone on main, with an unmeasured merge 72d6bf0:
     - library present: exit 2, "1 merge(s) without a measured row";
     - library removed: exit 2, "could not run (Cannot find module ...)";
     - `stop_hook_active: true`: exit 0, so there is no loop.
   - New test tests/unit/unmeasured-merges.test.ts:113-125 runs the copied hook without the library and expects status 2 and that stderr text. It would fail on the round-1 code, which exited 0 with empty stderr, as shown in review 2.
2. Flaky 5 s timeout: closed.
   - `describe("unmeasuredMerges", { timeout: 30_000 }, ...)` at test line 37.
   - The file passed 3 of 3 isolated runs (exit 0, 10/10 each). The slowest single test was 5218 ms, which would have failed under the old 5 s limit.
3. Squash and rebase: closed by the owner's setting.
   - `gh api repos/najathakram/ai-voice-agents` returns `allow_merge_commit: true`, `allow_squash_merge: false`, `allow_rebase_merge: false`.
   - Protection on main requires the checks `verify`, `e2e (desktop)` and `e2e (mobile)`, and requires pull request reviews. `enforce_admins` is false; `strict` is false.
   - Pull requests can no longer land without a merge commit, so after any pull request merge the check sees a merge commit.
4. Net-negative false positive (a branch adds a row and deletes duplicates): unchanged. It was accepted as low in review 2 and is still safe: one block, cleared by a row.

## Question: can the new exit 2 block a session for an ordinary reason where the old hook passed?
No. The "could not run" problem is pushed only inside the block guarded by `existsSync(factory/metrics.jsonl) && HEAD === integrationBranch` (docs-sync.mjs:121). The ordinary cases:
- No git, or not a work tree: the hook exits 0 at docs-sync.mjs:60, before any check.
- Not on the integration branch, which covers every feature worktree, or a detached HEAD (`--abbrev-ref` gives "HEAD"): the block is skipped. In this worktree (feat/product-build) the hook exits 0.
- A worktree on main: the library is in the same tree as the hook, because the hook is loaded from `CLAUDE_PROJECT_DIR/.claude/hooks` (settings.json:8) and imports `../../scripts/lib`. It loads.
- Shallow clone: the library does not throw. The full `git log --merges --full-history --sparse --diff-merges=first-parent --numstat` exits 0 at depth 1 and depth 2 in scratch clones, and the result is `[]`, as in review 1.
- An older commit of main: the old hook is in that tree, with no library import.

The only way to reach the new block is a missing or broken library on main, or a throw inside it. Both are real defects, and one block (no loop) is the right response. No narrower rule is needed.

## Low findings (no fix required to pass)
1. The amendment claim is too strong.
   - Where: P24-brief.md (Amendment, last line) says "a fast-forward cannot reach main". With `enforce_admins: false`, an admin can still push a fast-forward to main.
   - The check also runs on the local `main` branch. A local `git merge` that fast-forwards local main runs before any GitHub rule applies.
   - The hook header (docs-sync.mjs:10-12, "merges into main are merge commits only, owner decision 2026-12-10") is fine.
   - Fix: reword the amendment to "pull requests into main merge with a merge commit only (squash and rebase off, main protected); a local or admin fast-forward is still possible and is not detected". Or the owner turns on `enforce_admins`.
2. The library still fails quietly when git itself fails.
   - Where: scripts/lib/unmeasured-merges.mjs:16 returns `[]` when the log exits non-zero. An unknown option exits 128. Git older than 2.31 lacks `--diff-merges`, so on such a machine the check reports nothing, where the old hook still worked.
   - This git is 2.53 and CI is current, so the risk is low.
   - Fix: when `log.status !== 0`, throw an Error with the exit status. The hook's catch already turns that into "could not run". Shallow clones exit 0, so they would not block.
3. Stale CHANGELOG wording.
   - Where: .claude/code-map/CHANGELOG.md, the P24 line says "the lib loads failure-safe". It now reports a load failure as a problem.
   - Fix: "a lib load failure is reported, not skipped".

Records:
- The L-036 lesson and the core.md row are unchanged since review 2 and still accurate.
- No en or em dashes in the added lines, the library, the test, the brief or the report.

## What I ran (exit codes)
- `corepack pnpm exec vitest run --project unit tests/unit/unmeasured-merges.test.ts --reporter=verbose`, three times: exit 0, 0, 0 (10/10 each; slowest tests 5218, 4832 and 3551 ms).
- `corepack pnpm test`: exit 0, 349 passed.
- `corepack pnpm lint`: exit 0.
- `corepack pnpm typecheck`: exit 0.
- `corepack pnpm check:docs`: exit 0.
- Hook runs in a scratch clone on main (library present, library missing, stop_hook_active) and in this worktree: exit codes as above.
- Shallow clones: the full git log command exits 0. An invalid `--diff-merges` value exits 128.
- `gh api` repository settings and branch protection: as quoted above.

No repository file was changed apart from this report.
