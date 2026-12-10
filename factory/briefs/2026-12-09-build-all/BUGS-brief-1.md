# Audit bug batch 1 (lead rulings; source: ux-audit/RANKED.md section A, verified claims in ux-audit/verified.md)

Base: merged build 38f6202. Every item is a bug fix: reproduce it with a failing test FIRST (quote the failing
assertion), then fix, smallest change. The behaviour below is decided. The mechanics are yours; if the code cannot do
what is written without a design decision that is not here, stop at that item and report. UI rules:
docs/24-dashboard-design-system.md and `.claude/rules/ui-quality.md`. Copy: plain words, no en or em dashes.
No new packages. Toasts stay on QueueToast (ADR-003). Synthetic data only.

## Today job (worktree `polish`, branch fix/bugs-today)
- **A1 Transfers stay on Today.** A call that ended in a transfer is not "handled". It appears in the Today queue
  with the need line "Transferred. Check it connected." until a person marks it Done (Undo works as for any card).
  We do not yet know from the provider whether a transfer connected, so every transfer needs the check. Spam and
  calls already marked handled are unaffected. The Calls list badge for such a call reads "Transferred, not checked"
  until Done.
- **A2 One card per caller.** Cards are grouped by the caller's normalised number; calls with a withheld or
  missing number are never grouped. The card shows the newest call, "3 calls" when more than one, and the need line
  of the most urgent open call. The heading counts callers ("3 callers need you"), singular when one. Done marks
  every open call of that caller that the card showed (the ids the page rendered, not "whatever is there now");
  Undo restores exactly those. The detail pane shows the newest call and lists the caller's other open calls as
  links to each. Tenant scoping exactly as today.
- **A3 Screens refresh.** Today, Calls and Customers refresh their data when the tab becomes visible again and every
  60 seconds while visible (never while hidden). A small "Updated 11:02" line (business time zone) shows the last
  successful refresh. A refresh never discards text a person is typing or closes an open form or dialog; prove it.
  Put the refresh in one shared client component. Respect reduced motion (no animation on refresh).
- **A10 Call from the card.** When the number is known, the Today card has a "Call" link (`tel:`) as a real link with
  the formatted number in its accessible name; none for withheld numbers. The "Not yet" answer is renamed
  "Keep on Today" and stays a plain close (it records nothing and now says so). No snooze, no schema change.

## Customers job (worktree `m`, branch fix/bugs-customers)
- **A12 Closed jobs do not rank by old next steps.** In the customer list view, the "overdue" and "no next step"
  tiers consider OPEN jobs only; a customer whose jobs are all closed ranks by the newest job (ADR-004). Do not
  delete or clear stored next steps. Edit the customers migration in place (unreleased). Turn the `todo` in
  `supabase/tests/database/004b_customer_list.test.sql` into a real assertion and add the mirror cases.
