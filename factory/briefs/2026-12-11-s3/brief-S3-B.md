role: builder
Item S3-B, decision `factory/briefs/2026-12-11-s3/decision.md`. Files (only these): `src/server/tool-auth.ts`, `src/server/tool-handler.ts` (auth, Zod, `lang` and sticky rule, idempotency record, 4.5 s budget, uniform answers, no payload logging), `src/lib/route-access.ts` (add `"/api/tools/"`), `src/modules/receptionist/{i18n,lookup,say}.ts`, `src/modules/pricing/evaluate.ts`, `src/app/api/tools/{knowledge,pricing,lead,callback,emergency}/route.ts`, `tests/unit/{tool-auth,route-access,pricing-evaluate,receptionist-say,receptionist-i18n,receptionist-lookup}.test.ts`, `tests/integration/tools.test.ts`. Read the migration's RPC names from `types.ts`; do not edit SQL. Make the Brief B tests pass.

Read the full decision first: Commit 0, Decision, Failing tests (Brief B list).
