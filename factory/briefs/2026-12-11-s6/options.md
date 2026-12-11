# S6 + C01-S2-P3 options (Architect seat, written before scoring) @ 4d04470 (+ fix/s2 8a12705 for Google)

Scope (one decision, six parts): (1) team: invite, change role, remove; (2) business settings: name, time zone,
the owner's voicemail number; (3) pause: owner switch plus scheduled pauses (D3); (4) Google Calendar connect
screen (C01-S2-P3, spec already in S2-appointments.md:148-160); (5) platform admin console with TOTP MFA and an
aal2 rule; (6) measurement: owner "Last 7 days" strip on /calls, platform "Pilot review", papaparse CSV export.
Pack: `pack.md` (same folder). Key facts: roles owner|manager|staff (0100:17); no invitations, no role-change or
removal RPC, no last-owner guard (pack s3, s14); `platform_admins` exists, `is_platform_admin()` has no aal check
(0100:115); OAuth library exists, no routes, state is ours (oauth.ts:14-15); calls reach us only after they end
(pack s6), so a pause cannot be read at call time by our app; per-call config webhook deferred (docs/04:5).

## O0 Do nothing
No S6. Owners cannot invite staff, change anything about their business, pause, or connect Google; platform staff
onboard tenants with SQL. Files: 0. Replaces nothing. Breaks SRS-11, SRS-14, UC15, D3, C01-S2-P3.

## O1 Smallest change: app-side checks, service role writes, flags on tenants
- Team: server actions check `requireRole(["owner"])` then write `memberships` with the service client and an audit
  insert (the pattern the 0100:8-9 comment describes). Invites: `auth.admin.inviteUserByEmail` with the role in
  `user_metadata`; the membership row is created at invite time with `active=false`, flipped on first sign-in.
- Settings: service-client update of `tenants` (name, timezone) plus a new `tenants.voicemail_number` column.
- Pause: columns `tenants.paused bool`, `tenants.paused_until timestamptz`; scheduled pauses as a jsonb array on
  tenants; a banner on Today reads the columns. No routing effect (stored only); S3 to read it "later".
- Google: start and callback routes; `state` = HMAC of (tenant, staff, user, expiry) in a cookie, no server store.
- Platform admin: `/admin` pages check `platform_admins` and `getAuthenticatorAssuranceLevel()` in the page; reads
  across tenants with the service client.
- Measurement: strip queries in `calls/queries.ts`; pilot review computed with the service client; CSV via papaparse.
- Files about 35; migration 1 small (columns); diff about +2,800. Replaces later: the writes (L-010 says audited
  writes are one SECURITY DEFINER RPC), the jsonb pause list, the cookie state.

## O2 Database-enforced, one RPC per write, pause as rows with a routing reconciler
- Team: table `invitations` (tenant, id, email citext, role, invited_by, expires_at = +7 days, accepted_at,
  revoked_at; one open invite per tenant and email). Our rows hold NO token: Supabase Auth's own invite or magic
  link email proves the address; acceptance is RPC `invitation_accept(p_invitation_id)` matching the verified JWT
  email, unexpired, single use. RPCs (SECURITY DEFINER, check + write + audit, L-010): `invitation_create`,
  `invitation_revoke`, `membership_set_role`, `membership_remove` (sets `active=false`), all owner only, with a
  last-active-owner guard in SQL; `team_roster(p_tenant_id)` returns name, email, role, active, pending invites
  for owner and manager. Email sending is a server route with the service client (invite new user or magic link to
  an existing user) after the RPC succeeded.
- Settings: RPC `tenant_settings_save(p_tenant_id, p_name, p_timezone, p_voicemail_number, p_expected_updated_at)`
  owner only; new columns on tenants.
- Pause: table `receptionist_pauses` (tenant, id, kind manual|scheduled, starts_at for manual, first_day and
  last_day (dates in the tenant zone) for scheduled, ended_at, cancelled_at, created_by). One SQL function
  `receptionist_pause_state(tenant, at)` is the only definition of "paused now". RPCs pause_now, resume_now,
  pause_schedule, pause_cancel (owner and manager, audited). A small `receptionist_routing` row per tenant holds
  desired vs applied state; a job each minute (the P26 pg_cron route) applies desired state through a
  `VoiceRouting` adapter interface (fake in tests; "Not connected yet" until S3/S8 build the real provider lever).
  The UI says "paused, calls go to your voicemail" only when applied.
- Google: P3 spec routes `src/app/api/integrations/google/{start,callback}`; `state` = random nonce stored hashed
  in a service-only `oauth_states` row (tenant, staff, user, expires +10 min, used_at) plus an httpOnly cookie
  binding the browser; callback must be the same signed-in user; scopes add `openid email` so the account email
  (the primary calendar id) comes from a verified id token. Waits for P26 (save RPC rewritten in 0700, status
  words from sync columns).
- Platform admin: `private.is_platform_admin()` adds `auth.jwt()->>'aal' = 'aal2'`, so every existing admin
  policy needs MFA at once (one home). `/admin` route group: enrol and verify TOTP, tenants list, create tenant and
  invite its first owner, suspend and resume (audited, actor_kind platform_admin). Pilot review through
  SECURITY DEFINER aggregate RPCs gated by `is_platform_admin()`; counts, definitions and n only.
- Measurement: strip RPC/query (answered, needed you, done, jobs from calls, confirmed visits); CSV export of
  calls (owner and manager, current filter, audited).
- Files about 55 in 4 to 5 briefs with disjoint files; 4 migrations; diff about +5,500 (with tests).

## O3 Lean on Supabase and the provider: invite-only membership, direct provider toggles, admin as service role
- Team: no invitations table. `auth.admin.inviteUserByEmail` with `data: {tenant_id, role}`; a database trigger on
  `auth.users` insert creates the membership from metadata. Existing users are added directly (no consent step).
- Pause: the switch calls the voice provider directly from the server action (Phonic agent `inbound_rollout = 0`
  with `inbound_rollout_forward_phone_number` = voicemail number); scheduled pauses run as pg_cron jobs created
  per pause. Today banner reads the provider state.
- Platform admin: a separate `/admin` route group using the service client for all reads and writes; MFA enforced
  in the proxy for `/admin/*` only.
- Google and measurement as O2.
- Files about 40; diff about +3,600. Replaces later: provider coupling inside settings, per-pause cron rows.
