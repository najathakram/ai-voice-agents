# S6 team, settings, platform admin, Google connect, pause (+ C01-S2-P3): panel decision 2026-12-11T06:10Z @ 4d04470 (+ fix/s2 8a12705) (tier: Full, weights: Default 25/25/20/15/15)

Item: S6 (TASKS.csv:33) with C01-S2-P3 (TASKS.csv:29). Risk class: tenancy, signin (also db). Run: run (first; PANEL-LOG has no S6 line). Wall clock: about 50 min from task (05:25Z) to ruling (target 90, cap 240).
Weights reason: the Default row. Roles, sign-in and tenancy make Bug as heavy as Architect; the owner-facing pause, team and admin screens keep User at 20. On the infra row (40/30/5/5/20) O2 still wins (3.15 vs O3 1.25).

Verdict line: O2 database-enforced, with the red team's three fixes as conditions: every team, settings, pause and admin write is one audited SECURITY DEFINER RPC; "paused now" is one SQL function and a job compares it with what the call provider actually reports; platform admin needs a verified TOTP factor before the grant, aal2 and a recent TOTP sign-in, checked inside `private.is_platform_admin()`; the UI never says calls go to voicemail until the provider confirms it. Eight builder briefs; B8 (Google connect) waits for the P26 merge. Owner boxes: 3, all money. Non-money questions ruled by the chair (owner ruling 2026-12-10).

## Options and scores

Red column: the red team scored likelihood of being wrong (O0 4, O1 4, O2 2 or 1 with its fixes, O3 3); the chair converts to 4 minus that, with O2 taken with the fixes as ruled (3).

| Option | Architect | Bug | User | Business | Red | Weighted (0.25A+0.25B+0.20U+0.15Bz+0.15R) |
|---|---|---|---|---|---|---|
| O0 do nothing | 1 | 1 | 0 | 0 | 0 | 0.25+0.25+0+0+0 = 0.50 |
| O1 app checks, service-role writes, flags on tenants | 1 | 0 | 1 | 1 | 0 | 0.25+0+0.20+0.15+0 = 0.60, VETO |
| O2 DB-enforced RPCs, pause rows + routing job | 3 | 3 | 4 | 4 | 3 | 0.75+0.75+0.80+0.60+0.45 = **3.35** |
| O3 Supabase invites, direct provider toggles, service-role admin | 1 | 1 | 2 | 2 | 1 | 0.25+0.25+0.40+0.30+0.15 = 1.35, VETO |

Vetoes: O1 vetoed by all four seats ("a plaster that a planned version will replace", options.md:27-28; Bug also "breaks a DB safety rule", RULES.md:27-31 and L-010; User and Business "a customer-facing claim the code does not prove": a stored-only pause behind a "paused" banner). O3 vetoed by Bug ("breaks a DB safety rule": an `auth.users` trigger writes memberships with no role check or audit; "data visible across tenants": service-role admin code guarded only by the proxy, which route-access.ts:5-6 calls "a convenience redirect only").

## Decision

**Chosen: O2 with the Architect's amendments as corrected by the red team (F1 to F3) and the cross round.** Final shape by part:

### 1. Team (B2)
- Table `invitations` (tenant_id, id, email text stored lowercased with check, role member_role, invited_by, created_at, expires_at = created + 7 days, accepted_at, accepted_by, revoked_at, last_sent_at, last_send_error text check in a short enum, send_count). Composite FK (tenant_id, invited_by) to memberships; one OPEN invite per (tenant, email): partial unique where accepted_at and revoked_at are null; `invitation_create` revokes an expired open row for the same email in the same transaction. Our rows hold **no token**: the Supabase Auth link proves the address.
- RPCs (SECURITY DEFINER, `set search_path = ''`, lock the tenants row FOR UPDATE first (L-017), check, write, `private.write_audit` in the same transaction, unknown or foreign ids answer `{error:'not_found'}`):
  - `invitation_create(p_tenant_id, p_email, p_role)`: owner. Owner branch is evaluated first. Platform branch (`private.is_platform_admin()`) only when the tenant has 0 active owners, p_role = owner, and p_email is not the caller's own email (red F3); actor_kind `platform_admin`. Refuses `already_member` for an active member of this tenant.
  - `invitation_revoke(p_tenant_id, p_invitation_id)`: owner.
  - `invitation_accept(p_invitation_id)`: any signed-in user; matches `lower(auth.jwt()->>'email')` and a confirmed email to the row, unexpired, not revoked, not accepted; inserts the membership or reactivates a removed one with the invited role (no 23505, no revival of the old role); single use; returns tenant_id. A different signed-in user gets `not_found`.
  - `membership_set_role(p_tenant_id, p_user_id, p_role, p_expected_role)`, `membership_remove(p_tenant_id, p_user_id)` (sets `active=false`), `membership_restore(p_tenant_id, p_user_id, p_role)` (Undo within the toast, owner): owner only; last-active-owner guard after the lock answers `{error:'last_owner'}`. Self-demotion of the last owner refused the same way.
  - `team_roster(p_tenant_id)`: owner and manager; returns user_id, display name, email (from auth.users inside the function), role, active, is_me, and open invitations with expires_at and last send state. No other caller sees emails.
  - `invitation_send_target_service(p_invitation_id)` and `invitation_send_record_service(p_invitation_id, p_error)`: service only; the first returns email and whether an auth user exists (read in SQL, so no branch on an undocumented error); the second records the send outcome (unknown stays unknown, L-027).