- **A9 No silent overwrite.** Saving customer details, job details or a next step sends the version the form loaded
  (the row's last-change time or a counter; your choice, one mechanism for all three). If the row changed since,
  nothing is saved and the person sees "Someone else changed this while you were editing. Your text is still here."
  with the current saved values visible and their typed text kept. Enforced in the database function, not only in
  the browser. Failure messages (any save that did not happen) stay until dismissed; success messages keep their
  timing. Change the toast behaviour in the shared component only for the failure kind.
- **A6 Merge can be undone later.** The customer's history row for a merge has "Undo merge" for the same roles and
  the same conditions under which the existing undo function accepts it (do not widen them; if it expires, the row
  says until when). After a merge the kept customer shows every phone number of both, each usable for search and
  matching, primary first.
- **A4 Say who wrote it.** "Written as the caller said it" appears only on text that came from the call and has not
  been edited by a person. Text typed or edited by staff says "Written by <name>" (or "Edited by <name>") when the
  record knows who, and shows no source line when it does not. Never a false source. Consent shows "Not recorded"
  until a real yes or no exists; "Not asked" only when the record says it was not asked.
- **A5 (customers half) Search keeps apostrophes** (O'Brien finds O'Brien and OBrien does not need to), and the
  results header says what was searched ("12 customers matching "o'brien"").

## Shell job (worktree `product-build`, after the Today job merges; not started yet)
A7 safe return path through sign-in; A11 root error, not-found and "no longer have access" pages, signed-out save;
A8 recording panel message and link renewal; A5 Calls search by name and short-input message; outcome chips in one
scrollable row on a phone and "Not sorted yet" on one line at 1440.

## Gates (each job, in its own worktree, per SWARM.md)
lint, typecheck, `test`, `test:integration`, `build`, `check:env-exposure`, `test:rls`, and ONLY the E2E specs you
changed or added (both projects), each once on the final code. New screenshots for every changed surface, desktop
and mobile, under `factory/evidence/screenshots/BUGS-1/`; open each one and say what it shows.

## Shell job, decided detail (worktree `product-build`, shared stack `ai-receptionist` 543xx, E2E port 3100)
- **A7 Sign-in returns you where you were going.** A signed-out visit to a page redirects to sign-in carrying the
  path; after sign-in the person lands there. Only a same-site relative path is accepted: starts with one `/`, no
  `//`, no backslash, no scheme, no control characters, length capped; anything else lands on Today. Use and extend
  the existing `safe-redirect` helper; unit-test the hostile inputs.
- **A11 Honest dead ends.** A root error page and a not-found page that keep the product's look, say what happened in
  plain words and offer one way on (Try again; Go to Today). A signed-in person with no business membership sees
  "You no longer have access to this business" with Sign out, never a redirect loop. A save attempted after the
  session ended says "You have been signed out. Sign in to continue." with a link that returns to the same page
  (A7); it never says only "Try again".
- **A8 Recording panel tells the truth.** "No recording exists for this call" only when the record says there is
  none. When a recording exists but its link cannot be made or has expired: "The recording could not be loaded."
  with Try again. Pressing play after the link expired fetches a fresh link and plays, without a page reload.
- **A5 (calls half) Calls search.** Search matches the caller's name as well as the number. Input too short to
  search says so ("Type at least 3 digits or letters") and does not show the full list as if it were a result; the
  results header says what was searched.
- **Chips.** The outcome filter on a phone is one horizontally scrollable row with a visible cue that more exist,
  keyboard reachable; "Not sorted yet" stays on one line at 1440.
- **T1 (found by the lead in the Today screenshots).** With grouped callers the card says the most urgent reason
  ("Asked for a call back") while the pane, showing the newest call, says "Why it is here: Not sorted yet". The pane's
  reason line must agree with the card: show the caller's most urgent reason and, when it comes from another call,
  say which ("from the 8:18 PM call"). Also remove the stray "· -" after the time when a call has no duration.

## Today job, review fixes (independent review of 31e0dc4: FAIL on R1; worktree `polish`, branch fix/bugs-today)
- **R1 (P1) A refresh never changes which call the pane shows.** Today, with no call chosen in the URL, the pane
  shows the top card; when a new call arrives the next refresh re-renders the pane on the NEW top card, closing an
  open form, and Done in the pane then marks the wrong call (`src/app/(app)/page.tsx` `selectedId = explicitId ??
  items[0]?.id`; `src/components/refresh/screen-refresh.tsx`). Decided: an implicit selection is made explicit before
  any refresh can happen. As soon as the pane shows a call that the URL does not name, the client records it in the
  URL (replace, no history entry, no scroll, no focus change) in a way that does NOT open the detail view on a
  phone (if `call=` opens it there, use a separate parameter that only pins the desktop pane). A refresh only ever
  re-renders what the URL names. If the pinned call has left the list, the pane keeps showing it until the person
  picks another. Test (must fail first): pane open on A with the "Something was wrong" form open and text typed, a
  new call B arrives on top, a refresh runs: the pane is still A, the form is open, the text is intact, and Done in
  the pane marks A.
- **R2 (P3, two findings) Done on a grouped card is one all-or-nothing save.** One database function marks a list
  of calls in a single transaction (same checks per call as the existing single-call function: tenant, membership,
  role, audit row per call) and returns the ids it actually changed. Undo reverts exactly those ids, and only where
  the call is still in the state our Done left it; a call someone else changed meanwhile is left alone and the
  message says so ("1 call was changed by someone else and was left as it is"). No call-by-call saving from the
  browser and no client-side put-back remain. Put the function in the unreleased calls hardening migration, with
  pgTAP (wrong tenant, wrong role, one bad id refuses all, changed-ids result, undo skips a call changed since).
- **Recorded, not built:** every completed transfer with no follow-up now needs a check, with no age limit. There is
  no production data yet, so nothing floods on deploy day; if real history is ever imported, mark transfers older
  than the import as checked. Beyond 1000 open calls the caller count is an upper bound.

## Customers job, review fixes (independent review of 1b287c9: FAIL on C1; worktree `m`, branch fix/bugs-customers)
The database side of A9 passed review (check under the row lock, every writer bumps the version). The browser side
does not.
- **C1 (P1) A form never adopts a version it did not load or write.** `src/components/customers/loaded-version.ts:17`
  lets a form take whatever version arrives after ANY change the person makes on the screen (`ownChanges`, a
  screen-wide counter). Scenario that must become a failing test first: Alice's next-step form loads v5 and she
  types; Bob saves another next step (v6); Alice changes the stage (v7, her own change); the page refreshes; Alice
  presses Save next step. Today Bob's text is overwritten silently. Decided: delete the `ownChanges` rule. Each save
  function returns the new version, and a form adopts a new version only (a) from its own successful save, or
  (b) from a refresh in which the saved values that form edits are unchanged from what it loaded. Anything else
  leaves the form on its loaded version so the database refuses the save and the conflict message shows. Apply to
  all three forms. The test at `tests/e2e/customers-bugs1.spec.ts:98` asserts the wrong behaviour: replace it. This
  also removes the false conflict on a quick second save (the form no longer waits for a refresh to learn its
  version); prove that with a test (two saves in a row from one form, no refresh between, both succeed).
- **C2 (P2) Index for merged numbers.** `create index ... on contacts (tenant_id, merged_into_id) where
  merged_into_id is not null`, so the `other_phones` lookup in `customer_list` is not a tenant-wide scan per row.
- **C3 (P2) A merged-away number cannot be given to a new customer.** `contact_save` refuses (`phone_in_use`) a
  number held by a contact that is merged into another, as well as by a live contact; the message names the kept
  customer. An inbound call from any of a customer's numbers links to the kept customer (test it). After an undo of
  the merge the number belongs to the restored customer again.
- **C4 (P3) History wording.** A merge that was undone shows ", undone" and no Undo merge, also when the same
  customer was later merged into a different one; only the newest live merge offers Undo merge.
- **C5 (P3) Failure messages are announced assertively** (`role="alert"`), once; success messages unchanged. Keep
  lesson L-015 (the live region exists before its text).
- **Accepted, not changed:** a client can send no version and skip the check; that path exists for Undo, which is
  last-change-wins under ADR-004, and it grants nothing the same person could not do with a fresh form.
