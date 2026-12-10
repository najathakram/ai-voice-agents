# Swarm rules (2026-12-09, parallel fix run)

Several builders run at the same time, each in its OWN git worktree with its OWN local Supabase stack.
Never touch another worktree, another stack, or the shared stack `ai-receptionist` (ports 543xx, used by
product-build).

| Worktree (under C:\ClaudeCode\ai-voice-agents\.claude\worktrees\) | Branch | Supabase project_id | Ports | E2E_PORT |
|---|---|---|---|---|
| s2 | fix/s2 | ai-receptionist-s2 | 544xx | 3101 |
| m | fix/bugs-customers | ai-receptionist-m | 545xx | 3102 |
| polish | fix/bugs-today | ai-receptionist-polish | 546xx | 3103 |

Already done by the lead: branch at the merged build 38f6202 (m and polish; s2 is on its own line), `node_modules` installed, `supabase/config.jsonc`
project_id and ports changed, `.env.local` pointed at your ports. Those two files are local setup:
never stage, revert or "fix" them.

Start your stack from your worktree: `corepack pnpm exec supabase start -x studio,imgproxy,vector,logflare,edge-runtime`
(drop a name from `-x` only if the CLI rejects it), then `corepack pnpm exec supabase db reset` and the repo's seed
steps. Always export `E2E_PORT=<yours>` and `PW_CHANNEL=msedge`, and run Playwright with `--trace off`.
The machine is shared by four builders: run the FULL E2E suite once at the end, not repeatedly; if a test times out,
re-run that spec alone before calling it a defect, and say which you did. Stop your stack (`supabase stop`) when done.

Do not commit, stash, push or switch branches; do not run `git add -A`; do not edit `.claude/`. The lead verifies
and commits each worktree. Report changed files exactly.
