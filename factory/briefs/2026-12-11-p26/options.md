# P26 options: the Google Calendar copy, "repaired within minutes" (Architect seat)

Pinned: fix/s2 @8a12705 (worktree s2). Line numbers below are at that sha unless marked. `M:` = `supabase/migrations/20261209000500_scheduling.sql`.
Facts checked at the sha: CLAUDE.md:11 (confirm after write, no bypass), provider port has no list call (src/modules/scheduling/provider.ts:61-77),
job budget MAX_ROWS 12, 50 s, three passes (src/modules/scheduling/reconcile.ts:47-57), edges include rr->confirmed (M:340),
appointments carries settle_token/settle_until and current_event with check `pending_external => current_event not null` (M:124-148),
0500 is on main (`git ls-tree main`) and 0600 follows it, Google quotas 10,000 requests/min per project and 600/min per user (docs/contracts/provider-contracts.md:392),
patch costs 3 quota units (provider-contracts.md:463). `events.list` with `privateExtendedProperty` is NOT yet in provider-contracts.md: it must be verified before any build that uses it (CLAUDE.md:10).

What every option keeps (DB only, not in question): visit states and edges (M:330-352), the transition trigger, holds and their idempotency index (M:151, 768-935),
slots and freeBusy, settings CRUD (M:1926-2306), OAuth and token encryption (src/integrations/google/oauth.ts, tokens.ts; M:2307-2499), job leases (M:2500),
the exclusion constraint `appointments_no_overlap` (M:153-155), tenant RLS. Every option must still fix the R8 lock order (P19 deadlock, TASKS.csv:23): it is a database defect, not a calendar one.

---

## O0. Do nothing new: finish today's exact design

- **Logic lives in:** three places that must agree: the SQL decision table `calendar_event_begin_service` (M:1157), the TS step runner `stepRow`/`perform` (book.ts:240-307), and `appointment_follow_ledger` (M:1058) plus flags/due/adopt (M:1386-1630).
- **Stays:** everything. **Goes:** nothing. Still to build: SPEC section 7 (claim moved to its own table, one total lock order R8), R1 to R13 in begin/record, fixes from step B review 2 ((i)(ii)(iv) use wall clock, (vii) cannot fail, waitBlocked ignored, file split).
- **Files:** M (0500 rewritten in place again), book.ts, reconcile.ts, both model/concurrency test files, unit invariants.
- **Diff estimate:** src +250/-150, SQL +700/-450, tests +400/-250. End size about src 2,050 / SQL 2,925 / tests 7,900.
- **Migration:** in-place edit of merged 0500 (unsafe for any database that already applied it).
- **Caller hears "booked":** after a ledger step records `present` with the visit's times; on timeout the visit stays pending_external, caller hears pending; the job resolves it after the 120 s settle window.
- **Late write / deleted event / person edit / staff move / disconnect / Google down:** settle windows (120 s), present_late, new ledger row per event id, adopt pass on reconnect, rr after 30 min. All specified in SPEC R1 to R13.
- **"Within minutes":** not the goal; drain is "12 job runs 3 minutes apart" (S2-stepB-report.md:79).
- **Tests:** all kept as written.
- **Why not:** the owner ruled against "exact at every moment" on 2026-12-11 (TASKS.csv:52). 11 failed review verdicts on this design (inventory.md:60,71), and the spec assumptions A1 and A3 are not Google documentation (pack section 6).

## O1. Smallest change: keep the ledger, delete the timing machinery

- **Idea:** keep `calendar_events`, the per-visit claim and the begin/record RPCs, but stop trying to know what an unknown write did. An unknown create is simply sent again with the same id (409 means it is there, then GET). Add one list pass per calendar that finds our events by a private extended property and deletes any that no live row wants.
- **Logic lives in:** still split between begin (SQL) and stepRow (TS), smaller.
- **Stays:** ledger table, current_event FK, claim (moved to a table per R8), begin/record with fewer outcomes (present, absent, refused, unknown), adopt pass, flags (a) pending over 30 min and (b) dead connection.
- **Goes:** SETTLE and check_after (R1), present_late (R2), R6 busy, R10 20 s rule, R13 10 min rule, flag (c) unsettled rows, INV-6/8/10 bookkeeping.
- **Files:** M or a new migration, book.ts, reconcile.ts, provider.ts (+listOurEvents), calendar.ts, tests.
- **Diff estimate:** src +180/-120, SQL +200/-550, tests +400/-1,400. End size about src 2,020 / SQL 2,325 / tests 6,700.
- **Migration:** new forward migration 0700 that alters the ledger and replaces functions (preferred), or in-place rewrite of 0500 if no shared database applied it.
- **Caller hears "booked":** same as O0 but no settle wait; the job retries the same id next run.
- **Edge cases:** late create on a cancelled visit: list pass deletes it. Deleted event: new ledger row, next seq. Person edit: next step patches. Staff move: new row on new connection, old row deleted. Disconnect: rows dead, person asked. Google down: rows unknown, re-sent each run, rr after 30 min.
- **"Within minutes":** list pass every 5 min per calendar; job still capped at 12 rows per run (reconcile.ts:48), so after a one-hour outage the backlog drains at about 720 rows an hour.
- **Tests:** keeps the ledger test file mostly; drops every settle-window and present_late test (same list as O2 below), restates F1, INV-4 (a)(b)(c), J1a to J1d as "within N minutes".
- **Weakness:** keeps the parts that three reviews found new holes in (event ids in rows, outcomes decided per case, claim). Small diff, same shape.

