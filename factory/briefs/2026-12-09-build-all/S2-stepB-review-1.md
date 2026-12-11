VERDICT: FAIL

# S2 step B review 1: model tests and concurrency tests (independent reviewer, read and run only)

Worktree `.claude/worktrees/s2`, branch `fix/s2`, uncommitted change as listed in the brief. Stack `ai-receptionist-s2`
(DB 54422). I changed no repository file except this one. One throwaway probe lived in the session scratchpad,
outside the repository: `probe/release-nullok.scratch.test.ts` plus its own vitest config. It ran only after the full
integration run had finished.

The failing histories do fail for the right reasons: each failure traces to the engine defect the spec names. The
harness is mostly honest. The verdict is FAIL for three reasons. Two model checks would fail a correct engine, and one
of them sits inside a named history. Two concurrency guards cannot fail. Three more race checks cannot reliably fail.

## Findings, most severe first

### 1. HIGH: a correct engine fails the named history "F2 (INV-11)" (and any random run that releases a current row)
- `ReleaseCmd` (`tests/integration/scheduling-model.test.ts:400-403`, and the R6 retry at :417-419) never adds the visit
  to `m.nullOk` when the released row is the visit's current row.
- `checkDrain` (`tests/support/model-invariants.ts:394-395`) then reports
  `INV-7/R9: ... has no current row although it had a calendar and nobody released the row`.
- Spec R5 (S2-spec.md:119-120) sets `current_event := null`. R9 (:133-134) allows a null current row when "a person
  released its current row". So once R5 is fixed, the history `book -> move(b) [create:failed] -> release(#0) -> drain`
  fails at the drain on a correct engine.
- Shown on today's engine with the probe: `book(a) -> move(a, +30 min) [patch:failed] -> release(current row)`.
  The verdict was `{"ok":true,"why":"live and needs a person"}`, the release answered ok with `calendar: none`, and the
  drain printed exactly that INV-7/R9 line. Every step of that sequence is in the random generator, so today's engine
  can also fail the random run for the test's own reason.
- Fix: in `ReleaseCmd`, after every successful release, `if (row.id === <visit>.current_event) m.nullOk.add(visitId)`.

### 2. HIGH: `releaseShouldSucceed` misreads R6, so a correct engine is reported as "accepted while a write may still land"
- `model-invariants.ts:440-441` treats any live row with a write `step_op` as R6-busy. The unit test pins the same
  reading (`tests/unit/scheduling-model-invariants.test.ts:220-221`).
- Spec R6 (S2-spec.md:121-126): with a write `step_op` and no live claim, release first applies R1. R1 clears the
  `step_op` and sets `check_after = greatest(check_after, step_until + SETTLE)`. If that time has passed, nothing
  stands and the release must succeed.
- One reachable sequence (every command is in the generator):
  1. `book(a) [drop]` leaves `step_op` create.
  2. `connection(a, reconnect_other)` makes the connection dead.
  3. `jobPass(claim #0)`: flag (b) runs under a live claim and must leave `step_op` alone (`JobPassCmd` asserts this
     at :487-492).
  4. `tick(dead)`.
  5. `release`: a correct engine releases. The test pushes `R6/INV-10 ...` (:407-410).
- Fix: R6 applies only when the row is live and either `check_after > now`, or it has a write `step_op` and one of
  these holds:
  - a live claim on the visit (`snap.claims`);
  - `step_until` is null;
  - `step_until + SETTLE > now`.

  Update the unit test to match.

### 3. HIGH: concurrency guards that cannot fail (question 3)
- **a. "a merged visit's move vs contact_unmerge"** (`tests/integration/scheduling-concurrency.test.ts:290-311`)
  - It moves a held visit. `appointment_move` writes history only when `status = 'confirmed'`
    (`supabase/migrations/20261209000500_scheduling.sql:1774-1776`).
  - So the move never locks the old contact, and the cycle the spec names (section 7, C:929-930) cannot form. It
    passes today and would pass a regression.
  - Fix: confirm the visit (staff without a calendar) before `contact_merge`.
- **b. (vi), both variants** (:314-341)
  - Once the blockers commit, nothing else wants contact `a` or `b`. A contact lock leaked by the rolled-back attempt
    (review 5 item 1) therefore cannot show as 40P01 or as a wait.
  - In "merged and unmerged" the lead ends on `a`, so `lock_lead`'s re-check never even fails.
  - The spec says (vi) fails today (S2-spec.md:287). It passes.
  - Fix:
    1. A second session holds `b` past the first commit, so the move's retry waits on `b`.
    2. A third session then locks `a` with `lock_timeout = '1s'` and must get it. Today it cannot: `lock_lead` holds
       `a` while it locks `b` (customers.sql:238 in its loop).
    3. Then release `b`.
