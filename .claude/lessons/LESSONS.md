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
