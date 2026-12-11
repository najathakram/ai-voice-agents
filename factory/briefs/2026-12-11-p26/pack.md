# P26 evidence pack: scheduling redesign (architect panel input, facts only)

Citations: `S2:` = worktree `.claude/worktrees/s2`, branch fix/s2, `8a12705` (confirmed by `git rev-parse HEAD`). `PB:` = worktree
`product-build`, branch feat/product-build, HEAD `4704844` (main is `4d04470`; the audit files below are committed at 4704844).
`M:` = `S2:supabase/migrations/20261209000500_scheduling.sql` (2675 lines). `SPEC:` = `S2:factory/briefs/2026-12-09-build-all/S2-spec.md` (327 lines).

Run dir note: `2026-12-10-p26` was created for this file; TASKS.csv:52 names `2026-12-11-p26`, which exists, empty.

## 1. Problem

Owner, 2026-12-11, asked "how exact must the Google Calendar copy be": "Repaired within minutes" (TASKS.csv:52 @4704844: "owner 2026-12-11 (AUDIT.md option 1); schema change waits for the owner").
Option 1 verbatim (`PB:factory/briefs/2026-12-10-reuse-audit/AUDIT.md:46-52` @4704844):

> 1. **Correct within minutes, always repaired (recommended).** One job per visit writes the visit's current state to
>    Google with our own event id, and a reconcile pass lists our events and fixes any difference: a late create is
>    deleted, a missing event is written, a moved one is moved. A stale calendar entry can exist for a few minutes.
>    This is how most booking products work. It replaces the event record and step protocol with a much smaller job
>    and keeps the database rules, slots, settings, OAuth and the guard. The model tests are kept as acceptance tests,
>    with their timing checks restated as "repaired within N minutes". Next step: one architect-panel ruling, then a
>    schema change you approve.

Frame (AUDIT.md:43-44): "Our database is always right about bookings; the exclusion constraint guarantees no double booking. The question is only the copy in the owner's Google Calendar." Options 2 (exact at every moment, current design) and 3 (Nylas ~49 USD/month + ~2 USD/calendar) at AUDIT.md:53-57. AUDIT.md:75-79: "three failed reviews on one design trigger a design review".
TASKS.csv:52 (P26) scope: "The visit rules; slots; settings; OAuth and the no double booking guard stay; the event record and step protocol go; tests restate timing as repaired within N minutes."

## 2. Owner rules that bind any design

- `CLAUDE.md:11` @8a12705: "AI may never invent prices, execute arbitrary SQL or transfer to arbitrary number. Tool writes require confirmed caller intent and server validation. Booking only confirmed after actual calendar write; pending is not success. Do not bypass scheduling API with provider direct calendar writes."
- `CLAUDE.md:10`: "Verify official provider contracts using current docs/MCP; never invent APIs. ... Authenticate webhooks, persist before ACK, dedupe, reconcile, process via durable jobs."
- `CLAUDE.md:8`: "One Next.js TypeScript deployable. Supabase Auth/Postgres/RLS/private storage/durable jobs; Phonic hosted voice, Twilio SIP, Google Calendar, Stripe, FullCalendar Standard. No extra speech stack, GPU, microservices or Cal.diy production dependency."
- `CLAUDE.md:9` tenant RLS, synthetic data; `:12` human review before release; `:13` smallest slice, test, record.
- `docs/05-booking.md:3`: native scheduling API for production; "Direct Phonic calendar write tools are disabled ... to prevent bypassing booking guards."
- `docs/05-booking.md:21`: "Use DB exclusion constraint/transaction for internal overlaps. Do not keep transaction open across network calls. Create external event with stable idempotency identifier where supported, then finalize. If ambiguous timeout, reconcile by identifier before retry. External calendars do not guarantee atomic free/busy + insert, so recheck and reconcile changes; acknowledge residual external race risk. On unresolved status say request pending, never confirmed. Reschedule safely without dropping existing booking before replacement confirmed. Verify identity before cancel/reschedule. Owner can edit/override with audit. Calendar sync, revoked OAuth and failed notifications surface in UI."
- `docs/00-decisions.md:3` (one deployable; Supabase Queues; Google first), `:14` FullCalendar Standard, `:15-17` Easy!Appointments optional/not MVP (GPL-3.0), Cal.diy reference only, Cal.com hosted API optional paid fallback.
- `docs/13-srs.md:11` SRS-06 "Book appointments after explicit confirmation | P0 | Calendar write verified, concurrency tested"; `:12` SRS-07 "Cancel/reschedule authorized appointments | P0 | ... old/new state reconciled"; `:22` SRS-17 "Recover missing provider events and reconcile payments/booking | P0 | Simulated dropped event recovered without duplicates"; `:30` "exact-once business effects under at-least-once delivery".
- `docs/15-use-cases.md:10` UC05 Book site visit ("Confirmed appointment and notification or pending/callback"); `:11` UC06 Reschedule/cancel ("Change reconciled; failure preserves known state"); `:17` UC12 Review/manage booking ("Calendar and portal consistent"); `:32` UC05 text: "API creates hold and external event. Only on confirmed state may agent say booked. On timeout, pending with callback, never promise. Concurrent same slot: second caller receives alternatives."
- `.claude/rules/factory.md:2`: "Do not treat mock evidence as live. Record test command, exit code, commit and blocker." `security.md:2`: "No secrets or customer data in git, no production effects without approval ... No speculative write tools." `ui-quality.md:2`: "All visible controls must work or clearly explain disabled status."