- Send (one path, red F1 corrected): server action after the RPC commits, service client: no auth user yet: `auth.admin.inviteUserByEmail(email, { redirectTo: APP_BASE_URL + "/auth/confirm?next=/join" })`; existing user: `signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo } })`. Both go through the Supabase Auth mailer with the project's custom SMTP (money box 2). The owner always sees the same answer: "Invite saved" plus the recorded send state ("Sent", or "The email did not send. Resend"). Hosted `otp_expiry` 86400 (the documented maximum); local config.jsonc set the same; email templates for invite and magic link written in our words. Before coding, the builder verifies both calls and the expiry limit against current Supabase docs and records them in `docs/contracts/provider-contracts.md` (CLAUDE.md: never invent APIs).
- `/join` page: lists the signed-in user's open invitations; "Join" calls `invitation_accept` then sets the active-tenant cookie to the joined tenant. A link that expired (`/auth/error?reason=link_invalid` with an open invitation for that address) offers "Send me a new link", which sends only to `invitations.email` through the same path, never to an address typed on the page.
- Remove: `active=false`; `is_member` cuts every read on the next query; no session kill needed. The removed person's `staff` row and calendar stay (scheduling data, not access).
- Rejected inside O2: Basejump-style tokens (plaintext, never expire; M-measurement.md:95), `generateLink` + S4 email adapter (S4 is not merged; adds a dependency on the 3-day path; LATER if branded mail is wanted), an operator "copy the invite link" fallback (it hands the operator a sign-in link for the customer's account; Business dissent).

### 2. Business settings and shell (B1)
- tenants gains `voicemail_number text` (E.164 check) and keeps name, timezone. RPC `tenant_settings_save(p_tenant_id, p_name, p_timezone, p_voicemail_number, p_expected_updated_at)`: owner only, version check (L-025), audit ids and changed field names only. Voicemail loop guard: refuses any number in `private.tenant_own_numbers(p_tenant_id)`, a SQL function B1 creates returning the tenant's own numbers from what exists today (none); S3 must redefine it over `phone_numbers` and add the test (note to the lead for the S3 brief). Help text tells the owner to use a phone that goes to their own voicemail, not the number customers call.
- `/settings` area: layout with a section list (left on desktop, rows on phone), `src/app/(app)/settings/sections.ts` registry (B1 lists Business only; each later brief adds exactly one line for its section), `/settings` redirects to the first section the role may see. Nav item "Settings" (lucide `Settings`), not in the phone bar; phone "More" sheet (S2-appointments.md:149-150). Staff: no nav item; a direct URL shows the permission state "Only owners and managers can change settings." with "Go to Today".
- Bundled: tenant switcher in the header for people with more than one membership; server action validates an active membership and sets the `active_tenant` cookie (httpOnly, Secure, SameSite=Lax). Today the cookie is read (context.ts:56) and never set, so a second membership silently picks the first tenant by name (model.ts:44); invitations make that real.
- Copy note: renaming the business does not change what the receptionist says until the agent is republished (S3); the Business section says so.

### 3. Pause, D3 (B3)
- Table `receptionist_pauses` (tenant_id, id, kind manual|scheduled; manual: started_at, ended_at; scheduled: first_day date, last_day date, timezone text snapshotted at creation (red F2 D), cancelled_at, ended_at; created_by, ended_by). Checks: one open manual row per tenant (partial unique); scheduled last_day >= first_day, span at most 60 days, first_day not before today and not more than 365 days ahead in the row's zone, no overlap between live scheduled rows of a tenant (exclusion on daterange), at most 12 upcoming.
- The one definition: `private.receptionist_paused_at(p_tenant_id, p_at timestamptz) returns table(paused bool, kind, until timestamptz, pause_id)`. Manual: started_at <= at and (ended_at null or > at). Scheduled: not cancelled, at >= first_day at 00:00 in the row's zone and < (last_day + 1) at 00:00 in that zone, and (ended_at null or > at). Paused if either. Members read it through `receptionist_pause_state(p_tenant_id)` (member, SECURITY DEFINER, also returns the next upcoming scheduled pause and the voicemail number).
- RPCs (owner and manager, audited, tenant row locked first): `pause_now` (refuses `needs_voicemail_number`), `pause_resume` (ends the open manual row AND ends any scheduled row active now; future scheduled rows untouched; returns the ids it ended), `pause_reopen(p_ids)` (Undo of a resume: clears ended_at on rows this caller ended in the last 60 seconds whose window is still current), `pause_schedule(p_first_day, p_last_day)` (zone taken from the tenant at that moment), `pause_cancel(p_id)` (future rows only; a row in progress is ended through `pause_resume`). History: the pause rows themselves plus audit rows; the Pause section lists the last 50 changes with who and when.
- Routing (red F2): no stored desired state. Table `receptionist_routing` (tenant_id pk, adapter_status not_connected|observed|unknown, observed_paused bool, observed_forward_to text, observed_at, last_apply_at, last_error_code, attempts), written only by service RPC `routing_observed_record_service`; members may SELECT their own row (for the banner). Job route `src/app/api/jobs/routing/route.ts` (bearer, like process-inbox): for each tenant, desired = `receptionist_paused_at(now())` plus voicemail_number; reads the provider every tick through `VoiceRouting.read(tenantId)`; if observed differs from desired (paused flag OR forward number), `VoiceRouting.apply(...)`, then reads again and records; audit `routing.applied` or `routing.reapplied` (actor_kind service). Never trusts its own last write (L-019). Runs every minute through the same pg_cron + pg_net mechanism the owner approved for P26 (P26 answer 3; no new service).
- Adapter seam `src/integrations/voice-routing/{types,not-connected}.ts`: `read` returns `{status:'not_connected'}` and `apply` returns `not_connected` until S3/S8 build the real provider lever (Phonic `inbound_rollout` plus forward number, or the carrier/Twilio path; live routing needs owner approval, CLAUDE.md). Test fake `tests/support/fake-routing.ts`.
- What the owner sees comes from one pure function `pauseView(state, routing, now)` in `src/modules/pause/present.ts`: Answering; Pausing (desired paused, observed not, observed fresh); Paused, calls go to your voicemail at (555) 010-0123 (observed matches desired, fresh within 5 minutes); Pause saved, not active yet: "Call routing is not connected, so your receptionist still answers calls." (adapter not_connected); Could not pause, still answering, Try again (unknown or rejected for over 5 minutes); Resuming; Pauses tomorrow at 12:00 am (upcoming within 24 hours). The words "calls go to your voicemail" appear only in the observed-and-matching state. Today banner (`src/components/today/pause-banner.tsx`) shows the same view; staff see the text without buttons; announced through the screen's existing role=status region (L-015).
- Note to the lead for the S3 brief (cross-slice, from red F2): the agent publish payload must never carry `inbound_rollout` or the forward number; the routing adapter is the only writer of those fields.
- C01-S2-P3 and D3 stay open after B3 with "routing: S3/S8" in TASKS.csv (cross round).

### 4. Platform admin and MFA (B4)
- `private.is_platform_admin()` becomes: a `platform_admins` row for `auth.uid()` AND `auth.jwt()->>'aal' = 'aal2'` AND the `amr` claim has a `totp` entry whose timestamp is within the last 8 hours (red F3: aal2 otherwise survives every refresh; Supabase's session time-box is off locally and is a paid hosted feature). One home: every existing admin policy (0100:189,196,206) and every new admin RPC fails closed in one place. A restrictive aal2 policy is rejected: it would apply to every user of those tables (Architect). The builder verifies the `amr` claim shape against current Supabase docs and records it in provider-contracts.md section 11 first.
- Grant: `platform_admin_grant_service(p_user_id)` service only, refuses a user with no verified TOTP factor in `auth.mfa_factors`; client INSERT stays refused (001 test). Enrolment lives at `/account/security` for any signed-in user (enrol, verify; no lost-device text until an audited reset path exists, LATER). `/admin` offers only the code check; an admin row with no factor sees "Admin access is not set up yet. Ask the platform owner to finish your setup."
- `/admin` route group `src/app/admin/` (outside `(app)`, which requires a membership): server guard `requirePlatformAdmin()` in `src/modules/platform/context.ts` (reads the select-self row and the claims; aal1 with a factor goes to the code check). Pages: tenants list (name, status, created, active members, open invites, calls answered 7 days); new tenant (name, slug, time zone, first owner email: `platform_tenant_create` then `invitation_create` platform branch); tenant page with Suspend and Resume (`platform_tenant_set_status`, confirm dialog, version check). Every admin read and write is a SECURITY DEFINER RPC gated by `is_platform_admin()`, audited with actor_kind platform_admin; no service client in `/admin`. Header "Platform admin" and the line "Everything you open here is recorded."
- A platform admin who is also a tenant member acts as that member inside the tenant at aal1; inside RPCs that accept both, the owner branch wins and the audit actor_kind is `user`.
- Config: `supabase/config.jsonc` mfa.totp enroll_enabled and verify_enabled true (bundled); hosted project the same (lead, at hosting; free).
- Bundled: restate `supabase/tests/database/001_tenancy_rls.test.sql:102-104` (platform admin claims without aal) with aal2 and a fresh totp amr.

### 5. Measurement (B5 strip and CSV, B7 pilot review)
- Strip: `loadLast7(tenantId)` in `src/modules/calls/queries.ts`, five head counts in parallel over the same window and the SAME filter constants as the list (answered = the `answered7d` predicate; need you = `NEEDS_OWNER_FILTER`; done = `HANDLED_FILTER`; jobs from calls = leads with a source call created in the window; confirmed visits = appointments with a source call, status confirmed or completed, created in the window). No SQL copy of the triage rule. Labels: "answered", "need you", "done", "jobs from calls", "confirmed visits"; a line "Dec 4 to Dec 10, Eastern time." Each count links to a list that shows exactly that number: `/calls?since=7d`, `/calls?outcome=needs&since=7d`, `/calls?outcome=done&since=7d` (new `done` outcome over `HANDLED_FILTER`, label "Done"; new `since=7d` param, the only allowed value). Jobs and visits render as plain counts until a list with the same filter exists (never link to a different number). Counts only, no percentages anywhere on the strip. Owner and manager only. Today's "answered in the last 7 days" line already calls the same `answered7d` code; keep it that way (User bundle).
- CSV: route `src/app/api/exports/calls/route.ts` (GET, current filter, owner and manager), pages through `listCalls` filters up to 5,000 rows, records `calls_export_record(p_tenant_id, p_outcome, p_count)` (audited RPC) before streaming, papaparse exactly `5.7.1` `unparse` with `escapeFormulae: true`, phones formatted on the server (so no leading `+` gets a quote, Bug), times in the tenant zone with the zone in the header, no transcript, recording or summary text. `Cache-Control: no-store`. Reuse-register row.
- Pilot review (B7): `platform_pilot_review(p_tenant_id, p_week_start date)` SECURITY DEFINER gated by `is_platform_admin()`, audited `platform.pilot_viewed`; returns every docs/26 metric whose source exists today with definition, n and value; metrics whose source is not built are listed as "Not measured yet (needs S3)" etc. Aggregates only; any `usage_signals` or `call_feedback` cell built from fewer than 3 distinct users is shown as "fewer than 3 people" (red, docs/26:80,87). No drill-down into tenant records (privileged support access is LATER, docs/07-security.md:2). Amended 2026-12-12 (lead ruling, PR 28): `call_feedback` cells count calls, so they are shown even under 3 people; only `usage_signals` cells hide.

### 6. Scheduling settings page (B6) and Google connect (B8)
- B6: `/settings/scheduling` per S2-appointments.md:148-160 for people, visit types, opening hours and closed days, on the existing RPCs (identical on main and fix/s2, pack s4). The Google rows show only "Google Calendar: set up next" (no button) until B8. Bundled: `src/modules/scheduling/actions.ts:161-162` revalidates `/settings` and `/calendar`, which do not exist; revalidate `/settings/scheduling` (two lines; P26 also edits this file, the lead resolves).
- B8 (WAITS for P26 merged to main, then rebased): routes `src/app/api/integrations/google/{start,callback}/route.ts`. Start (POST, owner only, staff id of this tenant else 404): 32-byte random nonce; its sha256 in service-only `oauth_states` (tenant_id, staff_id, user_id, expires_at = +10 min, used_at, code_verifier nullable as a seam); raw nonce in a cookie `HttpOnly; Secure; SameSite=Lax; Path=/api/integrations/google` (Strict and `response_mode=form_post` forbidden: red). Callback: constant-time compare of cookie and query; consume with one `UPDATE ... WHERE used_at IS NULL AND expires_at > now() RETURNING`; same `auth.uid()`; re-check owner role and the staff row at callback; redirect_uri is a fixed env value (L-009); `hasRequiredScopes` both scopes else nothing is saved ("Google did not give access to your calendar. Connect again and allow both options."); a reconnect that returns no refresh token saves nothing and keeps the old connection. Scopes add `openid email`; the account email comes from the verified id token; the stored `provider_calendar_id` is the real id Google returns, never the alias `primary` (P26 keys shared calendars by calendar id; box 5 there). The builder verifies in current Google docs how to obtain the primary calendar id with these scopes and records it in provider-contracts.md before coding; if it needs another scope, the builder stops and asks the lead.
- B8 screen rows per person (P26 decision.md:48 and owner answer 4 words): "Connected as alice@example.com. Checked 2 minutes ago." Check now, Disconnect (confirm); "Not connected yet" Connect (owner) or "Ask an owner to connect." (manager); "Access was withdrawn. N upcoming visits are not on Alice's Google Calendar." Reconnect; "Google sign-in is not set up for this workspace." (no keys, RULES.md "Not connected yet"); the leftovers list from P26; shared calendar note "Bob uses this calendar too. A visit for either of you blocks the time for both."; footnote "Bookings sync to Google Calendar and are checked and repaired every few minutes." Expired `oauth_states` rows purged in the maintenance job.

### Files, size, migrations
- About 70 files across 8 briefs; about +8,000 lines with tests (src about +3,600, SQL about +1,700, tests about +2,700). Migrations (lead may renumber to avoid S5/S7 collisions; all after P26's 20261211000700): B1 `20261212000610_settings.sql`, B2 `..0620_team.sql`, B3 `..0630_pause.sql`, B4 `..0640_platform_admin.sql`, B5 `..0650_calls_export.sql`, B7 `..0670_pilot_review.sql`, B8 `..0680_google_oauth.sql`. pgTAP files 007 to 013 in the same order (lead renumbers if taken). Generated DB types are regenerated by the lead at each integration, never hand-merged.
- Order: B1 first. Then B2, B3, B5, B6 in parallel. B4 after B2. B7 after B4. B8 after B6 and the P26 merge. No brief depends on S5 (billing): the lead lifts the S6-9 dependency on S5 (TASKS.csv:33) for these briefs.

### Rejected
- O0: leaves SRS-11 and SRS-14 (P0) and D3 unmet; onboarding stays raw SQL.
- O1: vetoed (plaster, DB safety rule, unproven pause claim).
- O3: vetoed (auth.users trigger writes memberships with no check or audit; proxy-only MFA over service-role admin code); its direct provider toggle has no recorded outcome (L-027) and reads truth from the provider.
- Inside O2: storing desired routing state (two homes; computed instead); trusting the last applied write (red F2); grant before enrol, aal2 with no age, admin self-invite (red F3); 7-day promise over a 1-hour link (red F1).

### Bundled fixes (same files only)
active_tenant cookie setter (B1, context.ts/model.ts area); 001 pgTAP restated with aal2 (B4); TOTP enabled in config.jsonc (B4); otp_expiry 86400 and templates in config.jsonc (B2); revalidate paths in scheduling/actions.ts (B6).

### Accepted risks
- Pause has no effect on calls until S3/S8 build the provider lever; the UI says so in the "not active yet" state and the test locks the wording.
- The voicemail loop guard is empty until S3 creates `phone_numbers` (help text meanwhile; S3 note).
- A stale aal2 session keeps admin reads for up to 8 hours after a factor is removed.
- Invites to real addresses need custom SMTP on hosted (money box 2); local and CI use the local mail catcher.
- Removed members keep the visits and calendars of their staff row (by design).

### LATER (not in these PRs)
Self-connect of one's own Google calendar by a staff member; MFA for owners (optional); MFA lost-device reset with audit; time-limited audited support access into a tenant; customers and leads CSV (UC20/UC21 beyond calls); branded invite mail through the S4 provider; a pilot review drill-down.

## Design Gate
- Problem: owners cannot run their own team, settings, pause or Google connection; operators onboard by SQL; D3 unbuilt. Users: owner (phone and desktop), manager, staff, platform operator.
- One home per rule: team and settings writes = one RPC each; paused now = `private.receptionist_paused_at`; platform admin = `private.is_platform_admin()`; banner words = `pauseView`; strip numbers = the list filters in triage.ts and queries.ts.
- BUILD NOW: invitations and team RPCs; settings RPC; pause rows, function, RPCs, routing job and banner; admin access with MFA; tenant create, suspend, resume; strip; calls CSV; pilot review; scheduling settings page; Google OAuth routes.
- SEAM NOW: `VoiceRouting` adapter (not connected); `private.tenant_own_numbers` (empty until S3); `oauth_states.code_verifier`; `sections.ts` registry.
- LATER: listed above.
- Scale: one tenant now, tens soon; routing job reads each tenant's provider state once a minute (bounded by the adapter; not_connected costs nothing).
- Reversibility: every change is a forward migration with new tables or columns; only `is_platform_admin()` changes behaviour of existing policies, and its test restates the one fixture that relied on the old rule.

## Money boxes for the owner
1. **Do team seats or paused time change what a business pays?** Recommended: no, not in S6. Unlimited team members during the pilot, and a paused period is billed in full (the number and receptionist stay set up); S5 states this in its billing words before any screen mentions money. Alternatives: a seat limit per plan with a fee per extra person (needs an entitlement check in `invitation_create` and S5 work); paused days credited (needs a billing read in the pause RPCs and Stripe proration in S5; a customer told "paused is free" could be billed wrongly if the two drift).
2. **What sends the invite emails?** Recommended: the Supabase sign-in mailer through custom SMTP on the transactional email provider S4 already uses (Resend), on a real sender domain with SPF and DKIM; cost stays within that provider's plan at pilot volume. Alternatives: the built-in Supabase mailer (free, but on the hosted project it only delivers to the project's own team addresses, 2 per hour, so real customers get no invite); a second, separate email provider (another bill and another domain setup).
3. **Who pays for the call minutes when paused calls are sent to the owner's voicemail?** Recommended: decide in S8 when the real routing is built; S6 forwards nothing and costs nothing (the adapter says "not connected"). Alternatives: include the forwarded minutes in the monthly fee at pilot volume; pass them through to the customer.

Owner test for the rest: (1) not one-step undo: none (forward migrations, reversible RPCs). (2) money or customer text: boxes 1 to 3; customer-facing words are product copy under RULES.md, no website claim is added. (3) against a ruling: no (D3, P26 answers 3 to 5 followed). (4) taste: roles matrix, invite consent, pause roles, MFA scope, owner-only Google connect, ruled by the chair below.

### Non-money questions ruled by the chair (owner ruling 2026-12-10)
- Roles: owner does everything (team, business settings, Google connect and disconnect, pause, export). Manager: reads team and business, pauses and schedules pauses, scheduling settings, Check now, export, strip. Staff: no settings, no export, no strip; sees the pause banner text. Reason: UC15 makes team an owner action (docs/15:20) and docs/26:50 counts "owner-only actions done by others"; pausing is time critical, so a manager may do it.
- Nobody is added to a business without pressing Join, including people who already have an account. Reason: consent, and the O3 veto.
- MFA required for platform admins only. Reason: docs/07-security.md:2; owners opt in LATER.
- Google connect stays owner only (S2-appointments.md:156-159); self-connect LATER. Reason: one path to test in the 3-day window.
- Pause wording before the routing lever exists: the honest "not active yet" state, on every screen that shows pause.

## Dissent
- Business: wanted an operator-only "copy the first owner's invite link" fallback so onboarding cannot block on SMTP; ruled out (it hands the operator a sign-in link to the customer's account).
- Architect: preferred `invitation_create` open to any aal2 admin; narrowed to tenants with no owner and never the admin's own email (red F3).
- Red team: preferred `generateLink` with the S4 email adapter for one send path; ruled LATER (S4 not merged); our path branches on a fact read in SQL, not on an undocumented error.
- User: wants the strip's jobs and visits counts to link from day one; ruled plain counts until a list with the same filter exists.
- Bug: still holds that S6 is not done for D3 until routing lands; recorded by keeping C01-S2-P3 and D3 open.
- Chair: lifted the S5 dependency for S6 briefs on its own reading of TASKS.csv:33 (no S6 file touches billing).

## Failing tests (file, name, today's wrong value -> right value)
"Today" = 4d04470 (RPC or route missing unless stated); "naive" = O1 or O2 without the red-team fixes. Cross-tenant denial tests are marked [X].

B1 settings and shell
- `supabase/tests/database/007_settings.test.sql` "[X] owner of A cannot save settings of B": naive service write changes B -> `not_found`, B unchanged, 0 audit rows.
- 007 "manager and staff cannot save business settings": -> `not_found` for both.
- 007 "a stale version is refused": -> `{error:'stale'}`, row unchanged.
- 007 "voicemail number must be E.164 and not one of the tenant's own numbers": `555-0100` -> `invalid`; a number returned by `tenant_own_numbers` (overridden in the test) -> `invalid`.
- `tests/unit/tenancy-model.test.ts` "joining a second tenant keeps the chosen active tenant": active = first tenant by name (model.ts:44) -> the cookie tenant.
- `tests/integration/settings.test.ts` "[X] the tenant switcher refuses a tenant the user is not an active member of": cookie set -> refused, cookie unchanged.

B2 team
- `supabase/tests/database/008_team.test.sql` "[X] team_roster for tenant B called by A's owner": -> `not_found`, no emails.
- 008 "[X] owner of A cannot set the role of, or remove, a member of B": naive update by user_id changes B -> `not_found`, B unchanged.
- 008 "staff and manager cannot invite, change roles or remove": -> `not_found`.
- 008 "the last owner cannot demote or remove self": role manager, 0 owners -> `last_owner`, owner kept, 0 audit rows.
- `tests/integration/team.test.ts` "two owners removing each other in parallel rounds leave exactly one owner": naive 0 owners in at least 1 of 20 rounds -> 1 owner every round, the loser gets `last_owner`.
- team "an invite opened by a different signed-in user is refused": membership for B -> `not_found`, invite still open.
- team "[X] an invite for tenant A cannot be accepted into tenant B or reused": -> one membership in A only; second accept `not_found`.
- team "re-invite of a removed manager as staff reactivates with the new role": 23505 or role manager -> active, role staff, 1 audit row.
- team "a removed member who signs in again stays removed": naive active true -> active false; `requireRole` throws `no_membership`; calls select 0 rows on the old session.
- team "invite to an existing account and to a new address answer alike": different status or body -> identical "Invite saved" answer, 1 open invitation each, the right mail call for each (asserted on the fake Auth admin).
- team "an invite opened after the auth link expired gets a new link and joins on day 6, refused on day 8": link_invalid with no path -> new link to the invite's own email, membership active on day 6; day 8 `expired`.
- team "a failed send is shown as not sent and can be resent without a second invite": "Invite sent" -> last_send_error recorded, 1 open row after resend.

B3 pause
- `supabase/tests/database/009_pause.test.sql` "scheduled pause in America/New_York starts and ends at local midnight across DST": naive UTC dates flip at 19:00 or 20:00 the day before -> paused at 2027-03-14T05:00Z, not paused at 2027-03-16T04:00Z.
- 009 "a time zone change keeps a scheduled pause's end": end moves 3 h after the switch to Los Angeles -> end still 2026-12-27T05:00Z.
- 009 "resume during a scheduled pause ends it; future pauses stay": still paused -> not paused, 1 audit row, the next scheduled row unchanged.
- 009 "overlapping scheduled pauses are refused; manual plus scheduled is paused once": -> `overlaps`; state paused true with one kind reported.
- 009 "[X] pause RPCs and pause state for tenant B called by A": -> `not_found`, 0 rows.
- 009 "staff cannot pause; pause without a voicemail number is refused": -> `not_found`; `needs_voicemail_number`.
- `tests/integration/pause-routing.test.ts` "a provider reset during a pause is corrected on the next tick": fake rollout set back externally, naive job does nothing -> paused again after one tick, audit `routing.reapplied`.
- pause-routing "a voicemail change while paused re-applies the new number": forward to the old number -> the new number.
- pause-routing "the routing row is written only by the service RPC": a member update succeeds -> refused.
- `tests/unit/pause-view.test.ts` "never says voicemail unless observed matches desired": naive "Calls go to your voicemail" with adapter not_connected -> "Pause saved, not active yet"; one row per state listed in section 3.

B4 platform admin
- `supabase/tests/database/010_platform_admin.test.sql` "[X] aal1 platform admin sees no foreign tenant; aal2 with a fresh totp sees both; admin who is a member at aal1 sees own only": today 2 at aal1 (001:102-104) -> aal1 0 foreign, aal2 2.
- 010 "aal2 with a totp sign-in 30 hours old sees no foreign tenant": 2 -> own only.
- 010 "grant without a verified factor is refused": row inserted -> error, 0 rows.
- 010 "admin cannot invite self, or invite into a tenant that has an owner": invitation row -> `not_found`, 0 rows.
- 010 "[X] tenant create and status change refused below aal2": -> `not_found`, 0 rows, 0 audit rows.
- `001_tenancy_rls.test.sql` restated: platform admin fixture with aal2 and totp amr -> the same assertions pass.
- `tests/e2e/admin.spec.ts` "an admin without aal2 is sent to the code check and sees no tenant list": tenant list rendered -> code check page.

B5 strip and CSV
- `tests/integration/measurement.test.ts` "[X] last 7 days counts only own tenant": A plus B -> A only.
- measurement "every strip count equals the row count of the list it links to": need you counts today's queue, list shows 7 days -> equal for answered, need you, done.
- `tests/unit/csv-export.test.ts` "formula cells are escaped and phones are not mangled": `=HYPERLINK(..)` raw; `+15550100` becomes `'+15550100` -> `'=HYPERLINK(..)`; phone `(555) 010-0100`.
- `tests/integration/calls-export.test.ts` "[X] export refuses staff and never includes another tenant; it writes one audit row": staff 200 or B rows -> staff 403, A rows only, 1 audit row with the count.

B6 scheduling settings page
- `tests/e2e/settings-scheduling.spec.ts` "staff cannot reach scheduling settings": page renders -> permission state.
- settings-scheduling "[X] a second tenant sees none of the first tenant's people or hours": -> 0 rows.

B7 pilot review
- `supabase/tests/database/012_pilot_review.test.sql` "[X] pilot review refused below aal2 and for members": -> `not_found`.
- 012 "cells from fewer than 3 people are suppressed; no user id in the result": `save_failed 4` for a 1-user tenant -> suppressed; 0 keys named user_id.

B8 Google connect (after P26)
- `tests/integration/google-oauth.test.ts` "a state is used once": second callback connects -> `state_used`, 1 connection.
- google-oauth "a callback by another signed-in user or by a removed owner is refused": connection saved -> refused, 0 rows.
- google-oauth "[X] start for a staff id of tenant B": redirect and a state row -> 404, 0 state rows.
- google-oauth "granular consent without the events scope saves nothing": freebusy-only connection -> 0 new connections, old untouched.
- google-oauth "a reconnect with no refresh token keeps the old connection": old replaced, token deleted -> old connected, token present.
- google-oauth "the state cookie is HttpOnly, Secure, SameSite=Lax and scoped to the Google path": -> true.
- google-oauth "the stored calendar id is never the alias primary": `primary` -> the id from Google.

## Builder briefs
Each brief is its own file in this folder, with `role: builder` on its first line for the start gate. Builders run lint, typecheck and unit tests locally; CI runs integration, pgTAP and browser tests. Every brief writes its failing tests first (red on 4d04470, or on the merge base it starts from), then the code, within its expected diff; updates the code map and lessons in the same PR; synthetic data only; no live provider call. Do not change the design; a blocker goes to the lead, who decides whether it is worth the one amendment.

| Brief | File | Scope | Hours | Starts after |
|---|---|---|---|---|
| B1 | brief-B1-settings-shell.md | /settings area, nav, More sheet, business settings, voicemail number, tenant switcher | 4 | now |
| B2 | brief-B2-team.md | invitations, roster, roles, removal, /join, invite mail | 6 | B1 merged |
| B3 | brief-B3-pause.md | pause rows, function, RPCs, routing job and seam, Pause section, Today banner | 6 | B1 merged |
| B4 | brief-B4-platform-admin.md | is_platform_admin with MFA, grant, /account/security, /admin, tenant create and status | 6 | B2 merged |
| B5 | brief-B5-strip-csv.md | Last 7 days strip, done and since filters, calls CSV | 5 | B1 merged |
| B6 | brief-B6-scheduling-settings.md | /settings/scheduling page on the existing RPCs | 5 | B1 merged |
| B7 | brief-B7-pilot-review.md | pilot review RPC and page | 4 | B4 merged |
| B8 | brief-B8-google-connect.md | OAuth routes, oauth_states, calendar rows | 6 | **P26 merged to main** and B6 merged |
