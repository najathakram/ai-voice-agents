VERDICT: PASS

Independent review of d3644ca "fix(pause): a resume or pause written after the lock never predates a committed row".
Files: supabase/migrations/20261212040300_pause.sql (edited in place, not on main), supabase/tests/database/009_s6_pause.test.sql, .claude/lessons/*.
Reviewer ran: the pgTAP file against the fixed migration and against the parent's migration (`git show d3644ca^:...`), each in one rolled-back transaction on the local db; `node scripts/validate-lessons.mjs` on the committed lessons files.

## 1. Root cause and completeness

Root cause confirmed. Every pause writer is SECURITY DEFINER plpgsql (volatile) under READ COMMITTED and takes `public.tenants ... for update` first (pause_now :208, pause_resume :257, pause_reopen :309, pause_schedule :376, pause_cancel :439). Statements after the lock get a new snapshot and see rows committed while the call waited, but `now()` stays at transaction start. pause_resume :265 (before the fix: `ended_at = now()`) could therefore write an end earlier than a `started_at` another pause_now committed during the wait, which is a 23514 on `receptionist_pauses_manual_end` (:44). Reproduced: on the parent migration, test 148 dies with exactly `23514 ... violates check constraint "receptionist_pauses_manual_end"`.

Per function, after the fix:
- pause_resume :265 `ended_at = greatest(now(), p.started_at)` makes the manual check impossible to violate. For scheduled rows started_at is null, greatest ignores the null and the value is now(); scheduled rows have no check on ended_at. Correct.
- pause_now :224-226 `started_at = greatest(now(), max(ended_at) of manual rows)` closes the second, silent half of the race (a resume commits ended_at = t2, and a pause_now that waited with now() = t1 < t2 starts before it). The row's own check cannot fire because its ended_at is null. The subquery is right. Every manual-row writer holds the tenant lock, so max() runs over a stable committed set. The "already open" select at :216 runs in the same post-lock snapshot class, so if it finds no open manual row, the unique index `receptionist_pauses_one_open_manual` (:51) cannot be hit by this insert. kind = 'manual' correctly excludes scheduled ends, because manual and scheduled may overlap by design. max(ended_at) ignores the null of an open row, though none can exist at that point.
- pause_reopen :330 writes only `ended_at = null`, so it cannot violate the manual check. Its 60 s window `ended_at > now() - 60s` (:321) can only get looser by the lock-wait milliseconds because of greatest(). Harmless.
- pause_schedule :399 and pause_cancel :454 write only scheduled rows (`cancelled_at = now()`). The shape check (:37-41) does not compare times, so there is no 23514 path. A cancel that waited across the first_day boundary uses the pre-wait now() for its `in_progress` test (:450). The drift is in milliseconds, it was there before this commit, and it does not affect integrity.
- Routing functions (:500-622) read pauses only. They write receptionist_routing with now(), and no check there compares against another writer's time.
- No other migration touches receptionist_pauses (grep across supabase/migrations).

Remaining 23514 path: none found. Remaining "a manual pause starts before the previous one ended" path: only through pause_reopen (pre-existing, see minor m1). pause_now/pause_resume can no longer produce it.

## 2. Behavioural effect of greatest()

- receptionist_paused_at (:101-127): manual is active when `started_at <= p_at and (ended_at is null or ended_at > p_at)`. A zero-length pause (ended_at = started_at) is never active, which is correct. A started_at slightly later than a reader's now() (by the lock wait) only delays "paused" by those milliseconds.
- receptionist_pause_state `since` (:163-166) is read only for an active pause, so zero-length rows never surface.
- pause_reopen: a zero-length pause can be undone like any other. Its ended_at is within 60 s and ended_by = caller.
- pause_history (:466-490) orders by audit_log.id and shows audit created_at (default now()). The fix does not change this. In the race, the times shown can be out of order by milliseconds (see minor m2, pre-existing).
- App: src/modules/pause/{model,present,queries}.ts read `since` and open rows only (queries.ts:48 `.is("ended_at", null)`). Nothing computes a duration from ended_at - started_at, so a zero-length pause confuses nothing.

## 3. pgTAP checks

- On the fixed code: the plan is `1..152`, 152 `ok`, no `not ok`. The plan count 152 is correct (147 + 5).
- On the parent migration with the new test file: 4 fail, matching the commit message:
  - 148 lives_ok: died with 23514 receptionist_pauses_manual_end (the exact defect)
  - 149 `that pause is ended`: have 1, want 0 (consequence)
  - 150 `it ends no earlier than it started`: NULL (consequence)
  - 152 `a new pause starts no earlier than the one before it ended`: false (the pause_now half)
  - 151 passes on both, as expected (`already` = false).
- Determinism: the whole file is one transaction, so now() is constant (T0). The seeded started_at = T0 + 200 ms is always later than pause_resume's now(), and that holds regardless of timing. pg_sleep(0.4) is needed only so that the later `update ... ended_at = clock_timestamp()` lands after T0 + 200 ms and passes the check. 0.4 s gives a 2x margin. Check 152 compares T0 against a clock_timestamp at least 400 ms later, so it is deterministic. Each half of the fix is guarded by its own failing check (148-150 for pause_resume, 152 for pause_now).

## 4. Lessons

- Committed state (extracted from d3644ca into a scratch copy): `validate-lessons.mjs`: "register is self-consistent. 40/40 entries · 27.6/40.0 KB · archived 9 · nextId 52 (max L-051)", exit 0. Regenerating the digest with `--digest` gives output identical to the committed LESSONS-DIGEST.md.
- L-040 was moved whole: the 5 lines removed from LESSONS.md are byte-identical to the 5 lines added to ARCHIVE.md, under a dated archive header with a reason.
- L-051 is a general rule (a time written after a lock wait must not predate a committed time; use greatest() or clock_timestamp(); prove it by seeding a row timed after now()). It is not an incident diary, and its guard names real tests.

## Findings

Blocker: none.

Major: none.

Minor:
- m1 (pre-existing, out of scope of this fix). pause_reopen can reopen manual pause A after a later manual pause B was opened and closed within the 60 s window. B's row stays, so the two intervals overlap in history (A.started_at < B.ended_at, both covering the same span). There is no constraint violation and the routing result is correct. Exact fix if wanted: in pause_reopen's loop, `continue` for a manual row when `exists (select 1 from public.receptionist_pauses q where q.tenant_id = p_tenant_id and q.kind = 'manual' and q.id <> r.id and q.started_at >= <r.ended_at>)` (select ended_at into the loop record). Track this as a separate item rather than folding it into this commit.
- m2 (pre-existing, cosmetic). In the race, pause_history `at` (audit created_at = now()) can show a resume at an earlier time than the pause.started listed before it, and a pause.started time slightly earlier than the row's started_at. Fix if wanted: have the pause RPCs pass the effective time in metadata (`'at', <started_at/ended_at>`), or have write_audit use clock_timestamp(). No action needed for release.
- m3 (nit). Both new SQL comments (:222, :262) cite L-017 (the lock-order lesson). Cite L-051 as well: `(L-017, L-051)`.
- m4 (nit). `select pg_sleep(0.05);` in 009 (after the clock_timestamp update) does nothing, because pause_now's now() is fixed at T0 and greatest() uses the stored ended_at. Delete it to save 50 ms.
- m5 (test gap). tests/integration/pause-routing.test.ts "many people pausing..." asserts at most one open manual pause, but not ordering. After the loop, add: select the tenant's manual rows ordered by started_at, and assert each `started_at >= previous ended_at` and each `ended_at >= started_at`. That would let the real parallel path catch a regression of the silent pause_now half, which pgTAP otherwise guards only with a modelled row.

Note for the lead: the s6 worktree is currently in an unresolved merge (MERGE_HEAD 4954878; UU on .claude/lessons/*, .claude/code-map/INDEX.md and _meta.json, docs/contracts/provider-contracts.md, src/components/app-shell/*, src/server/env.ts). Run in the working tree, validate-lessons reports "max L-049, nextId 50", which is the conflicted state, not d3644ca. Check L-051 and the L-040 archive again after resolving the merge.
