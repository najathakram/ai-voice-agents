# Lessons learned (ai-receptionist)
Generalizable rules this project paid for. Cap 40 active entries / 40 KB. Format: Symptom / Root cause / Lesson / Guard.

## L-001 tooling: shadcn CLI can rewrite imports to a bogus package
- Symptom: generated components imported `cn` from "cn" and package.json gained an unrelated `cn` npm package; globals.css gained a .dark block.
- Root cause: shadcn@4.24.1 resolved the utils alias wrongly for this layout.
- Lesson: after every `shadcn add`, diff package.json, globals.css and the import lines before accepting.
- Guard: typecheck fails on the missing export; review the package.json diff.

## L-002 security: route prefixes must end at a path boundary
- Symptom: public `/api/health` also matched `/api/healthz-admin`.
- Root cause: `startsWith("/api/health")` without a boundary.
- Lesson: public paths are exact matches or slash-terminated prefixes, never bare prefixes.
- Guard: tests/unit/route-access.test.ts boundary cases.

## L-003 domain: svix@2.11 Webhook.verify returns undefined
- Symptom: every verified webhook was rejected as `invalid_envelope`.
- Root cause: verify() only returns the parsed body when asked to parse; the code trusted its return value.
- Lesson: verify the signature, then JSON.parse the same raw string yourself; test with a real signed round trip, never a mocked verifier.
- Guard: tests/integration/phonic-ingest.test.ts signs with svix and asserts the inbox row.

## L-004 ui: flex children need min-w-0 next to a fixed sidebar
- Symptom: 240 px horizontal overflow at 768 px (the sidebar width).
- Root cause: SidebarInset is a flex item with min-width:auto, so it never shrinks below its content.
- Lesson: any flex/grid child that holds tables or nowrap text gets `min-w-0`.
- Guard: tests/e2e/screenshots.spec.ts asserts zero overflow at 360-1440.

## L-005 testing: streamed pages cannot return 404 after the shell flushes
- Symptom: `notFound()` for a cross-tenant call returned HTTP 200.
- Root cause: with Cache Components/PPR the 200 status is committed before the Suspense boundary resolves.
- Lesson: assert on rendered content (no foreign data, non-disclosing not-found copy, noindex), not on status, for streamed routes.
- Guard: tests/e2e/calls.spec.ts cross-tenant test.

## L-006 testing: parallel Playwright projects must not share mutable rows
- Symptom: desktop follow-up click timed out after the mobile project toggled the same call.
- Lesson: give each project its own seeded record for any test that writes.
- Guard: global-setup writes aCallIds per project.

## L-007 tooling: Windows host quirks
- Docker Desktop crash loop on undeletable stale AF_UNIX socket reparse points: stop Docker, rename the folder aside (run, docker-secrets-engine), restart; never factory-reset.
- Vitest aliases on Windows need fileURLToPath, not URL.pathname ("/C:/...").
- Playwright pinned Chromium may be missing or blocked from launching; PW_CHANNEL=msedge uses the installed browser locally. CI uses the pinned build.
- Next 16 with cacheComponents rejects `export const runtime`; Node is already the default.

## L-008 testing: privileged-role assertions must be scoped to the test's own rows
- Symptom: pgTAP passed on a fresh DB, failed after E2E/seed data existed (admin saw 19 tenants, turns 82).
- Root cause: count(*) under service/admin roles sees every row in the shared local DB.
- Lesson: under RLS-limited roles a global count IS the isolation assertion; under privileged roles always filter by the test's own ids.
- Guard: 001/002 pgTAP scoped counts; verify chain runs pgTAP after integration/E2E.

