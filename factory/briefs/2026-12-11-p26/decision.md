# P26 Google Calendar copy, "repaired within minutes": panel decision 2026-12-11T03:25Z @ 8a12705 (tier: Full, weights: Default 25/25/20/15/15)

Item: P26. Risk class: db. Run: run (first). Wall clock: about 30 min from pack (02:58Z) to ruling (target 90, cap 240).
Weights row reason: infrastructure (infra row 40/30/5/5/20), but it decides what a caller hears and what the owner's calendar shows; a User weight of 5 would hide that. Default row. On the infra row O2 still wins (3.05 vs O3 2.00).

Verdict line: O2 desired-state reconciler, with the red team's three fixes as conditions: the database stays the only truth, one pure planner decides what Google should show, one record RPC is the only way a visit becomes confirmed by the calendar, and every difference on a usable connection is repaired within 10 minutes. Owner boxes: 5.

## Options and scores

Red column: the red team scores nothing, so the chair scored it from red-team.md (O2 right shape if F1 to F3 land = 3; O1 and O3 inherit F1 to F3 plus their own = 1, 2; O0 rests on A1/A3 = 1).

| Option | Architect | Bug | User | Business | Red | Weighted (0.25A+0.25B+0.20U+0.15Bz+0.15R) |
|---|---|---|---|---|---|---|
| O0 finish exact design | 1 | 1 | 1 | 0 | 1 | 0.25+0.25+0.20+0+0.15 = 0.85, VETO |
| O1 keep ledger, drop timing | 2 | 1 | 2 | 2 | 1 | 0.50+0.25+0.40+0.30+0.15 = 1.60, out of scope (see below) |
| O2 desired-state reconciler | 3 | 3 | 3 | 4 | 3 | 0.75+0.75+0.60+0.60+0.45 = **3.15** |
| O3 outbox, one writer per connection | 2 | 2 | 2 | 2 | 2 | 0.50+0.50+0.40+0.30+0.30 = 2.00 |

Vetoes: O0 vetoed by Architect, Bug and User (breaks the owner ruling of 2026-12-11, TASKS.csv P26: option 1, "the event record and step protocol go"). Business raised none. The chair also rules O1 out on the same scope line: it keeps `calendar_events` and begin/record (Bug seat note).

## Decision

**Chosen: O2.** Final shape after the cross round and red team:

- **One home for the logic:** new `src/modules/scheduling/sync.ts`: `planCalendar(visits, events, now)` (pure: what Google should show vs what it shows, returns insert/patch/delete/ask/none per event), `syncVisit(deps, tenantId, visitId)` (inline and job writes), `reconcileCalendar(deps, tenantId, calendarId)` (list pass). **One gate:** SQL `calendar_sync_record_service` is the only place a visit becomes confirmed by the calendar and the only writer of `synced_version`.
- **Files:** `sync.ts` (new, about 260); `book.ts` (rewrite, about 230; drops claim, stepRow, perform, releaseEvent); `reconcile.ts` (rewrite, about 200: lease, hold sweep, stale flags, due visits, due calendars); `provider.ts` (+`listEvents`, private properties); `src/integrations/google/calendar.ts` (+list, `extendedProperties.private` on insert and patch); `queries.ts`, `actions.ts` (card actions replace `releaseCalendarEvent`); `types.ts`, `status.ts` small; `docs/contracts/provider-contracts.md` first (CLAUDE.md:10).
- **Expected diff:** src about +600/-500; SQL one new file about +460 (0500 untouched); tests about +1,900/-2,900; docs +40. About +2,950/-3,400 in all; smallest end state of the four.
- **Migration:** new forward `supabase/migrations/20261211000700_scheduling_sync.sql`, not an edit of 0500 (0500 and 0600 are on main, `git ls-tree main`; forward-only is safe for any database that applied it). Owner approves first (box 1).
  - appointments add: `calendar_connection_id` (composite FK with tenant), `calendar_event_gen smallint not null default 0 check (0..255)`, `sync_version int`, `synced_version int` (check synced <= sync), `sync_attempts smallint`, `next_sync_at timestamptz`, `sync_problem text check in ('no_calendar','edited_in_google','removed_in_google','duplicate','refused','stale','off')`, `sync_problem_at timestamptz`. Check `pending_external => calendar_connection_id is not null` replaces the current_event check.
  - calendar_connections add: `next_reconcile_at`, `sync_backoff_until`, `sync_failures`.
  - One BEFORE UPDATE trigger bumps `sync_version` on any change of staff, times or status, and bumps gen when the connection changes to a different `provider_calendar_id` (one home in SQL).
  - Rewritten with the R8 lock order (staff first, then visit; P19 bundled): hold, confirm, move, cancel, resolve, finish, connection save. New: `calendar_sync_record_service`, `calendar_sync_due_service`, `calendar_reconcile_due_service`, `appointments_flag_stale_service`, `calendar_sync_problem_resolve` (card actions, audited, SECURITY DEFINER, L-010).
  - **Removed (dropped in 0700):** table `calendar_events` with its policy, truncate trigger and guard (M:199-235, 304, 322, 389-427); `calendar_event_wanted`/`converged` (M:497-525); `current_event` column and FK (M:124, 237); `settle_token`/`settle_until` and claim/release RPCs (M:984-1017); open_event_row, follow_ledger, begin_external, begin, record (M:1018-1361); flag, due, adopt, release services (M:1386-1630). Rewritten: `appointment_calendar_state` (M:526) and `appointment_state_service` (M:1362) from sync columns, same `none|syncing|synced|needs_person` values (book.ts:94).
  - **Data migration: none for Google.** No live Google connection was ever made (H01 deferred), so no real event exists anywhere; only local and test rows. 0700 backfills the new columns from the current ledger row (gen = seq, its connection, synced only if `exists`), about 25 lines, then drops the table. On any shared database: export `calendar_events` and dry-run on a copy first.

