VERDICT: FAIL

Round 2 review of S6-B8 + P26-F2 + P33 on feat/b8-google at d8ed93f (build 211d851, fix 39f2db3, merge of main 2b23136).
Adversarial and read-only. Run: `corepack pnpm vitest run --project unit` on google-connect, google-row-model, google-oauth,
maintenance-route, revalidate-paths: 5 files, 69 tests, exit 0. Not run, per instructions: Supabase, pgTAP, integration,
Playwright. CI must still show pgTAP 000/005/013/023, the integration suite and both e2e projects green (L-044).

The FAIL rests on one new blocker, B1. It was already present in 211d851, and round 1 missed it. Every round-1 finding is
fixed or accepted per the lead's rulings.

## Round-1 findings

| Id | Status | Evidence |
|----|--------|----------|
| M1 | Fixed | connect.ts:235-252 reads every connected or error row of the tenant. If `othersOnSameAccount` (google-account.ts:33-40) finds another connected person on the same account, it passes a null config to `disconnectConnection`. That skips only the remote revoke; the local revoke and the token delete (set_status 0700:1280-1282) still happen. A read error returns `failed` before any write, so fail-closed means "do not revoke and change nothing". The dialog adds the note through `disconnectDescription` (google-model.ts:60-73), using the same rule as people-section.tsx:89-94. Integration tests (google-oauth.test.ts "disconnect (M1 ...)"): one person, revoke once; two on one account, zero revoke calls, Bob still connected with his token row, and Bob's later Disconnect does revoke; two accounts, revoke once; manager forbidden; other tenant not_found. Unit tests cover the email/calendar-id rule; e2e covers the dialog sentence. |
| m1 | Fixed | connect-actions.ts:45 is `tenantFor(["owner"])`; google-model.ts:102 sets `check: i.isOwner`. The e2e manager test asserts zero buttons; the integration test asserts a manager is refused with no change. |
| m2 | Left, as allowed | No success-only timestamp exists on calendar_connections: 0700:23-26 adds only next_reconcile_at, sync_backoff_until and sync_failures, and the success note only resets sync_failures. The comments now say "last looked at" (0900:13-15, 147-149). |
| m3 | Accepted as is | No change needed. |
| m4 | Fixed | `wrong_address` is in GOOGLE_OUTCOMES with its sentence (google-words.ts:21, 42). `startRequestGate` checks the base URL first, so a bad base is `not_set_up` (connect.ts:77-82). Both routes catch a serverEnv error that names APP_BASE_URL and answer `not_set_up` (start/route.ts:32-40, callback/route.ts:24-31). Integration tests cover "not a url" and a non-local http base on both routes. |
| m5 | Fixed | pgTAP 013 now stamps through `calendar_reconcile_due_service(1000)` and asserts a calendar that is not due is not stamped. The F2 tests cover: a visit in progress (copied), no_calendar reached through the real set_status path and then cleared, reconciliation_required left alone (two people), and pending_external without a calendar refused by the database (23514). The integration test mirrors this; its no_calendar row is seeded, which is disclosed. |
| m6 | Fixed | start/route.ts:27-29 returns a 404 `text/html` page from `personGoneHtml` (google-words.ts:59-74). It is a static string: no interpolation, no tenant or person data, no code. Inline style is allowed by the CSP (style-src 'unsafe-inline'). |
| m7 | Fixed | The cookie is `__Secure-oiee_google_state` with Secure on the set (start/route.ts:67) and on every clear (callback/route.ts:17-19, which reuses stateCookieOptions). The gate accepts the APP_BASE_URL origin, or no Origin plus Sec-Fetch-Site: same-origin; with neither it answers `refused`. The seam needs NODE_ENV=test or APP_ENV local/test, read from process.env, so an unset APP_ENV is refused. Unit and integration tests cover each branch. |
| m8 | Fixed | oauth.ts:15-16 and 116-120, connect.ts:178-179 and code-map google.md now say the email is shown, used by P26 to group calendars, and comes only from the id token. The nit (missing revoke on the trigger function) is also fixed: 0900:249. |

## New findings

### Blockers

