# Handoff 2026-12-10 (lead session 634065c4; replaces the 2026-12-09 card)

Open the next session IN `C:\ClaudeCode\ai-voice-agents\.claude\worktrees\product-build`.
Weekly plan usage was 98% (resets 2026-12-14 08:00 UTC). At 90% or more: commit, push, stop.

## State
- `feat/product-build`: see `git log`; CI green on 845a55a (three jobs: verify, e2e desktop, e2e mobile). P09 is done;
  the picker gives the next task. P17 is still open: open the session in the worktree folder itself, or the hooks
  do not load. Pull request 1 into main is open:
  https://github.com/najathakram/ai-voice-agents/pull/1 (Auto-fix is off; only the owner can switch it on).
- `fix/s2` 51c031b, pushed, clean. Scheduling engine failed review 4; not accepted. It is behind the build branch.
- Task list: `factory/TASKS.csv` (47 rows), board `factory/TASKS.md`. `node scripts/next-task.mjs` names the task.
- Unattended runs: scheduled task `voice-agents-next-task`, every 4 hours from 2026-12-14, rules in
  `factory/AUTOPILOT.md`. No run has happened yet. Its cron ends 2026-12-31 (task P21).

## Owner decisions, 2026-12-10
Push, pull requests and CI are allowed. Unattended runs every 4 hours. They merge their own work on green CI
plus a passed independent review; money, sign-in, tenant isolation and schema changes wait for the owner.
Pull request 1 merges after P04 passes; then `integrationBranch` becomes `main` (AUTOPILOT section 4).

## Next, in order (the picker gives the same order)
1. P09 shard the browser suite. 2. P17 confirm the four hooks fire in a fresh session. 3. P04 re-review of the
customers version rule, then P08 merge pull request 1. 4. P01 cost record. 5. P11 scheduling spec and model
tests, P19, then C01-S2-P1 (`factory/briefs/2026-12-09-build-all/S2-fix-brief-4.md`, Order of work). 6. P10, P16, P22.

## Known traps
- Two tests failed once each in CI on commits with no product change: scheduling race answered `busy` (P19);
  Customers page had no title for a moment (P22, helper now rechecks; cause not found). CI can go red at random.
- Local browser runs serve the last build: `corepack pnpm build` after product edits (L-033). Use PW_CHANNEL=msedge.
- Hooks have only been run by hand and in `pnpm test:gate` (45 cases), never seen firing in a live session.
- Do not: stage `supabase/config.jsonc` or `.env*`; use `git add -A`, `git switch`, `git stash`; delete worktrees
  or branches without the owner; present fixture results as live.