- **c. Timing-only races with no blocker:** (vii), "hold vs sweep", "sweep vs a stale-hold call" and "hold vs
  release"
  - Whether the job's sweep (`reconcile.ts:90`) overlaps the other call is luck. Section 7 says each test fails
    today. All passed 50 of 50 rounds here and for the builder.
  - "hold vs release" holds `slot(17)`, which never overlaps the released visit at `slot(15)`, so the exclusion wait
    it aims at cannot happen.
  - The report's line "The spec does not claim today's engine fails these" contradicts S2-spec.md:287.
  - Fix:
    - (vii) and the two sweep races: a blocker session holds the shared call row (or the staff row) so both sides
      queue behind it, then lets go.
    - hold vs release: use the same slot and expect `slot_taken`.

### 4. MEDIUM: visit status comes from the database, so a wrong status can pass (question 2)
- `Model.sync` (:78-83) copies each status from the database. The only status check is `checkStatusFlow`
  (`model-invariants.ts:262-270`). It uses the transitive closure `reaches` (:120-134), which accepts any chain of
  edges in any command.
- So a jobPass, tick, connection change, personEdit, landOne or release could do any of these unnoticed:
  - confirmed to cancelled (the visit loses its slot);
  - confirmed to completed;
  - completed to confirmed;
  - held to confirmed.
- INV-2 only guards confirmations made by `record`.
- Book's postcondition "rr only if the connection was dead in the database when book ran" (S2-spec.md:199-200) is not
  checked: `confirmChecked` accepts pending or rr (:234-235).
- Fix: give each command its own allowed edges, from section 6:
  - jobPass, tick, drain: held to expired (only once `hold_expires_at` has passed), pending to confirmed, rr or failed,
    and rr to confirmed or failed;
  - connection, personEdit, landOne, release: no status change;
  - and so on for the other commands.

  In `confirmChecked`, accept rr only if the staff's connection was dead in the `before` snapshot.

### 5. MEDIUM: review 5 item 5 is only partly carried
- Two bullets have no test:
  - release answers `busy` after `present_late`;
  - "with a person's move to the sent times before the lookup, a later move's patch is never overtaken".
- The named "overtaken" history (:705-712) uses a 5xx-late patch whose lookup still sees the old times. That path ends
  in `timed_out`; it never reaches `present_late`.
- Fix:
  - Add a history where a hook on the fake's `get` sets the event to the sent times before the lookup, then a second
    move, a tick and the drain.
  - In the `present_late` test, assert that release answers `busy`.

