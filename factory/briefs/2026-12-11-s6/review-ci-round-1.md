VERDICT: PASS

# Independent review: 15ada00 "fix(s6): CI round on 1b7dbec"

Reviewer: independent read-only subagent, 2026-12-11. Scope: `git show 15ada00` only. No database, no browser, no e2e run.

Commands run in the worktree at 15ada00 (the working tree also had uncommitted lessons edits, see the last finding):
- `corepack pnpm lint`: exit 0
- `corepack pnpm typecheck`: exit 0
- `corepack pnpm vitest run --project unit settings-scheduling`: exit 0 (1 file, 23 tests)
- `node scripts/validate-lessons.mjs --verbose` on the **committed** lessons files (extracted to scratch): exit 0, "40/40 entries · 25.8/40.0 KB · archived 5 · nextId 46 (max L-045)", gaps none. `--digest` regenerated output is byte-identical to the committed LESSONS-DIGEST.md.

## Check 1: no test was weakened

**Absence checks still count hidden copies.**
- tests/e2e/settings-scheduling.spec.ts:547 (staff hidden person), :579-581 (B's owner sees none of A's rows), :598-600 (A's owner sees none of B's rows): the commit **removes** `.filter({ visible: true })` from these `getByText(...).toHaveCount(0)` checks. They now count every copy, hidden included. This is stronger than before, not weaker.
- tests/e2e/settings-scheduling.spec.ts:545-546 and tests/e2e/pause.spec.ts:283 use `getByRole(...).toHaveCount(0)`. Unchanged. Role locators skip hidden elements by design (L-034), so they never counted a hidden copy, before or after.
- tests/e2e/pause.spec.ts:325-326 `staffBanner.getByRole("link"|"button").toHaveCount(0)` now scopes to the visible banner (`staffBanner` has `.filter(vis)`, :324). The inner locator is a role locator, which already ignored hidden elements, so the reach is unchanged. Not a weakening.
- tests/e2e/pause.spec.ts:115 and :305 `not.toContainText(/calls go to your voicemail/i)` now read only the visible view or banner. These are copy checks on what the person sees, not cross-tenant or permission checks. A hidden copy can only be the same render in transit. Acceptable (see minor m3).
- Positive checks got `.filter(vis)`. Strict mode still applies, so each one fails on missing or wrong text. The exact strings and values are unchanged (pause.spec.ts:215-217 confirm line, :226 DB row shape, :255 row count).

**Geometry at 768 px** (settings-scheduling.spec.ts:640-643). `besideOk || aboveOk` fails only if the name line's box both extends past Edit's left edge and extends below Edit's top. For two axis-aligned boxes in a row or column layout, that means they overlap. So the check still fails on any overlap between the text and Edit. Edit and Deactivate are still checked against the 768 edge (:638-639), and the page-wide `scrollWidth - clientWidth <= 0` check (:631-632) still runs at every width. The `?? 0` fallbacks predate this commit (minor m1).

**Hydration waits.** pause.spec.ts:139-144 and settings-scheduling.spec.ts:145-150 poll for `__reactProps$` on the form. This is the same pattern as `signInWithForm` (tests/e2e/helpers.ts:28). playwright.config.ts sets no `actionTimeout`, so `waitForFunction` is bounded by the test timeout (`timeout: 90_000`, playwright.config.ts:12). A hang fails the test loudly at that line; it does not pass silently. The waits skip no work: they run before the same steps as before. Both target forms render unconditionally for owners and managers:
- `form[aria-label="Schedule a pause"]` (src/components/pause/pause-screen.tsx:291, rendered even when the switch is disabled)
- `[data-testid="sched-hours"] form` (src/components/settings/scheduling/hours-section.tsx:151,180)

Staff skip the wait, correctly, because staff get no form. Every `open()` call site in the scheduling spec is owner, manager or staff (no error-state opens that would lack the form).

**Integration fixtures.**
- Tenant labels are lowercase now: settings.test.ts:61-64,195; team.test.ts:78-79,328,342; pause-routing.test.ts:64-65,358. No assertion depended on the old label text (grep finds none).
- measurement.test.ts:294 and :317 add `created_at: insideWindow` as the default. Rows meant to fall outside the window still override it through `...over` (:298, :331). So the "before the window" cases are unchanged, and the counted, excluded and other-tenant expectations are untouched.

