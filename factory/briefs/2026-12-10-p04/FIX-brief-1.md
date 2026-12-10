# Fix brief 1: P04 customers version rule, findings F1 and F2 (review FAIL)

PHASE: Fix · LABEL: p04-fix-1 · Model and effort: Sonnet, high
Spawn as: `general-purpose`.
Worktree: `C:\ClaudeCode\ai-voice-agents\.claude\worktrees\product-build`, branch `feat/product-build`.
Read `.claude/CONTEXT.md`, then `factory/briefs/2026-12-10-p04/REVIEW.md` in full (it has the line numbers and the
exact sequences), then lessons L-017, L-025, L-022 and L-032 in `.claude/lessons/LESSONS.md`.

## 1. Goal
Two ways remain to lose a colleague's change on the Customers screen without anyone being told. Close both, each
with a test that fails without the fix. Nothing else in the review's notes is in scope (stage and owner
last-click-wins and Undo are accepted in ADR-004; "Save after a conflict reverts untouched fields" is a note: do
not fix it here, but say in the report whether your F2 change also removes it).

F1, Done on a next step. `lead_complete_next_step` in `supabase/migrations/20261209000400_customers.sql`
(about lines 550 to 581) checks neither a version nor the step's current value. Alice's screen can be up to 60 s
old; her Done clears a next step Bob just saved, and his text is gone.
Fix: Done sends what the person saw (the step text and due date shown, or the lead version it was loaded at; use
whichever the existing versioned functions in this migration already use, and say which), and the database
refuses with the same conflict answer the other versioned writes return when it differs. Parent row locked first
(L-017). The server action and the client pass it through and show the existing "Someone else changed this"
message. Undo of Done must still work.

F2, Edit details, then Merge, then back. The edit form returns from the merge picker holding text typed against
an older version but saves at the current one, so after a refresh in between, Save silently reverts Bob's change
(`src/components/customers/customer-detail.tsx` about 128 to 142, `edit-details-dialog.tsx` about 86).
Fix: the draft carries the version it was loaded at (L-025: a form adopts only a version it loaded or wrote);
coming back from the picker never adopts a newer one.

## 2. Reuse
The existing version helpers (`src/components/customers/loaded-version.ts`), the existing conflict result in
`src/modules/customers/result.ts`, the existing pgTAP files for customers (004, 004c) and
`tests/integration/customers.test.ts`, `tests/unit/customers-loaded-version.test.ts`,
`tests/e2e/customers-bugs1.spec.ts`. Add to them; build no new mechanism.

## 3. Rules that bind
- The customers migration is not released (it is not on main): edit `20261209000400_customers.sql` in place. No
  new migration file. Keep grants and SECURITY DEFINER settings exactly as the neighbouring functions (L-010).
- If the function signature changes, update every caller and the generated database types, and grep for other
  callers (Today's grouped Done, the voice path, tests).
- Tenant checks stay inside the function as they are.
- Browser tests: role locators or `.filter({ visible: true })` (L-034); each test owns its rows (L-026).
- Shipped copy: plain words, no en or em dashes. Reuse the existing conflict sentence.
- Files you may change: the migration above, `src/modules/customers/**`, `src/components/customers/**`, the
  database types file if one is generated, and the customers test files named in section 2.

## 4. Tests first
No local database is available (Docker is down), so:
- F2 must have a unit test (loaded-version or the dialog's draft logic) that you see fail before the fix and pass
  after. Paste the failing assertion.
- F1: write the pgTAP test (Done with a stale value is refused and the row is unchanged; Done with the current
  value works; Undo still works) and an integration test (two members, Bob saves, Alice's stale Done is refused
  and Bob's text is still there). You cannot run them here. Write them so that they would fail on the old
  function, and say exactly which assertion would fail and why. The lead proves it when the database is back.
- One browser test for each finding in `customers-bugs1.spec.ts`, following the patterns already in that file.

## 5. Gates you can run
`corepack pnpm lint`, `corepack pnpm typecheck`, `corepack pnpm test` (unit). Not integration, pgTAP or browser.

## 6. Never
Commit, stash, push, switch branches, `git add -A`, stage `supabase/config.jsonc` or `.env.local`, edit `.claude/`
or `factory/TASKS.*`, touch files outside section 3, start Docker or Supabase. Other agents have uncommitted
changes in `src/components/today/queue-toast.tsx` and `.github/workflows/ci.yml`: leave them alone.

## 7. Report
Write `factory/briefs/2026-12-10-p04/REPORT-fix-1.md` and hand back at most 180 words: per finding, the change,
the failing assertion seen (or, for database tests, the assertion that would fail and why), gates with counts,
changed files, the answer on the conflict-revert note, anything not done.
