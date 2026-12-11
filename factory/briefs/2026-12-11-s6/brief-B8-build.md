role: builder
Item S6-B8 plus P26-F2 and P33 (lead, 2026-12-11). Worktree `.claude/worktrees/b8`, branch feat/b8-google from main 304e16d.
This file is the build brief. It sits on top of brief-B8-google-connect.md and decision.md section 6 plus its "B8 Google
connect" failing tests. Where they differ, this file wins. Build notes 3 to 10 in BUILD-NOTES.md still apply, except
that the migration is named `20261212090000_google_oauth.sql`. Lesson ids start at L-060. HIGH risk: an Opus high
review follows, so write for a reviewer who will try to break it.

## 0. Calendar id (lead decision): see section 9 at the end of this file. Build everything else first.

## 1. Migration `supabase/migrations/20261212090000_google_oauth.sql` (new file only)
- `public.oauth_states`:
  - columns: id uuid pk default gen_random_uuid(); tenant_id uuid not null; staff_id uuid not null; user_id uuid not
    null references auth.users on delete cascade; nonce_hash text not null unique (hex sha256, 64 chars, checked);
    code_verifier text null (a seam, unused); created_at timestamptz not null default now(); expires_at timestamptz not
    null default now() + interval '10 minutes'; used_at timestamptz null.
  - FK: composite (tenant_id, staff_id) references public.staff (tenant_id, id) on delete cascade; tenant_id references
    public.tenants on delete cascade.
  - RLS enabled, no policies, `revoke all ... from anon, authenticated` (service only). pgTAP 000 must still pass.
- `public.oauth_state_create_service(p_tenant_id, p_staff_id, p_user_id, p_nonce_hash) returns jsonb`: SECURITY
  DEFINER, `set search_path = ''`, service_role only (revoke from public, anon, authenticated; grant to service_role).
  Rejects a staff id not in the tenant (`not_found`) and a malformed hash (`invalid`).
- `public.oauth_state_consume_service(p_nonce_hash) returns jsonb`: ONE statement,
  `update ... set used_at = now() where nonce_hash = p_nonce_hash and used_at is null and expires_at > now() returning`
  tenant_id, staff_id, user_id. No row: `{error: 'state_used'}` when the hash exists, else `{error: 'state_unknown'}`
  (an expired state counts as used: say `state_expired` when expires_at <= now()). Same grants.
- `public.oauth_states_purge_service() returns integer`: deletes rows whose expires_at is more than 1 day old. Same
  grants. Called from `src/app/api/jobs/maintenance/route.ts` next to `purgeUsageSignals`, with its own try so one
  failure does not hide the other result.
- P26-F2: `create or replace function public.calendar_connection_save_service(...)` with the SAME signature, copied
  verbatim from 20261211000700_scheduling_sync.sql:1189-1250. Add ONE thing: after the existing re-point, a second
  update points this person's visits that have NO calendar at the new connection:
  `where a.tenant_id = p_tenant_id and a.staff_id = p_staff_id and a.calendar_connection_id is null and
  a.status = 'confirmed' and a.ends_at > now()`, with the same sync_problem clearing. Count it into the audit payload as
  `visits_copied`. The existing trigger then bumps sync_version and takes the next generation (non-held), and the sync
  engine copies the visits. Past visits, held, cancelled and other people's visits are not touched. Keep the comment
  style and cite P26-F2. Do NOT touch sync.ts, the reconcile path or the delete path (another builder owns P26-F1).
  The grants survive `create or replace`; do not re-grant.

## 2. OAuth library (`src/integrations/google/oauth.ts`, scopes and id token only)
- `buildAuthorizationUrl` asks for the calendar scopes plus `openid email` (and the section 9 scope if A).
  `hasRequiredScopes` checks the calendar scopes only (openid and email do not decide anything).
- `TokenSet` gains `idToken: string | null`. Add `accountEmailFromIdToken(idToken, clientId): string | null`: decode
  the payload (no signature check: the token came straight from Google's token endpoint over HTTPS, contracts
  section 19). Return the email only when `aud === clientId`, `iss` is `accounts.google.com` or
  `https://accounts.google.com`, `email_verified === true` and `email` is a string of at most 254 characters. Otherwise
  null. The email is shown to people; it is never used as an identity.
- Unit tests in tests/unit/google-oauth.test.ts for every branch.

## 3. Routes (`src/app/api/integrations/google/start/route.ts`, `.../callback/route.ts`)
- Shared rules: `googleConfigFrom(env)` null means the workspace has no Google sign-in; both routes then redirect to
  `/settings/scheduling?google=not_set_up`. `redirect_uri` is `${APP_BASE_URL}/api/integrations/google/callback` from
  env only, never from the request (L-009); missing APP_BASE_URL is `not_set_up` too. Nothing logs a token, a code, a
  nonce or a response body.
- Start: POST only (a form on the settings page), signed-in owner of the active tenant only (use the same tenant and
  role helpers as the scheduling actions); the staff id from the form must be a staff row of THIS tenant, else 404 and
  no state row. 32 random bytes, base64url, as the nonce; its sha256 hex goes to `oauth_state_create_service`; the raw
  nonce goes in the `state` query parameter and in cookie `oiee_google_state`: `HttpOnly; Secure; SameSite=Lax;
  Path=/api/integrations/google; Max-Age=600`. Never SameSite=Strict, never `response_mode=form_post`. Answer 303 to
  the Google URL.
