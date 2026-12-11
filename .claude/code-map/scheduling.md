# Scheduling (src/modules/scheduling/, migrations 0500 + 0550 + 0700)
> P26 (O2 desired-state reconciler, branch fix/s2): the visit row is the only truth; one pure planner decides what Google should show; one SQL RPC (`calendar_sync_record_service`) is the only place a visit becomes confirmed by the calendar and the only writer of `synced_version`. The event ledger (`calendar_events`, step protocol, claims) is gone.

Hold -> confirm (waits as `pending_external` when the person has a calendar) -> the engine writes Google -> record -> `confirmed`. Every difference on a usable connection is repaired within about 10 minutes (job each minute; each calendar listed every 5; dirty visits retried every run with per-connection backoff 1,2,4,8,10 min; a waiting visit goes to a person after 30 min).

## src/modules/scheduling/
- types.ts: `APPOINTMENT_STATUSES`, `BLOCKING_STATUSES`, `SCHEDULE_ERRORS`, rows (`StaffRow` `AppointmentRow` `ConnectionRow` `SchedulingSetup`...), `CalendarState`, `CalendarProblem` (no_calendar edited_in_google removed_in_google duplicate refused stale off), `CalendarLeftover`
- status.ts: `STATUS_LABEL`, `statusLabel`, `isOpenItem`, `isActive`, `calendarStateFor(cols)` (none|syncing|synced|needs_person), `pendingWords(kind)` (owner-exact pending sentences)
- hours.ts / slots.ts: unchanged (`HoursSchema`; pure slot maths `computeSlots*`, `nextFreeSlots*`, `explainConflict`)
- provider.ts: `CalendarProvider` port (`insertEvent` `patchEvent` `getEvent` `deleteEvent` `listEvents` `freeBusy`), `ProviderOutcome<T>` (`not_found` may carry `cancelled`), `EventStamp` `ListedEvent` `ListQuery` `ListPage`, `withCallBudget`, `sameInstant`
- resolver.ts: `googleResolver(service, config, options)` -> CalendarResolver (reporting wrapper forwards `listEvents`)
- sync.ts: THE engine. `eventIdFor(visit, gen)` (uuid sans hyphens + 2 hex gen), `parseEventId`, pure `planCalendar(ctx)` -> `Plan` (touches only ids of visits in this tenant; incomplete listing decides nothing), `syncVisit(deps, row)` (create/patch/delete; 409 -> adopt; patch 404 -> removed_in_google; a refused visit (`failed`) notes the visit only, never the connection), `reconcileCalendar(deps, calendar)` (list, plan, repair, record; fails closed: a failed read in `visitsFor` aborts the pass with 0 writes and 1 error, a visit whose connection is absent from the answer is left out), `deleteOldGeneration`, `inBackoff`
- book.ts: visit orchestration over `appointment_*` RPCs. `holdVisit`, `confirmVisit`, `moveVisit`, `cancelVisit`, `resolveVisit` (stale/rr: keep = off | cancel), `answerCard(put_back|keep|cancel)`, `finishVisit`, `toVisitResult`, `visitState`; re-exports `eventIdFor`. Caller hears "booked"/"moved" only when the record shows confirmed + synced
- queries.ts: RLS reads. `loadSetup`, `listAppointments`, `listOpenItems`, `listCalendarLeftovers` (by `sync_problem`), `slotInputFor`, `freeSlots`, `whyTaken`
- reconcile.ts: `runSchedulingJobs(opts)` -> `SchedulingJobResult` (expire holds, `appointments_flag_stale_service`, dirty visits, due calendars; budgets 50 s / 200 calendars / 100 writes / concurrency 8); `JOB_NAME`; run by `/api/jobs/scheduling` under a `job_leases` lease
- result.ts: `VisitActionResult`, `settingsResult`
- actions.ts ("use server"): `holdSlot` `confirmSlot` `moveSlot` `cancelSlot` `finishSlot` `resolveSlot` `answerCalendarCard`; settings actions unchanged

## src/integrations/google/calendar.ts
- Writes carry private properties `{rcpt_tenant, rcpt_v}`, `sendUpdates=none`, no attendees. `listEvents` sends ONE `privateExtendedProperty` filter, no syncToken, timeMin now-24h, timeMax +400d, 250/page. `getEvent` maps a cancelled stub to `not_found{cancelled}`.

## supabase/migrations/20261211000700_scheduling_sync.sql (forward migration; backfills from the old ledger, then drops it)
- appointments: `calendar_connection_id` `calendar_event_gen` (0..255) `sync_version` `synced_version` `sync_attempts` `next_sync_at` `sync_dirty_since` `sync_problem` `sync_seen_*`; calendar_connections: `next_reconcile_at` `sync_backoff_until` `sync_failures`. Guard trigger also guards connection, gen, versions, problem. Trigger `appointments_sync_bump` bumps version (and gen when the calendar or account changes, or when a visit that is not held regains a connection after having none: a begun write may exist, so the old copy becomes an older generation, looked up and deleted). `calendar_sync_note_service(tenant, conn, ok, id, visit_only)` sets the visit's `next_sync_at` (1,2,4,8,10 min) and charges the connection backoff unless `visit_only`.
- Record gate: `calendar_sync_record_service(tenant, id, version, connection, gen, kind present|removed|problem|bump_gen, starts, ends, problem)` -> `{recorded, ...}`; stale answers change nothing; gen cap 255 -> `refused`.
- Service RPCs: `calendar_sync_load/due/note/backoff_service`, `calendar_reconcile_due_service` (per tenant+calendar+account, claims 5 min), `appointments_flag_stale_service` (dead connection, 30 min stale, 60 min put-back), plus unchanged `appointment_hold_service`, `calendar_connection_save/set_status/note_available/refresh_*`, `job_lease_*`, `appointments_expire_holds`.
- User RPCs: `appointment_hold/confirm/resolve/move/cancel/finish`, `calendar_sync_problem_resolve(put_back|keep|cancel)`; `appointment_calendar_state(row)`.
- Lock order (P19/R8): `private.lock_visit_ordered` (contacts by id, job, staff, visit; sub-transaction retry LL001); `lock_lead`, `refresh_call_booking`, `expire_stale_holds`, `contact_unmerge` re-created to follow it.
- Dropped: `calendar_events`, `current_event`, `settle_token/until`, claim/begin/record/adopt/release/due/flag ledger RPCs.

## supabase/migrations/20261209000550_scheduling_v2.sql (forward migration, P26)
- Drops every trigger, policy, function and table that 0500 created (explicit list, no cascade), then creates the branch version of scheduling: the former edited 0500 body, verbatim, with the `calendar_events` ledger that 0700 later replaces. Sorts before measurement 0600. Rows are not carried over (no database holds scheduling data yet).

## supabase/migrations/20261209000500_scheduling.sql (main's original, byte for byte, immutable)
- Superseded in shape by 0550; the table list below is the same.
- Tables: staff, appointment_types, staff_appointment_types, business_hours, closed_dates, appointments, calendar_connections, calendar_tokens (encrypted), job_leases
- Tests: supabase/tests/database/005_scheduling.test.sql (488), 000_rls_all_tables.test.sql; tests/integration/scheduling-{reconcile,confirm-proof,ledger,ledger.property,model,migration,fixes,fixes2,concurrency,concurrency-smoke}.test.ts; tests/unit/scheduling-{hours,slots,status,crypto,plan,reconcile-errors,model-invariants}.test.ts, google-calendar.test.ts; tests/support/{fake-calendar,scheduling-world,confirm-proof,concurrency,owner-sql,model-invariants}.ts
