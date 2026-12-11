# Lessons archive

Entries moved out of LESSONS.md whole and verbatim when the register hits its cap. Archived 2026-12-11: L-002 (0 citations outside the register, guarded by tests/unit/route-access.test.ts); L-024 (0 citations, guarded by tests/e2e/refresh.spec.ts); L-030 (0 citations, guarded by scripts/test-process-gate.sh); L-029 (guarded by the .npmrc comment and PROCESS.md section 5).

## L-002 security: route prefixes must end at a path boundary
- Symptom: public `/api/health` also matched `/api/healthz-admin`.
- Root cause: `startsWith("/api/health")` without a boundary.
- Lesson: public paths are exact matches or slash-terminated prefixes, never bare prefixes.
- Guard: tests/unit/route-access.test.ts boundary cases.

## L-024 ui: pin an implicit selection before anything refreshes the page
- Symptom: Today showed the top card in the pane when no call was chosen; an automatic refresh after a new call arrived moved the pane to the new call, closed an open form, and Done then marked the wrong call.
- Lesson: whenever a screen refreshes itself, every selection it shows must be named in the URL (replace, no history entry); a refresh only re-renders what the URL names. Test with "new data arrives during an open form".
- Guard: tests/e2e/refresh.spec.ts (pane on A, form open, B arrives, refresh: still A).

## L-030 tooling: a hook finds its own repository and is proven in a clone
- Symptom: the new hooks depended on a shell variable and on being run from the repository root; from a subfolder or another shell they did nothing, silently. The work branch that most needed the commit guard had no hooks at all.
- Lesson: a hook or process script resolves its root itself (project folder, else git top level), is written so no shell has to expand anything, and fails loudly or not at all by design. Prove every change to the gate in a throwaway clone, and sync the gate into every long-lived branch the day it lands.
- Guard: scripts/test-process-gate.sh (pnpm test:gate); repoRoot() in scripts/lib/tasks.mjs.

## L-029 tooling: pnpm's global virtual store breaks this stack
- Symptom: with enable-global-virtual-store, packages are symlinked from outside the project; the Next build failed ("Could not find the Next.js package", files outside the workspace root are not compiled) and vitest could not resolve a dependency.
- Lesson: keep pnpm's default layout. Worktrees already share packages through the machine's one store (hard links, offline install). Measure an install-speed idea on build and unit tests before keeping it.
- Guard: comment in .npmrc; PROCESS.md section 5.
