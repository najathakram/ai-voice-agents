VERDICT: PASS

# P04 review 2: fix for F1 (Done) and F2 (edit, merge, back)

Reviewer: independent, read-only. Worktree `feat/product-build`, uncommitted diff of 10 files (`git diff --stat`: +193 / -20).
`REPORT-fix-1.md` does not exist in `factory/briefs/2026-12-10-p04/` (only `FIX-brief-1.md`, `REVIEW.md`), so this review
is judged from the diff alone.

Neither silent overwrite remains. No correct action is refused for good through the UI. No old overload survives a fresh
apply, and the grants match the neighbouring functions. Every new test fails on the old code. What follows are
weaknesses, not blockers.

## Findings, most severe first

### N1 (P2, test strength) The F2 browser test never checks that the refresh landed, so on old code it can pass by luck
- Where: `tests/e2e/customers-bugs1.spec.ts:211-222`. The test waits for an RSC GET to start (`waitForRequest`) and then for
  `networkidle`, and only then clicks Cancel. Nothing checks that `d` now holds Bob's address.
- Why it matters: on the old code, F2 only shows if the edit form remounts after `d.version` has moved on. If the
  refresh transition has not been applied when Cancel is clicked, the old form also loads the old version, the save is
  refused anyway, and the test passes on the old code. In the normal case (refresh applied) it fails on the old code at
  `:226` (no conflict alert) and `:229` (`address` is "1 Alice Typed Road").
- Smallest fix: before the Cancel click, check that the page shows Bob's change, for example
  `await expect(page.locator("dd").filter({ hasText: "9 Bob Road" }).filter({ visible: true })).toHaveCount(1);`
  (the details card stays rendered under the modal).

### N2 (P3) Done's `expectedText` limit counts UTF-16 units, but the column counts code points
- Where: `src/modules/customers/actions.ts:53` `z.string().min(1).max(200)`, compared with the column check
  `char_length(next_step) <= 200` at migration `:57` and `clean_text` `:184`.
- Sequence: a member calls `lead_set_next_step` directly through PostgREST with 200 code points that include astral
  characters (for example emoji), which is more than 200 UTF-16 units. The UI shows the step. Done answers `invalid` every
  time until someone edits the step. The UI cannot cause this, because the input `maxLength=200` and `optionalText(200)`
  both count UTF-16 units, and no other writer of `next_step` exists today. It is refused for good only for that one step,
  and editing the step clears it.
- Smallest fix: drop `.max(200)` from `expectedText` (the database compares exactly), or raise it to 800.

### N3 (P3, copy) The Done refusal reuses a sentence that mentions typed text
- `perform` (`customers-screen.tsx:150`) shows `CONFLICT` = "Someone else changed this while you were editing. Your text is
  still here." On Done the person typed nothing. The brief asked for the existing sentence to be reused, so this is a note
  for the owner. The page refreshes on `conflict` (`actions.ts:108`), so the person sees the new step straight away.

### N4 (P3, accepted residual) Comparing values cannot tell an identical re-set from the step the person saw
- Sequence: Alice sees "Call Dee", due 22 Dec. Bob presses Done, then sets "Call Dee", due 22 Dec, again as a new task.
  Alice's stale Done clears Bob's new step. The text is identical, so nothing of value is lost. The audit and event rows
  record both actions. ABA (Bob edits the step and then edits it back) behaves the same way, and the content is identical
  there too.
- Weighed against comparing versions: a version check would refuse Done after any stage, owner, details or note-linked
  change. The existing e2e `customers-bugs1.spec.ts:143-160` (Bob saves job details, then Alice presses Done) depends on
  Done working there, and it would turn into a false refusal. Comparing values is the right trade. Keep it.

### N5 (note, accepted in ADR-004 as review 1 F4) Undo of Done is still unversioned
- `job-card.tsx:188` `setNextStep({ leadId, text: r.text, due: r.due })` passes no `expectedVersion`. If Bob saves a step
  in the 8 seconds after Alice's Done, Alice's Undo replaces it. This has not changed and is outside this fix.

### N6 (process) Housekeeping the lead should close
- The builder's report `REPORT-fix-1.md` is missing (brief section 7).
- Code map `.claude/code-map/core.md:33` does not mention `startState`, the `carried` argument of `useLoadedVersion`, or
  `DetailsDraft.loaded`. The design brief `factory/briefs/2026-12-09-build-all/S1-customers.md:46` still shows the 2-argument
  signature.
