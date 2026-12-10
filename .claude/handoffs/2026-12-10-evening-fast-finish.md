# Handoff 2026-12-10 evening (replaces the process-and-autopilot card for "what next")

Open the next session IN `C:\ClaudeCode\ai-voice-agents\.claude\worktrees\product-build` (the folder itself, or the
hooks do not load: P17). Owner order, 2026-12-10 evening: finish all open work as fast as possible; run tasks in
parallel; the limit of three in progress is lifted for this push. Gates are unchanged.

## State
- `feat/product-build` pushed. CI green on 25f0e3e; check the run on the newest commit first.
- Docker's engine does not start on this machine (Docker Desktop opens, WSL distro `docker-desktop` stays
  Stopped; two restarts did nothing). The owner was asked to look at the Docker window. Until it runs, no database
  or browser test runs locally and CI (about 7 min) is the only judge.
- Agents are spawned as `general-purpose` with a model and effort (L-012); hand-backs at most 150 words.

## In flight when this was written
1. P04 fix brief 1 (`factory/briefs/2026-12-10-p04/FIX-brief-1.md`): a Sonnet-high builder was editing the customers
   migration, actions, job-card and tests (uncommitted). Next: read `REPORT-fix-1.md`, Opus-high review 2, prove
   the database tests fail without the fix (Docker, or a CI round), commit, CI green, then P08: merge pull
   request 1 and make `main` the integration branch (AUTOPILOT section 4; the owner already agreed).
2. P11: `S2-spec.md` is written and uncommitted in worktree `s2` (branch fix/s2). An Opus-high review writes
   `S2-spec-review-1.md` beside it. PASS: commit both on fix/s2, then step B (model tests, Sonnet high), then F1
   to F3 plus the lock order (visit, then staff; P19 deadlock, INV-12), then the fifth review. FAIL: fix the page.
   Spec question Q4 needs the owner: no backfill of calendar events when a calendar is connected later.
3. P23: the browser cache is in CI; compare three runs with 7 min 9 s, then close.

## Next wave (all have rows)
S3 and S4 each in its own worktree and branch, judged by its own pull request; P22 (hidden streamed copy, why);
P10; P15; P01; C01-UXWALK (needs a running app); S5 needs the owner and an architect panel first; S6 to S9 need
briefs. Owner-only: B01, H01, P21, E01.

## Traps
- Never spawn `qa-engineer`, `platform-engineer`, `product-ui` or `voice-engineer` for branch work: they isolate.
- Weekly usage went from 3% to 22% in one evening. Stop at 90%.

## Update, late evening
- P04 is DONE (fix c79516a, review 2 PASS, CI green after one rerun). P08: ask the owner, then merge pull request 1
  per AUTOPILOT section 4. Open note: strengthen the F2 browser test (check the refresh landed before Cancel).
- S2-spec.md failed page reviews 1 and 2; revision 2 was running. Next: review 3 (a fresh Opus-high reader), then
  commit the page and its reviews on fix/s2, then step B. All uncommitted in worktree `s2`.
- The scheduling deadlock (P19) reddened CI 3 times today; rerun the failed job, never weaken the test.
