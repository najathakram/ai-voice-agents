# Brief P24: the stop check and merges that carry their own measured row

Builder: Sonnet, medium. Spawn as: `general-purpose`. Reviewer: a fresh Opus agent, medium, read only.
Worktree: `C:\ClaudeCode\ai-voice-agents\.claude\worktrees\product-build` (branch `feat/product-build`, level with main at 95d9651).

## The defect (seen twice on 2026-12-10)
`.claude/hooks/docs-sync.mjs` (the block that starts at `const metricsPath`) lists every merge commit newer than the
last commit that touched `factory/metrics.jsonl` and reports "merge(s) without a measured row". A pull request that
carries the row for its own work is itself merged with a merge commit, and that merge commit is newer than the
commit that wrote the row. So the check fires after every merge, for ever: it fired for c2aa477 until pull request 2
merged, and now fires for 95d9651, the merge of the pull request that carried the row.

## The rule to implement
A merge commit M is measured when the commits it brought in changed `factory/metrics.jsonl`, that is when the file
differs between M's first parent and M (`git diff --quiet M^1 M -- factory/metrics.jsonl` exits 1). Only merges for
which that is false, and which are newer than the last change to the file, are reported. Nothing else in the hook
changes: same message, same exit code, same condition that it runs only on the integration branch.

This must not weaken the check: a merge whose commits did not touch the metrics file is still reported, and a later
unrelated metrics commit still clears older merges exactly as today.

## Tests (must fail on today's hook, pass on the fix)
Put the decision in a small pure or git-backed function that a vitest unit test can call (look at how `scripts/lib/`
and `tests/unit/` are laid out and follow that; keep the hook a thin caller). Build a throwaway git repository in a
temp folder inside the test (never the real repository) and cover:
1. a merge whose branch added a metrics row: not reported (this one fails on today's code);
2. a merge whose branch did not touch the metrics file: reported;
3. two merges, the first without a row and the second with one: only the first is reported... unless today's rule
   (a later metrics change clears older merges) says otherwise. Read the current behaviour, keep it, and say in the
   report which way it goes and why;
4. no merges after the last metrics change: nothing reported.
Tests must clean up their temp folder and must not depend on the developer's git identity (set user.name and
user.email in the temp repository).

## Gates to run
`corepack pnpm lint`, `corepack pnpm typecheck`, `corepack pnpm test`, `corepack pnpm check:docs`. Then run the hook
itself in the worktree after `git switch` is NOT used: simulate with the function against the real repository and
show that 95d9651 and c2aa477 are both treated as measured.

## Records the builder updates
`.claude/code-map/` (the entry for the hook and any new file, plus one CHANGELOG line), one lesson in
`.claude/lessons/LESSONS.md` with its digest line and `_meta.json` (next id L-036): a check that looks for "a record
newer than the event" can never be satisfied when the record travels with the event. Do not touch
`factory/TASKS.csv`, `factory/CURRENT.md` or `factory/metrics.jsonl`; the lead does those.

## Limits
Do not commit, push, stash or switch branches. Do not change any other check in the hook, any workflow, or
`.claude/settings.json`. Plain words, no en or em dashes. Write `factory/briefs/2026-12-10-small/P24-report.md`
(what changed, the failing test output before the fix, gate results with exit codes, anything not done) and hand
back at most 120 words.

## Amendment 2026-12-10
A merge is measured only when the commits it brought in added more lines to factory/metrics.jsonl than they removed (numstat, first parent against the merge); deleting or rewriting rows does not count.
All candidate merges are read in one git log call.
Merges into main are merge commits only (squash and rebase merges switched off, main protected, owner decision 2026-12-10); only an admin push or a local fast-forward of main can bypass a merge commit, and the check does not see such a change.