## 3. Today's design on fix/s2 (8a12705)

Files (line counts, `wc -l`): `src/modules/scheduling/` book.ts 420, queries.ts 318, slots.ts 315, actions.ts 239, reconcile.ts 167, provider.ts 149, types.ts 148, resolver.ts 113, status.ts 45, hours.ts 24, result.ts 22 (1960). `src/integrations/google/` calendar.ts 264, tokens.ts 272, oauth.ts 166 (702). Job route `src/app/api/jobs/scheduling/route.ts` 29 (Bearer JOB_RUNNER_SECRET on POST, CRON_SECRET on GET; calls `runSchedulingJobs`, route.ts:14-29). Tests 7742 lines (inventory item 4).
Migration M sections (function first-lines): tables/columns 41-262 (appointments 105-151, exclusion 153-155, calendar_connections 164, calendar_events 199-235, calendar_tokens 241, job_leases 256); RLS/policies 274-329; state machine and guards 330-427; private helpers (wanted/converged/state, locks, slot error, expire holds) 428-767; hold 768-935; confirm 936-983; claim 984-1017; ledger step protocol (open_event_row, follow_ledger, begin_external, begin, record, state) 1018-1385; flags, due list, adopt, release 1386-1630; resolve/move 1631-1788; cancel/finish 1789-1907; hold sweep 1908-1925; settings CRUD 1926-2306; connection and token RPCs 2307-2499; job leases 2500-2536; connection status 2537-2675 (privileges from ~2578).

Public functions (no voice tool calls scheduling yet; `grep` of src finds only the scheduling module itself and the job route; S3 packet `S3-receptionist.md:86-88` plans route `book` calling `appointment_hold_service` then `bookVisit`):
- book.ts: `holdVisit(deps,{...HoldInput})`:130, `confirmVisit(deps,tenantId,id)`:352, `moveVisit(deps,MoveInput)`:383, `cancelVisit(deps,tenantId,id,reason?)`:398, `resolveVisit(deps,tenantId,id,"keep"|"cancel")`:404, `releaseEvent(deps,tenantId,rowId)`:409, `finishVisit(...)`:413, `visitState`:185, `syncVisit(deps,tenantId,id,maxRows=2)`:324, `stepRow(deps,tenantId,rowId,token)`:277, `withClaim`:174, `claimVisit`:158, `releaseVisit`:169, `eventIdFor(appointmentId,seq)`:152, `toVisitResult`:75.
- actions.ts (member server actions): `holdSlot`:102, `confirmSlot`:117, `moveSlot`:121, `cancelSlot`:131, `finishSlot`:135, `resolveSlot`:143, `releaseCalendarEvent`:151, plus settings `saveStaff`:200, `setStaffActive`, `saveAppointmentType`, `setAppointmentTypeActive`, `setStaffTypes`, `setBusinessHours`, `addClosedDate`, `removeClosedDate`:237.
- queries.ts: `loadSetup`:31, `listAppointments`:118, `listOpenItems`:141, `listCalendarLeftovers`:156, `slotInputFor`:214, `freeSlots(db,resolve,tenantId,q)`:301, `whyTaken`:306. reconcile.ts: `runSchedulingJobs(deps,options)`:66, `JOB_NAME`:47. resolver.ts: `googleResolver(service,config,options)`:37, `CALL_BUDGET_MS=8000`:8. provider.ts: `CalendarProvider` port:61, `withCallBudget`:123.
- Google: `createGoogleCalendar(opts)` calendar.ts:86; oauth.ts `buildAuthorizationUrl`:81, `exchangeCode`:116, `refreshAccessToken`:129, `revokeToken`:145; tokens.ts `storeConnection`:42, `createTokenSource`:84, `disconnectConnection`:235. OAuth start/callback routes and Settings screen are not built (C01-S2-P3, TASKS.csv:29).

