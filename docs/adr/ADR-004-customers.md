# ADR-004: Customers, jobs and history

Status: Accepted (2026-12-09). Extends ADR-003 and docs/24-dashboard-design-system.md.

## Context
Today answers "which call needs me". The owner's next question is "who is this person, what did they ask for, and what happens next". Until now a caller was only a phone number on a call. Slice S1 adds customers, the jobs they ask about, a history of what was done, and the screens to work them. The screens say Customers and Jobs; the database says `contacts` and `leads` (docs/03).

## Decision
- **Contacts and leads.** A contact is a person or company, usually with one phone number. A lead is one job that contact asked about, so a contact can have several. A contact's current job is the open job (not won or lost) that most needs attention: next step overdue first, then no next step, then next step due soonest, then newest; if every job is closed, its newest job. The list view `customer_list` computes this once, with the caller's own row security, and `currentLead` in `triage.ts` says the same. With more than one open job the job card shows a switcher (`j=<id>` in the URL) and New job asks first.
- **Stages.** New, Contacted, Visit booked, Quoted, Won, plus Lost off the main line. Reopen moves a lost job to New.
- **Needs you today.** A customer needs the owner when the current job is open and its next step is due today or earlier, or the job is New with no next step. The rule lives in `src/modules/customers/triage.ts` with a matching database filter.
- **History.** `contact_events` holds notes and system lines (stage changed, details changed, next step set or done, assigned, merged, separated, call linked, job started). Event metadata holds ids and enum values only. Note text lives in the note row and never in the audit log.
- **Writes are database functions.** Every change is one `SECURITY DEFINER` function that checks the caller, validates, writes, and adds the audit row in the same transaction (L-010). Clients only read. An unknown id and another business's id get the same answer.
- **Calls become customers.** After a call snapshot is stored, a service-only function links the call to the customer with that number, or creates one, and starts a job only for callback, lead and booked calls. It is safe to run twice.
- **Merge and unmerge.** Owners and managers merge a duplicate into the customer that is open. The merge records every moved call, job and history row. Unmerge reverses it from that record. The nine review rulings:
  1. Unmerge must go in reverse order. If the customer was merged into has itself been merged since, unmerge is refused with `merge_order` and the screen says "This customer was merged again later. Undo the later merge first." Rows that moved on elsewhere are left alone.
  2. A job's later history, and calls that arrived from the merged customer's number after the merge, follow the job back on unmerge. Notes written on the surviving customer stay there.
  3. Linking a call during or after a merge finds a live customer first, then follows merged customers to the live one (at most 10 steps), locks the row it uses, and creates a customer only if none exists.
  4. One lock order everywhere: customer row first, then job. Job writes cannot deadlock against a merge.
  5. Unmerge reports a number that was taken in the meantime as `phone_in_use`.
  6. Team member names come from `tenant_member_names`, a function that returns only name and id to active members of the caller's business. The service client is not used by Customers.
  7. An old call never opens a job later. A job is skipped when one was open at the time the call began.
  8. Notes cannot be attached to another customer's job. A manager can edit and delete a staff member's note, and staff cannot edit each other's. Each write is checked against its own audit row.
  9. New job has a real Undo (`lead_undo_create`). It removes the job only if you made it under ten minutes ago and nothing has happened on it; otherwise the toast says "That job has changed, so it was kept."
- **Mistakes can be undone.** Every change shows a toast with Undo for 8 seconds, using the same toast as Today. A failed save puts the old value back and says "That did not save. Try again."
- **Screens.** Server page with the list on the left and the detail on the right from `lg` up, and a full-screen detail with "Back to customers" below that. One always-mounted status region (L-015). Breakpoints for the stage row use a container query, because the card is narrower than the viewport (L-014). Dialogs return focus to the button that opened them, because they open from state and have no trigger.

## Consequences
- Undo is "last change wins" by design: it puts the earlier value back even if someone else has changed it since, and the audit log records both changes. An Undo the database refuses (the job changed, someone else removed it, or the person may not do it) says why and drops the Undo button.
- Phone numbers must be unique among live customers. Merging is the way to resolve a clash, and only owners and managers can do it.
- Merge history is kept on the surviving customer, so it can be unmerged later but not edited.
- A customer made from a call has no name until someone adds one; the screens show the number and "Name not known yet".
- Search finds by name or three or more digits and ignores the chip, so a customer is never hidden by a filter.

## Not built
- CSV export (a later slice) and import of existing customers.
- Quotes, invoices, payments and scheduled visits. "Visit booked" is a stage a person sets, not a calendar booking.
- Creating a customer by hand, deleting a customer, and splitting a customer into two.
- Notifications and reminders when a next step is due.
- Reassigning a merge after the fact, or merging more than two customers in one step.

## Verification
- `supabase/tests/database/004_customers.test.sql`: select-only grants, tenant isolation, role checks, merge and unmerge round trips, one audit row per write.
- `tests/unit/customers-*.test.ts` and `tests/integration/customers.test.ts`: triage table, wording, search, parallel merge and link, lock order.
- `tests/e2e/customers.spec.ts`: list and chips, search, every stage change with Undo, next step, assign, notes, edit details and its messages, New job and its Undo, merge, reverse-order refusal, staff without merge, failed save, call links both ways, merged-away redirect, second business, keyboard path with focus checks, reduced motion, phone layout, axe on list, detail and each dialog. The loading skeletons are reached by serving the real page cut off after a set number of streamed chunks with scripts blocked. The error boundary is reached with a business whose saved time zone name the app cannot read.
- `tests/e2e/screenshots.spec.ts`: no overflow at six widths on every Customers view, and at 768 px chips, search row, detail header and stage row are one line each with nothing overlapping; `CAPTURE_EVIDENCE=1` writes `factory/evidence/screenshots/C01-customers/`.
