VERDICT: PASS

# Review: settings route group (commit ce4b656, branch feat/s6)

Reviewer: independent security-minded read, read-only (no DB writes, no browser). Scope: the move of the S6 settings
layout, index and four section pages into `src/app/(app)/settings/(sections)/`, leaving `sections.ts` and
`notifications/` outside. `git show ce4b656 --stat -M`: six pure renames (97-98% similarity). The only source edits are
import paths (`./sections` to `../sections`, `../sections` to `../../sections`) and a doc comment in the layout. No page
logic, action, query or migration changed.

Commands run in the worktree:
- `corepack pnpm typecheck`: exit 0.
- `corepack pnpm vitest run --project unit settings`: exit 0, 3 files, 42 tests passed.

## Check 1: every page under (sections) refuses staff by itself

`SETTINGS_SECTIONS` (`src/app/(app)/settings/sections.ts:16-22`) grants business, team, scheduling and pause to
`["owner", "manager"]` only; `canOpenSection` (`sections.ts:37-39`) is the per-page check.

| Page | Own server check | Staff sees |
|---|---|---|
| `(sections)/page.tsx` (/settings) | `:10-13` `firstSectionFor(role)` is null for staff, so no redirect | `<SettingsPermissionState />` (`:13`) |
| `(sections)/business/page.tsx` | `:14-16` `canOpenSection(role, "business")` before `loadBusinessSettings` (`:17`) | `<SettingsPermissionState />` |
| `(sections)/team/page.tsx` | `:12-14` before `loadRoster` (`:15`) | `<SettingsPermissionState />` |
| `(sections)/scheduling/page.tsx` | `:35-37` before `loadSetup`/`loadRoster` (`:38`) | `<SettingsPermissionState />` |
| `(sections)/pause/page.tsx` | `:28-30` before `loadPauseView`/`loadScheduledPauses`/`loadHistory` (`:34`) | `<SettingsPermissionState />` |

The layout (`(sections)/layout.tsx:16-18`) additionally returns the permission state without rendering children when
`sectionsFor(role)` is empty. Every page re-checks and loads no data for staff, so the layout is defence in depth,
not the only guard. The pages' Suspense children run the check server-side (async server components). E2E coverage
of the staff state: `tests/e2e/settings-business.spec.ts:194-200` (/settings, /settings/business),
`tests/e2e/team.spec.ts:96`, `tests/e2e/pause.spec.ts:282`, `tests/e2e/settings-scheduling.spec.ts:145`.

## Check 2: every server action and RPC the pages call refuses staff on the server

Server actions (all `"use server"` + `import "server-only"`; tenant always from the verified session via
`requireRole`, `src/modules/tenancy/context.ts:73-79`, which throws `AuthorizationError("forbidden")` for a role
outside the list; the caller never names the tenant):

| Action | App-layer role | RPC | DB role check (SECURITY DEFINER, `set search_path = ''`) |
|---|---|---|---|
| `saveBusinessSettings` (`modules/settings/actions.ts:38`) | owner | `tenant_settings_save` | `20261212040100_settings.sql:63,69` `has_role(owner)` else `not_found`, re-checked after tenant row lock |
| `inviteMember`, `resendInvitation`, `cancelInvitation`, `changeMemberRole`, `removeMember`, `restoreMember` (`modules/team/actions.ts:40-46`, `ownerTenant()`) | owner | `invitation_create`, `invitation_revoke`, `membership_set_role`, `membership_remove`, `membership_restore` (`resendInvitation` calls `sendInvitationEmail` scoped to `who.tenantId`) | `20261212040200_team.sql:113, 193, 329/347, 381/397, 426/430` `has_role(owner)` (invitation_create also platform admin) else `not_found`, re-checked after lock |
| `pauseNow`, `resumeNow`, `reopenPause`, `schedulePause`, `cancelScheduledPause` (`modules/pause/actions.ts:30-36`) | owner, manager | `pause_now`, `pause_resume`, `pause_reopen`, `pause_schedule`, `pause_cancel` | `20261212040300_pause.sql:205/209, 254/258, 306/310, 373/377, 436/440` `has_role(owner,manager)` else `not_found`, re-checked after lock |
| `retryRouting` (`modules/pause/actions.ts:149-158`) | owner, manager | none (service client, `runRoutingTick` scoped to `who.tenantId`) | n/a: gated by `requireRole` at `:150-151` before the service client is created |
| `saveStaff`, `setStaffActive`, `saveAppointmentType`, `setAppointmentTypeActive`, `setStaffTypes`, `setBusinessHours`, `addClosedDate`, `removeClosedDate` (`modules/scheduling/actions.ts:158-177`, `tenantFor(MANAGE)` at `:165`) | owner, manager | `staff_save`, `staff_set_active`, `appointment_type_save`, `appointment_type_set_active`, `staff_types_set`, `business_hours_set`, `closed_date_add`, `closed_date_remove` | `20261209000550_scheduling_v2.sql:2053, 2122, 2163, 2226, 2258, 2306, 2357, 2398` `has_role(owner,manager)` else `not_found` (latest definitions; no later migration redefines them) |