Concepts, one paragraph each:
- **Visit states**: held, pending_external, confirmed, reconciliation_required (rr), failed, expired, cancelled, completed, no_show. Edges in `private.appointment_edge_allowed` (M:330-352); a trigger refuses any other edge (M:365-388); all changes through `private.appointment_transition` (M:459). Extra edges beyond docs/05: held->confirmed with no calendar, held->cancelled, completed|no_show->confirmed (24 h undo), rr->cancelled, pending_external->cancelled (M header 17-22).
- **Holds**: `appointment_hold` (M:890) / `_service` (M:915) insert a `held` row with `hold_expires_at`; idempotency unique index `appointments_idempotency_uidx` (M:151); `expire_stale_holds` (M:712) lazily and `appointments_expire_holds_service` (M:1908, 500 per run) expire them; `appointment_confirm` (M:936) goes held->confirmed with no calendar or held->pending_external with a calendar.
- **Exclusion constraint**: `appointments_no_overlap` gist on `(tenant_id =, staff_id =, tstzrange(block_start, block_end) &&)` where status in held, pending_external, confirmed, rr (M:153-155); violation returned as `slot_taken`. block_start/end = visit plus type buffers.
- **Per-visit claim**: columns `settle_token`/`settle_until` on appointments (M:111-ish, written by `appointment_claim_settle_service` M:984 and `_release_` M:1002, 60 s); one writer talks to the provider at a time. SPEC section 7 moves it to a table because the claim UPDATE of an in-range visit breaks the lock order (SPEC:271, 279).
- **`calendar_events` record (ledger)**: append-only; one row per event id ever used for a visit (`seq` 0..255; event id = visit uuid without hyphens + 2 hex of seq, M:199-206); state unknown/exists/gone(absent|refused|never_sent)/released; columns sent_at, check_after, unsettled_since, needs_person, step_op (create/get/patch/delete), seen_starts_at/ends_at; `appointments.current_event` composite FK (M:237). What is wanted is derived (`calendar_event_wanted` M:497, `calendar_event_converged` M:509), guard trigger M:389-421.
- **Step protocol**: `calendar_event_begin_service` (M:1157) decides one action (create/get/patch/delete/none/wait) and stamps sent_at/step_op; the app (book.ts `stepRow`:277, up to 3 steps) performs exactly that one provider call (`perform`, book.ts:~236-275) under an 8 s abort budget; `calendar_event_record_service` (M:1261) records the answer (present/absent/refused/timed_out/in_doubt/no_access). A timed-out write is never retried or looked up inside the window; `appointment_follow_ledger` (M:1058) is the only place that moves a visit to confirmed/rr/failed.
- **Settle windows**: SETTLE = 120 s (M:1327 `check_after = now() + 120 s`; SPEC:4 A1): after an unknown write nothing may conclude "absent" or release the row before `step_until` + SETTLE. SPEC R1, R2, R6, R10, R13.
- **30-minute flags**: `calendar_events_flag_service` (M:1386): (a) a booking pending more than 30 min or on a dead connection becomes rr; (b) dead connection: needs_person or never_sent; (c) live rows unsettled more than 30 min get needs_person (M:1382-1384, 1406, 1459). A connection is dead after 30 min of unavailability and 3 failed attempts, or withdrawn/replaced/error (M:581-595).
- **Sweeps**: job `runSchedulingJobs` (reconcile.ts:66): lease `job_lease_acquire_service` 90 s (M:2500), hold sweep, flag service, then due rows by kind booking(4)/upkeep(6)/adopt(2) via `calendar_events_due_service` (M:1486), max 12 rows, 50 s budget (reconcile.ts:~44-52), each row under the visit claim.
- **Reconnect handling**: `calendar_connection_save_service` (M:2307) marks the old connection replaced; rows on a replaced connection are dead (flag (b)); the `adopt` pass finds the event by its calendar id and event id on the new connection and calls `calendar_event_adopt_service` (M:1530) (reconcile.ts:~120-165).

## 4. SPEC rules, invariants, liveness (SPEC @8a12705)

Mark: **G** = exists only because a Google write's outcome can be unknown or late (ambiguous write, late create, settle windows, ledger rows). **D** = about the database alone. **M** = mixed (touches both, or the caller-facing promise).

