VERDICT: FAIL

# Review B3 (pause, D3): independent, 2026-12-11

Scope: uncommitted B3 files on feat/s6 over ce668c6, judged against decision.md section 3 (red F2), the "B3 pause" failing tests, brief-B3-pause.md, BUILD-NOTES.md, .claude/rules, docs/24 and LESSONS-DIGEST.
Gates: `corepack pnpm typecheck` exit 0. `corepack pnpm lint` exit 0. `corepack pnpm vitest run --project unit pause-view pause-routing-job pause-model settings-sections`: 4 files, 49 tests, exit 0. I read pgTAP, integration and e2e but did not run them (CI decides).

2 majors, both in the tests. The product code holds. Both fixes are small.

## What holds
- DB pattern (L-010, L-017): every change RPC is SECURITY DEFINER with `search_path = ''`. Each one checks the role, locks the tenants row FOR UPDATE, checks the role again, then writes and audits in one transaction. Audit metadata holds only ids and enums (pgTAP 009:169, 279, 312). Unknown, foreign, staff and suspended callers all get `{error:'not_found'}`. Clients have SELECT only on both tables. `routing_desired_service`, `routing_observed_record_service` and `private.receptionist_paused_at` are revoked from public, anon and authenticated and granted only to service_role.
- One definition: `private.receptionist_paused_at` is the only place that decides "paused now". No desired state is stored. The routing row holds only what was observed (L-019), and a failed read keeps the last reading and marks it `unknown`.
- Scheduled pauses: the window is `first_day::timestamp at time zone tz` up to `(last_day+1)`, using the zone saved on the row. The DST test and the zone-change test match the decision's exact instants (009:79-90). Overlaps are refused by a gist exclusion constraint that covers only live scheduled rows. The checks for span, 365 days ahead, 12 upcoming and the past cutoff (in the business's zone) are all enforced in SQL.
- Job endpoint: `hasBearer` uses `timingSafeEqual` with a length guard. Only counts are returned, nothing is logged, and the endpoint answers 500 "failed" with no detail. The adapter is hard-wired to `notConnectedRouting` in both route.ts:22 and actions.ts:149, so no real provider can change. Each tick reads, applies only on a difference, reads again and records the second read. A lost write is judged by the read that follows it (L-027).
- Copy: "calls go to your voicemail" appears only in `pauseView`, and only when the reading is observed, fresh and matching. With not_connected the text is "Pause saved, not active yet" plus NOT_CONNECTED_DETAIL, locked by unit, integration and e2e tests. No en or em dashes in shipped files. The service actor shows as "oiee".
- Roles: owner and manager can pause. Staff are refused in SQL and in the action, get the permission state on /settings/pause, and see the banner text with no buttons.
- pgTAP plan(130) matches the 130 assertions. The decision's failing tests all exist, and each is red at 4d04470 (the table, the RPCs and `@/modules/pause` are missing).

## Builder deviations (ruled)
- `p_tenant_id` first on every RPC: accepted. This is the house pattern, and the decision's signatures left the tenant implicit.
- `pause_resume` with no id parameter: accepted. It matches the decision ("ends the open manual row AND any scheduled row active now").
- No Undo for a scheduled pause, only the confirm line and a Cancel button on each row: accepted. The decision defines Undo only for a resume (`pause_reopen`), and a cancelled pause can simply be scheduled again.
- `attempts` and `mismatch_since` columns: accepted. `attempts` is in the decision. `mismatch_since` is what the "over 5 minutes" clock needs, and it is written only by the service RPC.
- The banner has its own `aria-live` region: accepted. It is always mounted and is not the element that mounts with the text, so the L-015 failure mode does not apply. Today's `role="status"` belongs to the client-side TodayQueue toast, which the server-rendered banner cannot reach.

## Findings

1. **major** tests/e2e/pause.spec.ts:195-197 ("recent changes say who and when"). The test asserts "No changes yet." but runs 7th in a serial file (`fullyParallel: false`) on the tenant shared by the whole describe. The earlier tests have already written `pause.started`, `pause.resumed`, `pause.scheduled` and `pause.cancelled` audit rows. `reset()` deletes only pause and routing rows, and `audit_log` is append-only, so `pause_history` is never empty at this point. The test fails on every first attempt. In CI it passes only on the retry, which starts a new worker and tenant, so the suite reports it as flaky. Locally (`retries: 0`) it fails outright. Fix: drop the "No changes yet." assertion. Instead, count `pause-history` items before the click and expect one more item with "Paused the receptionist" and the owner's address after it. If the empty state should still be covered, give that one test a fresh tenant of its own (L-026).

