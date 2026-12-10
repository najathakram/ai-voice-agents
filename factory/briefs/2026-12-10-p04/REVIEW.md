VERDICT: FAIL

# P04 review: the customers version rule (fa6562e + 1b287c9, merged in 6703cf3), at HEAD 25f0e3e

Scope read: `supabase/migrations/20261209000400_customers.sql`, `src/modules/customers/{actions,result}.ts`,
`src/components/customers/{loaded-version.ts,job-card.tsx,edit-details-dialog.tsx,customer-detail.tsx,customers-screen.tsx,context.tsx}`,
`src/components/refresh/screen-refresh.tsx`, `src/app/(app)/customers/page.tsx`, pgTAP 004/004c, `tests/integration/customers.test.ts`,
`tests/unit/customers-loaded-version.test.ts`, `tests/e2e/customers-bugs1.spec.ts`, `tests/e2e/customers.spec.ts`.
Customers source is identical at fa6562e and HEAD (`git diff fa6562e HEAD -- src/modules/customers src/components/customers` is empty);
the only change since is that `/customers` now refreshes itself every 60 s (`ScreenRefresh`, added by the Today job in 31e0dc4 and
first combined with this code in merge 6703cf3). The "Done between a colleague's save and yours" fix the lead sent back is the
`ownVersions` stepping in fa6562e; it is reviewed here.

## The rule as implemented (Q1)
- Rows: `contacts.version` and `leads.version` (migration :31, :62). Moved by BEFORE UPDATE triggers only when a person-editable
  field changes: contact (name, phone, email, address, merged_into_id) :256-268; job (stage, scope, site_address, timeline,
  budget_note, assigned_user_id, next_step, next_step_due) :269-281. One counter per job for all its fields.
- Compared in the database, under the row lock, in the write's own transaction, only by three functions and only when the
  caller sends a version: `contact_save` :370-378 (row `for update`), `lead_set_next_step` :527-533 and `lead_save_details`
  :651-658 (after `private.lock_lead`, contact then job). `p_expected_version` null skips the check (Undo, ADR-004).
- Mismatch: `raise 'stale_version' errcode 55006`, nothing written, no audit row; `result.ts:19` maps it to `conflict`;
  `actions.ts:106` revalidates so the screen shows what is saved; the form shows the conflict text and `SavedNow`.
- Success returns the new version (`contact_save_versioned` :408-426 reads it under the lock still held; the two lead
  functions `returning version`). The browser holds a version per form (`loaded-version.ts`): adopted only from its own save,
  from a refresh whose edited fields are unchanged, by stepping over consecutive versions the person's own Done / Undo-of-Done
  returned on that job, or by `acknowledge` after a conflict was shown.

## Findings, most severe first

### F1 (P1, FAIL) Done clears a colleague's newer next step that the person never saw
- Where: `lead_complete_next_step` migration :550-581 takes no version and no expected value; `completeNextStep` actions.ts:183-196;
  `done()` job-card.tsx:177-189 sends only the lead id.
- Sequence: Alice opens a customer; the job shows next step "Call back" (v5). Bob saves the next step "Send quote Friday" (v6).
  Within the 60 s before Alice's screen refreshes (screen-refresh.tsx:7), Alice presses "Done: Call back". The function locks the
  job, sees a non-null step, and clears Bob's text (v7). Alice sees "Next step done."; Bob's step is gone. The text cannot be
  recovered: `next_step_set` / `next_step_done` events and the audit row hold only the due date (:541-544, :575-578). The only copy
  is in Alice's 8-second Undo, which she has no reason to press. fa6562e protects Alice's open form after this Done (6 is not hers,
  so the form does not step), but not the data the Done itself destroyed.