Rules (section 3, "Corrected rules" and following):
- R1 SPEC:107 G: a begun write with no recorded outcome is a timed-out write; window ends at step_until + SETTLE.
- R2 SPEC:110 G: after an unknown write answer the lookup may conclude only what the write cannot undo by landing late (create: present; patch: present_late with a window; delete: absent).
- R3 SPEC:115 G: a `no_access` record for create clears sent_at (U1 to U0).
- R4 SPEC:116 M: Keep of a gone/never_sent current row opens a replacement row; a null/released current stays null.
- R5 SPEC:118 G: release also accepts the current row of confirmed/completed/no_show in gone/refused or gone/never_sent.
- R6 SPEC:120 G: release with a write step_op and no claim first applies R1, answers busy with retry_at while a write step_op or check_after stands.
- R7 SPEC:130 G: follow opens a replacement row when the current row of a confirmed/completed/no_show visit is gone/absent.
- R8 SPEC:132, 240 D: one total lock order (contacts, lead, visit, staff, ledger rows, other held visits, call rows, inserts); claim moves to its own table; one visit per transaction for the flag job.
- R9 SPEC:132 M: a pending_external visit always has a current row; confirmed/rr/completed/no_show has it null only if no connection existed or a person released it.
- R10 SPEC:135 G: begin hands out a write only while claim until - now() >= 20 s; engine times the begin RPC (over 10 s sends nothing).
- R11 SPEC:142 M: after an RPC error or lost answer the engine reads `appointment_state_service` once; done only if the state shows it, else failed.
- R12 SPEC:146 M: a caller hears "booked" or "moved" only from an answer or R11 read showing confirmed and calendar synced or none; done but syncing is "pending".
- R13 SPEC:127 (also :64) G: after a refused release, begin hands out no write for that row for 10 min.

Invariants (section 4 table):
- INV-1 SPEC:152 G: no event of ours on the calendar while its row is gone; every event has a live or released row.
- INV-2 SPEC:153 M: follow moves pending/rr to confirmed only when the calendar held the event with the visit's times.
- INV-3 SPEC:154 D: staff and times equal the last accepted move or hold.
- INV-4 SPEC:155 G: after drain nothing pending_external, no write step_op, every converged row matches the calendar.
- INV-5 SPEC:156 D: cancel and resolve-cancel answer `cancelled`, never busy.
- INV-6 SPEC:157 G: no row disappears; identity fields fixed; check_after never moves earlier while a write may land.
- INV-7 SPEC:158 M: after drain, cancelled/failed/expired visits have no event; confirmed visits with a converged row have exactly one.
- INV-8 SPEC:159 G: a row becomes gone/absent only when no create or patch may still land.
- INV-9 SPEC:160 G: a visit becomes failed only if its create was refused or proven absent after a handed-out create.
- INV-10 SPEC:161 G: after a release, no write to that event is sent or lands.
- INV-11 SPEC:162 M: after drain, whenever a visit reads needs_person, one owner release succeeds.
- INV-12 SPEC:163 D: no answer is caused by 40P01 or 40001.

Liveness (section 5):
- L1 SPEC:166 M: every visit leaves pending_external within 30 min plus one job run.
- L2 SPEC:167 G: after drain every live row is converged or needs_person.
- L3 SPEC:169 G: a confirmed/completed/no_show visit with a usable connection ends with a converged row, or a person is asked, or R9 applies.
- L4 SPEC:173 G: a person is asked exactly when the visit is rr, a live row has needs_person, or a confirmed visit's current row is gone/refused or never_sent (includes reconnect rules).
- L5 SPEC:187 G: a claim ends within 60 s; a write step_op and its window by step_until + SETTLE; a release repeated at retry_at succeeds.

DB-only content in the spec (no Google ambiguity): the state table and edges (SPEC:30-45), R8 lock order and its deterministic tests (SPEC:235-299), INV-3, INV-5, INV-12.
SPEC:314-327 section 9 describes a "simpler design to consider": one serialized writer per connection fed by an ordered outbox; tripwire stated there.

## 5. Review history

