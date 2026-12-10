# S1 fix brief 2 (customers screens, from the independent review of ed81f47)

Read `RULES.md` first. Work only in the product-build worktree. These are rulings: implement exactly, do not
redesign anything else. Each behaviour change needs a test that fails without it (say how you saw it fail).
The scheduling slice (migration 0500, `src/modules/scheduling/`, `src/integrations/google/`) is in the worktree
uncommitted and is NOT yours: do not edit it, and do not let your database reset break it (reset applies all
migrations; if 0500 fails to apply, stop and report instead of changing it).

## G1 More than one open job
- The "current job" of a customer is the open job that most needs attention, in this order: next step overdue;
  no next step; next step due soonest; then newest. Change BOTH `currentLead` in `src/modules/customers/triage.ts`
  and the view `customer_list` in `supabase/migrations/20261209000400_customers.sql` (edit in place) so they agree;
  extend the existing filter-versus-rule integration test with a two-open-jobs customer whose OLDER job is overdue
  (the customer must count as needing you).
- When a customer has more than one open job, the job card shows a switcher above the stage row: one button per open
  job, labelled with the job's work text (or "Job started <date>" when empty), `aria-pressed` on the shown one. The
  shown job is in the URL (`j=<id>`); every action on the card applies to the shown job. "Older jobs" then lists
  closed jobs only.
- "New job" while a job is open asks first: title "<Name> already has an open job", body "Start another job as
  well? You can switch between open jobs on this page.", buttons "Start another job" and "Cancel".
- When Mark lost or Won closes the shown job and another open job takes its place, the toast says so:
  "Marked won. Showing the other open job."

## G2 The open customer stays open
- On desktop, when the page opened a customer automatically (no `c=` in the URL), the screen pins it at once with
  `router.replace` adding `c=<id>` (no history entry, no scroll). After that a refresh caused by any action keeps the
  same customer open, even when that customer leaves the "Needs you today" list. Phone widths do not auto-open.

## G3 Typed text is not wiped
- `NextStepForm` resets its text and date from the saved value only when the field still holds the previous saved
  value (the person has not typed). Same rule for any other field that re-seeds from server data.
- "Edit details" then "Merge with another customer" from the phone-in-use message: the typed values are kept in the
  parent; if the merge dialog is cancelled, the edit dialog reopens with them.

## G4 Undo that names its customer and fails honestly
- When the toast belongs to a customer other than the one now open, its text names them: "Marked done for
  <label>." and after Undo "Undone for <label>."
- Messages in `src/components/customers/messages.ts`: `forbidden` is "You do not have permission to do that.";
  `not_found` is "Someone else changed this. Reload the page to see the latest." An Undo that fails with
  `not_found` or `forbidden` removes the Undo button (a retry cannot work).
- Undo is "last change wins" by design (audited). Add that sentence to `docs/adr/ADR-004-customers.md` under
  consequences. No code change for it.

## G5 Smaller items
- List rise animation: opacity and transform only, never `autoAlpha` (L-018).
- Past stages in the stage row carry a check icon as well as the tint; the current stage keeps `aria-current="step"`.
- Merge dialog: say the consequence once, in one sentence.
- A row that needs you says why instead of repeating "Needs you today": "No next step yet", "Overdue since <date>",
  or "Due today". Keep the icon. The chip keeps its name.
- Call detail link to a customer with neither name nor number reads "Unknown caller" (guard the `formatPhone(null)`).

## G6 Tests
- Browser tests for: G1 (switcher, confirm, toast wording, overdue older job counts), G2 (act on the auto-opened
  customer under the Needs chip, same customer stays open), G3 (type a next step, press Done on the old one, text
  survives; edit to merge to cancel keeps values), G4 (toast names the other customer; failed Undo drops the button),
  a double click on a stage button and on "New job" results in one change, failure path (aborted request) for next
  step, details and merge, staff blocked from another staff member's note with the permission message, and
  `mergeContacts` as staff through the server action (integration or browser) refused.
- The reduced-motion test must be able to fail: with reduced motion, list rows and the detail pane are at their
  final opacity and transform on the first frame after navigation (read computed style); without it, prove the
  animation exists (an intermediate value is observed or the GSAP helper is called).
- Replace the two fixed `waitForTimeout(300)` in `tests/e2e/screenshots.spec.ts` with waits on a condition.
- Re-shoot `factory/evidence/screenshots/C01-customers/` and open the 768 and 390 images of the customer view to
  confirm the switcher and the new row wording lay out cleanly.

Gates: lint, typecheck, test, test:integration, build, check:env-exposure, the full E2E suite
(`PW_CHANNEL=msedge`, `--trace off`), test:rls last. Run `tests/e2e/customers.spec.ts` three times in a row.
Report in at most 300 words: each of G1 to G6 as done or not done, how you saw the new tests fail first, gate exit
codes and counts, anything you could not do.
