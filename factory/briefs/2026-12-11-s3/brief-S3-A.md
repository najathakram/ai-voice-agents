role: builder
Item S3-A, decision `factory/briefs/2026-12-11-s3/decision.md`. Files (only these): `supabase/migrations/20261212000300_receptionist.sql`, `supabase/tests/database/009_receptionist.test.sql`, `src/modules/calls/process.ts` (call `link_conversation_artifacts_service` right after `link_call_contact`, process.ts:96 @C, about 4 lines), `tests/integration/receptionist-link.test.ts`. Build exactly the "Migration contents" and "Storage" sections; RULES.md:27-30 function pattern, L-010, L-017 (lock the tenant's draft row first), L-035. Touch no table P26's 0700 alters. Make the Brief A tests under "Failing tests" pass (pgTAP and integration run in CI; write them so they can fail).

Read the full decision first: Commit 0, Decision, Failing tests (Brief A list).
