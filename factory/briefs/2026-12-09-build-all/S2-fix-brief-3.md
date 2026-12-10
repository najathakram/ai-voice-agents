# S2 fix brief 3 (scheduling: an append-only ledger of calendar events; third review FAIL)

Worktree `C:\ClaudeCode\ai-voice-agents\.claude\worktrees\s2`, base 44d38f2. Edit the unreleased migration
`supabase/migrations/20261209000500_scheduling.sql` in place, then `supabase db reset`. These are rulings: implement
exactly, decide nothing they do not name; if something here is impossible, stop and report. L-016 (undo of a move
is an ordinary guarded move) and L-017 (one lock order) bind. Google facts: contracts sections 6, 7, 13 only.

Why: three reviews each found a new path where a guess was treated as known or an event was lost track of. The cause
is structural: event ids live in columns that get overwritten, and outcomes are decided by special cases spread over
book.ts. This brief replaces both. **The ledger holds facts about the provider; what we want is derived from the
visit; one SQL decision table says what to do next; nothing about an event is ever overwritten or deleted.**

## Decisions on the lead's points
1. **Ledger: yes**, with one change: the row stores only facts (what was sent, what was seen). "Wanted" (present with
   the visit's times, or absent) is DERIVED from the visit, never stored, so it cannot drift. Left behind is your
   definition exactly: a live row that is not the current event of a visit that still wants it.
2. **No automatic revert at all**, not only after a new event may exist. A move is final in our records the moment the
   database accepts it; the calendar follows. A calendar that refuses is shown to a person, who undoes with an
   ordinary move (L-016). This deletes every revert path, `pending_change`, and the `change_pending` refusals.
3. **Two exits for every non-terminal state**: dead connection, and a maximum age of **30 minutes** (same window as
   "dead" in J3: about 15 job runs and several 2-minute rechecks). Cancel always succeeds in our records.
4. **Move stays one operation on the visit** (same id, call link, history, Undo). At the ledger level it is built from
   the same two primitives as booking and cancel: open a new current row (create), and the old row becomes left
   behind (delete). Splitting into two visits would break `source_call_id`, the call disposition, contact history
   and Undo, and would make a reschedule "not booked" for a while.
5. **Yes**: 401 and 403-not-rate-limit count as failed attempts toward "dead", on every call.

## 1. Schema
**New table `public.calendar_events`** (the ledger), created after `calendar_connections`:
`id uuid pk default gen_random_uuid()`, `tenant_id uuid not null` (fk tenants, cascade), `appointment_id uuid not null`,
`seq smallint not null check (seq between 0 and 255)`, `connection_id uuid not null`, `calendar_id text not null`
(1..1024, copied from the connection at insert), `event_id text generated always as (replace(appointment_id::text,'-','')
|| lpad(to_hex(seq),2,'0')) stored`, `state text not null default 'unknown' check (state in ('unknown','exists','gone',
'released'))`, `gone_reason text check (gone_reason in ('absent','refused','never_sent'))`, `seen_starts_at timestamptz`,
`seen_ends_at timestamptz`, `sent_at timestamptz`, `check_after timestamptz`, `unsettled_since timestamptz`,
`needs_person boolean not null default false`, `refused_reason text check (refused_reason ~ '^[A-Za-z]{1,40}$')`,
`step_op text check (step_op in ('create','get','patch','delete'))`, `created_at`, `updated_at` (trigger).
Constraints: `unique (appointment_id, seq)`, `unique (tenant_id, appointment_id, id)`, `unique (tenant_id, id)`,
fk `(tenant_id, appointment_id)` -> appointments, fk `(tenant_id, connection_id)` -> calendar_connections,
`check ((state = 'gone') = (gone_reason is not null))`, `check ((seen_starts_at is null) = (seen_ends_at is null))`.
Partial index `(tenant_id, state) where state in ('unknown','exists')`. RLS on; one SELECT policy for members
(`private.is_member(tenant_id)`); no write policies; truncate forbidden (existing `forbid_truncate`).
Guard trigger `private.calendar_events_guard` (before insert, update, delete; H8 pattern): delete always refused;
`appointment_id, seq, calendar_id, tenant_id` never change; `connection_id` changes only with
`app.calendar_adopt = 'on'`; any insert or update needs `app.appointment_write = 'on'`; a row in `gone` or `released`
never changes state again. Error `55000 direct_write_refused` / `invalid_transition`.

**`appointments`**: DROP `external_provider, external_calendar_id, external_event_id, external_connection_id,
external_stale, external_seq, recheck_after, recheck_op, pending_change` and their checks, fk and comments. ADD
`current_event uuid`, fk `(tenant_id, id, current_event)` -> `calendar_events (tenant_id, appointment_id, id)` (so the
current row is always the visit's own), `check (status <> 'pending_external' or current_event is not null)`. The status
guard protects `current_event` instead of the dropped columns. Keep the claim (`settle_token`, `settle_until`) and
`external_conflict` unchanged. Edges: remove `('confirmed','reconciliation_required')`; add
`('pending_external','cancelled')`. `appointment_transition` loses every dropped key and the recheck reset.

## 2. Derived facts (SQL helpers, `stable`, private; one definition each, used everywhere)
- **live** row: `state in ('unknown','exists')`. It may be on a calendar.
- **wanted** (`private.calendar_event_wanted(row) returns boolean`): the row is the `current_event` of a visit in
  `pending_external, confirmed, reconciliation_required, completed, no_show`. Wanted means "present with the visit's
  `starts_at`/`ends_at`"; not wanted means "absent". **Left behind** = live and not wanted.
- **converged**: wanted and `state = 'exists'` and seen times = the visit's times; or not wanted and not live.
- **`public.appointment_calendar_state(public.appointments) returns text`** (security invoker, a PostgREST computed
  field): `needs_person` if any live row of the visit has `needs_person`, or the visit is confirmed/completed/no_show and
  its current row is `gone` with reason `refused` or `never_sent`; else `syncing` if the current row is not converged
  or any left-behind row is live; else `synced` if `current_event` is set; else `none`.
  `private.appointment_json` adds `calendar` (that value), `pending` = `calendar = 'syncing'`, `stale` = `'needs_person'`.

## 3. SQL functions
Lock order everywhere (L-017): contact or job, then appointment (`private.lock_appointment`), then ledger row
(`for update`), then staff. Every `_service` function below needs the visit's live claim (`private.claim_holds`).
- **`private.open_event_row(p_tenant_id, p_id)`** (appointment already locked): `c := private.staff_calendar(staff)`;
  none -> `current_event := null`; else insert a row (`seq = coalesce(max(seq)+1, 0)`, `connection_id = c.id`,
  `calendar_id = c.provider_calendar_id`) and point `current_event` at it. seq above 255 raises `22023` (callers map
  to `invalid`).
- **`appointment_begin_external_service`**: as now, but instead of writing external columns it calls
  `open_event_row` (while still `held`), then transitions to `pending_external`. `no_calendar` unchanged.
- **`calendar_event_begin_service(p_tenant_id, p_row_id, p_token) returns jsonb`**: decides the next action with
  database time, sets `step_op`, and returns `{action, row_id, connection_id, calendar_id, event_id, starts_at,
  ends_at, time_zone, summary, location}`. Table, first match wins:
  | row | action |
  |---|---|
  | `gone`/`released` | `none` |
  | `check_after > now()` | `wait` |
  | connection dead (`private.connection_dead`) and `sent_at is null` | conclude `gone/never_sent`, follow, `none` |
  | connection dead, `sent_at` set | set `needs_person`, `none` |
  | wanted, converged | clear `unsettled_since`, `needs_person`; `none` |
  | wanted, `exists`, seen times set and different | `patch` |
  | wanted, `exists` with seen null, or `unknown` with `sent_at` set | `get` |
  | wanted, `unknown`, `sent_at is null` | set `sent_at = now()`; `create` |
  | not wanted, `sent_at is null` | conclude `gone/never_sent`, follow, `none` |
  | not wanted | `delete` |
- **`calendar_event_record_service(p_tenant_id, p_row_id, p_token, p_op, p_answer, p_seen_starts_at, p_seen_ends_at,
  p_refused_reason)`**: refuses unless `p_op = step_op` (then clears `step_op`). Answers:
  `present` -> `exists`, seen := given times, `check_after := null`. `absent` -> `gone/absent` (refused, recorded as
  `in_doubt`, while `check_after > now()`). `refused` -> for `create`: `gone/refused`; for `patch`/`delete`:
  `needs_person := true`, `refused_reason`. `timed_out` -> `check_after := now() + 120 s`; create or delete: state
  `unknown`; patch: seen := null. `in_doubt` -> delete: state `unknown`; patch: seen := null. `no_access` -> nothing.
  After every answer: converged clears `unsettled_since` and `needs_person`; not converged sets
  `unsettled_since = coalesce(unsettled_since, now())`. Then calls follow.
- **`private.appointment_follow_ledger(p_tenant_id, p_id)`** (the ONLY place the engine changes a visit status):
  pending_external or reconciliation_required with current row converged -> `confirmed` (+ `appointment_booked_effects`
  and audit, as the deleted confirm functions did); with current row `gone/absent` or `gone/refused` -> `failed` (slot
  freed, H2); pending_external with current row `gone/never_sent` -> `reconciliation_required`. confirmed with current
  row `gone/absent` (the event vanished) -> `open_event_row`. Nothing else. It never changes staff or times.
- **`calendar_events_flag_service() returns jsonb`** (job, database only, batches of 500, returns counts):
  (a) pending_external visits whose current row was created more than 30 min ago, or whose current connection is dead
  -> `reconciliation_required` (audit reason `too_long` / `calendar_dead`); (b) live rows on a dead connection: never
  sent -> `gone/never_sent` + follow, else `needs_person`; (c) live rows with `unsettled_since < now() - 30 min` ->
  `needs_person`. Locks appointment before row.
- **`calendar_events_due_service(p_kind text, p_limit int)`** returns `(row_id, tenant_id, appointment_id,
  new_connection_id)`, oldest first, only rows not converged, `check_after` null or past, connection not dead:
  `booking` = current rows of pending_external / reconciliation_required visits; `upkeep` = every other such row;
  `adopt` = live rows whose connection is `replaced` or `revoked` and whose old connection's person has a `connected`
  connection with the same `provider_calendar_id` (that id is `new_connection_id`).
- **`calendar_event_adopt_service(p_tenant_id, p_row_id, p_token, p_connection_id)`** (replaces re-attach): row live;
  old connection `replaced` or `revoked`; new one `connected`, same staff as the OLD connection, same calendar id as
  the row. Sets `connection_id` under `app.calendar_adopt`, audit `calendar_event.adopted`. Touches nothing else
  (never `needs_person`): the row is then converged by the ordinary steps.
- **`calendar_event_release(p_tenant_id, p_row_id)`** (owner/manager, member function): live row with
  `needs_person` -> `released`; if it is a visit's current row, `current_event := null`. Audit (manual). This is how a
  person says "I dealt with it in Google Calendar".
- **`appointment_state_service(p_tenant_id, p_id)`**: `appointment_json` of the visit (read only).
- **`appointment_move`**: drop the `busy`, `change_pending` checks and all `v_pending/v_stale` logic. After the update,
  for a confirmed visit call `open_event_row` when the staff changed, or the current row is null/terminal, or its
  `connection_id` differs from `staff_calendar(new staff).id` (connection ids, never calendar id strings, H5).
  Otherwise nothing: the times are derived. Returns `previous` as now.
- **`appointment_cancel(p_tenant_id, p_id, p_reason)`** (drop `p_token`): `held, pending_external, confirmed,
  reconciliation_required` -> `cancelled`, always. No claim, connection or calendar check. Body moves to
  `private.appointment_cancel_core(..., p_actor)`; `appointment_resolve(...,'cancel')` calls it.
- **`appointment_resolve` keep**: -> confirmed (booked effects); if the current row is `gone`, `current_event := null`.
  Drop the claim `busy` check and `external_stale`.
- **`appointment_finish`**: drop the `pending_change` check. **`calendar_connection_save_service`**: delete the block
  that flags visits stale (rows on the replaced connection are handled by flag and adopt).
- **DELETE**: `appointment_confirm_service, appointment_resolve_found_service, appointment_fail_service,
  appointment_reconcile_service, appointment_recheck_service, appointment_apply_change_service,
  appointment_revert_change_service, appointment_reattach_service`, `private.appointment_event_id`, their grants.

## 4. Adapter and resolver (point 5)
`ProviderOutcome` `unknown` gains `denied?: true`. `calendar.ts`: a 403 whose reason is neither a rate reason nor a
documented refusal returns `{kind:'unknown', denied:true}` (still unknown for the write, section 13). Resolver
`reporting`: `auth_revoked`, `unavailable` and `unknown` with `denied` call `note(false)`; every other real answer
clears as now. Fake: new fault `denied`.

## 5. Engine (`book.ts`, target under 450 lines)
- `stepRow(deps, tenantId, rowId, token)`: loop at most 3 times: `begin`; `none`/`wait` -> stop. Resolve ONLY with
  `forConnection(begin.connection_id)`; not ready -> record `no_access`, stop. Use `calendar_id` and `event_id` from
  begin, never `handle.calendarId`. Execute the one action, map, record:
  create: ok -> present; duplicate or unknown (not timed out) -> one `get` (ok present / not_found absent / else
  in_doubt); timed out -> timed_out; failed -> refused; auth_revoked, unavailable, rate_limited -> no_access.
  get: ok present; not_found absent; any unknown in_doubt; else no_access.
  patch: ok present; not_found absent; timed out timed_out; unknown -> one get (as create); failed refused; else no_access.
  delete: ok or not_found absent; timed out timed_out; unknown -> one get (not_found absent, ok present, else
  in_doubt); failed refused; else no_access.
- `syncVisit(deps, tenantId, id, maxRows)`: claim (`withClaim`); rows = current row first, then the visit's left-behind
  live rows; `stepRow` each up to `maxRows`; return `appointment_state_service` as a `VisitResult` (pending_external
  or reconciliation_required -> `{ok:false, code:'calendar_unavailable', status}`, failed -> `calendar_failed`). No
  claim: return the state read-only.
- `confirmVisit`: as now, then `begin_external` under the claim and `stepRow` on its current row.
  `moveVisit`, `cancelVisit`, `resolveVisit`: the member RPC, then `syncVisit(..., 2)` when the result is ok.
  `releaseEvent(user, tenantId, rowId)` and server action `releaseCalendarEvent` (owner, manager).
- `VisitOk` adds `calendar`; `pending` and `stale` come from the database. `queries.ts`: select
  `calendar:appointment_calendar_state` instead of the dropped columns; `VisitRow` drops `externalProvider`,
  `pendingChange`, keeps `externalStale` (= needs_person), adds `calendar`; own-event filter uses `current_event`;
  new `listCalendarLeftovers(tenantId)` (live rows with `needs_person`: visit time, person, account email).
  `status.ts`: the boolean argument becomes "calendar syncing".
- DELETE from book.ts: `loadFacts, VisitFacts, currentState, markFailed, markReconcile, recheckLater, waiting, Step,
  plain, createNew, changeEvent, removeEvent, ownEvent, connectionIsDead, externalize, writeNew, settleNew,
  settleUnclear, resumeChange, settleChange, leaveOld, afterFailedStep, revert, reattachVisit, RECHECK_SECONDS`.
  Keep `eventIdFor` for tests only.

## 6. The job (`reconcile.ts`)
Lease 90 s, overall 50 s, 12 rows per run. First, unbudgeted: hold sweep, then `calendar_events_flag_service`.
Then three passes, each with a COUNT share and a TIME share measured from the pass's own start: `booking` 4 rows /
20 s, `upkeep` 6 rows / 20 s, `adopt` 2 rows / 10 s. A row starts only if the pass is inside both shares and the run
inside 50 s and 12 rows. Then one leftover round in the same order with what remains of both. booking and upkeep run
`withClaim` + `stepRow`; adopt claims, `get`s the row's event id on `new_connection_id`, and on ok calls adopt.
Result: `skipped, expiredHolds, remainingHolds, flagged, agedOut, steps {booking, upkeep, adopt}, adopted,
leftOver, errors`. Delete the five old passes and `reattachCandidates`.

## 7. Invariants (asserted by the property tests)
- **INV-1 findable**: every event in the fake whose id starts with one of the tenant's visit ids has a live ledger row
  with that connection, calendar and event id.
- **INV-2 proof**: whenever a visit becomes confirmed other than by a person's Keep, its current row's event is in the
  fake at that moment with the visit's times.
- **INV-3 no revert**: a visit's staff and times equal those of the last move the test made (or its hold).
- **INV-4 bounded**: after the drain, no visit is `pending_external`, and every live row is converged or `needs_person`;
  every left-behind row on a healthy connection is `gone`.
- **INV-5 cancel**: every cancel or resolve-cancel of an allowed status returns `cancelled`.
- **INV-6 append-only**: no ledger row disappears; `appointment_id, seq, calendar_id, event_id` never change;
  `gone`/`released` never change state (snapshot compared after every action).
- **INV-7 one event**: after the drain, each wanted row's visit has exactly one event in the fake for it, and no
  cancelled or failed visit has an event on a healthy connection.

## 8. Tests (each names its guard; see every one FAIL first, on 44d38f2 or with its guard removed; say which)
Property harness `tests/integration/scheduling-ledger.property.test.ts`: seeded PRNG (mulberry32, seeds 1..6, plus
`PROPERTY_SEED`; print the seed on failure), 20 random actions then a drain. Actions: hold+confirm; move same person;
move to a person with a calendar; move to one without; Undo (move back with expected values); cancel; resolve keep;
resolve cancel; release a flagged row; finish and undo finish; disconnect; reconnect (same calendar id, or another);
`setUnavailable` on/off; job run; job run concurrent with a move or cancel (`Promise.all`); age 3 or 31 minutes
(`ownerSql`, one statement that sets `app.appointment_write` and shifts `check_after, unsettled_since, created_at` of
the tenant's rows and `unavailable_since` of its connections). Before each engine action, with probability 0.4, queue
one fault on a random op: `unknown_after_apply, unknown_before_apply, failed, forbidden, auth_revoked, rate_limited,
unavailable, denied`, `slowNext` or `landLateNext` (budget 120 ms, delay 200 ms). Drain: clear faults, wait 250 ms,
restore unavailable flags, age 31 min, run the job up to 6 times with 3-minute ages between. One test per invariant
(P1..P7), each with a fault profile that stresses it (P1 and P7 heavy on timeouts and moves, P4 on unavailable and
denied, P5 on cancels during in-flight writes), each asserting ALL invariants. Show each failing on 44d38f2 or with
one guard removed (name it).
Targeted (integration unless marked):
- T1 P1: move Alice -> Bob, Bob's create times out, Alice's connection revoked: Alice's row is listed by
  `listCalendarLeftovers`; Keep or any later step never loses it (guard: left-behind derivation).
- T2 P2: move whose new create lands late and old delete lands: the visit stays with Bob, never reverted, confirmed with
  Bob's event after the wait (guard: no revert).
- T3 P2: pending_external with lookup unavailable: 31 min -> reconciliation_required; dead connection -> at once
  (guard: flag (a)).
- T4 P2: persistent `denied` on delete: cancel returns cancelled at once; the row is `needs_person` after 31 min
  (guards: cancel core, flag (c)); `denied` raises `unavailable_count` (guard: reporting).
- T5 P3: job clock seam where each row costs 15 s: the booking pass stops at 20 s and upkeep and adopt still run.
- T6 adopt guards (pgTAP): other person's connection, other calendar id, old connection still `connected`, row not
  live: each refused; success leaves `needs_person` unchanged.
- T7 ledger guard (pgTAP): service-role update of `event_id`/`connection_id`, any delete, `gone -> exists`, insert
  without the flag: each refused.
- T8 begin table and T9 follow (pgTAP): one assertion per table row above.
- T10 move to Bob and back: seq 0, 1, 2; three distinct event ids; T11 cancel a pending_external visit while its
  create lands late: the event is deleted by the job; T12 an event deleted by hand on a confirmed visit: a new row
  with the next seq is created; T13 `check_after` in the future: begin answers `wait` and record refuses `absent`.
Existing tests that assert reverts, `pending_change`, `recheck_*`, `external_*` columns or call deleted functions: port
to the ledger equivalent, or delete with a one-line reason each in your report. H1 to H13 guards that still exist keep
their tests green.

## 9. Gates and report
lint, typecheck, `test`, `test:integration`, `test:rls`, build, `check:env-exposure`, once each on the final code;
property tests twice. Update the code map entries for every touched file and add lesson L-019 (domain: identifiers of
outside resources go in an append-only ledger; wanted state is derived; no automatic revert). Report in at most 400
words: each section done or not, how each test was seen failing, gate exit codes and counts, files and lines changed,
and the changed result shapes (`calendar`, `releaseCalendarEvent`, `listCalendarLeftovers`) for P2 and P3.