2. **major** supabase/tests/database/009_s6_pause.test.sql:185 and 189. Two legs of the decision's "[X] pause RPCs and pause state for tenant B called by A" test cannot fail:
   - (a) Line 185 calls `pause_cancel(B, <made-up id>)`. Without the role check it would still answer `not_found`, because no such row exists.
   - (b) Line 189 ("[X] owner A selects 0 pause rows of B") runs after line 129 deleted B's only row, so it passes even if the SELECT policy let everyone read.
   
   Nothing in pgTAP or integration covers the other cross-tenant shape: A's own tenant id with B's pause id (`pause_cancel(A, b_id)`, `pause_reopen(A, [b_id])`). The code is correct today (every lookup filters on `p.tenant_id = p_tenant_id`), but these are the cross-tenant gate tests and they must fail on the wrong value. Fix: before the [X] block, seed as the database owner one future scheduled row for B (`b_future`) and one manual row for B that B's owner ended within the last 60 seconds (`ended_by` set to B's owner). Then assert as A:
   - `pause_cancel(B, b_future)` returns `not_found`, and so does `pause_cancel(A, b_future)`;
   - `pause_reopen(A, array[b_manual])` returns `expired` (A's own tenant, B's id: nothing reopened), and `pause_reopen(B, array[b_manual])` returns `not_found` (role check);
   - a SELECT of B's rows as A returns 0 while B has 2 rows;
   - both B rows are unchanged afterwards (`cancelled_at` and `ended_at` as seeded).
   Update `plan()` to match.

3. minor src/modules/pause/present.ts:134-145 and src/modules/pause/schedule.ts:37. While routing is not connected, three pieces of copy make claims the code cannot keep:
   - the "upcoming" view says "Pauses tomorrow at 12:00 am. Your receptionist answers again on ...";
   - the confirm line says "Your receptionist stops answering on ...";
   - the resume toast (pause-screen.tsx:111) says "Receptionist turned back on."
   With the adapter not connected the receptionist never stops answering. The decision lists the upcoming state, but the chair's ruling wants "the honest 'not active yet' state, on every screen that shows pause". Fix: pass `routing` to the upcoming branch. When it is null or not_connected, keep the title and use NOT_CONNECTED_DETAIL as the detail. Add "(not active until call routing is connected)" to the confirm line in the same case. Change the toast to "Pause ended." Add a unit row for each.

4. minor src/modules/pause/routing-job.ts:114-122 and 166-167; src/modules/pause/actions.ts:145-155. A tick reads the desired state for every tenant once, at its start. Ticks are not serialized: a cron tick and a "Try again" can overlap, and a tick can take up to 45 s. A slow tick can therefore apply a pause the owner has since ended, and leave it for up to a minute. This is harmless today (not_connected) and the next tick corrects it. But concurrent applies, and duplicate `routing.applied` audit rows, become real once S3/S8 add an adapter. Fix, before any real adapter lands: give each tenant a lease (for example `routing_claim_service(p_tenant_id)` setting `claimed_until = now() + 30 s` where it is null or past, returning false otherwise), and re-read the desired state for that tenant just before `apply`. Note for the lead's S3/S8 brief.

5. minor src/modules/pause/actions.ts:149 with routing-job.ts:114-115. "Try again" runs `routing_desired_service()` over every active tenant, and an unfiltered SELECT of all routing rows, then filters in JS. A manager can repeat this as often as they like. Nothing leaks (only counts come back), but the cost grows with the number of tenants. Fix: add an optional `p_tenant_id` to `routing_desired_service`, filter the prior-row query with `.eq("tenant_id", ...)`, and allow at most one retry per tenant every 30 s (for example, check `updated_at` on the routing row).

6. minor src/components/pause/pause-screen.tsx:84-97 and 120 (`takeBack`). The Undo of "Pause saved" calls `pause_resume`, which also ends any scheduled pause running now. Suppose the page was loaded before a scheduled pause began at midnight. The owner flips the switch, which creates a manual pause, then presses Undo. That also ends the scheduled pause they never touched. Fix: have the Undo end only the row `pause_now` returned. Add `p_ids uuid[]` (optional) to `pause_resume`, or add a small `pause_end(p_tenant_id, p_id)`, owner or manager, audited, manual rows only.

7. minor src/components/today/pause-banner.tsx:37. When `tryAgain` is true, the banner link reads "Try again" but only goes to /settings/pause, where the real Try again button is (ui-quality: a control must do what it says). Fix: label it "Open Pause" in every state, or make it a client button that calls `retryRouting`.

8. minor src/components/pause/pause-screen.tsx:201-217. The switch's accessible name is "Answer calls", and it reads "off" while a not-connected pause is saved, even though calls are still answered. The view text below corrects this, but a screen reader hears the switch first. Fix: rename the label to "Pause receptionist" (checked = pause wanted), or add the view title to `aria-describedby`.

9. minor src/modules/pause/routing-job.ts:114 / migration `routing_desired_service`. Only tenants with `status = 'active'` are routed. A tenant suspended while a provider pause is in place would keep forwarding forever. This doesn't matter now, but should be decided before S8: either undo a pause on suspension or document that suspension also takes the number offline. Note for the lead.

## Lessons cited
L-010, L-015, L-017, L-018, L-019, L-026 and L-027 are all applied and hold, apart from findings 1 (L-026) and 4 (L-017 for ticks, deferred to S3/S8).
