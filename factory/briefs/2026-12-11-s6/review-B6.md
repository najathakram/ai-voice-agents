VERDICT: FAIL

Independent review of S6 B6 (scheduling settings), worktree feat/s6, uncommitted B6 files only. Read-only.

Proof run (local): `corepack pnpm typecheck` exit 0; `corepack pnpm exec eslint` on all B6 files plus actions.ts exit 0; `corepack pnpm vitest run --project unit settings-scheduling settings-sections` exit 0 (2 files, 30 tests). E2E not run (CI only, BUILD-NOTES rule 3).

What holds:
- Roles are enforced on the server at three layers: page.tsx:36 `canOpenSection(active.role, "scheduling")` before any read (the layout guards too); every write goes through the `settings()` wrapper in src/modules/scheduling/actions.ts with `requireRole(MANAGE)`; every RPC checks `private.has_role(..., owner, manager)` and answers `not_found`. Staff and non-members can neither read nor write.
- Tenant scoping: the tenant id comes from the verified session (`requireMembership` / `requireRole`), never from the client. `loadSetup` filters by tenant on every query under RLS. `loadRoster` uses `team_roster`, which allows owner and manager only.
- Every write uses one of the 8 existing SECURITY DEFINER RPCs through the existing actions. No direct table write, no migration, no service client in B6 code.
- No logging, no secrets, no en or em dashes in the B6 files (grep exit 1). "oiee" is spelled correctly (people-section.tsx:377). Synthetic data only.
- has_future_visits shows the plain message and the dialog stays open. Google rows read "Google Calendar: set up next" with no button, and the e2e checks that each row has 2 buttons. The revalidate change is the two lines the brief named.
- Failing tests from decision.md: "staff cannot reach scheduling settings" and "[X] a second tenant sees none..." are both present. Both would fail at 4d04470 (route missing). The [X] test also checks B to A reads and writes against the database.

## Blocker
None.

## Major
1. tests/e2e/settings-scheduling.spec.ts:518 to 537. Shared state makes the staff database test fail on its first run in every project.
   - Wrong behaviour: the "staff" describe has no `beforeEach(reset)`. `fullyParallel: false` runs the file in order, so the manager test before it (lines 500 to 514) leaves business A with 5 business_hours rows and a "Mgr" person. "staff cannot change scheduling through the database either" then asserts `expect(await hoursRows()).toHaveLength(0)` (line 537) and gets 5.
   - Effect: red on the first attempt. It passes only on the CI retry, because the new worker gets a fresh world. That breaks L-026 (parallel specs own their data; passing alone proves nothing) and makes the suite flaky.
   - Exact fix: add `test.beforeEach(reset);` as the first line inside `test.describe("staff", () => {` (line 518). Alternative: read `hoursRows()` before the RPC call and assert the rows are unchanged afterwards.

## Minor
1. Deviation (a), accepted with a follow-up. people-section.tsx:294 to 305 and types-section.tsx:202 to 208 use Undo to resend the values loaded with the page. `staff_save` and `appointment_type_save` have no expected-version input, so within the 8 s toast window Undo can overwrite a colleague's change. The save itself has the same lost-update gap. This goes against L-035 (the database compares after the parent lock), but B6 may not add a migration. Fix: record a follow-up to add expected-values parameters to `staff_save`, `appointment_type_save` and `business_hours_set`.
2. Deviation (b), accepted, but the comment overclaims. hours-section.tsx:27 to 31 says a week someone else saved "is never overwritten without the person first loading it". The check only fires when new props arrive (after this user's own revalidating action or a navigation). A colleague's save with no re-render in between is overwritten without warning. Fix: reword the comment to "catches changes the page has received; a true compare needs a version on business_hours_set (follow-up)".
3. Deviation (c), accepted. model.ts:26 maps violet to `bg-chart-2` (#6b84d9), a blue close to `bg-info` (#3155c8), so the "Blue" and "Violet" swatches look nearly the same. The colour name is always shown, so meaning does not rely on colour alone. Fix later: add a `--staff-violet` semantic token in globals.css.
4. Deviation (d), accepted as a merge-order constraint. page.tsx:10 imports `loadRoster` from B2's uncommitted src/modules/team/queries.ts. The lead must land B2 before or with B6. The null fallback is handled and the hint explains it.
5. Deviation (e), accepted:
   - The confirm before closing every day is a sound guard.
   - No Undo for an add matches the brief's wording ("where the previous value can be restored").
   - The past closed-days summary line is fine.
6. Validation messages use different words from the field labels. model.ts:135, 137 and 138 say "Time before", "Notice" and "Days ahead", while the labels are "Kept free before (minutes)", "Kept free after (minutes)", "How much notice is needed" and "How many days ahead can it be booked" (types-section.tsx:263 to 283). Fix: start each message with its label's words, for example "Kept free before must be a whole number from 0 to 240 minutes.", and update the matching unit and e2e strings.
7. ui-quality: a disabled control does not say why. people-section.tsx:434 and types-section.tsx:293 disable "Save changes" while `!dirty`, with no explanation. The hours section explains with "Nothing to save yet.". The submit handler already closes the dialog when nothing changed. Fix: drop `!dirty` from `disabled` (keep `saving`).
8. L-034, a flake risk. The page streams through Suspense, and the spec uses `getByTestId`, `getByLabel` and `getByText` with no visible filter (for example lines 163 to 166, 375 to 382 and 523). Fix: use role locators, or add `.filter({ visible: true })` per L-034.
9. hours-section.tsx:116. Focus goes to the wrong row when several days have errors. `Object.keys(found)[0]` sorts numerically, so with errors on Sunday and Monday focus goes to Sunday, the last row shown. Fix: `WEEK_ORDER.find((w) => w in found)`.
10. hours-section.tsx:129 to 137. Pressing the standard week while the draft is dirty throws away the unsaved edits, and Undo restores the saved week, not the draft. Fix: if `dirty`, ask first with the existing ConfirmDialog.
