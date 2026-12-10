VERDICT: FAIL

# Review 5 of `S2-spec.md` (confirm pass on revision 4 plus review 4's text; 320 lines; read-only; nothing run)

`S:` = a line of the page. `M:` = `supabase/migrations/20261209000500_scheduling.sql`.

Why FAIL: one replacement I wrote myself (finding 5 of review 4, now S:178-179) makes the model reject a correct
engine. Everything else is in as written and holds. The fix is one clause. After it the page passes; checking that one
line is enough, and no new review round is needed.

## What I checked

- **Each replacement is present word for word** at S:49, S:91, S:95, S:110-114, S:157, S:159, S:161, S:174,
  S:178-179, S:198-200, S:223-225, S:238-243, S:258-260 and S:289-292. The KEEP ruling is at S:319-320.
- **Nothing else changed in a way that matters.** Every other line matches the 304-line page I reviewed. Two harmless
  leftovers: the title still says "revision 4", and the line break at S:225-226 is cosmetic.
- **Fit with the neighbouring rules.** I checked each change against them:
  - `present_late` (S:91, S:111-112) leaves the row exists with seen equal to the sent times and a window open.
    - Converged and follow: the row can be converged (no write `step_op`), so follow may confirm with INV-2 true at
      the lookup.
    - Release: R6 answers `busy` until `check_after`, and R13 keeps `retry_at` fixed.
    - Moves: begin waits, so a later move's patch cannot overtake the first patch.
    - INV-6's new clause holds: `present_late` only raises `check_after`. A create's `present` clears a value that is
      null on U0 (no U0 row ever had a window), and a get runs only after the window has passed.
  - The delete row (S:95) and R2 close review 4's INV-10 history:
    - A lookup that times out or answers 200 is now `timed_out`, so release answers `busy` until the delete can no
      longer land.
    - A lookup that answers 404 concludes absent. That agrees with the new INV-8 (S:159): no create or patch is in
      flight, because begin hands out no delete inside a window.
    - Patch 404 is now covered by INV-8 too.
  - The step 1 retry (S:238-243) holds no contact while it locks another. The rollback runs before the visit lock,
    and nothing has been written at that point.
  - The merge and unmerge call lock (S:258-260) makes every function that holds several calls take them in id order.
    Merge's later lead locks are dominated by its contact locks. Call linking (C:1072) still meets merge at the contact
    first.
- **Attacks on the changed text.** I built histories with a person editing within the `present_late` window, a move
  during a patch, a 404 lookup after a delete, two lead moves during step 1, and unmerge against the sweep. Each ends
  right or with a safe `changed`. I found no lock cycle under the order as written.

## Findings

### 1. The Q7 assertion still rejects a correct engine for rr (S:178-179; blocking)

"except rr, which reads `syncing`" is wrong when an rr visit's current row is live and flagged. Example: a pending
visit's create times out, so the row is U1. The connection then goes dead. Flag (a) makes the visit rr and flag (b)
sets `needs_person` on the U1 row. The visit now reads `needs_person`, because the first branch at M:533-535 applies to
every status. The model reaches this with ticks and job passes. A builder who asserts "rr reads syncing" fails a
correct engine. My review 4 text caused this.

**Replace S:178-179 from "the model asserts:" with:**
> the model asserts: every live row on it has `needs_person`, and each visit on it reads `needs_person` or `none` (R9,
> a release, or no live row), or, for rr only, `syncing` (Q7).

### 2. INV-5 and step 1's `changed` disagree for cancel (S:156 against S:241; not blocking)

After two failed re-checks, step 1 answers `changed`. INV-5 says cancel always answers `cancelled`. This needs two
merges or unmerges of the visit's customer inside one cancel. No model command does that, and the outcome is safe:
nothing is written and the caller retries.

**Append to the INV-5 rule:** "(step 1's `changed` aside: the customer was merged or unmerged twice during the call;
the caller retries)".

### 3. Q7's probe (review 4 finding 7): it does not have to be applied before the page passes

It is liveness and product, not safety. Those visits already meet L3 because a person is asked. Either way, the lead
should record the decision so the step B model asserts the right end state.

**If adopted, append to R7 (S:130-131):** "...or gone/never_sent once its connection is not dead (after Q7's probe
clears it)."
**If not, append to Q7 (S:304):** "Accepted for now: visits concluded never_sent during the outage keep no event; the
person is asked, and release leaves them `none`."

## Checks the model tests must carry (everything that reading could not settle)

1. **Lock release on rollback.** Rolling back a PL/pgSQL `begin ... exception` block must release the contact and
   lead locks taken inside it. Deterministic test (vi): a merge then an unmerge between a move's unlocked read and its
   lock gives no 40P01, and the move succeeds or answers `changed`.
2. **Merge and unmerge against the sweep.** They must lock their calls in id order. Test (vii): 50 rounds of unmerge
   of a contact with two calls, each the source of a stale hold, against the hold sweep give no 40P01.
3. **Exclusion waits under R8.** A staff-lock holder's exclusion check waits only on out-of-range transitions (the
   sweep, cancel, expire, fail, finish), and no cycle closes. Tests (i) to (v) and the race smoke checks show no
   40P01 or busy apart from claim-busy and R6.
4. **The new INV-10 history.** The model shrinks it on 39c5146 and passes after the fix: a left-behind row needs a
   person, its delete gets a late 5xx, the lookup times out or answers 200, then release, then tick. After the fix,
   release answers `busy` until `check_after`.
5. **`present_late`.**
   - record accepts it only for `p_op = 'patch'`, with seen times;
   - the row is exists with a window;
   - release answers `busy` and begin answers `wait` until the window passes;
   - with a person's move to the sent times before the lookup, a later move's patch is never overtaken.
6. **INV-6 after every command:**
   - `check_after` never moves earlier;
   - it goes from set to null only on a definite answer to a write, or on a get that began after it passed.
7. **INV-8 after every command.** A row becomes gone/absent only when the model holds no pending late create or patch
   for that event. A pending late delete is allowed.
8. **F1.** It shrinks to 2 commands on 39c5146 (`book` with a late create and a dropped record, then jobPass fails
   INV-8). So do the late 5xx create, the three INV-4 histories, F2, F3 and the original INV-10 history.
9. **Drain.** It finishes within 12 job runs for the largest generated world; otherwise treat it as L2 and resize the
   world.
10. **Q7 connection.** A connection dead only by unavailability stays dead after the drain, and the corrected
    assertion of finding 1 holds. If Q7's probe is adopted, test the probe and the extended R7 as well.
11. **Google assumptions, mirrored in the fake.** Real Google cannot be tested, so the fake must follow them:
    - A1: a late write lands within SETTLE of its send, including a 5xx delete that lands after a 200 lookup;
    - A3: an answered write is visible to a later get;
    - a patch on a deleted event does not bring it back (calendar.ts:21).
    Record these three as stated assumptions in the fake.
12. **Shrinking reliability** against the local stack. Print the seeds, and allow no relaxation without a written
    reason (brief 4 F4).
