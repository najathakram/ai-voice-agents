VERDICT: FAIL

Review of S6-B8 (Google Calendar connect) + P26-F2 + P33, uncommitted on feat/b8-google (base 304e16d), worktree
`.claude/worktrees/b8`. Adversarial, read-only. Judged against brief-B8-build.md (wins), the lead rulings after it
(option A, five scopes, calendars.get fail-closed, test and copy rulings), decision.md section 6 and "B8 Google connect",
provider-contracts.md sections 7, 13, 15, 19, rules security.md and ui-quality.md, LESSONS-DIGEST.

Not run (per instructions): Supabase, pgTAP, integration, Playwright. node_modules was absent in the worktree, so no unit
run either. L-044 is therefore NOT met by this review: the migration and 013 pgTAP were read, not applied. Whatever the
fixes, the merge needs CI green on pgTAP (000, 005, 013), the integration suite and both e2e projects.

The single reason for FAIL is M1. Everything else is minor and can be fixed or accepted by the lead.

## Blockers
None.

## Majors

M1. Disconnect on a shared Google account kills the other person's connection, with no warning.
- Where: src/modules/scheduling/connect.ts:195-206 (`disconnectCore`) calls src/integrations/google/tokens.ts:235-272
  (`disconnectConnection`), which POSTs the refresh token to Google's revoke endpoint (tokens.ts:259). B8 makes this
  reachable from the screen for the first time (google-row.tsx:223-266).
- Scenario: the owner connects Alice, then Bob, both while signed in to the same Google account (the case the screen
  advertises: "Bob uses this calendar too", people-section.tsx sharedWith; with real primary ids, equal ids mean the same
  account). Both connections are tokens of ONE grant (same user, same client). The owner disconnects Alice. Google's
  revoke removes the app's grant for that account, so Bob's refresh token stops working too. Bob's row still says
  "Connected" until the engine's 30 minute / 3 failure rule flips it to error; meanwhile Bob's bookings stop reaching
  Google. The dialog (google-row.tsx:257) says nothing about Bob. (Verify the exact Google semantics in the revoke
  docs when fixing; the safe design does not depend on them.)
- Fix: in `disconnectCore`, skip the remote revoke (local revoke only, tokens still deleted by set_status) when another
  live connection in the same tenant has the same account (same `provider_calendar_id` and `account_email`, or same
  `account_email`). When it does, the dialog adds one sentence ("Bob uses this Google account too and stays
  connected."). Integration test: two staff on one account, disconnect one, assert no call to the revoke URL and the
  other connection still `connected` with its token row.

## Minors

m1. Check now is open to managers; the build brief says owner only.
- connect-actions.ts:45 (`tenantFor(["owner", "manager"])`), google-model.ts:82 (`check: true` for every role),
  e2e settings-google.spec.ts:256 asserts the manager sees it. brief-B8-build.md section 3: "Disconnect and Check now
  (owner only, staff of this tenant)". decision.md section 6 does not say. The effect is harmless (it only moves
  next_reconcile_at), but it is an undeclared deviation from the brief that wins. Fix: either restrict to owner, or get
  a lead ruling recorded in the brief and keep the test.

m2. "Checked N minutes ago" is stamped when a listing is CLAIMED, not when it succeeded.
- supabase/migrations/20261212090000_google_oauth.sql:148-161. The trigger sets last_checked_at when
  calendar_reconcile_due_service (0700:990) moves next_reconcile_at forward. If the listing then fails (timeout, 5xx,
  backoff via calendar_sync_note_service), the screen still says "Checked 2 minutes ago". Fix (coordinate with the P26-F1
  owner, do not touch reconcile here): accept and document the wording as "last looked at", or stamp on the success
  note instead in a later change. Also see m5 on the test.
- Checked and sound: the trigger cannot recurse (BEFORE, only NEW changes, fires on `update of next_reconcile_at`), it
  does not touch appointments, nothing in src/ or the sync engine reads last_checked_at (only queries.ts:44/81 for the
  screen), Check now (least(...)) moves the time backward so it never stamps, the insert in save_service never stamps,
  and the global reconcile job lease (reconcile.ts:91) means a Check now during a running listing cannot start a
  second concurrent listing.

m3. playwright.config.ts webServer.env (lines 43-50).
- Playwright 1.65.2 merges: `{...DEFAULT_ENVIRONMENT_VARIABLES, ...process.env, ...webServer.env}`
  (node_modules/.pnpm/playwright@1.65.2/.../lib/runner/index.js:943-947). Supabase variables come from .env.local and
  are untouched. Only the four keys are overridden, and CI's write-local-env.mjs sets none of them, so nothing real is
  replaced.
