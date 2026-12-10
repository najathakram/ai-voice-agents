# S1 fix brief 1 (customers backend, from the independent review)

Read `RULES.md` first. Work only in the product-build worktree. Edit the existing migration
`supabase/migrations/20261209000400_customers.sql` in place (it is not committed or deployed anywhere), then
`corepack pnpm db:reset-local` style reset as the project scripts provide, and re-seed users
(`corepack pnpm db:seed-users`) when you are done. Implement exactly these rulings. Each fix needs a test that
fails without it (say in your report how you saw it fail). Do not redesign anything else.

## F1 Unmerge must be the reverse of merge, in order
- `contact_unmerge` refuses when the contact it was merged INTO is itself merged now
  (`v_into.merged_into_id is not null`): raise `merge_order`. Map it in `src/modules/customers/result.ts` to a new
  action code `merge_order`, and wherever the UI shows action errors (`src/components/customers/`, if a message map
  exists there) add: "This customer was merged again later. Undo the later merge first."
- The three UPDATEs that move calls, jobs and history back add `and contact_id = v_into.id`, so a row that has since
  moved elsewhere is left alone.
- Test (pgTAP): merge A into B, B into C; unmerge A is refused with `merge_order`; unmerge B then unmerge A works and
  every call, job and event of A is on A, of B on B, of C on C.

## F2 A job's later history follows the job
- On unmerge, also move history rows `where lead_id = any(<jobs moved back>) and contact_id = v_into.id`.
- Calls that arrived after the merge from the merged contact's own number (see F3) also move back: calls with
  `contact_id = v_into.id`, linked after `merged_at`, whose caller number equals the merged contact's `phone_e164`.
  Use the caller number column the `calls` table already has; if it has none, skip this bullet and report it.
- Test: merge A into B, change the stage of A's old job and add a note on it, unmerge; the job, its `stage_changed`
  event and the note are on A; a note written on B itself stays on B.

## F3 Linking a call during or after a merge
- `link_call_contact` finds the contact by number among live contacts first; if none, among merged contacts with that
  number (most recently merged first) and follows `merged_into_id` to the live contact (bounded loop, at most 10 hops).
  Only when neither exists does it create a contact.
- It locks the contact row it is about to use (`for update`), then re-checks `merged_into_id`; if the row was merged
  meanwhile it follows the chain and locks that row instead.
- Tests: (pgTAP) after A is merged into B (B has a different number), a new call from A's number links to B and
  creates no new contact. (Integration) run `contact_merge(A into B)` and `link_call_contact` for a call from A's
  number in parallel 20 times: the call always ends on a live contact, and no job ever belongs to a merged contact.

## F4 One lock order
- In every job function that locks a job and then writes to its contact (`lead_set_stage`, `lead_set_next_step`,
  `lead_complete_next_step`, `lead_assign`, `lead_save_details`, the note functions when they take a job id): read the
  job's `contact_id` without a lock, lock the contact row first, then lock the job row and re-check it still belongs
  to that contact (if not, retry once from the top). `contact_merge` keeps locking contacts first.
- Test (integration): 20 parallel rounds of `contact_merge` against `lead_set_stage` on a job of the merged contact:
  no call fails with a deadlock, and the final state is consistent (the job is on the live contact with the stage set,
  or the stage call was refused with `not_found`).

## F5 Unmerge reports a taken number properly
- Wrap the restoring UPDATE: on `unique_violation` raise `phone_in_use`. Test in pgTAP by taking the number on a new
  contact after the merge, then unmerging.

## F6 Member names without the service client
- New function `public.tenant_member_names(p_tenant_id uuid)` returns `table (user_id uuid, display_name text)`:
  SECURITY DEFINER, `set search_path = ''`, first line refuses unless `private.is_member(p_tenant_id)` (which already
  refuses suspended tenants), returns active members only, `display_name` = the user's `raw_user_meta_data ->>
  'full_name'` or `'name'` when present, else the part of the email before `@`. No role, no email. Execute for
  `authenticated` only.
- `listMembers` and `getCustomer` in `src/modules/customers/queries.ts` use it through the caller's client. Remove the
  service-role client and its import from the customers module entirely, and simplify the page wrappers and their
  callers under `src/app/` to match.
- Tests (pgTAP): a member gets names; a non-member gets nothing or an error; a member of a suspended tenant is
  refused; the result has exactly two columns.

## F7 An old call never opens a job later
- In `link_call_contact`, skip creating a job when the contact had a job that was open when the call started:
  exists a job with `created_at <= call.started_at and (closed_at is null or closed_at > call.started_at)`.
- Test: call arrives while a job is open (no job made); close the job as won; run `link_call_contact` again for the
  same call: still no new job. A NEW call after the job was closed does create one.

## F8 Remaining test gaps
- `contact_note_add` refuses a job that belongs to another contact (if the function does not refuse it, make it).
- A manager can edit and delete a staff member's note; a staff member cannot edit another staff member's note.
- Replace the single "14 audit rows in total" assertion with one assertion per write: the action name and target of
  the newest audit row after each call, so a doubled row or a missing row is caught where it happens.

## F9 "New job" gets a real Undo
- New function `lead_undo_create(p_tenant_id, p_lead_id)` (member; same audit pattern): deletes the job and its
  creation history row only when ALL hold: the caller created it, less than 10 minutes ago, stage is still `new`,
  it has no source call, no assignee, no next step, and no history other than its own creation. Otherwise raise
  `not_found`. Audit action `lead.undo_create`.
- Server action `undoCreateJob`; in `src/components/customers/` the "New job" toast gets a working Undo that calls
  it, replacing the "mark the old job lost" wording. If Undo is refused, the toast says "That job has changed, so it
  was kept."
- Tests: pgTAP for each refusal condition and the happy path; one unit or component test for the toast wording.

## Confirmed as built (no change): the customer you pick is merged INTO the one that is open; "Reopen" moves a lost
job to New; "Enter a name" shows only when name and number are both empty.
Gates: lint, typecheck, test, test:integration, build, check:env-exposure, test:rls. Report in at most 300 words:
each fix as done or not done, how you saw each new test fail first, gate exit codes, anything you could not do.
