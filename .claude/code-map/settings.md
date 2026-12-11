# Settings area, tenant switcher, shell nav (S6 B1)
Entries describe the S6 branch (feat/s6). Trust the code.

| Path | What |
|---|---|
| supabase/migrations/20261212040100_settings.sql | `tenants.voicemail_number` (E.164 check); `private.tenant_own_numbers(uuid)` (empty set until S3 redefines it over phone_numbers: loop guard); `tenant_settings_save(p_tenant_id, p_name, p_timezone, p_voicemail_number, p_expected_updated_at)` owner only, locks tenant row, version check on `updated_at`, audit `tenant.settings_saved` (field names only). Answers `{ok,updated_at,changed,previous}` or `{error:not_found|stale|invalid,field}` |
| supabase/tests/database/007_s6_settings.test.sql | pgTAP: owner save, [X] other tenant, manager/staff, stale, E.164, loop guard (function replaced in test), audit, suspended |
| src/app/(app)/settings/sections.ts | The registry `SETTINGS_SECTIONS` (Business only). A later brief adds ONE line. `sectionsFor(role)`, `firstSectionFor`, `canOpenSettings`, `canOpenSection(role,id)` |
| src/app/(app)/settings/{layout,page}.tsx | Layout: section list or permission state when the role has no section. Index redirects to the first section for the role |
| src/app/(app)/settings/business/page.tsx | Owner edits, manager reads, staff permission state (page checks the role itself) |
| src/components/settings/ | `business-settings.tsx` (form, Undo toast via QueueToast, stale panel "Load latest", version adopted only from a save or a reload), `settings-nav.tsx`, `permission-state.tsx` |
| src/modules/settings/ | `business.ts` (pure: normalizeVoicemail, parseSaveAnswer, messages), `timezones.ts`, `queries.ts` (`loadBusinessSettings`, user client), `actions.ts` (`saveBusinessSettings`, owner only, Zod) |
| src/modules/tenancy/ | `model.ts` adds `pickSwitchTarget`, `switchableMemberships`, `activeTenantCookie` (httpOnly, Secure, SameSite=Lax); `context.ts` `setActiveTenant`; `actions.ts` `switchTenant` |
| src/components/app-shell/ | `nav.ts` (`roles?`, `navFor(role)`, Settings item, not in the phone bar), `more-sheet.tsx` (phone More: non-bar items + Sign out), `tenant-switcher.tsx` (header, only for 2+ usable memberships), `user-menu.tsx` (`useSignOut`) |
| tests | unit: settings-business, settings-sections, tenancy-model; integration: settings.test.ts; e2e: settings-business.spec.ts |
