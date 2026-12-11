# Lessons archive

Entries moved out of LESSONS.md whole and verbatim when the register hits its cap. Archived 2026-12-11: L-002 (0 citations outside the register, guarded by tests/unit/route-access.test.ts).

## L-002 security: route prefixes must end at a path boundary
- Symptom: public `/api/health` also matched `/api/healthz-admin`.
- Root cause: `startsWith("/api/health")` without a boundary.
- Lesson: public paths are exact matches or slash-terminated prefixes, never bare prefixes.
- Guard: tests/unit/route-access.test.ts boundary cases.