B1. The page's CSP blocks the redirect to Google: Connect cannot work in Chrome or Edge.
- Where: next.config.ts:28 (`form-action 'self'`, served on every page through `/:path*`). google-row.tsx:103 is a native
  `<form method="post" action="/api/integrations/google/start">`. start/route.ts:66 answers it with a 303 to
  https://accounts.google.com/o/oauth2/v2/auth.
- Scenario: an owner presses Connect. Chromium applies form-action to every redirect of a form submission (MDN on
  form-action; the WPT test form-action-src-redirect-blocked). It refuses the hop to accounts.google.com and logs
  "Refused to send form data ... violates form-action 'self'". The owner stays on the page with nothing happening. The
  state row and the cookie are made, but the flow never starts. Firefox does not block this, so a Firefox smoke test would
  pass. CI should catch it: the e2e test "Connect goes to Google with a state..." polls for the intercepted
  accounts.google.com request, and both projects are Chromium. Fix it before CI anyway.
- Fix: in next.config.ts, change it to `form-action 'self' https://accounts.google.com` (the only off-site form target).
  Assert it in tests/unit/pwa-headers.test.ts. The other route is a client-side navigation: a 200 page that sets the
  cookie and moves with a meta refresh or location.assign. The CSP change is smaller. Record a lesson (a CSP directive
  checked against every redirect of a new flow).

### Majors
None.

### Minors

n1. The Disconnect dialog contradicts itself when the account is shared.
- Where: google-model.ts:67-73. The base sentence always says "oiee ... gives up its access to Google Calendar". When
  the shared note follows, oiee keeps its access at Google, and the next sentence says so.
- Fix: when `accountSharedWith` is not empty, use a base without "gives up its access to Google Calendar" (for example
  "oiee stops adding visits to this calendar."). Also, the lead asked for one sentence, and the note is two. Lead's call.

n2. The shared-account rule only looks inside one tenant.
- Where: connect.ts:239-250 (filters `tenant_id`).
- Scenario: one Google account is connected in two businesses (a contractor working for both). Disconnect in A revokes
  the grant and silently cuts off B.
- Status: this follows the lead's ruling ("same tenant"). It is listed so the residual is a recorded decision. Fix if
  wanted: a service-only boolean check across tenants (no names shown) that also skips the revoke.

n3. A narrow race: a reconnect in flight can still be cut off.
- Where: connect.ts:235-252.
- Scenario: Alice's Disconnect reads the rows while Bob's callback for the same account is between the code exchange
  and the save. Alice's revoke then kills the grant Bob is about to store, and Bob's row shows Connected until the P26
  failure rule flips it.
- Status: rare, and the opposite race only skips a revoke, which is the safe side. Accept, or document it.

n4. Only connected rows count as "others", not rows in error.
- Where: google-account.ts:38.
- Status: acceptable. An error row has already lost access (refresh refused, or the unavailable rule) and needs a
  reconnect anyway; the comment could say so.

Checked and sound:
- The gate cannot be bypassed from a browser. Every cross-site POST carries its real Origin. Under the app's
  Referrer-Policy, a same-origin form post sends the real Origin, so the real page passes. A non-browser client can forge
  the headers but still needs the session cookie. An Origin of "null" answers wrong_address, which is harmless.
- The `__Secure-` cookie on http://localhost: current Chromium (cookie_util.cc `HasValidSecurePrefixAttributes` ->
  `ProvisionalAccessScheme`, with no feature flag) accepts the prefix on localhost. Both e2e projects are Chromium
  (Desktop Chrome, Pixel 7), and the e2e does nothing special. WebKit would drop the cookie, but no project uses it.
- Merge: 20261212060000_job_schedules.sql shares no function or table with 0900 and sorts before it. The maintenance
  route is main's version plus the purge only; `job_invoke` allows /api/jobs/maintenance (POST, JOB_RUNNER_SECRET); the
  reconcile cron still calls the claim that stamps last_checked_at. No conflict.
- provider-contracts.md runs 17, 18 (S7), 19 (B8). Every B8 reference in src, tests, docs/09-operations.md and the code
  map says section 19.

Security detail: side-session-notes/.../b8-review2-security.md (lead note 2). It covers no new token, code or nonce
leaks, and the seam and gate analysis.