- Smallest fix: compare-and-clear. `lead_complete_next_step(p_tenant_id, p_lead_id, p_expected_text text, p_expected_due date)`;
  after `lock_lead`, if `(next_step, next_step_due) is distinct from (p_expected_text, p_expected_due)` raise `stale_version`
  (55006). `done()` sends `job.nextStep` / `job.nextStepDue` it rendered; a conflict shows the conflict message (the refresh from
  `actions.ts:106` then shows Bob's step). Comparing values rather than the version avoids false refusals when someone only
  changed the stage. This is the same shape as Today's `set_follow_up_status_many(..., p_only_if)`. Tests that must fail first:
  pgTAP (stale expectation refused, row and audit unchanged) and e2e (Bob sets a step by RPC after the page loaded; Alice presses
  Done; conflict shown; Bob's step still saved). Update the grants/signature lines :1180, :1196.

### F2 (P1, FAIL) Edit details, out to Merge and back: the form adopts a version it never loaded
- Where: customer-detail.tsx:37, :128-133, :142 keep the typed `draft` across the merge picker; the edit dialog's content unmounts
  on close (Radix, no `forceMount`), so on return `DetailsForm` mounts fresh and `useLoadedVersion(d.version, ...)`
  (edit-details-dialog.tsx:86) starts from the CURRENT version while the boxes are filled from the draft (:142-163), which was
  typed against the older one. `typed()` (:133-137) captures all four boxes, including ones the person never touched.
- Sequence: Alice opens Edit details (v5, address "1 Old Road"), changes the phone to one another customer holds, Save:
  "X already has that number", "Merge with another customer". Bob saves address "9 New Road" (v6). A refresh arrives (60 s timer
  or tab focus) so `d.version` is 6. Alice cancels the merge; the dialog returns with her draft (address "1 Old Road") at loaded
  version 6. She fixes the phone and saves: expected 6 matches, Bob's address is reverted with no message. This is exactly the
  L-025 failure ("a form only trusts a version it loaded or wrote").
- Smallest fix: keep the version with the draft. `onMerge` hands over `{ ...typed(), loadedVersion: version.loaded, loadedSaved }`;
  `useLoadedVersion` accepts an initial `LoadedState` and `DetailsForm` uses the draft's when a draft is present. Test first: the
  e2e sequence above (Bob's change via RPC, `router.refresh()` or reload-free refresh, cancel merge, save: conflict shown).

### F3 (P2) Stage and owner changes are last-click-wins from a stale screen
- Where: `lead_set_stage` :465-502, `lead_assign` :584-620, actions.ts:168-170, :198-200; no version or expected value.
- Sequence: Bob marks the job Won; Alice's screen (not yet refreshed) shows Quoted; she presses "Mark lost". Bob's Won is replaced
  silently. Same for "Looked after by". Outside the A9 brief (three forms) and a click states the whole new value, so not a FAIL
  here, but it is the same class of loss. Fix when wanted: `p_from_stage` / `p_from_user` compare (as F1) and the conflict message.

### F4 (P2) Undo is unversioned and can overwrite a colleague's later change
- job-card.tsx:186 (Undo of Done), :325 (Undo of job details), :417 (Undo of next step), edit-details-dialog.tsx:116 (Undo of details),
  :158 / :172 (stage, owner). Accepted by ADR-004 :29 and the brief ("Accepted, not changed"), so a note. The cheap closure is the
  Today pattern: the Undo sends the version (or values) its own forward change returned, and is refused if anything moved since.

### F5 (P3) After a conflict, Save writes the whole form, reverting fields the person never edited
- Job details: `DetailsForm` state is fixed at mount (job-card.tsx:304-307); contact dialog uses `defaultValue`. After a conflict,
  `acknowledge` adopts the current version (loaded-version.ts:51, job-card.tsx:318-319, edit-details-dialog.tsx:109-110), and Save
  sends the old values of untouched boxes, undoing the colleague's change to them. Shown in `SavedNow`, so not silent, but the text
  "Your text is still here" invites pressing Save. Fix: untouched boxes follow the saved values (as `NextStepForm` does at :383-395).

### F6 (P3) Note edit/delete/restore have no concurrency check
- `contact_note_edit` :721-757 (and delete/restore): author and an owner/manager editing the same note: last save wins. Rare; note.

### F7 (P3) False conflicts (safe direction)
- `NextStepForm` copies a colleague's newly saved text into an untouched box (job-card.tsx:388-395) but keeps the old version, so
  the next save is refused although the person saw the text. Retry after a lost response (first save committed) also reports
  "Someone else changed this". Wording only.

### F8 (P3) A customer cannot take back one of its own merged-in numbers
- `contact_save` :334-345 excludes only `p_contact_id`, so setting K's primary number to a number merged into K resolves the chain to
  K and says "K already has that number". Exclude holders whose chain ends at `p_contact_id`.

## Q2: every write path
| Path | Version checked | Same tx, lock first | Notes |
|---|---|---|---|
| Customer details (`contact_save_versioned` -> `contact_save`) | yes :376 | contact `for update` :370 | F2 on the merge round trip |
| Job details `lead_save_details` | yes :656 | `lock_lead` contact then job :651 | F5 |
| Next step `lead_set_next_step` | yes :531 | `lock_lead` :527 | |
| Done `lead_complete_next_step` | NO | `lock_lead` :567 | F1 |
| Stage `lead_set_stage`, owner `lead_assign` | no (by scope) | `lock_lead` | F3 |
| New job / undo create | n/a; undo refuses unless untouched :1125-1138 | contact / `lock_lead` | sound |
| Notes add / edit / delete / restore | n/a | contact lock (add); event row lock (edit) | F6 |
| Merge / unmerge | n/a; fill only nulls, unmerge clears only still-filled values :978-982 | both contacts in id order | sound (L-016, L-017) |
| Every Undo | no (ADR-004) | as its forward path | F4 |
| Scheduling `appointment_booked_effects` stage bump | no | caller holds job lock | moves the version; forms re-adopt only if their fields are unchanged: sound |

Retry: a failed save can be pressed again with the same version (safe; F7). Optimistic updates (`useOptimistic` in JobBody) touch only
stage/owner/next step display; `NextStepForm` reads `serverJob`, so no optimistic value reaches a version. Refresh under a dirty form:
handled by `reconcile` rule 2 (adopt only if edited fields unchanged), except F2.

## Q3: forged or adopted versions
The database trusts whatever version arrives, and null skips the check. A member who reads the current version (SELECT on `leads` /
`contacts` is allowed) or sends null wins; that grants nothing a member cannot do with a fresh form, so the check is a staleness guard,
not an authorization control (accepted in the brief). Forms adopt versions only from props, own save, own Done/Undo steps, or
`acknowledge` after a shown conflict, with two exceptions: F2 (draft remount, harmful) and ABA (props back to the loaded values at a
later version; harmless because the content equals what was loaded). Stepping over an Undo-of-Done that hit the "nothing changed"
branch can record a version someone else wrote (:534-535 returns the current version), but only when the content already equals the
Undo's values, so harmless.

## Q4: tenancy and grants (sound)
Every customers RPC is `SECURITY DEFINER`, `search_path=''`, checks `private.is_member` (active membership, tenant not suspended) or
`has_role` before any read, filters every statement by `tenant_id`, and answers unknown/other-tenant ids the same way. Tables:
`revoke all` then `grant select` to `authenticated` with `is_member` RLS (:107-115); view `customer_list` is `security_invoker`.
RPCs `revoke ... from public, anon` and `grant execute to authenticated` (:1175-1206); private helpers revoked (:286-292);
`link_call_contact` service role only. `contact_save_versioned` is SECURITY INVOKER, so it adds no privilege; its version read runs
under RLS after `contact_save`'s membership check. Audit rows are in the same transaction as each change (L-010). `lead_assign`
checks the assignee is an active member; `contact_note_add` checks the job belongs to the customer and tenant. The `phone_in_use`
follow-up read (actions.ts:109) runs under RLS. Nothing crosses a tenant.

## Q5: tests that fail if the rule is removed, and gaps
Would fail: pgTAP 004c (each of the three checks, triggers, "no-op returns same version", versioned save); integration
customers.test.ts:47-80 (two sessions, three refusals, returned version); unit customers-loaded-version (each `reconcile` rule,
including own-step and "never jump Bob's version"); unit customers-result (55006 -> conflict); e2e customers-bugs1 A9 x3 and C1 x3;
customers.spec.ts:984-1000 (fails if own-version stepping after Done is removed). Lock order: integration merge-versus-stage rounds.
Gaps (no test fails on removal or on the bug): stale Done (F1); merge round trip (F2); `noteVersion` in `onUndo`
(customers-screen.tsx:193) has no test that saves after Undo-of-Done; no customers test runs a `ScreenRefresh` tick while a
customers form is dirty (refresh.spec.ts:109 checks only the search box); stage/owner/notes have no concurrency tests (by scope).

## Checked and sound
Version compare happens after the row lock and before the "nothing changed" early return in all three functions; refused saves
write nothing and no audit row; versions are per-row monotonic so an "own" version number is never someone else's write (except the
harmless no-op case above); `lock_lead` re-checks the job's customer after locking (L-017); merge/unmerge lock both contacts in id
order, unmerge refuses out of order and moves only rows still on the target (L-016); C2 index :41; C3 refusal names the live holder;
L-032 (no state hangs only on a change) does not bite here: a save returns its version directly and `adopt` sets it even when equal.

## Not checked (nothing was executed)
No test, build, database or browser run. Radix unmount-on-close and Next.js returning the revalidated payload with the action
response were taken from library behaviour, not observed. Line numbers are at HEAD 25f0e3e.