Engine (TASKS.csv:14 C01-S2-P1 @4704844: IN_PROGRESS_REVIEW_FAILED; inventory.md:60 @4704844: 4 failed reviews, M rows 340,804 tokens / 204 min plus 224,158 tokens for the 4th):
- Review 1 (fix brief 1, `S2:...S2-fix-brief-1.md:1-9`): FAIL, one P0; ruling: a visit is `confirmed` only on proof.
- Review 2 (fix brief 2, `S2-fix-brief-2.md:1-9`): FAIL; a timed-out call can still send later; its lookup must not be trusted at once (J1).
- Review 3 (fix brief 3, `S2-fix-brief-3.md:1-12`): FAIL; "three reviews each found a new path where a guess was treated as known or an event was lost track of"; cause: event ids in overwritten columns, outcomes decided by special cases; remedy: append-only ledger.
- Review 4 (`S2-review-4.md:1-15`): FAIL, P1 `calendar_event_begin_service` (M:1194-1219 at 39c5146) ignores a leftover step_op so an event can be lost; P2 Keep nulls current_event on a gone/never_sent row; harness gaps.
Spec step A (P11; five page reviews, every verdict FAIL; 26.78 USD, inventory.md:71):
- S2-spec-review-1: R8 incomplete (new deadlock in begin_external, other writers, swaps, skip locked); R2 unsound for patch and 5xx create breaks INV-1; R1 window misses a write after claim lapse; R6 leaves busy for ever; outcome table missing pairs.
- S2-spec-review-2: flags apply R1 under a live claim (window before the send); R10's 20 s unjustified; R11/R12 say "moved" after a rolled-back move; hold's call-row lock wrong order; INV-7 fails a correct engine; `tick` cannot be one statement.
- S2-spec-review-3: "converged" ignores a write step_op (a revert hides a leftover patch); model `ok` contradicts move postcondition; L4 self-contradicts; hold sweep exempt from call-row pass (deadlock); visit contact may differ from lead contact.
- S2-spec-review-4 (also design judgement at :123, ruled KEEP): unknown delete opens no window so release succeeds while the write can land; lead re-check takes a contact out of order; merge/unmerge lock calls in plan order; move postcondition rejects a correct engine on expired hold; Q7 assertion; L4 omits dead branch.
- S2-spec-review-5 (confirm pass): Q7 assertion still rejects a correct engine for rr; INV-5 vs step 1 `changed`; lists 12 checks the model tests must carry.
Step B model tests (P11; 36.72 USD, 1 Sonnet builder 3 h 39 min plus 1 Opus reviewer):
- S2-stepB-review-1 (FAIL): a correct engine fails history "F2 (INV-11)"; `releaseShouldSucceed` misreads R6; concurrency guards that cannot fail; status read from the database; present_late partly carried; replay by path broken; A1 enforced only at ticks.
- S2-stepB-review-2 (FAIL): (vii) cannot fail (set-up expires the stale hold first); (i), (ii), (iv) measure wall-clock time; waitBlocked result ignored; merged-move guard not deterministic; concurrency file too long for every push.
Costs (`PB:factory/briefs/2026-12-10-reuse-audit/inventory.md:60,71,190` @4704844): scheduling total 143.27 USD, 19 agents, 2.35 M output tokens, 11 failed review verdicts (4 + 5 + 2); rounds 1-3 77.70 USD (12 agents); spec 26.78; model tests 36.72; P19 finding 2.07; spec plus model tests 63.50. Engine size item 3 (main): src 2476 / sql 2455 / tests 3911 (inventory.md:47-48); item 4 (fix/s2): src 1960 / sql 2675 / tests 7742 (inventory.md:65-66).

## 6. Google facts (`PB:factory/briefs/2026-12-10-reuse-audit/public-options.md:36` @4704844)

- `events.insert` with client-supplied `id`: 5 to 1024 chars, base32hex (a-v, 0-9), unique per calendar. Google says it "cannot guarantee ID collisions are detected at creation", so keep our own booking row as the source of truth and reconcile.
- Duplicate id: the engine treats 409 as duplicate (book.ts `perform`, case "duplicate"); SPEC:6-7 assumption A2: "Google never reuses an event id (a used id answers 409 duplicate)". A1 (late write lands within 120 s or never) and A3 are spec assumptions, not Google documentation.
- Sync: `syncToken` incremental sync; 410 means full resync.
- Push watch channels are not auto-renewed, have no body, and a small share of notifications get dropped, so a periodic reconcile job is required.
- `freeBusy`: up to 50 calendars per request; busy ranges inclusive start, exclusive end.


## 7. Tests that exist on fix/s2 (`S2-stepB-report.md`, test files @8a12705)

