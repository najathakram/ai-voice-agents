VERDICT: PASS

Scope: `git diff 343ad45 5d02265` (PR 22 CI fix). Read-only check, 2026-12-11.

Evidence
- `corepack pnpm -s build` exit 0: `ƒ /api/integrations/google/callback` (dynamic). Every other GET route is `ƒ` except `○ /api/health`. That one is a constant liveness answer with no catch and was not touched here.
- `corepack pnpm -s vitest run --project unit tests/unit/dynamic-get-routes.test.ts`: 3/3 pass.
- `swallowsDynamicSignal` applied to `git show 343ad45:.../callback/route.ts` returns true, so the guard is red on the old callback. On HEAD it returns false for all 16 GET routes. Only three have a bare `catch {`: callback (connection() first), exports/calls (requireRole/cookies plus a request read before it) and jobs/ops (request read first). The build confirms all three are `ƒ`.
- `node scripts/validate-lessons.mjs` exit 0 (40/40 entries, 31.0 KB, nextId 66).

1. src/app/api/integrations/google/callback/route.ts:25: `await connection()` sits before the try at :26. Every failure path is unchanged: it answers `done(...)`, a 303 with a plain code and `no-store`, clears the state cookie (:18) and saves nothing. At request time connection() resolves, so the new line adds no runtime 500 path. Nothing new is logged.
2. The test rule is sound for its stated shape.
3. tests/e2e/settings-google.spec.ts:242-249: route.fetch({maxRedirects: 0}) on the start POST means nothing reaches accounts.google.com. The test still proves the following:
   - The state is in the Location (:255-257).
   - Exactly one state row exists (:258-259).
   - The state cookie works: `consent_refused` (the "You did not allow access" toast at :264) is reachable only after `nonceMatches(cookie, state)` (src/modules/scheduling/connect.ts:150). Without the cookie the answer would be `state_mismatch` ("could not be checked", :274).
   - The access-denied callback saves nothing and marks used_at (:266-267).
   - rowOf (:126) uses `getByTestId("person-<name> <suffix>")`, which matches `data-testid={`person-${p.name}`}` in src/components/settings/scheduling/people-section.tsx:149. It is strict, and beforeEach clears the people, so there is one row per name.
4. tests/integration/google-oauth.test.ts:24: the mock spreads `vi.importActual("next/server")` and overrides only `connection`.
5. L-065 (.claude/lessons/LESSONS.md:224-228) is a general rule for any GET handler, with a guard. L-046 is archived whole and verbatim in .claude/lessons/ARCHIVE.md:119-125 (identical to 343ad45 LESSONS.md:158-162) and removed from the digest.

Non-blocking notes (the rule is a heuristic, not a parser)
- N1 tests/unit/dynamic-get-routes.test.ts:33: it matches only a bare `catch {`. A catch-all with a binding, such as `catch (e) { return done(...) }`, or a `.catch(() => ...)`, would pass unflagged. Consider `/catch\s*(\(\s*\w*\s*\))?\s*\{/` together with a check that the catch body does not rethrow.
- N2 tests/unit/dynamic-get-routes.test.ts:35-36: it does a plain text search on the code before the try. A comment containing "await connection()" or "request." would satisfy it. When the first bare catch sits inside a nested try, code inside the outer try counts as "before".
- N3 :33: only the first bare catch is examined. This is acceptable, because a dynamic call before the first try also covers later ones.