`private.has_role` (`20261209000100_tenancy.sql:96-113`) requires an active membership of `auth.uid()` in that tenant
with a listed role and a non-suspended tenant. A staff member calling any action directly gets `forbidden` from
`requireRole`; calling any RPC directly with the anon key and their JWT gets `{"error":"not_found"}`. A caller passing
another tenant's id fails the same `has_role` check. Grants: these RPCs are revoked from `public, anon` and granted
to `authenticated` only (e.g. `20261209000550_scheduling_v2.sql:2720-2743`).

The page-side loaders (`loadBusinessSettings`, `loadRoster`, `loadSetup`, `loadPause*`, `loadHistory`) are plain
server modules, not `"use server"` actions, so they are not callable from the client.

## Check 3: nothing gated sits outside the group

Everything under `src/app/(app)/settings/`:

| Path | Gated? | Why correct |
|---|---|---|
| `(sections)/layout.tsx` | yes | settings shell, owner/manager |
| `(sections)/page.tsx` | yes | /settings index |
| `(sections)/business/page.tsx` | yes | owner edits, manager reads |
| `(sections)/team/page.tsx` | yes | owner edits, manager reads |
| `(sections)/scheduling/page.tsx` | yes | owner, manager |
| `(sections)/pause/page.tsx` | yes | owner, manager |
| `sections.ts` | n/a | registry module, not a route; imported by the layout, pages and unit tests (`tests/unit/settings-sections.test.ts:9`, `settings-scheduling.test.ts:30`, paths unchanged) |
| `notifications/page.tsx` | no (membership only) | personal alert settings for every member, including staff |

No `loading.tsx`, `not-found.tsx`, `error.tsx` or `template.tsx` was left at the settings root; the nearest error
boundary is `src/app/(app)/error.tsx`, unchanged. Every section listed in `SETTINGS_SECTIONS` has its page inside the
group.

## Check 4: /settings/notifications, staff read and change only their own data

Page (`notifications/page.tsx`): `requireMembership()` (`:13`), user-scoped Supabase client (`:14`, `createClient`,
not the service client). The phone is loaded only for owner/manager (`:15, :20`); staff get `phone = null`.

Reads:
- `effectivePrefs` calls `notification_prefs_effective(p_tenant_id)` (`modules/notifications/queries.ts:223`). The
  function (`20261212020100_notifications.sql:842-868`) reads the caller's own membership (`user_id = auth.uid()`,
  active, `is_member`) and returns nothing otherwise; the pref join is on `p.user_id = v_uid`. Another tenant's id
  returns an empty set.
- `memberPhone` (`queries.ts:237-242`) selects `member_text_phones` for `(tenantId, ctx.userId)`; RLS
  `member_text_phones_select` (`notifications.sql:304-305`) is `user_id = auth.uid() and is_member(tenant_id)`, and the
  column grant (`:287-288`) excludes the code hash. Not called for staff.