Model file `tests/integration/scheduling-model.test.ts` (each "must fail on 39c5146"): :768 F1 (create timed out and lands late, record dropped, job must not conclude absent; INV-8, INV-1); :772 5xx create lands late (INV-8); :776 INV-4(a) late patch, record lost, Undo, late patch lands; :785 INV-4(b) 5xx patch; :794 INV-4(c) Undo's answer lost (R11); :803 overtaken late patch (present_late, R2); :812 present_late with a person edit; :821 F3 create refused 429 must not become failed (R3, INV-9); :825 F2 calendar down for good, Keep (R4, R5, INV-11, L3, Q7); :837 F2 INV-11 release after refused create; :841 INV-10 original (release while delete may land); :851 INV-10 revised; :861 R7 completed visit reads syncing for ever; :872 clean run control; :878 control (release of current row); :915, :928, :957 present_late acceptance and refusals (R2, R13); :1005 random `fc.commands` smoke run (fast-check 4.11.0).
Concurrency file `tests/integration/scheduling-concurrency.test.ts` (R8, P19): :116 (i) begin_external waits for the staff lock; :153 (ii) move waits; :173 (iii) a claim does not modify `appointments`; :190 (iv) confirm waits, with and without calendar; :226 confirm vs hold (P19); :240 swap; :257 hold vs sweep; :268 hold of released slot vs release; :284 two holds from one call; :297 sweep vs stale-hold call; :309 merged move vs `contact_unmerge`; :351 (vi) lead merged between a move's read and lock; :392 (vii) `contact_unmerge` vs sweep. Report: on 39c5146 the 13 named histories plus present_late, (i)(ii)(iii)(iv)(vi)(vii) fail; four smoke races, hold-vs-sweep and stale-hold sweep pass (guards only) (S2-stepB-report.md:36-65, 153-159).
Timing the model tests assert today: SETTLE 120 s, R10 20 s, R13 10 min, 30 min flags, claim 60 s, drain "within 12 job runs 3 minutes apart" (S2-stepB-report.md:79).

## 8. Lessons

This repo `S2:.claude/lessons/LESSONS-DIGEST.md` @8a12705: L-017 (:17) domain: lock the parent row first in every function (`private.lock_lead`); prove with a parallel-rounds test. L-019 (:19) never overwrite what you know about an outside system; append it, derive what should exist from our own row. L-020 (:20) a timeout is not a cancellation; abort before every send, trust no lookup inside the settle window. L-027 (:27) a begun write with no recorded outcome is unknown: wait, then look up. L-016 (:16) undo of a bulk move; L-010 (:10) audited writes are one SECURITY DEFINER RPC.
RouteFlow `C:\ClaudeCode\routeflow\.claude\lessons\`: L-340 (LESSONS.md:238) one declared row-lock order, a pin that classifies every lock site, no growing exception map; a retry wrapper is not a deadlock fix. L-301 (LESSONS.md:266) read the guard value after taking the lock, compare and write in the same transaction. L-221 (ARCHIVE.md:3702, archived) retry a whole idempotent transaction on a conflict through one shared predicate.
P19 deadlock row (TASKS.csv:23 @4704844): CI run 48510530378 on e02788a, `tests/integration/scheduling.test.ts:224`, mixed writers round 5 answered busy; `book.ts:89` maps 40P01/40001 to busy; finding `PB:factory/briefs/2026-12-10-p19/FINDING.md`: real deadlock: a hold locks staff then inserts while confirm locks only the visit then changes status, and the no-overlap check makes each wait on the other; fix/s2 has the same gap in more places (SPEC section 7, R8). Status IN_PROGRESS.

## 9. Constraints

- One Next.js deployable on Vercel (docs/00-decisions.md:3); Supabase Auth/Postgres/RLS/private storage/durable jobs; no extra services, workers or microservices (CLAUDE.md:8). The job runs as a Vercel Cron GET or own scheduler POST (route.ts:23-29).
- Schema change waits for the owner (TASKS.csv:52). Migration 0500 is unreleased and has been edited in place (M header; fix briefs 3).
- Synthetic data only; Stripe test mode; no live routing or paid resources without approval (CLAUDE.md:9, security.md:2).
- Kept by P26 scope (TASKS.csv:52): visit rules, slots, settings, OAuth, the exclusion guard. Model tests kept as acceptance tests with timing restated as "repaired within N minutes".
- Not built yet on any branch: OAuth start/callback routes, Settings screen (C01-S2-P3), calendar screen (C01-S2-P2, TASKS.csv:28-29), voice tool routes (S3).
- Process: PROCESS.md 3.2 (4 failed reviews triggers a design review, TASKS.csv:22).
