# Settings area, tenant switcher, shell nav (S6 B1)
Entries describe the S6 branch (feat/s6). Trust the code.

| Path | What |
|---|---|
| supabase/migrations/20261212040100_settings.sql | `tenants.voicemail_number` (E.164 check); `private.tenant_own_numbers(uuid)` (empty set until S3 redefines it over phone_numbers: loop guard); `tenant_settings_save(p_tenant_id, p_name, p_timezone, p_voicemail_number, p_expected_updated_at)` owner only, locks tenant row, version check on `updated_at`, audit `tenant.settings_saved` (field names only). Answers `{ok,updated_at,changed,previous}` or `{error:not_found|stale|invalid,field}` |
| supabase/tests/database/007_s6_settings.test.sql | pgTAP: owner save, [X] other tenant, manager/staff, stale, E.164, loop guard (function replaced in test), audit, suspended |
| src/app/(app)/settings/sections.ts | The registry `SETTINGS_SECTIONS` (business, team, scheduling, pause). A later brief adds ONE line. `sectionsFor(role)`, `firstSectionFor`, `canOpenSettings`, `canOpenSection(role,id)` |
| src/app/(app)/settings/(sections)/{layout,page}.tsx | Route group (no URL segment). Layout: section list or permission state when the role has no section. Index redirects to the first section. /settings/notifications (S4 alerts, every role) sits outside the group |
| src/app/(app)/settings/(sections)/business/page.tsx | Owner edits, manager reads, staff permission state (page checks the role itself) |
| src/components/settings/ | `business-settings.tsx` (form, Undo toast via QueueToast, stale panel "Load latest", version adopted only from a save or a reload), `settings-nav.tsx`, `permission-state.tsx` |
| src/modules/settings/ | `business.ts` (pure: normalizeVoicemail, parseSaveAnswer, messages), `timezones.ts`, `queries.ts` (`loadBusinessSettings`, user client), `actions.ts` (`saveBusinessSettings`, owner only, Zod) |
| src/modules/tenancy/ | `model.ts` adds `pickSwitchTarget`, `switchableMemberships`, `activeTenantCookie` (httpOnly, Secure, SameSite=Lax); `context.ts` `setActiveTenant`; `actions.ts` `switchTenant` |
| src/components/app-shell/ | `nav.ts` (`roles?`, `navFor(role)`, Settings owner+manager, Billing owner, Appointments: none in the phone bar (More)), `more-sheet.tsx` (phone More: non-bar items + Sign out), `tenant-switcher.tsx` (header, only for 2+ usable memberships), `user-menu.tsx` (`useSignOut`) |
| tests | unit: settings-business, settings-sections, tenancy-model; integration: settings.test.ts; e2e: settings-business.spec.ts |
| src/app/(app)/settings/(sections)/scheduling/page.tsx | S6 B6 `/settings/scheduling`: owner and manager (staff: permission state); `loadSetup` + `loadRoster` members; read error panel; Suspense skeleton |
| src/components/settings/scheduling/model.ts | Pure rules: person/type validation and limits, `describeType`, week model (`weekFromRows`, `standardWeek`, `hoursKey`, `hoursProblems`, `parsePreviousHours`), `dayInZone`, `closedDayProblem`, `settingsMessage` (has_future_visits plain text) |
| src/components/settings/scheduling/ | `scheduling-screen` (one toast + status region), `people-section`, `types-section`, `hours-section` (draft keeps its loaded week, "Load latest"), `closed-days-section`, `confirm-dialog`, `toast-host`, `fields` |
| tests (B6) | unit: settings-scheduling; e2e: settings-scheduling.spec.ts (CI only; evidence at 360, 390, 430, 768, 1024, 1280, 1440). Billing in the phone More sheet for owner only: billing.spec.ts. Writes go through `src/modules/scheduling/actions.ts` settings actions (revalidate `/settings/scheduling`); no migration |
| B6 follow-ups | Undo of `staff_save` / `appointment_type_save` edits resends the loaded values (no compare); needs expected-values params in SQL (L-035), with `business_hours_set`. Violet staff colour has no token (uses chart-3) |
