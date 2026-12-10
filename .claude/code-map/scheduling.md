# Scheduling (src/modules/scheduling/, migration 0500)
> Scheduling engine is being redesigned on branch fix/s2 (append-only event ledger); entries here describe 38f6202 and will change.

Appointments with a hold -> confirm -> external (Google Calendar) settle state machine; server actions in `actions.ts`, DB-side guards in SQL.

## src/modules/scheduling/
- types.ts: `APPOINTMENT_STATUSES`/`AppointmentStatus`, `BLOCKING_STATUSES`, `STAFF_COLORS`, `SCHEDULE_ERRORS`/`ScheduleError`/`isScheduleError`, rows `StaffRow` `AppointmentTypeRow` `BusinessHoursRow` `ClosedDateRow` `ConnectionRow` `SchedulingSetup` `PendingChange` `AppointmentRow`
- status.ts: `STATUS_LABEL`, `statusLabel(status, pendingChange)`, `isOpenItem`, `OPEN_ITEM_STATUSES`, `isActive`
- hours.ts: `HoursSchema` (Zod), `LATEST_CLOSE`
- slots.ts: pure slot maths. `computeSlots`, `computeSlotsReport`, `nextFreeSlotsReport/nextFreeSlots(input,count)`, `hoursProblems`, `explainConflict`, `insideOpeningHours`; types `SlotInput` `SlotsReport` `SlotsByStaff` `BusyBlock` `HoursRow`
- provider.ts: `CalendarProvider` port, `ProviderOutcome<T>`, `EventInput`, `EventSnapshot`, `BusyInterval`, `CalendarResolver`/`CalendarLookup`, `sameInstant`, `withCallBudget(provider, ms)`
- resolver.ts: `googleResolver(service, config, options)` -> CalendarResolver; `CALL_BUDGET_MS` 8000
- book.ts: visit orchestration over the `appointment_*` RPCs. `holdVisit`, `confirmVisit`, `externalize`, `settleNew`, `settleUnclear`, `moveVisit`, `resumeChange`, `settleChange`, `cancelVisit`, `reattachVisit`, `resolveVisit`, `finishVisit`, claims (`claimVisit`/`releaseVisit`/`withClaim`), `loadFacts`, `connectionIsDead`, `eventIdFor`, `toVisitResult`, `RECHECK_SECONDS`; types `Deps` `VisitResult` `VisitOk` `VisitFail`
- queries.ts: RLS reads. `loadSetup`, `listAppointments`, `listOpenItems`, `slotInputFor`, `freeSlots`, `whyTaken`, `VISIT_LIMIT`
- reconcile.ts: `runSchedulingJobs(...)` (expire holds, settle, recheck, token refresh), `JOB_NAME`, `SchedulingJobResult`; run by `/api/jobs/scheduling` under a `job_leases` lease
- result.ts: `VisitActionResult`, `SettingsActionResult`, `settingsResult` (RPC error mapping)
- actions.ts ("use server"): `holdSlot` `confirmSlot` `moveSlot` `cancelSlot` `finishSlot` `resolveSlot`; settings `saveStaff` `setStaffActive` `saveAppointmentType` `setAppointmentTypeActive` `setStaffTypes` `setBusinessHours` `addClosedDate` `removeClosedDate`

## supabase/migrations/20261209000500_scheduling.sql
- Tables: staff, appointment_types, staff_appointment_types, business_hours, closed_dates, appointments, calendar_connections, calendar_tokens (encrypted), job_leases
- private.*: appointment_edge_allowed, appointments_status_guard (+ appointment_write_on/off), appointment_transition, appointment_hold_core, lock_staff/lock_appointment, expire_stale_holds, refresh_call_booking, connection_dead
- public RPCs (user): appointment_hold/confirm/resolve/move/cancel/finish; staff_save, staff_set_active, appointment_type_save/set_active, staff_types_set, business_hours_set, closed_date_add/remove
- public RPCs (`*_service`, service role): appointment_hold/claim_settle/release_settle/begin_external/confirm/resolve_found/fail/reconcile/recheck/apply_change/revert_change/reattach, appointments_expire_holds, calendar_connection_save/set_status/note_available, calendar_token_rotate, calendar_refresh_claim/release/failed, job_lease_acquire/release
- Tests: supabase/tests/database/005_scheduling.test.sql, 000_rls_all_tables.test.sql; tests/integration/scheduling*.test.ts; tests/unit/scheduling-{hours,slots,status,crypto}.test.ts; tests/support/fake-calendar.ts
