# Platform admin and MFA (S6 B4)
Entries describe the S6 branch (feat/s6). Trust the code.

| Path | What |
|---|---|
| supabase/migrations/20261212100000_platform_admin.sql | `private.is_platform_admin()` rewritten: admin row AND jwt `aal`=aal2 AND an `amr` entry method totp, unix seconds, within 8 h (fails closed on junk). Public RPCs (all SECURITY DEFINER, empty search_path, below aal2 = `{error:'not_found'}`): `platform_access` (guard: admin_row, active), `platform_tenants_list` and `platform_tenant_get` (counts only, AUDITED reads), `platform_tenant_create` (starts onboarding), `platform_tenant_set_status(id, to, expected)` (locks tenant row, `stale` when expected differs). `platform_admin_grant_service` service only, raises 23514 without a verified `auth.mfa_factors` totp row (function, not trigger, so fixtures can insert directly). Audit actor_kind `platform_admin`, actions `platform.*` |
| supabase/tests/database/010_s6_platform_admin.test.sql | pgTAP: grants, factor rule, token age matrix (aal1, 9 h, 30 h, ms, junk amr), member-admin, list counts, audited reads, create, status, first-owner invite. 001 restated with aal2 claims |
| src/modules/platform/model.ts | Pure: `adminAccess`, Zod parsers for every RPC answer, `platformMessage`, `slugify`, `normalizeOwnerEmail`, `statusChange`, `TIMEZONE_OPTIONS` |
| src/modules/platform/context.ts | server-only. `loadAdminState` (rpc `platform_access` + `mfa.listFactors`), `requirePlatformAdmin` (signed out: login; not admin: notFound; needs code or no factor: /admin/verify) |
| src/modules/platform/{queries,actions}.ts | `loadTenants`, `loadTenant`; actions `createTenant` (create then `invitation_create` platform branch then `sendInvitationEmail` from the team module), `inviteFirstOwner`, `setTenantStatus`. User client only: no service client under /admin |
| src/app/admin/{page,verify/page,tenants/new/page,tenants/[id]/page}.tsx | Businesses list, code check (also the "not set up" text), new business, tenant page. `src/components/admin/` (admin-frame header "Platform admin", verify-form, new-tenant-form, tenant-controls with confirm dialog) |
| src/app/account/security/page.tsx, src/components/account/security-form.tsx | Any signed-in user: enrol and verify a TOTP app (browser client). No lost-device text |
| tests | unit: platform-model (incl. RFC 6238 vectors for `totpCode`); support: tests/support/platform.ts (`createPlatformAdmin` enrols a real factor, `nextTotpCode`); e2e: admin.spec.ts (needs mfa.totp on and a higher local email limit, docs/09) |

## Pilot review (S6 B7)
| Path | What |
|---|---|
| supabase/migrations/20261212100100_pilot_review.sql | `platform_pilot_review(p_tenant_id, p_week_start date default null)`: DEFINER, empty search_path, `is_platform_admin()` else `{error:'not_found'}`; week = Monday to Sunday in the business zone, null = last full week, non-Monday, before 2026 or future = `{error:'invalid'}`. Returns tenant, week, `metrics[]` (key, uc, kind success\|counter\|info, label, definition, window week\|now, shape count\|ratio, suppressed, value, n) and `not_measured[]` (key, uc, label, needs). Audit `platform.pilot_viewed` {week_start}. Cells from call_feedback and usage_signals with rows from under 3 distinct people (a departed person counts as one) are `suppressed` with null value and n; zero rows is a plain 0. No user id. `private.pilot_metric` builds one cell |
| supabase/tests/database/012_s6_pilot_review.test.sql | pgTAP (47): refusals (member, aal1, stale totp, unknown id, bad weeks) write no audit, zone boundary, counts, people rule, no user id, not_measured, isolation |
| src/modules/platform/pilot.ts | Pure: `parsePilotAnswer` (Zod, drops unknown keys), `formatCell` (counts under `RATIO_MIN_CASES` 20, else percent plus counts; `SUPPRESSED_TEXT`), `groupMetrics`, `notMeasuredText`, `parseWeekParam` (real Monday), `weekOptions`, `weekLabel`, `addDays` |
| src/app/admin/tenants/[id]/pilot/{page,load}.tsx | Page behind `requirePlatformAdmin`: week links (`?week=YYYY-MM-DD`, aria-current), Results, Watch for problems, Activity tables, Not measured yet list. `load.ts` (server-only) calls the RPC on the admin's own client. No links into records. Needs one link from the tenant page (not added here) |
| tests | unit/pilot-review.test.ts; e2e/admin-pilot.spec.ts (skips aal2 tests while TOTP verify is off) |
