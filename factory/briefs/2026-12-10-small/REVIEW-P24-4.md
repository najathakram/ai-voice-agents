VERDICT: PASS

# Review 4 of P24 (fix round 3: GIT_* environment leak)

Reviewer: independent, read only. Worktree product-build, branch feat/product-build at 13e2399, fix round 3 uncommitted.

Safety rules kept:
- No GIT_* variable was ever pointed at this repository.
- The pre-push hook was not run.
- Every hook-like proof used throwaway repositories in the scratchpad or os.tmpdir().

## Why reviews 1 to 3 missed this (one line for the run log)
The reviews ran every test from an ordinary shell and never inside a git hook. Review 1 noted an inherited GIT_DIR only as a "low" test-isolation item, and reviews 2 and 3 did not carry it forward or test it.

## Findings, most severe first

### 1. The incident path itself has no failing test (medium, not a FAIL)
- The decoy test (tests/unit/unmeasured-merges.test.ts, "ignores a GIT_DIR inherited from a git hook") guards only the library's `runGit`.
- The damage came from the test file's own `git` helper (line 14), which does the writing. Its `cleanEnv` is copied from process.env at import time (lines 10-11). Setting GIT_DIR later in a test cannot exercise it.
- The hook's strip (docs-sync.mjs:34-35, 47, 56) has no test either. I proved it by hand (below).
- Removing `env: cleanEnv` from the helper or the hook would pass every test, until the next pre-push run.
- Smallest fix, which also protects every future test: strip GIT_* before vitest starts. In .githooks/pre-push, before `corepack pnpm test`, add:
  `for v in $(env | sed -n 's/^\(GIT_[A-Za-z_]*\)=.*/\1/p'); do unset "$v"; done`
  Alternatively, delete them in a vitest `setupFiles` entry for the unit project.
- Optional: extend the hook test to spawn the hook with `GIT_DIR` set to a decoy and expect it to still report "Merge feat".

### 2. scripts/test-process-gate.sh would hit the real repository if run from inside a git hook (low, outside P24)
- It does `cd "$T/c"` and then plain `git` commands, and unsets only CLAUDE_PROJECT_DIR (line 9).
- With an inherited GIT_DIR, its commits, `branch -M` and `config core.hooksPath` would land in the outer repository.
- Today it runs only by hand (`pnpm test:gate`), never from a hook.
- Fix: the same unset loop at its top.

### 3. Other git children in scripts/ and .claude/hooks/ inherit the environment, which is correct for them (no fix)
- They are: scripts/lib/tasks.mjs:49, record-run.mjs:17, resume.mjs:16, validate-code-map.mjs:232, and .claude/hooks/tasks-trigger.mjs:18.
- Each acts on the repository it is running in. Under a git hook, an inherited GIT_DIR names that same repository, so honouring it is right.
- No file under tests/ other than unmeasured-merges.test.ts spawns git. tests/support/owner-sql.ts spawns docker only. No test imports those scripts.

## The questions asked
- Every child process in the change gets the stripped environment:
  - library `runGit` (unmeasured-merges.mjs:8, `env: cleanEnv()`);
  - hook `topOf` and `git` (docs-sync.mjs:47 and :56);
  - test helper (test line 14);
  - hook spawn (test line 126, `{ ...cleanEnv, CLAUDE_PROJECT_DIR }`);
  - decoy helper `dg` (test line 133).
  - The grep for execFile, spawn and exec found no other git child in the change.
- Should the hook honour GIT_DIR? No. Stripping is right:
  - Claude Code sets CLAUDE_PROJECT_DIR for hooks, not GIT_DIR. GIT_DIR would appear only if Claude itself was launched from inside a git hook. Then it names the repository of that hook, possibly with a temporary GIT_INDEX_FILE, and the docs check means to read the committed history of `root`, which it picks itself (CLAUDE_PROJECT_DIR, then the top level of cwd).
  - Proof in a scratch clone on main, with an unmeasured merge 72d6bf0 and `GIT_DIR=<throwaway empty repo>/.git`:
    - new hook: exit 2, "1 merge(s) without a measured row, e.g. 72d6bf0";
    - round-2 hook (13e2399): exit 0, so it was silently reading the decoy.
    - The decoy stayed untouched: 0 commits, core.bare false.
  - The only setup the strip changes for the worse is a work tree with no .git entry that relies on GIT_DIR, as in the bare "dotfiles" pattern. There the hook now exits 0 (fails open). That is acceptable, because this project does not use it.
- Does the decoy test truly fail without the fix? Yes, for the library. In throwaway repositories, with GIT_DIR pointing at an empty decoy:
  - a copy of the library with `env: cleanEnv()` removed returned `[]`;
  - the real library returned `["Merge feat"]`, which the test expects.
  - Script: scratchpad p24/r4decoy.mjs.
- Records:
  - L-037 and its digest line are accurate. The lesson says "any test, script or hook that runs git against another repository", which matches finding 3.
  - check:docs: 37/40 lessons, 21.6/40 KB, nextId 38.
  - P24-report.md "Fix round 3" matches the change.

## What I ran (exit codes) and proof that nothing moved
Before:
- `git status --short` showed the 7 modified files listed in the report.
- `git log --oneline -2`: 13e2399, 95d9651.
- `git -C /c/ClaudeCode/ai-voice-agents status -sb`: `## main...origin/main`.
- core.bare false; 94 commits reachable from all refs; branch list saved.

Gates:
- `vitest run --project unit tests/unit/unmeasured-merges.test.ts`: exit 0, 11/11.
- `corepack pnpm test`: exit 0, 350 passed.
- `corepack pnpm lint`: exit 0.
- `corepack pnpm typecheck`: exit 0.
- `corepack pnpm check:docs`: exit 0.

After:
- Same 7 modified files.
- Same `git log` (13e2399, 95d9651).
- `## main...origin/main`, main HEAD 95d9651, core.bare false, 94 commits.
- Branch list identical to the saved one (`diff` empty).

No repository file was changed apart from this report.
