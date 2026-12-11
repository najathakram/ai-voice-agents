# Lessons archive

Entries moved out of LESSONS.md whole and verbatim when the register hits its cap. Archived 2026-12-11: L-002 (0 citations outside the register, guarded by tests/unit/route-access.test.ts); L-024 (0 citations, guarded by tests/e2e/refresh.spec.ts).

## L-002 security: route prefixes must end at a path boundary
- Symptom: public `/api/health` also matched `/api/healthz-admin`.
- Root cause: `startsWith("/api/health")` without a boundary.
- Lesson: public paths are exact matches or slash-terminated prefixes, never bare prefixes.
- Guard: tests/unit/route-access.test.ts boundary cases.

## L-024 ui: pin an implicit selection before anything refreshes the page
- Symptom: Today showed the top card in the pane when no call was chosen; an automatic refresh after a new call arrived moved the pane to the new call, closed an open form, and Done then marked the wrong call.
- Lesson: whenever a screen refreshes itself, every selection it shows must be named in the URL (replace, no history entry); a refresh only re-renders what the URL names. Test with "new data arrives during an open form".
- Guard: tests/e2e/refresh.spec.ts (pane on A, form open, B arrives, refresh: still A).