## L-009 security: validate a redirect target AFTER URL normalization
- Symptom: `/.//evil.com` (and `..`, `%2e` variants) passed safeRedirectPath and became `Location: //evil.com`.
- Root cause: checks ran on the raw string; WHATWG URL normalization then produced a protocol-relative path.
- Lesson: re-check the normalized output (must start with one "/", never "//" or "/\"), and reject dot segments outright.
- Guard: tests/unit/safe-redirect.test.ts normalization cases.

## L-010 security: an audit row must be in the same transaction as the change it records
- Symptom: column UPDATE grant let members change follow-up via PostgREST with no audit; the app's separate audit insert was unchecked.
- Lesson: audited writes go through one SECURITY DEFINER RPC (check membership, update, insert audit); clients get SELECT only. Dead-lettered payloads are scrubbed and redelivery requeues them.
- Guard: supabase/tests/database/003_security_hardening.test.sql; integration RPC + audit assertions.

## L-011 tooling: never use sed with a delimiter that appears in the replacement
- Symptom: a README line lost its comment and a stray file named "rites .env.local ..." appeared in the repo root.
- Root cause: `s#...#... # writes ...#`: the "#" in the text ended the command early and sed read "w" as its write-to-file flag.
- Lesson: for prose and docs edits use the Edit tool, not sed; if sed is unavoidable, pick a delimiter absent from both sides.
- Guard: `git status` before every commit; unexpected untracked files are investigated, never ignored.

## L-012 process: branch work lives in a git worktree, and its builders must be able to enter it
- Symptom: the guard hook refused a branch switch in the shared checkout; then a builder agent stopped without building because it was boxed into its own empty worktree (no node_modules, no .env.local).
- Root cause: the shared checkout stays on main by design, and this repo's agent definitions set `isolation: worktree`, which gives each agent a private tree it cannot leave.
- Lesson: create one worktree per feature branch (`git worktree add -b <branch> .claude/worktrees/<slug> HEAD`), install and copy `.env.local` there once, and spawn sequential builders without worktree isolation, pointed at that path. Never override the guard.
- Guard: the brief names the worktree path; the lead checks `git worktree list` and `git status --short` in it after every builder.

## L-013 tooling: run the pinned pnpm through corepack
- Symptom: `pnpm install` failed with "install the required pnpm version" (host has 9.x, the repo pins 10.34.9).
- Lesson: every command in briefs, docs and gates is `corepack pnpm ...`; a bare `pnpm` in a brief is a defect.
- Guard: brief template line; CI uses the packageManager pin.

## L-014 testing: an overflow check is not a layout check; open the screenshots
- Symptom: at 768 px the Today tabs wrapped onto two lines and the Search button sat on top of the input, while the "no horizontal overflow" test passed at all six widths.
- Root cause: `sm:` and `md:` breakpoints follow the viewport, but the sidebar takes 240 px of it, so the content column at 768 px is narrower than a phone in landscape.
- Lesson: choose breakpoints from the content width that is left after the shell; the lead opens the evidence screenshots at every width before sign-off; any layout defect found by eye gets its own geometric assertion.
- Guard: tests/e2e/screenshots.spec.ts asserts tab height and input/button edges at 768 px.

## L-015 testing: a live region must exist before its text does
- Symptom: review found the toast's `role="status"` on an element that mounted already holding its text, so screen readers could miss "Marked done." and the failed-save message.
- Lesson: one always-mounted `role="status"` wrapper per screen; messages are rendered into it. Never put the role on the element that appears and disappears.
- Guard: tests/e2e/today.spec.ts finds the status region when empty and asserts focus never falls to `<body>` after Undo or Dismiss.

## L-016 domain: an undoable bulk move records what it moved, and undo runs in reverse order only
- Symptom: review found that merging A into B, then B into C, then undoing out of order put A's calls and jobs on B; history written between merge and undo stayed on the wrong customer.
- Root cause: undo replayed the recorded ids wherever those rows were now, with no check that they still sat on the merge target, and rows created after the merge were not in the record.
- Lesson: an undo for a move (merge, reassign, reschedule) refuses unless the target is still in the state the move left it, moves only rows still on that target, and carries along rows that hang off a moved parent. Test the stacked case and the "something happened in between" case, not only the round trip.
- Guard: supabase/tests/database/004_customers.test.sql (stacked merge, later history, `merge_order`).

## L-017 domain: every function that locks two related rows takes them in one order
- Symptom: merge (contact, then jobs) against a stage change (job, then contact) deadlocked under 20 parallel rounds; a call linked during a merge landed on the merged-away contact.
- Lesson: lock the parent first everywhere (`private.lock_lead`), re-check after locking that the row is still what was read, and prove it with a parallel-rounds integration test that failed before the fix.
- Guard: tests/integration/customers.test.ts (merge versus link, merge versus stage, 20 rounds each).

## L-018 testing: focus needs a visible target, and a dialog opened from code needs its own way back
- Symptom: keyboard tests found focus on `<body>` after Escape in a dialog opened without a Radix Trigger, and (intermittently) after opening a customer on a phone while the pane was still `visibility: hidden` from `autoAlpha`.
- Lesson: dialogs opened programmatically set `onCloseAutoFocus` to the control that opened them; anything that receives focus is animated with opacity and transform only, never `autoAlpha` or `visibility`.
- Guard: tests/e2e/customers.spec.ts keyboard path asserts `document.activeElement` is never `<body>`.
