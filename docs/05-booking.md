# Scheduling design
## Decision
Use our native scheduling API for production and pilot, Google Calendar first, Outlook later, FullCalendar Standard UI. Direct Phonic calendar write tools are disabled for this configuration to prevent bypassing booking guards. Easy!Appointments is an optional alternative, not a parallel booking authority.
## Rules
Appointment types define duration, buffers, lead time, booking horizon, staff skills, service area, hours, holidays and cancellation policy. MVP uses configured travel buffers, not route optimization. Store UTC and display caller-confirmed local timezone. Offer 2–3 slots with expiring tokens. Capture service address, contact, scope and confirmation. External busy events block availability.
## State machine
```mermaid
stateDiagram-v2
 [*] --> held
 held --> pending_external
 held --> expired
 pending_external --> confirmed
 pending_external --> reconciliation_required
 pending_external --> failed
 reconciliation_required --> confirmed
 reconciliation_required --> failed
 confirmed --> cancelled
 confirmed --> completed
 confirmed --> no_show
```
Use DB exclusion constraint/transaction for internal overlaps. Do not keep transaction open across network calls. Create external event with stable idempotency identifier where supported, then finalize. If ambiguous timeout, reconcile by identifier before retry. External calendars do not guarantee atomic free/busy + insert, so recheck and reconcile changes; acknowledge residual external race risk. Voice booking (Q45) rechecks free/busy per person with a 2 s budget immediately before the hold, then writes the event; someone adding a Google event between that read and the insert is not caught before the write (the reconciler then finds the overlap and the visit is flagged, never reported booked). On unresolved status say request pending, never confirmed. Reschedule safely without dropping existing booking before replacement confirmed. Verify identity before cancel/reschedule. Owner can edit/override with audit. Calendar sync, revoked OAuth and failed notifications surface in UI.