- But it changes the server for EVERY e2e spec: (a) googleConfigFrom is now non-null, so googleResolver
  (resolver.ts:78) returns a `ready` handle instead of `unavailable` for the appointments world's Bob connection
  (tests/e2e/appointments-world.ts:131, connected, no token row); the path now fails later, at token load. Behaviour
  should match, but appointments specs must be watched in CI. (b) APP_BASE_URL now exists, so invite links
  (team/send.ts:13) and notification email links (notifications/deliver.ts:145) change from localhost:3000 / null to
  localhost:3100; 3100 is in additional_redirect_urls (supabase/config.jsonc:193), so invites should still work.
  (c) The "not set up" state can no longer appear in the browser suite: brief section 6 asks for it in e2e; it is
  covered only by unit (google-row-model) and integration (google-oauth "with no Google sign-in set up"). The builder
  disclosed this (settings-google.spec.ts:11-12). Fix: lead accepts the e2e gap explicitly, and CI must show the full
  e2e suite green on both projects before merge.

m4. A browser POST from a host other than APP_BASE_URL says the wrong thing.
- start/route.ts:28-29. A same-site visit through a second host (www vs apex, a preview domain) is answered "refused",
  whose sentence is "Only an owner can connect a calendar." (google-words.ts:316), which is false for an owner. The
  check itself is right (with Referrer-Policy strict-origin-when-cross-origin, next.config.ts:36, a same-origin POST
  always carries the real Origin; a cross-site POST also lacks the Lax session cookie). Fix: answer `state_mismatch` or a
  new code with "Open oiee at its usual address and press Connect again." Also: a malformed APP_BASE_URL makes `new
  URL` throw here and answers `google_failed` instead of `not_set_up` (order the googleRedirectUri check first).

m5. Two tests do not go through the real write path (L-038).
- 013_s6_google_oauth.test.sql:157-163 proves the checked stamp with a direct UPDATE of next_reconcile_at, not with
  calendar_reconcile_due_service. If P26-F1 changes how the claim moves the time, the stamp silently stops and this
  test stays green. Fix: call `public.calendar_reconcile_due_service(10)` on a due connection and assert last_checked_at
  = now().
- The F2 tests (013:105-137 and google-oauth.test.ts P26-F2) insert visits directly and do not cover: a confirmed
  visit with `sync_problem = 'no_calendar'` and no calendar (the clearing branch, 0900:228-229), a visit in progress
  (starts in the past, ends in the future: copied by `ends_at > now()`, assert that is intended), and pending_external
  / reconciliation_required visits with no calendar (must stay untouched). Add them.

m6. Start answers a browser form with raw JSON on 404.
- start/route.ts:44 and :48. A legitimate owner whose person was removed in another tab presses Connect and lands on
  `{"error":"not_found"}`. The brief asks for 404 with no state row, which is kept; add a 303 for browser forms
  (Accept: text/html) to `/settings/scheduling?google=refused` or a not-found code, or accept as is.

m7. Hardening notes on the connect flow: see lead note 1 (low severity; detail kept outside the record).

m8. "Display only" for the account email is not strictly true in this codebase.
- connect.ts:153 and oauth.ts:114-136 call the email display only, but P26 groups listings and decides generations by
  `coalesce(account_email, id)` (0700:105-112, 980-990). Safe here because the email comes straight from Google's token
  endpoint over TLS with aud, iss and email_verified checked, and an unverified email falls back to the connection id.
  Fix: correct the comments (and the code-map line) so nobody later fills account_email from a less trusted source.