## Check 2: scheduling layout

The diff changes only Tailwind breakpoint prefixes, sm to lg or xl, in four `className` strings:
- closed-days-section.tsx:91,92,108 (xl) and :135 (lg)
- hours-section.tsx:186 (xl)
- people-section.tsx:113 (lg)
- types-section.tsx:94 (lg)

Nothing changed in markup, copy, handlers, data flow, hidden or conditional rendering. Grep of src/components/settings/scheduling/* finds no other sm:/md:/lg: utility that relies on the old breakpoint, apart from fields.tsx:6 `md:text-sm`, which is unrelated.

Below lg or xl the rows use the stacked column layout that already shipped and was tested at 360/390/430 px. So at 768 and 1024 every control is in the DOM and in normal flow, with no `hidden` class added. The 44 px targets (`min-h-11`, `h-11`) are untouched. At 1280 and 1440 the hours and closed-day forms return to the row layout. People, types and closed-day list rows go side by side from 1024.

This matches docs/24-dashboard-design-system.md:10 (360/390/430, tablet 768, desktop 1280/1440, no horizontal overflow) and the stock Tailwind breakpoints.

## Check 3: lessons

- **L-044** (LESSONS.md at 15ada00, last two entries) and **L-045** are in the register format (heading `L-NNN category: title`, then Symptom / Root cause / Lesson / Guard). Both are generalizable:
  - L-044: wait for React props before fill() on a streamed or client form.
  - L-045: every row of a multi-row insert names the same columns.
  - Each guard names real files.
  - L-045's claim matches supabase-js behaviour (`defaultToNull` is true by default for array inserts).
- **L-023 and L-031** were removed from LESSONS.md and appended to ARCHIVE.md. The removed and added lines are byte-identical: whole and verbatim, with no Root cause line in either original. `git grep L-023|L-031` outside .claude/lessons at 15ada00 finds no citations, which matches the archive note.
- **_meta.json**: activeCount 40 (validator counts 40 active), archivedCount 3 to 5 (validator: archived L-002 L-024 L-030 L-023 L-031), nextId 44 to 46 (max L-045). origin/main has nextId 44, so there is no id clash with main.
- **LESSONS-DIGEST.md**: regenerated. `--digest` output equals the committed file.

## Findings

**Blocker:** none.

**Major:** none.

**Minor:**
- m1. settings-scheduling.spec.ts:636-643: a null bounding box falls back to 0, so a missing Edit button or name line passes the geometry checks vacuously. This predates the commit.
  - Fix: before computing, add `expect(edit).not.toBeNull(); expect(off).not.toBeNull(); expect(text).not.toBeNull();` and drop the `?? 0`.
- m2. settings-scheduling.spec.ts:32 `WIDTHS = [360, 390, 430, 768, 1280, 1440]` has no 1024. That is the first width at which the new lg side-by-side rows apply, so the 1024 layout is not covered by the overflow check.
  - Fix: add 1024 to WIDTHS. It costs one more page load.
- m3. pause.spec.ts:115,305: the `not.toContainText` checks read only the visible copy.
  - Fix, optional: add `await expect(page.getByText(/calls go to your voicemail/i)).toHaveCount(0)` alongside, so a hidden copy also fails.
- m4. settings-scheduling.spec.ts:633: the comment "sit beside the text" is stale, because at 768 the rows now stack.
  - Fix: reword to "do not overlap the text and stay inside the edge".
- m5. measurement.test.ts:263: `insideWindow` duplicates `inWindow` (:260), the same value.
  - Fix: use `inWindow` and delete `insideWindow`. Keep the comment.
- m6 (process, not this commit). The s6 worktree has **uncommitted** edits to all four .claude/lessons files: L-044/L-045 renumbered to L-049/L-050, nextId 51, and an L-003 to L-031 archive swap. Whoever owns them should commit or discard them before the next push. The committed state reviewed here is self-consistent on its own.
