# Review: GET /api/notifications/bell (1db694e) and dispatch tests (059da9c)

Reviewer: Opus, medium effort, independent, read-only. Verdict: PASS, no blockers.

1. Session and membership: PASS. requireRole(ANY) plus the user's RLS client; bellData filters tenant_id and user_id; the notifications select policy is user_id = auth.uid() and private.is_member(tenant_id). No service role.
2. Signed out, removed member, other business: PASS. The proxy redirects signed-out users (the client keeps its last state); the active tenant is chosen only from the user's own active memberships; no membership is 403 with no data.
3. Caching: PASS. no-store on the response and the fetch; sw.js passes /api/* to the network; the route is dynamic.
4. Logs: PASS. No logging on these paths.
5. Dispatch tests: PASS. The no-handler assertion is unchanged; both twilio cases fail without the twilio handler (checked by removing it).

Minor findings, all fixed in the follow-up commit:
- Any failure answered 403. Now an AuthorizationError is 403 and any other failure is 500; neither carries data.
- Dynamic rendering relied on cookies() inside a try. The route now calls connection() first.
- A slow older poll could overwrite a fresher count. The hook now keeps only the newest answer.
- loadBellData had no unit test. tests/unit/notifications-bell-data.test.ts now covers 200, all three 403 reasons and 500.
Added: tests/integration/notifications-bell-route.test.ts (real route, real sessions): own alert only; a cookie naming another business opens nothing; another business's owner never sees this one's alert; a removed member gets 403 with no data; no session gets 403.