## O2. Desired-state reconciler (AUDIT option 1, recommended)

- **Idea (level-triggered, like a Kubernetes controller or Google's own sync guide):** the visit row says what Google should show. One function makes Google match. A per-calendar pass lists our events by a private extended property and fixes any difference. Nothing records what a write did; we read Google instead.
- **Logic lives in:** one TS function `syncVisit(visit)` in book.ts (read desired state, insert/patch/delete with our id, record with a version check) and one per-calendar function `reconcileCalendar(connection)` in reconcile.ts (list ours, compare, call syncVisit or delete strays). One SQL record RPC `calendar_sync_record_service` that is the only place a visit becomes confirmed by the calendar.
- **New columns on appointments (owner approves):** `calendar_connection_id`, `calendar_event_gen` smallint (event id = visit hex + gen hex, today's `eventIdFor`, book.ts:152), `sync_version` (bumped by the transition helper on any change of staff, times or status), `synced_version`, `sync_attempts`, `next_sync_at`, `sync_problem` text enum. On calendar_connections: `next_reconcile_at`.
- **Stays:** states, edges, holds, slots, settings, OAuth, tokens, exclusion guard, job lease, rr after 30 min for pending (L1), owner Keep/Cancel on rr (audited).
- **Goes:** `calendar_events` table (M:199-235), its guard trigger (M:389-421), wanted/converged helpers (M:497-520), claim (M:984-1017, settle_token/until), the step protocol (M:1018-1385), flags/due/adopt/release as written (M:1386-1630), present_late, every settle window, the 30 min row flag, listCalendarLeftovers as a ledger query.
- **Files:** new migration, book.ts (rewrite to about 230 lines), reconcile.ts (about 220), provider.ts (+listOurEvents, extended property on EventInput), calendar.ts (+list, +extendedProperties.private on insert), queries.ts (leftovers from sync_problem), actions.ts (releaseCalendarEvent becomes "stop syncing this visit"), tests.
- **Diff estimate:** src +420/-500, SQL +400 new migration (60 lines of drops, 340 new) or +300/-900 if 0500 is rewritten in place, tests +1,700/-2,900. End size about src 1,880 / SQL 2,075 (in place) / tests 6,500.
- **Migration:** new forward migration `2026121x000700_scheduling_sync.sql` (drop ledger objects, add columns, new RPCs). 0500 is merged on main; forward-only is the standard and safe for any applied database. If the owner confirms no shared database applied 0500, an in-place rewrite gives one readable file; either way one migration, approved first.
- **Caller hears "booked":** confirm call = tx1 held->pending_external (commit, exclusion still held) -> synchronous `events.insert` with our id, private property {tenant, visit}, `sendUpdates=none`, 8 s budget (resolver.ts:8) -> on 2xx, or 409 then GET showing our property and the visit's times, tx2 records with version check -> confirmed. Only then "booked" (CLAUDE.md:11). On timeout, 5xx or unknown: visit stays pending_external, caller hears "your request is in, we will text you when it is confirmed" (UC05 pending/callback, docs/15:32). The next run sends the same insert again; a late landing makes it answer 409, then GET, then confirmed and the caller is notified. No window is needed because the create is idempotent.
- **Late-landing write:** create: as above, or if the visit is no longer live the list pass finds an event of ours that no live visit wants and deletes it. Patch: the list pass compares times with the row and patches again. Delete: only ever sent for an old gen or a non-live visit, so it can never remove the current event (gen increments on every connection change).
- **Deleted event (by a person):** list pass (with `showDeleted`) sees it cancelled or missing for a live confirmed visit: gen + 1, insert again, note in open items "re-added to Alice's calendar; cancel it here if that was meant". Second removal within 24 h: stop, sync_problem = removed_by_person, ask a person (do not fight a human).
- **Person edits the event:** next pass patches back to our times and notes it; second edit within 24 h: stop and ask. Our app is the place to move visits (docs/05:21 "Owner can edit/override with audit").
- **Move between staff calendars:** DB move commits (exclusion holds the new slot), gen + 1, connection = Bob's. Inline: insert on Bob, then delete on Alice. Caller hears "moved" only if Bob's insert succeeded, else "moved, confirmation to follow". Any leftover on Alice is found by her list pass.
- **Disconnected (withdrawn/revoked):** no writes; pending visits go to rr at once (dead connection, today's rule M:581-595); confirmed visits stay confirmed in our records with sync_problem = no_calendar and the screen says "N upcoming visits are not on Alice's Google Calendar". Events on a revoked calendar cannot be removed by us; listed for the owner.
- **Replaced connection (reconnect):** the new connection's first list pass finds events carrying our property; a visit whose current id is found is adopted by setting calendar_connection_id (audited); visits not found are inserted; strays are deleted. No adopt protocol needed because Google is the index.
- **Google down for an hour:** inline calls time out, visits pending, callers told pending; per-connection backoff 1, 2, 4, 8, 10 min; pending over 30 min -> rr and a person is asked (L1 kept) while the job keeps trying; rr -> confirmed when the write lands (M:340). Within 10 min of Google answering again, every difference is repaired.
- **"Within minutes" as a number:** job every minute (Vercel cron on a plan that allows it, or Supabase pg_cron + pg_net POST to the existing route, route.ts:23-29); each run lists 1/5 of calendars (`next_reconcile_at`), so each calendar every 5 min; dirty visits (`sync_version > synced_version`) retried each run with backoff; per run 50 s budget (keep OVERALL_MS), up to 200 calendars and 100 visit writes, concurrency 8. Promise: on a usable connection any difference is repaired within 10 minutes; any pending visit is confirmed or a person is asked within 30 minutes plus one run.
- **Scale/quota at 100 tenants x 10 staff:** 1,000 list calls per 5 min = 200/min against 10,000/min per project; 0.2/min per user against 600/min (provider-contracts.md:392). Writes only on change. Per-visit polling is avoided on purpose (50 visits x 1,000 calendars every 5 min would be 10,000/min, the whole project quota).
- **Future:** BUILD NOW version check, gen id, list pass. SEAM NOW `listOurEvents` on the port and `reconcileCalendar(connection)` callable from anywhere. LATER push watch channels call reconcileCalendar for faster repair (pack section 6: notifications drop, so the pass stays), a second provider behind the same port.

## O3. Transactional outbox, one serialized writer per connection (SPEC section 9)

- **Idea:** every visit change appends an operation row (upsert visit on connection with gen, or delete event id) in the same transaction; one consumer per connection holds a lease and applies operations in order; a reconcile list pass still catches person edits, dropped and late writes.
- **Logic lives in:** the outbox writer inside every RPC that changes a visit, the consumer, and the reconcile pass (three homes).
- **Stays/goes:** like O2, but adds `calendar_ops` (seq, connection, op, state, attempts) and per-connection leases.
- **Diff estimate:** src +480/-450, SQL +450/-750, tests +1,900/-2,600. End size about src 1,990 / SQL 2,375 / tests 7,000.
- **Caller hears "booked":** either the confirm call drains its own op inline (it must take the connection lease, so one slow call blocks that person's whole queue) or the caller always hears pending. Coalescing ops for one visit (only the latest matters) turns the queue into desired state anyway.
- **Edge cases:** as O2, plus ordering bugs when a lease lapses mid-op, and an op table to clean up.
- **"Within minutes":** same 5 min pass plus queue latency.

---

## Tests on fix/s2, per option

O0 keeps all. O3 follows O2. O1 keeps the ledger file but otherwise follows O2's drop list.

**O2, kept as acceptance tests (same assertion, invariant still applies):**
- scheduling-model.test.ts: :872 clean run; :821 F3 a 429 never makes a visit failed.
- scheduling-concurrency.test.ts: (ii) :153, (iv) :190, smoke races :226 :240 :257 :268 :284 :297 :309, (vi) :351, (vii) :392 (after fixing it so it can fail, step B review 2).
- scheduling.test.ts: all (no calendar, overlap races, tenant isolation, reporting, tokens, logs).
- scheduling-fixes.test.ts and scheduling-fixes2.test.ts: all but the J5 test at fixes2:114 (restated).
- scheduling-ledger.test.ts: B1, B2, B3, B4, B7, B8, B9, B10, B11, B12, M1, M2, M3, M4, M5, M8, T12, C1, C2, C3, C4, J-a, J-b, T3, T3b, R-keep/R-cancel, :947 compares connections, misc (they describe outcomes, not mechanism; their setup changes from ledger rows to sync columns).
- unit: scheduling-slots, -hours, -status, -crypto, google-calendar, google-oauth, fake-calendar-late (A2, A3, P1, late-landing fake stays useful).

**O2, restated as "repaired within N minutes" (N = 10, pending N = 30 plus one run):**
- scheduling-model.test.ts: :768 F1 and :772 5xx create (confirmed within N, exactly one event, never failed); :776 INV-4 (a), :785 (b), :794 (c) (calendar shows the row's times within N after the late patch lands); :803 overtaken late patch; :812 person edit (reverted within N, second edit asks a person); :825 F2 calendar down for good (rr within 30 min plus one run, Keep works); :837 F2 move to Bob refused (person asked, one action clears); :861 R7 completed visit (synced or person asked within N, never "syncing" for ever); :878 control (owner "stop syncing" leaves a stable state); :1005 random fc.commands run (after drain: every live visit on a usable connection matches Google, no event of ours for a non-live visit on a reachable calendar, no visit confirmed without its event).
- scheduling-ledger.test.ts: B5, B6 (absent create is sent again, not failed; failed only on a documented refusal), M6, M7, T10 (ids distinct per gen), T2, T4, T11, J1a, J1b, J1c, J1d (no 2 min window, within N), T5 (budget per pass), T1/T1b (leftovers from sync_problem), J5a to J5d (adoption by listing), :874 claims rounds (restated: overlapping request and jobs never confirm without the event, never two events).
- scheduling-concurrency.test.ts: (i) :116 restated against the sync record RPC instead of begin_external.
- scheduling-fixes2.test.ts:114 J5 (old connection's events found by listing, not by a ledger row).
- scheduling-ledger.property.test.ts: rewritten on the new model (same drain property).
- unit scheduling-model-invariants.test.ts: keep INV-2 (:267) and status edges (:278-298); the rest rewritten as the new drain check.

**O2, dropped (the invariant no longer exists):**
- scheduling-model.test.ts: :841 INV-10 original and :851 INV-10 revised (no release of ledger rows; replaced by one new test: a late delete of an old gen never removes the current event); :884 group, :915, :928, :957 present_late and begin's window (R2, R13).
- scheduling-ledger.test.ts: T13 :556 (check_after), :904 and :919 (claim refusals).
- scheduling-concurrency.test.ts: (iii) :173 a claim does not modify appointments (no claim).
- unit scheduling-model-invariants.test.ts: :94-127 F1 window cases (INV-8, A1), :174-190 F3 sent_at (INV-6), :192-206 INV-6 check_after, :208-224 INV-10, :226-247 release rules R5/R6, :249-265 begin and present_late (R1, R2, R13).

New tests O2 needs: list pass deletes a stray of ours and leaves other events alone; person delete re-added once then asks; reconnect adopts by listing; version check refuses a confirm after a concurrent move; quota budget per run.

---

## Architect scores (0 to 4)

| Criterion | O0 | O1 | O2 | O3 |
|---|---|---|---|---|
| Industry-standard pattern | 1 | 2 | 4 | 3 |
| One home for the logic | 1 | 2 | 4 | 2 |
| Simplicity | 0 | 1 | 3 | 2 |
| Future-proofing | 2 | 2 | 4 | 3 |
| Scale (100 x 10) | 1 | 2 | 3 | 3 |
| Performance (Google quota) | 3 | 3 | 4 | 3 |
| Expected diff size (smaller is better) | 3 | 2 | 2 | 1 |
| **Overall** | **1** | **2** | **3** | **2** |

Evidence, one line each:
- Pattern: O2 is a level-triggered reconcile loop with idempotent client ids, the shape AUDIT.md:46-52 calls "how most booking products work"; pack section 6 says a periodic reconcile is required anyway (watch notifications drop). O0's A1/A3 are spec assumptions, not Google docs (pack section 6). O3 is the transactional outbox, standard for messages, but here ops coalesce into desired state.
- One home: O0 splits decisions across M:1157 begin, book.ts:240-307 perform and M:1058 follow; O2 has syncVisit plus one record RPC; O3 adds an outbox writer to every visit RPC.
- Simplicity: O0 drew 11 failed verdicts (inventory.md:60,71) and step B review 2 still FAIL; O1 keeps the ledger and claim that reviews 3 and 4 found holes in (S2-review-4.md:1-15).
- Future: O2 SEAM NOW `listOurEvents` and `reconcileCalendar` let watch channels and a second provider plug in LATER; O0 requires every provider to meet A1 to A3.
- Scale: today's job handles 12 rows per run (reconcile.ts:48); O2 lists 200 calendars per run at concurrency 8 inside the 50 s budget (reconcile.ts:50).
- Quota: O2 = 200 list calls/min vs 10,000/min per project and 0.2/min vs 600/min per user (provider-contracts.md:392); patch costs 3 units (provider-contracts.md:463), only on change.
- Diff: O0 about +1,350/-850; O1 about +780/-2,070; O2 about +2,520/-3,400 (mostly deletions, end state smallest); O3 about +2,830/-3,800.
