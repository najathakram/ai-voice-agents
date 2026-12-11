# Lessons archive

Entries moved out of LESSONS.md whole and verbatim when the register hits its cap. Archived 2026-12-11: L-002 (0 citations outside the register, guarded by tests/unit/route-access.test.ts); L-024 (0 citations, guarded by tests/e2e/refresh.spec.ts); L-030 (0 citations, guarded by scripts/test-process-gate.sh); L-004 (1 citation, guarded by tests/e2e/screenshots.spec.ts) and L-009 (1 citation, guarded by tests/unit/safe-redirect.test.ts), for S5's L-046 and L-047 (L-044 and L-045 are S4's); L-029 (guarded by the .npmrc comment and PROCESS.md section 5), for P26's L-048.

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

## L-004 ui: flex children need min-w-0 next to a fixed sidebar
- Symptom: 240 px horizontal overflow at 768 px (the sidebar width).
- Root cause: SidebarInset is a flex item with min-width:auto, so it never shrinks below its content.
- Lesson: any flex/grid child that holds tables or nowrap text gets `min-w-0`.
- Guard: tests/e2e/screenshots.spec.ts asserts zero overflow at 360-1440.

## L-009 security: validate a redirect target AFTER URL normalization
- Symptom: `/.//evil.com` (and `..`, `%2e` variants) passed safeRedirectPath and became `Location: //evil.com`.
- Root cause: checks ran on the raw string; WHATWG URL normalization then produced a protocol-relative path.
- Lesson: re-check the normalized output (must start with one "/", never "//" or "/\"), and reject dot segments outright.
- Guard: tests/unit/safe-redirect.test.ts normalization cases.

## L-029 tooling: pnpm's global virtual store breaks this stack
- Symptom: with enable-global-virtual-store, packages are symlinked from outside the project; the Next build failed ("Could not find the Next.js package", files outside the workspace root are not compiled) and vitest could not resolve a dependency.
- Lesson: keep pnpm's default layout. Worktrees already share packages through the machine's one store (hard links, offline install). Measure an install-speed idea on build and unit tests before keeping it.
- Guard: comment in .npmrc; PROCESS.md section 5.

Archived 2026-12-11 (S6 merge): L-005 (guarded by tests/e2e/calls.spec.ts) and L-033 (guarded by the CI build step), among the least cited outside the register.

## L-005 testing: streamed pages cannot return 404 after the shell flushes
- Symptom: `notFound()` for a cross-tenant call returned HTTP 200.
- Root cause: with Cache Components/PPR the 200 status is committed before the Suspense boundary resolves.
- Lesson: assert on rendered content (no foreign data, non-disclosing not-found copy, noindex), not on status, for streamed routes.
- Guard: tests/e2e/calls.spec.ts cross-tenant test.

## L-033 testing: the browser suite runs the last build, not the working tree
- Symptom: a product fix looked ineffective for a whole run: Playwright starts `next start`, which serves the previous build.
- Lesson: after changing product code, run `pnpm build` before a local browser run. Repeating a test (`--repeat-each`) finds a flake that one green run hides.
- Guard: CI builds before the browser suite; this entry.

Archived 2026-12-11 (S6 pause race): L-040 (2 citations; guarded by the .gitignore negation).

## L-040 tooling: a data-folder ignore rule without a leading slash also hides source folders of the same name
- Symptom (S7, before commit): the new route src/app/api/jobs/recordings/route.ts was missing from `git status`; every gate passed because they read the disk, not the index.
- Root cause: `.gitignore` had `recordings/` (meant for local audio), which matches any folder named recordings at any depth.
- Lesson: before committing new files, run `git status --porcelain --ignored` and check that no new source path shows as `!!`; exempt a source folder with a narrow negation, never by weakening the data rule.
- Guard: `!src/app/api/jobs/recordings/` in .gitignore, right after the `recordings/` rule.