- Any database that applied `20261209000400` before this in-place edit (a local dev stack) still has the 2-argument
  function and lacks the 4-argument one. It fails loudly, not silently. Run `supabase db reset`. CI starts fresh
  (`.github/workflows/ci.yml:38,71`), and the migration is not on `main` (`git log main -- <file>` is empty). An optional
  `drop function if exists public.lead_complete_next_step(uuid, uuid);` above the `create` is harmless on a fresh apply.

## What I verified

### F1: `lead_complete_next_step` (migration :550-585)
- Signature changed to `(uuid, uuid, text, date)`. `security definer` and `set search_path = ''` are unchanged
  (:553-554). Tenant checks are unchanged: `auth.uid()` (:561), `private.is_member` (:564), then `private.lock_lead` (:567).
  `lock_lead` filters on `tenant_id` (:234), so an outsider gets `null` before any comparison. There is no 55006 oracle on
  another tenant's step text.
- The comparison (:572) runs after the lock and before the `update` (:576), inside the same function and transaction
  (L-017). It uses `is distinct from` for both columns, so a null due date compares correctly. A null text returns
  `null` early (:568). `expectedText` must be at least 1 character (`actions.ts:53`), and the column is never `''`
  (`clean_text` turns it into null).
- Normalisation: `next_step` is stored after `btrim`. The screen shows the stored value (`queries.ts:130,209` →
  `build.ts:76` → `job.nextStep`), and `done()` sends that exact string (`job-card.tsx:180`). The action does not trim
  (`actions.ts:53`, no `.trim()`). `next_step_due` is a `date` (:58): PostgREST returns `YYYY-MM-DD`, the client sends
  the same string, `isoDate` checks it, and it is cast back to `date`. There is no time or time zone anywhere, so a
  correct Done cannot be refused for good.
- `job` in `JobBody` is `useOptimistic(serverJob)` (`job-card.tsx:129`). Outside a transition it is the server value, and
  `busy` blocks Done during other transitions (`:178`). Done never sends an optimistic or untrimmed value.
- Error path: 55006 + `stale_version` → `conflict` (`result.ts:19`) → `revalidatePath` (`actions.ts:108`) → failure toast
  (`customers-screen.tsx:148-150`), with no Undo offered. One shared mapper serves every caller.
- Every caller has the new arguments: `actions.ts:198` (the only app caller), `job-card.tsx:184`, pgTAP
  `004_customers.test.sql:109,112`, `004c_stale_save.test.sql:94,96,100`, integration `customers.test.ts:94,96,104,188`.
  Today's grouped Done acts on calls (`today-queue.tsx:315`), not on next steps. No voice-path caller and no generated
  database types exist (grep for `lead_complete_next_step|completeNextStep` across src, supabase, tests and scripts; no
  `Database` type file).
- Grants (L-010): `revoke all ... from public, anon` (:1184) and `grant execute ... to authenticated` (:1200) on
  `(uuid, uuid, text, date)` match the neighbours `:1183/:1199`. No later migration (`...0500`, `...0600`) mentions the
  function. No overload survives a fresh apply, because the 2-argument `create` no longer exists in any migration.
- Undo of Done still works: it calls `lead_set_next_step` with no version (`job-card.tsx:188`). This is covered by pgTAP
  004c:103-104, integration `customers.test.ts:104-109` and e2e `:181-186`.

### F2: edit details, merge picker, back
- Trace: Edit (`customer-detail.tsx:84` clears the draft) → `DetailsForm` mounts at `{v5,S5}` → Save answers phone in use
  → Merge → `typed()` records `loaded: version.state` = `{v5,S5}` (`edit-details-dialog.tsx:137`) → `onMerge` saves the
  draft and closes the dialog. Radix unmounts the content (`customer-detail.tsx:128-133`) → a refresh brings `d` = `{v6,S6}`
  → Cancel → `setEditing(true)` (`:142`) → `DetailsForm` remounts with `draft.loaded` → `startState` returns `{v5,S5}`
  (`loaded-version.ts:38-40,58`) → `reconcile` keeps v5 because S6 differs from S5 (`:26`) → Save sends
  `expectedVersion` 5 → 55006 → the conflict text and "Saved now" show Bob's values. Alice's text stays, because the boxes
  read `defaultValue` from the draft (`:143-164`).
