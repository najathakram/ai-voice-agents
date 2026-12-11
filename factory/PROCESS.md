# How we work (binding)

Owner's standing order, 2026-12-10: these methods stay, and they improve without asking. The lead may change
any rule here, any hook and any script when a measured row in `factory/metrics.jsonl` supports it, and records
the change with `record-run.mjs --retro`. Allowed by the owner since 2026-12-10: pushing branches and
opening pull requests; a merge to main only with CI green and its review passed. Still needs the owner: deleting
worktrees or branches, spending money, live services, production. Never weakened: permissions, the guard hook,
security rules, and any gate that has caught a real defect.

## 1. One list
Every row says what the task will do (`does`), how long it should take (`estimate`) and when (`eta`: a date, or
`owner` when it waits on the owner). `pnpm tasks` checks the list and writes the readable board,
`factory/TASKS.md`; a commit is refused when the board is older than the list or a row lacks these fields. The
session-start scan calls out every task whose date has passed: do it, or move the date and say why in the row.
`factory/TASKS.csv` is the only task list. Every job, review finding, half-done branch and idea is a row before
work starts. `factory/CURRENT.md` says where things stand; handoff cards are optional summaries. Briefs live in
`factory/briefs/` (in git). Nothing that matters lives only in a chat or outside git.

## 2. Every session starts the same way, on any account
The SessionStart hook runs `scripts/resume.mjs`. It lists uncommitted work in every worktree, unmerged
branches, open tasks, and whether a process review is due. The lead deals with uncommitted and unmerged work
first: verify it against its brief, then commit it, or write down why it waits. Switching Claude accounts loses
nothing, because the scan reads the repository, not a conversation. Before switching: commit, and update
`factory/CURRENT.md`. Lead sessions open in the integration worktree named in `factory/process.json`.

## 3. The slice loop
1. Row in TASKS.csv. Reuse check first (official SDKs, existing packages, GitHub) and written into the brief.
   Reuse gate (2026-12-11): anything over about 200 lines first names, in its brief, the managed service, the
   open-source project, the RouteFlow piece and the standard pattern that already solve it (for sync: a
   desired-state reconciler; for queues: Supabase Queues), and says why each was not used. The reviewer fails a
   brief without it. A panel's options always include "use what exists" as one option.
2. Risky logic (scheduling, billing, tenancy, sign-in): write the states and safety rules first, have them
   reviewed, write model tests (fast-check) from them, and only then build.
3. Brief from `factory/templates/BRIEF.md`. One builder per set of files, explicit model and effort.
4. Builders run only affected tests (`pnpm test:changed`, `pnpm test:e2e:changed`) and never commit.
5. Independent review on Opus. A failed review becomes a fix brief, not a patch by the lead.
6. Lead commits by path, merges, then one full check. CI is the full check once pushing is allowed.
7. `node scripts/record-run.mjs` with the measured numbers. The Stop hook asks for it after every merge.

## 4. What enforces it
| Rule | Enforced by |
|---|---|
| Task list is valid, work in progress is limited | `scripts/check-tasks.mjs` in pre-commit, `pnpm check`, CI |
| The board follows the list with no manual step | PostToolUse trigger `.claude/hooks/tasks-trigger.mjs`; pre-commit stages the board |
| Every request is weighed against the list | UserPromptSubmit trigger (one line: counts, overdue, "a row before it starts") |
| Work never lands without its task row | Stop hook rule 5 (code or tests committed after the last task-list change) |
| Dates are watched with no session open | `.github/workflows/tasks.yml`, daily and on every list change (daily run starts once on main) |
| Work goes on with nobody watching | Scheduled task `voice-agents-next-task` (every 4 hours) follows `factory/AUTOPILOT.md`; `scripts/next-task.mjs` picks; `scripts/autopilot.mjs` allows one run at a time |
| Docs, lessons and status follow the code | Stop hook `.claude/hooks/docs-sync.mjs`, `pnpm check:docs` |
| Nothing half-done is forgotten | SessionStart hook `scripts/resume.mjs` |
| No secrets or local config committed | `.githooks/pre-commit` |
| Right repository, green build before a push | `.githooks/pre-push` |
| Every merge is measured | Stop hook (merge without a metrics row) |
| The gate itself keeps working | `pnpm test:gate` (hooks and scripts proven in a throwaway clone) after any change to them |
| Full suite on clean machines | `.github/workflows/ci.yml` (not yet proven: nothing has been pushed) |

## 5. Cost rules
One slice per lead session. Reports go to files; chat gets one message when something lands or needs a
decision. Sonnet builds, Opus rules and reviews, Haiku does mechanics. One local database stack unless two
builders truly need two. A new worktree installs with `pnpm install --frozen-lockfile`: packages link from the one
store on this machine, with no download and no extra disk (`.npmrc`). Remove a worktree when its branch merges. Full suites run once per merge, never per builder. Check plan usage at session start
and at each merge; at 85% context or 90% weekly: commit, update CURRENT.md, stop.

## 6. Improve (automatic)
`resume.mjs` reads `factory/metrics.jsonl`. After every 10 runs it prints PROCESS REVIEW DUE: the lead reads
the rows, changes the one rule with the best evidence, proves the change with its own check, and records a
retro row. A task with 2 failed reviews on the same design, or past twice its estimate, triggers a rework
alert (was 3 rounds until 2026-12-11): stop coding it and take the design to an architect panel. Process
tooling changes wait unless they block a merge.
A lesson goes into `.claude/lessons/` for every surprise.
