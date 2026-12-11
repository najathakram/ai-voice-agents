# Code map changelog (newest first; at most 30 entries, 40 KB)

- **2026-12-11** S8 installable app: app/manifest.ts (oiee), public/sw.js (static-only cache, /offline fallback), components/pwa (install store, install item, offline bar in (app) layout), /sw.js and /offline public, scripts/render-icons.mjs. Area file pwa.md.
- **2026-12-10** Cleanup (P27, P28): removed unused phonic and next-themes; added money, redact-addresses, html-escape, strict-fake, CI job guards (audit gate, migration immutability, test tamper report). Rows in core.md.
- **2026-12-10** P24: scripts/lib/unmeasured-merges.mjs (+ .d.mts); docs-sync metrics check skips a merge that adds its own metrics row (numstat, one git log); a load or run failure of the merge check is reported as a problem (exit 2).
- **2026-12-10** scripts/test-process-gate.sh (pnpm test:gate): 28 cases for hooks and process scripts in a throwaway clone.
- **2026-12-10** Process gate hardening: repoRoot() in scripts/lib/tasks.mjs, unpushed-work lines in resume scan, shell-independent hook commands, status rule limited to product code.
- **2026-12-10** Process gate: resume scan, task ledger check, metrics recorder, git hooks, briefs moved to factory/briefs. Row in core.md.
- **2026-12-09** Customers bug batch 1 merged (versions, merged numbers, search, consent); Today failure toasts sticky. Rows in core.md.
- **2026-12-09** Audit bug batch 1 (Today, shell): calls group/search/recording modules, refresh component, session and redirect helpers, root pages; docs gate (validators, Stop hook). Rows in core.md.
- **2026-12-09** Refreshed to 38f6202: new area files scheduling.md, measurement.md, google.md; INDEX row detail moved to core.md. Added scripts/validate-code-map.mjs to `pnpm check:docs` and a Stop hook that blocks when source changed after the mapped sha.
- **2026-12-10** Recording player applies a renewed link that comes back identical (no signature change). Map stamped to f866467.
- **2026-12-10** Task list gains does, estimate, eta; scripts/tasks-board.mjs writes factory/TASKS.md; resume calls out overdue tasks.
- **2026-12-10** Task triggers: tasks-trigger.mjs (PostToolUse, UserPromptSubmit), Stop rule 5, check-tasks --overdue, tasks.yml; tasks-board exports renderBoard, syncBoard.
- **2026-12-10** Unattended runs: AUTOPILOT.md, next-task.mjs, autopilot.mjs (lock), nextTask() in lib/tasks.mjs; owner column: group and owner rows are never picked.
- **2026-12-10** CI split: job verify keeps the non-browser checks; job e2e runs one runner per Playwright project (desktop, mobile). Map stamped to 73bd445.
- **2026-12-10** queue-toast: pause is a stable callback (no signature change). CI job e2e caches the Playwright browser (actions/cache).
- **2026-12-10** Customers: completeNextStep and lead_complete_next_step take the text and due date the screen showed; loaded-version gains startState (a draft keeps its loaded version).
- **2026-12-10** c2aa477: customers startState entry; mappedSha at the merge of pull request 1.
- **2026-12-10** 1f9edaa: unmeasured-merges and docs-sync strip GIT_* from git children; pre-push and test-process-gate.sh clear GIT_* (L-037).