- L-025: the form starts only at the version its text was typed against, or at the page version when there is no draft.
  After that it moves only through `reconcile` (edited fields unchanged), its own save (`adopt`), or `acknowledge` after a
  conflict it showed. If Bob changes the fields and then changes them back (same `saved`), the form steps to the new
  version, and nothing of Bob's can be reverted.
- Other remount paths: "Edit details" (`:84`) and the top-level Merge button (`:90`) both clear the draft. Closing the
  dialog keeps the draft, but the only way back into editing is through `:84`, which clears it. The job "What they want"
  and next-step forms have no picker round trip.
- The old note F5 (Save after a conflict reverts untouched fields) remains, as the brief said it would. A conflict shown
  before going to Merge is shown again after coming back, because `conflict` resets on remount while the version stays
  old. That is one extra refusal and no overwrite.

### Tests
| Test | Fails on old code? Where | Owns rows / locators |
| --- | --- | --- |
| pgTAP 004c :92-104 (9 asserts) | Yes. The old signature raises 42883, so `throws_ok` :94 fails on the errcode. Against a 4-argument function without the check, :94 and :96 fail (no exception) and :98 fails (step cleared). | Own synthetic tenant, rolled back |
| pgTAP 004 :109,:112 | Changed arguments only. The assertions are unchanged. | - |
| Integration `customers.test.ts:83-111` | Yes. Old code fails at `:95` (PGRST202 or no error instead of 55006), and a version without the check fails at `:95,:97,:100`. | Own contact (+15550140089, unique in the file), own tenant |
| Integration `:188` | Changed arguments only. Same `toEqual`. | - |
| Unit `customers-loaded-version.test.ts:56-78` | Yes. With `startState = props`, `:65` (`toEqual(typedAgainst)`) and `:70` (`toBe(5)`) fail. It tests `startState` alone; the dialog wiring (`draft?.loaded`, `typed().loaded`) is covered only by e2e F2. | n/a |
| e2e F1 `:162-187` | Yes. The old Done shows "Next step done." and `:174` `toContainText(CONFLICT)` fails. | `resetCustomers` per project in `beforeEach` (L-026); role locators |
| e2e F2 `:190-232` | Yes in practice, at `:226` and `:229`. See N1 for the missing check that the refresh landed. | Same; `getByLabel` and `getByTestId` scoped to the dialog role, the same pattern as `:85-94` (L-034) |
- pgTAP plan: 004c was 26 assertions (counted :35-88) plus 9 new (:92,94,96,98,99,100,102,103,104) = 35 = `plan(35)`.
  The 004 count is unchanged. No existing assertion was deleted or weakened.
- Gates run here: `corepack pnpm typecheck` exit 0; `corepack pnpm lint` exit 0; `corepack pnpm test` exit 0, 27 files and
  339 tests passed.

### Regressions
Tenant checks, SECURITY DEFINER, search_path and grants are unchanged. No new write path was added. A false refusal
happens only when what is saved really differs from what the screen shows, and the conflict refresh then shows the
current step, so the next Done works. This is a far better trade than a silent loss.

## What needs a database (lead runs these once Docker is up)
```
corepack pnpm exec supabase start
corepack pnpm exec supabase db reset                 # re-applies the edited 20261209000400 (drops any 2-argument function)
corepack pnpm exec supabase test db                  # expect 004 and 004c to pass with plan(35)
psql "$DB_URL" -c "select oid::regprocedure, prosecdef, proconfig from pg_proc where proname = 'lead_complete_next_step';"   # exactly one row: (uuid,uuid,text,date), t, {search_path=\"\"}
psql "$DB_URL" -c "select grantee, privilege_type from information_schema.routine_privileges where routine_name = 'lead_complete_next_step';"   # authenticated EXECUTE (plus owner); no anon, no PUBLIC
corepack pnpm test:integration -- tests/integration/customers.test.ts
corepack pnpm exec playwright test tests/e2e/customers-bugs1.spec.ts -g "F1|F2|C1"
```
Prove the tests would fail without the fix: temporarily comment out migration :571-574, run `supabase db reset`, and
confirm that 004c :94 and :96 and integration :95 fail. Then restore. For F2, pass `undefined` instead of `draft?.loaded`
at `edit-details-dialog.tsx:87`, confirm that e2e F2 fails at :226, then restore. Use the exact script names in
`package.json` if they differ from the ones above.