**"Within minutes" as a number:** job every 1 minute; each calendar listed every 5 minutes (`next_reconcile_at`, one fifth per run); dirty visits retried every run with per-connection backoff 1, 2, 4, 8, 10 min. Design worst case on a usable connection: 5 min pass + 1 run = 6 min. **Promise and test bound N = 10 minutes.** After Google answers again: repaired within 10 min (backoff cap). A pending visit, or a confirmed visit whose current gen is not synced: confirmed or a person asked within 30 min plus one run (L1 kept). Per run: 50 s budget, up to 200 calendars, 100 writes, concurrency 8. Quota at 100 x 10: 200 list calls/min vs 10,000/min per project (provider-contracts.md:392). All timers on the DB clock.

**How each case is handled:**
- **Confirm:** tx1 held -> pending_external (staff lock first). If the connection is in backoff: no provider call, answer pending at once. Else `events.insert` with id `eventIdFor(visit, gen)`, private `{rcpt_tenant, rcpt_v = sync_version}`, `sendUpdates=none`, no attendees, 8 s budget. 2xx with our id -> record RPC. 409 -> GET: live, `rcpt_tenant` ours, row's times -> record (a legacy event without the stamp gets one patch adding it); cancelled -> gen + 1, insert next run; 404 -> retry next run, no gen bump. Record RPC locks staff then visit, compares version, connection, gen and times in one transaction (L-301); else answers `stale`. The caller hears "booked" only from a record answer showing confirmed and synced (R11 one state read after an RPC error, R12). Otherwise: "Your request is in; we'll text you when it's confirmed." No calendar: held -> confirmed (existing edge).
- **Move (red F1):** DB move commits (status stays confirmed; the exclusion holds the new slot; today's behaviour, M:1681). Same calendar: patch. New calendar: gen + 1, insert on Bob, record, then delete Alice's old gen inline. **An old-gen event is deleted only after the record RPC has stored the current gen as synced.** Until then the visit reads `syncing`, the caller hears "Your new time is reserved; we'll text you when it's confirmed", the owner sees "updating Google Calendar". Unsynced at 30 min plus one run: `sync_problem = stale`, a person is asked. Alice's stale event may block Alice's freeBusy for that slot meanwhile (safe direction; accepted).
- **Cancel:** always succeeds in our records (INV-5); inline best-effort delete; the pass deletes any event of ours for a cancelled, failed or expired visit. completed and no_show never trigger a delete (they can return to confirmed). Visit page shows "removing from Google Calendar" until gone.
- **A person's Google edit:** current-gen event with times not equal to the row. `rcpt_v` below `sync_version`: our own late or stale write, repaired silently. Otherwise a person's edit: never reverted silently; `sync_problem = edited_in_google`, writes stop for that visit, one open-items card: "Alice moved Tue 10:00 to 11:00 in Google Calendar" with "Use 11:00" (ordinary move with slot check, customer texted) or "Put it back". Unanswered 60 min before the visit starts: put back and notify; the card says so (box 2).
- **A person's Google delete:** absence in a list never counts. A GET of the exact id answering 404 or cancelled on a live visit whose gen was synced: `removed_in_google`, no insert, card with "Put it back" (gen + 1), "Cancel the visit", "Keep, not on Google" (`off`, INV-11: one action clears every ask).
- **Duplicates:** two gens of ours for one visit: keep current, delete the lower one once current is synced. Same id twice (Google may not detect collisions): delete neither, `duplicate`, ask. Our property on an id we cannot map: report only.
- **Shared calendars (red F2):** the pass is keyed per (tenant, `provider_calendar_id`), not per connection. Each list call carries ONE `privateExtendedProperty` (`rcpt_tenant=<tenant>`): repeated constraints are OR-ed (verified below). The planner may touch an event only if its id parses as `eventIdFor(visit, gen)` for a visit in this tenant: patch only the visit's current gen on the visit's own calendar; delete only a lower gen after current is synced, or any gen of a terminal visit. Never touch an unmapped id. No uniqueness on calendar id (box 5).
- **Incomplete listing:** a pass that misses a page makes no delete, gen or ask decision for that calendar that run. List bounded by `timeMin = now - 24 h`, `timeMax = booking horizon`, 250 per page; no `syncToken`.
- **Google down:** inline skipped during backoff; pending -> rr at 30 min plus one run (flag kept), job keeps trying, rr -> confirmed when the write is recorded (M:340). No visit is confirmed without a 2xx or a 409 plus a live GET.
- **Replaced connection:** same calendar id: the save RPC re-points live visits (audited), bumps `sync_version` not gen; first sync does insert -> 409 -> GET -> patch (adoption by id, works for stamp-less events, red F3). Different calendar id: gen + 1, insert on the new one; old events listed as leftovers. Revoked: no writes, pending -> rr at once, confirmed keep confirmed with `no_calendar`, banner "N upcoming visits are not on Alice's Google Calendar. Reconnect Google Calendar" on phone and desktop.
- **Gen cap:** at 255 the trigger refuses the bump; `sync_problem = refused`, ask.

**Google facts checked 2026-12-11 (developers.google.com):** events.list: private filter matches only private properties; it, `timeMin`, `timeMax`, `updatedMin` cannot be combined with `syncToken`; `maxResults` 250 default, 2500 max. Extended-properties guide: repeated constraints of one type are OR-ed; patch leaves other properties untouched. Events resource: deleted events are only guaranteed to carry the id and eventually disappear; id collisions may go undetected. Id reuse after delete is undocumented (calendar.ts:21), hence gen + 1.

**Rejected:** O0: vetoed, 11 failed verdicts, A1/A3 are not Google docs. O1: keeps the ledger and claim reviews 3 and 4 found holes in, breaks the scope line, adds O2's list hazards. O3: three homes; one slow call blocks a person's queue or the caller always hears pending; coalesced ops rebuild O2.

**Bundled (same files only):** P19 / R8 total lock order in hold, confirm, move, sweep and the record RPC (same migration functions); step B review 2 defects in the kept concurrency tests ((vii) must be able to fail, (i)(ii)(iv) no wall clock, `waitBlocked` asserted, file split). Prerequisite, not a bundle: provider-contracts.md section and the fake calendar extension (paging, OR-ed filters, list lag, id-only cancelled events, undetected duplicate ids).

**Accepted risks:** a stale Google entry up to 10 min (box 4); the text promised to a pending caller needs notifications not yet built (S3; the ask card shows the caller's number and asked time); events on a revoked calendar cannot be removed by us (listed in UI); a person's edit made right after our stale write landed reads as ours and is reverted (rare, logged); shared calendars (box 5). Every other seat and red-team risk maps to a red-first test below.

**LATER:** watch channels calling `reconcileCalendar`; a second provider.

## Owner boxes

1. **Approve the schema change.** Recommended: forward migration 0700 as above, after a `calendar_events` export and a dry run on any shared database. Alternatives: rewrite 0500 in place (one readable file; unsafe for any database that applied it, costs a reset of each); keep O0 (breaks the 2026-12-11 ruling). No Google data migration is needed.
2. **A person's edit or delete in Google.** Recommended: ask first with a card; unanswered 60 min before the visit, put it back and notify. Alternatives: revert once silently, then ask (faster; owners see their change undone); never revert, only ask (a visit can sit off Google until someone answers).
3. **What runs the job every minute.** Recommended: Supabase pg_cron + pg_net POST to the existing route (route.ts:23-29), no new service, no spend. Alternatives: Vercel cron every minute (plan dependent, may cost); every 5 min (promise becomes 15 min).
4. **Customer and website words.** Recommended: "booked"/"moved" only after the record; otherwise "Your request is in / your new time is reserved; we'll text you when it's confirmed". Website: "Bookings sync to Google Calendar and are checked and repaired every few minutes", never "instant" or "always exact". Alternative: no sync claim. Competitor claims unchecked, not quoted.
5. **Staff sharing one Google calendar.** Recommended: allow (common in small trades) under the per-calendar ownership rules; cost: freeBusy cannot tell whose event it is, so one person's visit blocks the others on that calendar. Alternative: refuse at connect (unique tenant + calendar id); simpler, but a one-calendar shop cannot connect everyone.

Owner test: (1) not one-step undo: the table drop (box 1). (2) customer text or appointment time: boxes 2, 4. (3) against a ruling: no. (4) taste or priority: boxes 3, 5.

## Dissent

- Bug: wanted no automatic revert at all; the 60-minute put-back is still an automatic change to the owner's calendar.
- User: adopted revert-after-silence; still holds that the pending caller's promised text must exist before release (S3).
- Architect: its `rcpt_conn` stamp was replaced by per-calendar keying and id mapping (red F2; a connection stamp blocks adoption after a reconnect); its "revert once, then ask" replaced.
- Red team: its legacy-event patch job ruled unnecessary (no live event exists); stamp-less events are covered by adopt-by-id and a migration test.
- Business: wants the cron cost confirmed before the 10-minute promise is quoted (box 3).
- Chair: O1 ruled out on the scope line without a seat veto.

## Failing tests (file, name, today's wrong value -> right value)

"Today" = fix/s2 @8a12705; "naive" = O2 without the red-team fixes. Fake = `tests/support/fake-calendar.ts`, extended. MODEL = `tests/integration/scheduling-model.test.ts`, REC = new `tests/integration/scheduling-reconcile.test.ts`.

- MODEL "F1 ..." (restated): event has no `extendedProperties` -> confirmed within 10 min, 1 event, stamp set, never failed.
- MODEL "the create that answers 5xx and lands late" (restated): same.
- MODEL "F3: ... (429)": kept as written (never failed).
- MODEL "INV-4 (a)", "(b)", "(c)" and "a late patch that is overtaken" (restated): undone or old times after drain -> row's times within 10 min, confirmed.
- MODEL "F2 (INV-11): move to Bob" (restated, Bob 503 for 60 min): naive alice 0 and bob 0 events, confirmed, no ask -> alice keeps gen 0 until bob gen 1 is synced; `stale` ask at 30 min plus one run.
- MODEL "present_late: a person moves the event" (restated as a drag): patched back -> stays at 11:00, `edited_in_google`, 0 patches before answer or fallback.
- MODEL "F2: Alice's calendar is down for good" (restated): ledger needs_person -> rr within 30 min plus one run, Keep clears, never failed.
- MODEL "R7" (restated): syncing for ever -> synced or asked within 10 min.
- MODEL "a release of the current row" (restated as "Keep, not on Google"): -> `off`, drain accepts, 0 writes.
- MODEL "a clean run": kept. MODEL fc.commands smoke (restated): drain adds "a live visit has >= 1 event of ours after its first confirm" and "no confirmed visit without its event".
- MODEL "a late delete of an old gen never removes the current event" (new, replaces both INV-10): -> current event present.
- REC "409 then a cancelled GET bumps gen": gen column missing -> pending_external, gen 1, 1 event `visit+01`.
- REC "409 then 404 retries next run": -> gen 0, not confirmed.
- REC "confirm during backoff answers pending with no provider call": calls 1 -> 0.
- REC "record refuses a stale version after a concurrent move": RPC missing -> `stale`, caller hears pending.
- REC "cancel deletes inline; a failed delete is repaired by the pass": -> 0 events of ours within 10 min.
- REC "undo of done keeps the current event": naive 0 -> 1.
- REC "a person's delete asks, never re-inserts": naive 2 inserts -> 0, `removed_in_google`.
- REC "our stale late patch is repaired silently": -> patched, 0 asks.
- REC "two connections on one calendar id keep both visits": naive 1 event and an ask -> 2 events, 0 deletes, 0 asks.
- REC "two tenants on one calendar id": -> 0 cross-tenant reads or deletes; each list sends exactly 1 private filter.
- REC "same id twice is reported": -> `duplicate`, 0 deletes. REC "our property on an unmapped id": -> 0 writes.
- REC "page 2 not fetched within budget" and "list lag omits a fresh insert": -> 0 gen bumps, 0 deletes, 0 asks, 1 event.
- REC "Google down 60 min then recovers": -> no confirm without 2xx or 409 plus live GET; repaired within 10 min of recovery.
- REC "revoked connection": -> confirmed kept, `no_calendar`, leftovers listed, 0 writes.
- REC "gen 255 asks instead of wrapping": -> `refused`, gen 255.
- REC "writes send sendUpdates=none and no attendees": -> true.
- `scheduling-fixes2.test.ts` "J5" (restated): -> reconnect to the same calendar: 1 event, stamp added, no second event.
- new `scheduling-migration.test.ts` "legacy event without property is adopted, not duplicated": naive 2 events, gen 1 -> 1 event `visit+00` stamped, gen 0, 0 asks.
- `scheduling-concurrency.test.ts` "(i)" (restated on the record RPC): RPC missing -> waits for the staff lock, no 40P01. "(ii)", "(iv)", "(vi)", "(vii)", smoke races :226 to :309 kept; (vii), (i), (ii), (iv) fixed per step B review 2.
- `tests/unit/scheduling-status.test.ts` "an unsynced gen maps to pending, not moved" (new): -> `syncing`, pending wording.
- new `tests/unit/scheduling-plan.test.ts`: one row per ownership rule -> its single action.

Kept and restated outside these lines: exactly the O2 lists in options.md:82-96 (ledger tests keep their names, setup moves to sync columns; the property file is rewritten on the new model).
Dropped (invariant gone): model INV-10 original and revised (replaced above), present_late group :884, :915, :928, :957; ledger T13 :556, :904, :919; concurrency (iii) :173; unit model-invariants :94-127, :174-265.

## Builder brief
role: builder
Item P26, decision `factory/briefs/2026-12-11-p26/decision.md`. Start only after owner box 1 is answered yes. Order: (1) add the events.list and extended-properties section to `docs/contracts/provider-contracts.md` from the facts above; (2) extend `tests/support/fake-calendar.ts` (paging, OR-ed private filters, list lag, id-only cancelled events, undetected duplicate ids); (3) write every test under "Failing tests" and show each red on 8a12705 with command, exit code and the wrong value; (4) write migration 0700 and the src files named under "Decision" within the expected diff; (5) run unit, integration and pgTAP, record command, exit code and commit. Synthetic data only; no live Google call. Do not change the design; a blocker goes to the lead, who decides whether it is worth the one amendment. Update the code map and lessons in the same PR.

## Owner answers (2026-12-11, in chat)

1. Schema: new forward migration 0700 (recommended), after an export of the old table and a dry run.
2. A person's edit or delete in Google: ask first with a card; unanswered 60 minutes before the visit, put it back and notify.
3. Job trigger: Supabase pg_cron plus pg_net every minute to the existing route.
4. Words: "booked" or "moved" only after the calendar write; otherwise the honest pending words; website: "Bookings sync to Google Calendar and are checked and repaired every few minutes", never "instant".
5. Shared calendars: allowed, under the per-calendar ownership rules.