- Callback (GET): always clear the cookie (same path) on the answer.
  1. Cookie and `state` both present and equal by `timingSafeEqual` on equal-length buffers, else `state_mismatch`.
  2. Consume the state by its hash (one RPC call). Any error code ends here.
  3. The signed-in user must equal the state's user_id; re-check that user is still an owner of the state's tenant
     and that the staff row still exists in it. Else `refused`, nothing saved.
  4. `error=access_denied` (or any `error`) from Google: `consent_refused`, nothing saved.
  5. Exchange the code. Not ok: `google_failed`.
  6. `hasRequiredScopes` false: `missing_scope`, nothing saved (page text: "Google did not give access to your
     calendar. Connect again and allow both options.").
  7. No refresh token: save nothing; the old connection, if any, stays as it is (`no_refresh_token`).
  8. Calendar id per section 9; account email from the id token.
  9. `storeConnection(...)`; then 303 to `/settings/scheduling?google=connected`.
  Every outcome is a 303 to `/settings/scheduling?google=<code>`; the page maps codes to plain sentences.
- `src/modules/scheduling/connect.ts` (new, server only): the pure pieces the routes use (nonce, hash, constant-time
  compare, outcome codes and their sentences) plus the server actions Disconnect and Check now (owner only, staff of
  this tenant). Disconnect uses `disconnectConnection` from tokens.ts. Check now: find what P26 already offers for
  one connection (a token refresh or a single-connection reconcile entry). If nothing fits without touching the
  reconcile or delete path, Check now asks for the next reconcile now (`next_reconcile_at = now()` through an existing
  service RPC, or a new one in the migration). Say which in the report.

## 4. Screen (`src/components/settings/scheduling/google-row.tsx`, used from people-section.tsx)
Replace "Google Calendar: set up next" (people-section.tsx:126) with the row. Words exactly as decision.md section 6:
- connected: "Connected as alice@example.com. Checked 2 minutes ago." with Check now and Disconnect (confirm dialog,
  reuse confirm-dialog.tsx);
- not connected: "Not connected yet" with Connect (owner) or "Ask an owner to connect." (manager);
- withdrawn (status revoked or error from Google's side): "Access was withdrawn. N upcoming visits are not on
  Alice's Google Calendar." with Reconnect (owner);
- no Google config: "Google sign-in is not set up for this workspace." and no button;
- P26 leftovers list (whatever P26 exposes for this person; reuse, do not re-derive);
- shared calendar: "Bob uses this calendar too. A visit for either of you blocks the time for both.";
- footnote once under the people list: "Bookings sync to Google Calendar and are checked and repaired every few
  minutes."
- the `?google=<code>` result as a toast or status line (role=status), plain words, sentence case, no dashes.
Phone and desktop; every control works or says why it is disabled; keyboard; axe clean.

## 5. P33
`src/modules/scheduling/actions.ts:95` revalidates `/calendar`, which does not exist; the screen is `/appointments`.
Point it at the real route(s). Add `tests/unit/revalidate-paths.test.ts`: read every `revalidatePath(` call under
src/, take the literal or template path (template `${...}` parts match a dynamic segment), and fail unless a
`page.tsx` exists for it under src/app (route groups `(x)` add no segment; `[id]` matches a dynamic part). Red first:
it must fail on `/calendar` before the fix.

## 6. Tests (write first, record why each is red at 304e16d)
- tests/integration/google-oauth.test.ts: the seven named tests in decision.md "B8 Google connect", using the
  library's `fetch` seam (OAuthHttpOptions) for Google; no network. Plus: P26-F2 "a first connect copies the
  person's upcoming confirmed visits" (visit pointed at the new connection, sync_version up, generation up; a past
  visit, a held visit, a cancelled visit and another person's visit untouched).
- supabase/tests/database/013_s6_google_oauth.test.sql: oauth_states is service only (anon and authenticated get
  nothing), consume works once, expired is refused, purge removes only old rows, the F2 re-point as above.
- tests/e2e/settings-google.spec.ts: the screen states on seeded data (connected, not connected as owner and as
  manager, withdrawn with its count, not set up), the consent-refused callback result, Disconnect with its confirm,
  phone and desktop, axe. The full Google round trip is proven in the integration test (no fake Google server in the
  browser suite); say so in the report. Use L-034 (visible filter on positive locators) and L-050 (wait for hydration).
- tests/unit: oauth id-token parsing, connect.ts pure pieces, revalidate paths.

## 7. Rules
Synthetic data only (555-01xx, example.com). No live provider call. No secrets. Copy in plain words, sentence case,
no en or em dashes, product name "oiee". Run only `corepack pnpm lint`, `corepack pnpm typecheck` and the unit tests
you touch. Do not commit, stash, switch branches or push: the lead commits. Update `.claude/code-map/` (google.md,
scheduling.md, settings.md, INDEX if needed) surgically and run both validators. Report in 250 words or fewer.

## 9. Calendar id
PENDING the lead's answer (contracts section 19). Put the lookup behind one function in oauth.ts,
`primaryCalendarId(accessToken, idTokenEmail, http)`, returning `string | null`. Null means `google_failed`, nothing
saved. Never store `primary`.
Build option A provisionally (it may change to B):
- A: add the scope `https://www.googleapis.com/auth/calendar.calendars.readonly` as `CALENDAR_META_SCOPE`;
  `hasRequiredScopes` requires all three calendar scopes; `primaryCalendarId` calls
  `GET https://www.googleapis.com/calendar/v3/calendars/primary` with the bearer token through the same fetch seam,
  no retries, 8 s timeout, and returns the `id` string (1 to 1024 characters, never `primary`), else null.
- B (if the lead chooses it): no new scope; `primaryCalendarId` returns the verified id-token email.
Keep the change between A and B inside oauth.ts and its tests.