### 6. MEDIUM: replay by `MODEL_PATH` does not work (review 5 item 12)
- `MODEL_SEED=1648608283 MODEL_PATH=20:11:1:1:1` (the builder's path) answers `Unable to replay, got wrong path`
  (exit 1, 6 s). My own path `2:2:2:1:1:1:1:1:3` gives the same error.
- `fc.commands` also needs the `replayPath` that fast-check prints in the counterexample (`/*replayPath="..."*/`).
- The seed alone does replay:
  - `MODEL_SEED=1649276795` reproduced path `2:2:2:1:1:1:1:1:3` and the same counterexample.
  - `MODEL_SEED=1648608283` reproduced the reconnect_other failure.
- Fix: read `MODEL_REPLAY` into `fc.commands(commandArbs, { maxCommands: 10, replayPath })` and print it next to the
  seed. Otherwise, remove `MODEL_PATH` from the replay text.

### 7. LOW: assumption A1 is enforced only at ticks
- Late writes land only in `landDue`, `landAll` or `landFirst`. A pending write past its `deadlineMs` still counts for
  INV-8 (`model-invariants.ts:237`).
- `LandCmd` can land such a write after its window. That would make up an INV-1 or INV-10 violation, but only after
  more than 120 s of real time without a tick inside one run. That is unlikely with today's run sizes.
- Fix: call `landDue()` at the start of every fake call. In `checkInv8`, ignore pending writes whose deadline has
  passed.

### 8. LOW: the dead-connection check skips replaced and revoked connections
- `deadByUnavailability` (`model-invariants.ts:358-362`, used at :367) counts only connected connections with
  unavailability.
- Replaced, revoked and error connections are dead too (`private.connection_dead`, scheduling.sql:589).
- So the lead's ruling ("a row with sent_at set gets needs_person") is asserted only indirectly, through INV-4/L2. A
  converged row left on the old calendar without `needs_person` would pass.
- Fix: also count connections whose status is replaced, revoked or error as dead.

### 9. LOW: the random run and the race smoke check
- The random run passes vacuously once its 55 s budget is spent (:897), so "40 sequences" overstates what ran. That
  is acceptable because the named histories carry the guarantee.
- Race "confirm vs hold" failed in only 2 of 50 rounds here; the builder saw 21. A CI run could pass it on today's
  engine (my estimate is about a 1 in 8 chance). Test (iv) carries P19 deterministically.
- `RaceCmd` `sync_job` lacks the spec's setup (S2-spec.md:217-218): a create that times out and lands late, with
  `unsettled_since` aged 31 minutes.

## The lead's reconnect ruling (S2-spec.md L4)

**The substance is sound and fits the rest of the page.**
- A reconnect marks the old connection `replaced` (scheduling.sql:2341) and deletes its tokens (:2343). The connection
  is then dead by `connection_dead` (:589), so treating its live rows as dead at once is right.
- R6 already said that flag (b) applies R1 when no claim is held (S2-spec.md:123-125).

**The test fails for the right reason.**
- Today's flag (b) sets only `needs_person` and leaves `step_op` (scheduling.sql:1449-1452).
- Rows on a dead connection are never due (:1519-1520), so nothing ever clears that `step_op`.
- I replayed seed 1648608283. It shrank to `book(a, d2.0) [lost:calendar_event_begin_service] ->
  connection(a, reconnect_other) -> drain`, with the error `INV-4: row 0 ... (reconciliation_required) (unknown) still
  has the write step_op create`.
- An engine that follows the ruling passes INV-4, INV-4/L2 and INV-11 on that history: R1 clears `step_op` and the
  drain's 31 minutes close the window.
- The test does not assert the ruling's own outcome (finding 8).

**Two wording fixes:**
- (a) "and that conclusion ends its write `step_op`" hangs on the `sent_at` null branch. A row with `sent_at` null
  cannot carry a write `step_op`: begin stamps `sent_at` with a create (:1233-1234), and R3 clears `sent_at` only when
  `record` consumes the create.
  - The finding's row has `sent_at` set. What ends its `step_op` is R6: flag (b) applies R1 when no claim is held.
  - Say so. As written, someone could implement today's behaviour and still fail INV-4.
- (b) "to another calendar id": in the code, every live row on a replaced connection is dead, also after a reconnect
  to the same calendar id. The job also runs flag (b) before adoption (reconcile.ts:97 runs before :109).
  - After a reconnect to the same id, an unsent row concludes never_sent, and a sent row is flagged before it is
    adopted. Its flag is cleared when the row converges after adoption.
  - Write "a row on a replaced connection". Either accept the same-id case (a needless ask for an unsent current row
    of a confirmed visit) or rule that flag (b) skips rows that can be adopted.

## What I verified

| Command | Exit | Time | Result |
|---|---|---|---|
| `corepack pnpm lint` | 0 | 51 s | clean |
| `corepack pnpm typecheck` | 0 | 15 s | clean |
| `corepack pnpm test` | 0 | 17 s | 29 files, 374 tests passed |
| model file, `-t "F1:"` | 1 | 7 s | INV-8 at jobPass. Traced to begin (scheduling.sql:1209): a leftover create answers `get`, the 404 concludes absent with no window (R1 missing) |
| model file, run 1 | 1 | 37 s | 14 failed, 3 passed. Every named history fails with the spec's defect: INV-4 (a) and (b) (converged row cleared at :1204, late patch lands); F2 (R4); F2 INV-11 (invalid_state, R5); INV-10 original and revised; F3 (INV-9); R7 (L2, INV-7/L3); present_late (`invalid`). Random run: seed 1649276795, shrunk to `book -> cancel [lost:appointment_cancel]` (R11) |
| model file, run 2 (straight after) | 1 | 59 s | same 14 failures. Random run: seed 1649557454, shrunk to `book [create:late_5xx]` (INV-8). The database stayed usable |
| replay with `MODEL_SEED` and `MODEL_PATH` (two paths) | 1 | 6 s each | `Unable to replay, got wrong path` (finding 6) |
| replay with `MODEL_SEED` only (1649276795, then 1648608283) | 1 | 21 s, 51 s | same failures reproduced |
| concurrency file, `-t "(i)\|(iii)"` | 1 | 7 s | (i): `begin_external` did not wait for the staff lock (:123); this is the R8 break at scheduling.sql:1136, though not the spec's predicted 40P01 symptom. (iii): `updated_at` changed by a claim |
| `corepack pnpm test:integration` (full) | 1 | 1047 s | 12 files: 10 old files passed, the 2 new files failed; 22 failed and 202 passed. Concurrency file 130 s: (i), (ii), (iii), (iv) x2, and the races confirm vs hold (2 of 50 rounds), swap and two holds (40P01) |
| reviewer probe (scratchpad, not in the repo) | 0 | 4 s | drain printed `INV-7/R9 ... nobody released the row` after a release the spec allows (finding 1) |

Other checks:
- **Harness honesty.** The fake states A1, A2, A3 and P1 (fake-calendar.ts header) and holds late writes until they
  land. A patch on a deleted event does not revive it. `timeout_never` writes are not kept as pending.
- **Concurrency file time.** 130 to 180 s. The brief's 3-minute limit is for the model file, which ran in 37 to 59 s.
- **Isolation.** Every run uses fresh staff. `Real.create` and `dispose` release and cancel the tenant's leftovers.
  Two back-to-back runs and the probe all ran cleanly.
- **GIT_* (L-037).** No child process runs git; the children are only docker and psql.
- **Secrets and data.** All synthetic (`+1555...`, `@synthetic.test`, ciphertext "x").
- **Licence.** `fast-check` 4.11.0 (MIT) and `pure-rand` 8.4.2 (MIT) are in the lockfile and in
  THIRD_PARTY_NOTICES.md; the package.json licence field reads MIT.