Nits: private.calendar_connection_checked_stamp() has no `revoke all ... from public, anon, authenticated` (0700:1322 does
it for its trigger function; trigger functions cannot be called directly, so cosmetic). The withdrawn row with 0 visits
and the connected row with no email use sentences not in decision.md ("No upcoming visits are waiting...", "Connected to
Google Calendar."); reasonable, but say so in the report.

## Checked and found sound

State and cookie
- Nonce: 32 random bytes base64url (connect.ts:28-30); DB keeps only sha256 hex with a CHECK (0900:24); the raw nonce
  never reaches a row (integration test asserts it).
- Cookie: HttpOnly, Secure, SameSite=Lax, Path=/api/integrations/google, Max-Age 600 (connect.ts:46-48); no Strict, no
  response_mode=form_post (integration and e2e assert both). Cleared with the same path on every callback answer,
  including the catch (callback/route.ts:17-21, 51). Start sets it only on the success path.
- Constant-time compare: length check before timingSafeEqual, so unequal lengths never throw (connect.ts:38-44; unit
  test "a"/"bb").
- Mismatch is decided before consume, so a leaked state cannot be burned without the cookie (integration asserts used_at
  stays null).
- Consume is ONE UPDATE ... WHERE used_at IS NULL AND expires_at > now() RETURNING (0900:87-90); a second caller blocks
  on the row lock, re-evaluates and gets state_used; expired is reported as state_expired and not marked used. Covered
  by pgTAP and by the parallel integration test ("exactly one connects").
- Another user, another tenant's owner, a second owner of the same tenant, a manager and a removed owner are all refused
  at callback before any Google call (connect.ts:136-139, integration asserts zero token calls). The user comes from
  getClaims on the verified session, never a parameter.
- Staff of another tenant at start: 404, no state row, no cookie (route plus a second check in the definer function,
  0900:51-54; pgTAP and integration). At callback the staff comes from the state row, re-checked to still exist in the
  state's tenant; a deleted person cascades the state away (state_unknown).
- Expired states are purged a day after expiry from the maintenance job with its own catch (maintenance/route.ts:22-24;
  unit test covers both failure orders).

redirect_uri and redirects
- redirect_uri is `${APP_BASE_URL origin}/api/integrations/google/callback` only, https or local http (connect.ts:51-62,
  L-009); a callback arriving on another host still exchanges with ours (integration test).
- Every result redirect is a relative `/settings/scheduling?google=<enum code>`; the page renders only known codes
  (page.tsx isGoogleOutcome) and strips the query after one toast. No open redirect.
- Origin check on start: cross-site posts refused; same-origin posts carry the real Origin under the app's
  Referrer-Policy. Only the multi-host case in m4 misbehaves.

Tokens and secrets
- No logging anywhere in the new code; outcomes are codes only; idToken is passed through but storeConnection encrypts
  only access, refresh and scope (tokens.ts:47). The integration test spies console and stdout/stderr through a full
  round trip and checks redirects for access, refresh, code, nonce and client secret.
- id token parsing: three parts, base64url, JSON.parse in try, object check, aud === clientId (an array aud is null),
  iss in the two Google forms, email_verified === true (string "true" refused), email 1..254 chars; malformed input
  returns null and never throws (unit tests for every branch).
- calendars.get: bearer in the header, never the URL, one try, 8 s timeout, status must be 200, id 1..1024 chars and not
  "primary", else null and nothing saved (oauth.ts:146-162; unit and integration tests for primary, empty, missing,
  403, 500, non-JSON, timeout). Lead ruling met, including a test where the id differs from the account email.
- Scopes: five requested, all five required, email in either spelling (oauth.ts:99, 109-112); it.each refuses each
  missing scope with zero rows and the old connection untouched. Missing-scope sentence matches the lead ruling.
- Reconnect without a refresh token returns before any write; the old connection and its token row stay (integration).

SQL
- oauth_states: RLS on, no policy, revoke all from anon and authenticated, composite FK (tenant_id, staff_id) to staff
  on delete cascade, user FK to auth.users, truncate forbidden; pgTAP 000 stays satisfied.
- All four new public functions: SECURITY DEFINER, `set search_path = ''`, revoked from public, anon, authenticated and
  granted to service_role only (0900:243-250; pgTAP checks each role).
- calendar_check_now_service: tenant-scoped, connected only, changes only next_reconcile_at; cross-tenant is not_found.
- P26-F2: diffed calendar_connection_save_service against 0700:1189-1250; identical except `v_copied`, the second
  UPDATE and `visits_copied` in the audit. Same signature, so grants survive. Filter: same tenant and staff, no
  calendar, status = 'confirmed', ends_at > now(); past, held, cancelled and other people's visits untouched (pgTAP
  and integration). appointment_write_on/off wrap it, so the status guard allows it; appointments_sync_bump sees
  null -> connection on a non-held visit and takes the next generation and bumps sync_version (0700:110-117), which is
  what the sync due list needs. Lock order (L-017): staff, then connection, then visit rows, the same order as the
  existing first UPDATE and compatible with lock_visit_ordered (contacts, leads, staff, visit); no new lock class.
  Audit payload holds ids and counts only. sync.ts, the reconcile path and the delete path are untouched.

P33
- actions.ts:96 now revalidates /appointments (real page); the new revalidates are /settings/scheduling (real).
- tests/unit/revalidate-paths.test.ts: strips route groups, maps [x] to a dynamic segment, maps `${...}` to a token that
  only matches a dynamic segment, fails on any computed or unparsable argument, and guards against a vacuous pass
  (more than 10 routes and calls). It fails on `/calendar` at 304e16d (no calendar page exists) and its own sample
  asserts that. It errs on the safe side for `[id]` written literally or a layout-only path.

UI
- Words match decision.md section 6 and the lead's missing-scope sentence; no en or em dash in any new file (grep and a
  unit test); sentence case.
- Role gating: Connect and Reconnect owner only, manager gets "Ask an owner to connect." / "...reconnect."; Disconnect
  owner only, behind ConfirmDialog with focus return to the row (L-018); start route and the definer function both
  refuse a manager. (Check now: m1.)
- One status region for toasts; the callback result is said once and removed from the address.
- e2e: per-project tenant (L-026), visible filters on located content (L-034), a hydration wait on a client form before
  acting (L-050), desktop and mobile projects, axe on three states, nothing reaches Google (accounts.google.com is
  fulfilled locally; Disconnect's revoke is skipped because the synthetic ciphertext cannot be decrypted).

Named failing tests (decision.md "B8 Google connect")
- All seven are present in tests/integration/google-oauth.test.ts (two of them split into separate its). At 304e16d the
  routes do not exist, so the file fails on import; on the new code each passes for its own assertion (row counts,
  token calls, Set-Cookie attributes, stored id). None is tautological; the scripted Google returns the real shapes and
  the default calendar id equals the email, with a dedicated test where it differs.
