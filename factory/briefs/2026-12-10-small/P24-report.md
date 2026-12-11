# P24 report

Changed: scripts/lib/unmeasured-merges.mjs (new, unmeasuredMerges(root, file)), scripts/lib/unmeasured-merges.d.mts (types for the test), tests/unit/unmeasured-merges.test.ts (6 tests, temp repos with their own identity, removed after each test), .claude/hooks/docs-sync.mjs (metrics block now calls the function, plus an import and a header line), code map core.md row and CHANGELOG line, lesson L-036 with digest line and _meta.json (activeCount 36, nextId 37).

Failed first (today's rule, no exclusion): "does not report a merge whose branch added a metrics row": expected [ '5852d05 Merge two' ] style result, that is the merge was returned instead of []. 3 of 6 tests failed before the fix, all 6 pass after.

Test 3 (two merges): today's rule is kept. A later metrics row clears older merges only when it is a descendant of them (branch forked after the first merge) or a direct commit on main. A merge that was forked before a plain merge and carried a row does not clear the plain merge, which stays reported (test 5).

Gates: lint 0, typecheck 0, test 0 (345 passed), check:docs 0 (warnings already present: mappedSha stale, 4 tasks in progress).
Real repository: git diff --quiet M^1 M -- factory/metrics.jsonl exits 1 for both 95d9651 and c2aa477, unmeasuredMerges(".") returns [], hook exits 0.

Not done: mappedSha not bumped (no commit yet).

## Fix round 1
Rule changed (review finding 1 and 2): measured means added lines greater than removed in the numstat of the merge against its first parent, read for all merges in one git log (--full-history --sparse --diff-merges=first-parent --numstat); two git processes in total. unmeasuredMerges takes an optional git runner so a test counts calls.
New tests (9 in all, the six kept): branch only deletes a row, branch only rewrites a row (both reported), call count at most 2 for four merges. The delete and rewrite tests fail on the earlier rule; the call-count test only counts through the injected runner, so it guards the new code, not the old.
Hook: the library now loads with a dynamic import in try/catch; if it cannot load, only the merge check is skipped. Header line says merges into main must be merge commits.
Finding 3 (merge main into the branch, then fast-forward): cannot be detected from the graph, it looks the same as a branch that carried a row. The hook does not try; the rule is stated in the hook header and the brief amendment. Octopus merges and the git-hook isolation of tests (finding 4) not changed.
L-036 text and code map row updated.

## Fix round 2
Hook: a load or run failure of the merge check is now pushed to the problems list (exit 2, message "The merge check could not run (<error>)"). Test added: the hook is copied into a temp repository without the library and must exit 2 with that message. Test describe has a 30 s timeout. Brief amendment and hook header now say merges into main are merge commits only (owner decision 2026-12-10).

## Fix round 3
Cause of the leak: a git hook sets GIT_DIR; child git inherited it and -C does not override it. Fix: every git child in the test file, the library runGit and the hook's git calls get an env with all GIT_* removed. Guard test (decoy repository with GIT_DIR pointing at it): fails with "expected [] to deeply equal ['Merge feat']" when the library passes process.env, passes now. Proof under a fake hook environment: GIT_DIR=<second throwaway repo>/.git with the whole file: 11 passed, the second repo unchanged (one commit, same refs and config). Lesson L-037 added.