- `platformSenderState` reads `text_senders` `scope = 'platform'` state only; column grant and RLS
  (`20261212020200_texts.sql:205, 210-211`) expose no secrets.
- `notification_prefs` RLS (`notifications.sql:302-303`) is own rows in a member tenant only; tables are revoked from
  `anon, authenticated` with select-only grants (`:278-288`), so there is no direct table write path.

Writes (`modules/notifications/actions.ts`; tenant from the session via `requireRole`, `:37`):
- `setEmailPref` (ANY, `:105-113`) calls `notification_pref_set`, which writes `user_id = v_uid`
  (`notifications.sql:832-835`) after `is_member(p_tenant_id)` (`:829`). Neither the action nor the function accepts a
  user id, so a staff member can change only their own preferences, only in a tenant where they are an active member.
- `setTextAlerts`, `startPhoneVerify`, `confirmPhone` (LEAD, `:116-155`): staff refused with `forbidden` by the action,
  and `member_text_phone_start/confirm` (`texts.sql:1062, 1131`) return `forbidden` unless `has_role(owner,manager)`;
  both operate on `user_id = v_uid` only.

Result: a staff member cannot read or write another member's preferences or phone, or any other tenant's.

## Check 5: URLs and redirects are unchanged

- A route group adds no URL segment: `(sections)/page.tsx` serves `/settings`, `(sections)/business/page.tsx` serves
  `/settings/business`, and the same for team, scheduling and pause. There is no second `page.tsx` at `/settings`, so no
  conflict. `notifications/page.tsx` still serves `/settings/notifications`.
- Redirect: `firstSectionFor` returns the first registry entry the role may open, `/settings/business`, for owner and
  manager (`sections.ts:17, 29-31`); staff get the permission state (`(sections)/page.tsx:13`), inside the layout's
  permission state.
- `revalidatePath` targets in the actions (`/settings/business`, `/settings/team`, `/settings/scheduling`,
  `/settings/pause`, `/settings/notifications`) are URLs and stay valid. Nav (`src/components/app-shell/nav.ts:24`)
  links `/settings` for owner and manager only, unchanged.
- Layout nesting: `/settings/notifications` now renders inside `src/app/(app)/layout.tsx` only (membership required,
  `:15`), without the settings section list. That is the intended main-branch behaviour (on `origin/main` only
  `settings/notifications/page.tsx` exists under settings). Metadata: the group layout's `title: "Settings"` no longer
  applies to notifications, which sets its own `title: "Alert settings"` (`notifications/page.tsx:10`), so nothing is
  lost.

## Findings

Blocker: none.

Major: none.

Minor:

1. (Pre-existing, outside this commit; no action required for this PR.) `notification_pref_set`
   (`20261212020100_notifications.sql:812-838`) checks only `is_member`, so a staff member calling the RPC directly
   can set `sms = true` on their own `urgent_call` row, which the `setTextAlerts` action restricts to owner and manager
   (`actions.ts:120`). The effect is limited to the caller's own row. Staff cannot register a verified phone
   (`member_text_phone_start` requires owner or manager), so no text is sent; instead the fan-out
   (`notifications.sql:409-415`) turns the caller's own urgent email back on. No cross-user or cross-tenant reach.
   Possible fix in a later migration: in `notification_pref_set`, when `p_sms is not null`, require
   `private.has_role(p_tenant_id, array['owner','manager']::public.member_role[])`, else return
   `{"error":"forbidden"}`, plus a pgTAP case for staff.

2. (Housekeeping.) `src/app/(app)/settings/sections.ts:5` still says a section's page goes under
   `src/app/(app)/settings/<id>/`. It should now say `src/app/(app)/settings/(sections)/<id>/`; otherwise the next
   brief (calendars, B8) may put its page outside the group. That page would still check its own role, but it would
   render without the section list or the layout's guard. Fix: edit the comment to
   `(and its page under src/app/(app)/settings/(sections)/<id>/)`. The line 21 comment
   "Later briefs: pause (B3), scheduling (B6), calendars (B8)" is also stale (pause and scheduling are present); trim
   it to calendars (B8).
