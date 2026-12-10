VERDICT: PASS

Review of commit 64d4fb4 (records only) on feat/product-build. Read only; this file is the only change.

## Findings, most severe first

None blocks. All are wording that the merge made stale, or small gaps.

1. factory/TASKS.csv:112 (P08). The evidence column does not name the merge, though the commit message and CURRENT.md do. Fix: add "; merged 2026-12-10 21:34 UTC as c2aa477 on green CI at 1da575c" to the end of the evidence.
2. factory/TASKS.csv:81, 87 to 90, 93 (B02, C01-S1, C01-S1b, C01-M, B02-F1, C01-BUGS1). The "does" text still reads "Lands on main with pull request 1." and B02 and C01-S1 evidence still say "(local only)". C01-BUGS1 still says "the customers version rule still needs P04", and P04 is DONE. All are now in main. Fix: change "Lands on main with pull request 1." to "In main since pull request 1 (c2aa477)."; drop "(local only)"; drop "; the customers version rule still needs P04" (or write "P04 passed").
3. factory/TASKS.csv:98 (P17). The evidence now says three of the four hooks fired, but the "does" text still ends "None of this has been seen in a real session yet." Fix: change that sentence to "Three of the four have been seen; the board rewrite and the plugin switch-off have not." The hook observation itself comes from a session and cannot be checked from the repo.
4. factory/briefs/2026-12-10-small/P01-report.md:26 and :31. Sums are off by one cent through rounding: 28.40 + 8.15 = 36.55 (the row says 36.56), and 9.49 + 0.73 + 1.71 + 2.70 = 14.63 (the row says 14.64). The totals were rounded once from unrounded parts, so 140.00 stands. Fix (optional): add "parts are rounded; totals come from unrounded figures" under "Measured totals".
5. factory/TASKS.csv:102 (P01). The row carries the dry-run and window-end caveats honestly. It leaves out one caveat from the report: append-manual counted the lead session only, so the 53 subagents (103.44) were added by hand. Fix: add "; subagents summed by hand into costBreakdownUsd".
6. .claude/code-map. _meta.json and core.md were updated but CHANGELOG.md got no line, and the hook text asks for one. Fix: add one CHANGELOG line, "2026-12-10 c2aa477: customers startState entry; mappedSha at the merge".

## Status choice

FIXTURE_VERIFIED_LIVE_BLOCKED is right for the six rows. scripts/lib/tasks.mjs:8 has only two FIXTURE_VERIFIED states: NOT_MERGED, now false, and LIVE_BLOCKED. DONE would claim live proof that does not exist, and .claude/rules/factory.md says "Do not treat mock evidence as live". This matches the precedent of B01. scripts/tasks-board.mjs:16 places the status under "Waiting on the owner", which is correct because live proof waits on H01 and BLK-02. tasks.mjs:57 (BUILT) treats it the same as NOT_MERGED for dependencies, so the next-task order does not change. factory/PROCESS.md defines no statuses; the only definitions are in the code.

## What I verified

- Scope: `git show 64d4fb4 --name-only` lists 7 files: .claude/code-map/_meta.json, .claude/code-map/core.md, factory/CURRENT.md, factory/TASKS.csv, factory/TASKS.md, factory/briefs/2026-12-10-small/P01-report.md and factory/metrics.jsonl. There is no product code, test, migration, workflow, hook or config.
- P08: `git log --oneline -3 origin/main` shows c2aa477 "Merge pull request #1" at the top. `gh pr view 1` returns state MERGED, mergeCommit c2aa477c9b7b528c05f595213f418842c95b8838, mergedAt 2026-12-10T21:34:44Z (matches CURRENT.md 21:34 UTC) and head 1da575c. `gh run list` shows run 48651818452 (push) and run 48651826392 (pull request) on 1da575c, both success on attempt 1, so "green CI first try" is true.
- The six rows are in main. `git merge-base --is-ancestor <c> origin/main` passes for 7220ee0, ed81f47, 2413bb7, 253d5c8, 0370eb7, 567d7a3, fdb698f, a4df917, 31e0dc4, b04e9bd, 9b59f5a, 963d994, 1b287c9, fa6562e and 1da575c.
- P01: the report supports the row. 36.56 + 103.44 = 140.00; 86.20 + 2.60 = 88.80; 88.80 + 14.64 = 103.44; 53 subagents. The window (16:28:48Z to 24:00Z), the dry-run-only closeout and the window-end judgement are all in the row.
- P11 and CURRENT.md: worktree s2 (fix/s2) holds S2-spec.md and S2-spec-review-1 to -3.md, as stated.
- P24: the flaw is real. At .claude/hooks/docs-sync.mjs:111 and :112, lastTouch(metrics.jsonl) runs `git log -1 -- path`. History simplification drops a merge that is TREESAME to its second parent, so after a records pull request merges, lastTouch is the records commit and not the merge. The new merge then appears in `git log --merges <that>..HEAD`. Every records pull request adds another merge, so on main (process.json integrationBranch is "main") the check can never go quiet.
- Checks: `node scripts/check-tasks.mjs` exits 0 with 49 tasks (it warns 4 in progress against a limit of 3; that warning predates this commit). `corepack pnpm tasks` reports "TASKS.md: 49 tasks (no change)" and `git status --short` stays empty. `corepack pnpm check:docs` exits 0. `node scripts/validate-code-map.mjs` exits 0; its STALE SHA warning (c2aa477 against HEAD 64d4fb4) is expected, because the records commit sits after the mapped merge and touches no source.
- Code map: `startState` is exported at src/components/customers/loaded-version.ts:38 at HEAD and at c2aa477. _meta.json mappedSha is c2aa477c9b7b528c05f595213f418842c95b8838, the merge commit.
- Sensitive data: a grep of the 84 added lines for keys, tokens, JWTs, passwords, emails and phone numbers finds nothing. The P01 report names a Claude session id (634065c4-...) and local paths (C:\ClaudeCode\..., ~\.claude\...). These are not secrets, contain no user name or caller data, and are fine in git. The repo URL in P08 was already there.
- Style: no en or em dash in any added line (checked by code point). The middle dots in the quoted RUN-LOG heading are not dashes.
