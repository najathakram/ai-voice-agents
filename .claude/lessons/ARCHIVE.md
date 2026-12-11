# Lessons archive

Entries moved out of LESSONS.md whole and verbatim when the register hits its cap. Archived 2026-12-11: L-002 (0 citations outside the register, guarded by tests/unit/route-access.test.ts); L-024 (0 citations, guarded by tests/e2e/refresh.spec.ts); L-030 (0 citations, guarded by scripts/test-process-gate.sh).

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

Archived 2026-12-11 (S6 CI round): L-023 and L-031 (0 citations outside the register; guarded by SWARM.md gates and by playwright.config.ts plus ci.yml).

## L-023 process: parallel builders verify only their own tests; the full suite runs once on the merged tree
- Symptom: four builders each running the full browser suite saturated the machine, produced timeouts unrelated to their changes, and one builder raised timeouts to cope; a merge then broke nine tests no builder could have seen.
- Lesson: a builder that changes the schema gets its own database; others share. Each runs its own specs; the lead runs every gate once after merging, on a quiet machine, and fixes merge-only breaks there.
- Guard: SWARM.md gates; verification record in commit 38f6202.

## L-031 testing: the suite is green only in the browser CI uses
- Symptom: the browser suite passed locally in Edge and the first CI run failed 4 tests in the pinned Chromium: a scripted play() was blocked without a click, a contrast check caught a message mid-fade, and a list test lost its row to other specs.
- Lesson: local green in another browser is not evidence. CI is the judge of the full suite; tests must not depend on a browser's autoplay policy, must check contrast on the settled screen, and must find their own rows by a value they own.
- Guard: playwright.config.ts launch flag; animation wait in tests/e2e/helpers.ts; .github/workflows/ci.yml on every pull request.
