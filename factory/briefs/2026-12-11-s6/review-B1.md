# Review B1 (settings and shell), feat/s6 working tree on 4d04470, 2026-12-11

**Verdict: FAIL** (2 blockers, 1 major).

Ran here: `corepack pnpm lint` exit 0; `corepack pnpm typecheck` exit 0; `corepack pnpm vitest run --project unit tests/unit/tenancy-model.test.ts tests/unit/settings-business.test.ts tests/unit/settings-sections.test.ts` exit 0 (3 files, 28 tests); `node scripts/validate-code-map.mjs` exit 0. pgTAP, integration and e2e were checked by reading only (no database or browser here).

What holds: the RPC is SECURITY DEFINER with `search_path = ''`, revoked from public and anon and granted to authenticated. It checks owner through `private.has_role`, locks the tenant row and checks the role again, and runs the version check before validation. Foreign, unknown, null and suspended tenants all get `not_found`, and the audit row carries field names only. The switcher validates against RLS-loaded active memberships in tenants that are not suspended, and the cookie is httpOnly, Secure, SameSite=Lax. No user path uses the service client. 000_rls_all_tables is unaffected (no new table). The 007 plan(39) matches its 39 assertions. Every listed failing test exists and is red at 4d04470 (RPC, column or export missing). No en or em dashes in B1's shipped files.

## Findings

1. **blocker**: `supabase/migrations/20261212040100_settings.sql:87-89`. `v_changed := v_changed || 'name'` concatenates a `text[]` with an untyped literal. PostgreSQL takes that literal as an array (documented in "Modifying Arrays": `ARRAY[1,2] || '7'` gives `malformed array literal`), so every save that changes a field raises 22P02. The action maps that to "failed". The feature cannot save, and pgTAP 007 (save1 and onward), integration settings.test.ts and every e2e owner save fail. **Fix:** `v_changed := array_append(v_changed, 'name')` (and the same for 'timezone' and 'voicemail_number'), or cast the literal: `|| 'name'::text`.

2. **blocker**: `supabase/tests/database/007_s6_settings.test.sql:57`. The "not signed in" case still runs with owner A's claims: `set local request.jwt.claims` at :51 lasts until the end of the transaction, and `reset role` at :54 does not clear it. So `auth.uid()` is owner A. The expected version `now()` equals the row's `updated_at` (same transaction), so once finding 1 is fixed the call saves the name 'X' and does not throw. Then :72 sees previous name 'X', the audit counts at :75, :85, :99 and :123 are one too high, and the scalar subquery at :76 returns 2 rows and aborts the file. **Fix:** add `set local request.jwt.claims = '';` (or `select set_config('request.jwt.claims', '', true);`) right before :57.

3. **major**: `src/components/settings/business-settings.tsx:41`. VOICEMAIL_HINT says "Calls go here when you pause your receptionist." The verdict line says "the UI never says calls go to voicemail until the provider confirms it", and the chair ruled for the honest "not active yet" wording until routing exists. Today there is no pause and the routing adapter is not connected, so this is a claim the code does not prove. **Fix:** say what the number is for without promising routing, for example: "The number paused calls will go to, once call routing is connected. Use a phone that goes to your own voicemail, not the number your customers call."

4. **minor**: `20261212040100_settings.sql:31`. `private.tenant_own_numbers` is granted to `authenticated`, but only the definer RPC calls it. When S3 redefines it over `phone_numbers` (CREATE OR REPLACE keeps the grant), any signed-in user could list any tenant's numbers through it. **Fix:** grant execute to `service_role` only (revoke from authenticated), and add the same note to the S3 brief.

5. **minor**: `business-settings.tsx:157-163, 209-218`. The stale panel and the server-returned field errors appear without being announced. The only live region holds the toast, and focus does not move. A screen reader user who presses Save hears nothing. **Fix:** give the stale panel `role="alert"` (or move focus to it), and focus the first invalid field when the server answers `invalid`.

6. **minor**: `tests/unit/tenancy-model.test.ts:47`. "joining a second tenant keeps the chosen active tenant" goes red at 4d04470 only because the new exports are missing. `chooseActiveMembership` with a cookie already behaved this way. The real protection is proven by the integration switcher test, which is fine. Record in the report that this unit test is red by import, not by the wrong value.

7. **minor**: `.claude/code-map/_meta.json`. `mappedSha` is still 1f9edaa (the stale-SHA warning was already there). The lead should bump it at integration.

## Re-review scope

After fixes 1 to 3, re-read only the migration lines 87-89, 007 lines 50-58, and the hint copy. Then run pgTAP 007 and integration settings.test.ts in CI first; they are the proof for 1 and 2.
