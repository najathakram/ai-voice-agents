# S2 fix brief 2 (lead rulings on the re-review of fix brief 1; verdict was FAIL)

Worktree `C:\ClaudeCode\ai-voice-agents\.claude\worktrees\s2`. The fixes of brief 1 are uncommitted there and stay.
Hard rule: an unknown outcome is never treated as known. Every item needs a test seen FAILING before the fix.

## Engine job (owns the database and `src/modules/scheduling/`, `src/integrations/google/{calendar,tokens}.ts`)
- **J1 (P1) A timed-out call must not be able to send later, and its lookup is not trusted at once.**
  `withCallBudget` (provider.ts:111-125) creates an AbortController; the signal goes through the provider into the
  adapter's `send()` and into `fetch`. The adapter checks the signal before EVERY send, including after a token
  refresh, a 401 retry and a rate-limit retry, and refuses to send once it has fired. After a budget timeout the
  outcome is `unresolved`: the visit keeps its state (pending_external for a create; reconciliation_required for a
  patch or delete), gets `recheck_after = now() + 2 minutes`, and only a lookup that STARTS after that time may
  conclude not-found (create failed), old times (patch did not land) or still-there (delete did not land). No
  immediate lookup after a timeout may free a slot, revert a move or mark a visit failed.
  Tests with the fake calendar: slow refresh then late create (no orphan event, no freed slot); slow patch then
  late landing (no confirmed visit at a time the calendar does not show).
- **J2 (P2) "unavailable" after a ready lookup must not hang forever.** On every step that answers `unavailable`
  (book.ts:476, 662, 701 and siblings) call `connectionIsDead`; dead means the H4 path (visits become
  `external_stale`, owner resolves keep or cancel; a cancel is no longer refused). Not dead means retry on a later
  run. The job reserves a share of its per-run budget for each pass (settle, move, recheck, cancel) so stuck
  bookings cannot starve the others; oldest first inside each pass.
- **J3 (P2) Wire `unavailable_since` fully.** The resolver records unavailability for every reason it returns
  `unavailable` (including missing configuration, resolver.ts:27). Every successful provider call clears it
  (`note_available(true)`). "Dead" requires continuous unavailability of 30 minutes AND at least three failed
  attempts in that window; one passing error never marks a working connection dead.
- **J5 (P2) Reconnecting never silently re-points old visits.** Every reconnect creates a NEW connection row and id;
  the old one becomes `replaced` and its open visits `external_stale`. The engine reaches an existing event only
  through the visit's own stored `external_calendar_id` and connection id, never through the current handle's
  calendar id (book.ts:607, 645, 700). A re-attach pass in the job: for each stale visit whose stored calendar id
  equals the new connection's, look the event up by id; found and matching our record means re-attach to the new
  connection (audit row); not found or different means it stays stale for the owner to resolve. A 404 on delete
  counts as success only on the visit's own calendar and connection.
- **J6 (P3)** `cancelVisit` reloads the visit after taking the claim and uses only those facts (book.ts:688-697).
- **J7 (P3)** A visit sent for checking during a move records the new event id (and sequence), so Keep cannot
  orphan the new event.
- **Tests the re-review found missing** (each must fail with its guard removed; show it): H5 in the SQL move
  (sql:1232) and book.ts:600; H9 revert sweep (sql:1353) in a test where the global sweep cannot mask it; H10
  re-encrypt on reconnect (tokens.ts:52-73); H11 table check (sql:86) reached directly, and the Zod refine
  (hours.ts:21); H13 for `pending_external`, `reconciliation_required` and `completed` (sql:361, 364).

## Token job (unit tests only; NO database, no `supabase` commands; owns ONLY `src/integrations/google/oauth.ts`
## and `tests/unit/google-oauth.test.ts`)
- **J4 (P2)** Remove the library's default request and response interceptors from the OAuth2Client's transporter
  (they can log request URLs and token responses when `GOOGLE_SDK_NODE_LOGGING` is set). Revoke goes back to our
  own POST with the token in the form body, never in the URL. Restore the test "the token is never in the URL".
  New tests: with `GOOGLE_SDK_NODE_LOGGING` set and a spy on console and process stdout/stderr, a code exchange,
  a refresh and a revoke write nothing that contains a token, a code or a client secret; an error thrown from each
  carries no token, code or raw response body. Check against the installed type definitions that the interceptor
  API you use exists; if removal is not possible through public API, stop and report rather than patching privates.

## Recorded for S2 P3 (not for these jobs)
The OAuth route does not exist yet, so `state` cannot be reviewed. P3 must prove it is signed, single-use, bound to
the tenant and the signed-in person, and expires in ten minutes.

Gates (engine job): lint, typecheck, `test`, `test:integration`, `build`, `check:env-exposure`, `test:rls`, once
each on the final code. No E2E. Token job: lint, typecheck, `corepack pnpm test -- google-oauth`.
