# S2 step B report: model tests and concurrency tests for the scheduling engine

Worktree `.claude/worktrees/s2`, branch `fix/s2`, base 39c5146. Nothing committed. Tests and test support only: no
file under `src/modules/scheduling/**`, no migration and no Google adapter was touched. `supabase/config.jsonc` still
carries its earlier local change; I did not stage or edit it.

## Dependency

- `fast-check` 4.11.0 (MIT), dev dependency only, added with `corepack pnpm add -D fast-check@4.11.0` (exit 0).
- It pulls `pure-rand` 8.4.2 (MIT). Both are listed in `THIRD_PARTY_NOTICES.md`. The lockfile gained these two packages only.

## Files

Changed: `package.json`, `pnpm-lock.yaml`, `THIRD_PARTY_NOTICES.md`, `tests/support/fake-calendar.ts` (the fake now
mirrors the Google assumptions A1 to A3 and P1, with late and never-landing writes), `tests/support/owner-sql.ts`
(`openOwnerSession`, a long-lived psql used to hold a staff lock).

New: `tests/support/model-invariants.ts` (pure checkers), `tests/support/model-real.ts` (the real world: staff, proxies,
snapshot, clock, drain), `tests/integration/scheduling-model.test.ts` (commands, 13 named histories, 3 present_late
tests, one random run), `tests/integration/scheduling-concurrency.test.ts` (tests i to vii), `tests/unit/fake-calendar-late.test.ts`
(14 tests), `tests/unit/scheduling-model-invariants.test.ts` (20 tests: each checker flags its bad state and accepts a good one).

## Gates (this worktree, local stack `ai-receptionist-s2`, all six migrations applied)

| Command | Exit | Result |
| --- | --- | --- |
| `corepack pnpm lint` | 0 | clean |
| `corepack pnpm typecheck` | 0 | clean |
| `corepack pnpm test` (unit) | 0 | 29 files, 374 tests passed |
| `corepack pnpm test:integration` as it stood (all 12 files, before the fixes below) | 1 | 10 files passed: the ten pre-existing ones (customers-actions, customers, measurement, phonic-ingest, scheduling-fixes, scheduling-fixes2, scheduling-ledger.property, scheduling-ledger, scheduling, today-queue). 2 files failed: my two new ones. 201 passed, 23 failed, all 23 in my files. |
| `scheduling-model.test.ts` alone, final | 1 | 17 tests: 3 passed, 14 failed (all expected, see below). 98 s |
| `scheduling-concurrency.test.ts` alone | 1 | 15 tests: 7 passed, 8 failed (all expected, see below). about 180 s |

A pre-existing test is not weakened or deleted. `scheduling-ledger.property.test.ts` is untouched and still passes.

## What fails on today's engine (39c5146), and why

Every failure below was observed on the real stack, not reasoned.

Model file, the 13 named histories (each prints its violation and its history line):

- F1 `book(a, d2.0) [create:late_timeout, drop] -> jobPass`: `INV-8: row 0 ... became gone/absent while a late create ... is still to land`. Today's job concludes absent after a timed-out create. Two commands.
- 5xx create: `book(a, d2.0) [create:late_5xx]`: the same INV-8 violation, already inside the book.
- INV-4 (a): late patch, record never arrives, Undo, the late patch lands: the drain reports `INV-4: row 0 reads converged but the calendar has ...` and INV-3.
- INV-4 (b): the same shape with a 5xx patch. INV-4 (c): `R11: the move happened in the database but the answer is failed` (a lost answer gives `failed`, no R11 read in book.ts).
- Overtaken late patch (present_late, R2): the drain reports the old times on the calendar.
- F3: `book(a, d2.0) [create:rate_limited] -> jobPass`: `INV-9: visit became failed but its current row is gone/absent ... no create is known to have been sent`.
- F2: `connection(a, down) -> book -> tick(1860 s) -> jobPass x3 -> keep(#0)`: `R4: keep from a gone/never_sent current row left no current row`.
- F2 (INV-11): `... move(#0 -> b d2.0) [create:failed] -> release(#0)`: `a release the spec allows (R5) answered invalid_state`.
- INV-10 original: `release(#0)` accepted while a write may still land (R6). INV-10 revised: `INV-10: a late delete ... landed after the row was released`.
- R7: a completed visit whose replacement create never landed reads `syncing` after the drain (L2, L3).
- A clean run (book, move, cancel on two calendars, drain) PASSES on today's engine. It is the control: it proves the harness does not fail by itself.
- present_late: the positive test fails (`record` answers `invalid` for `present_late`, which today's engine does not know). The two refusal tests pass.

Random run (`fc.commands`, default 40 runs, 55 s budget plus 35 s for shrinking): fails on today's engine with a printed seed and a shrunk sequence. Examples from this stack:

- seed 11, 60 runs: failed after 12 tests, shrunk to `[book(a, d2.0) [create:late_5xx]]` (INV-8).
- seed 22: shrunk to `[book(a, d2.0), move(#0 -> a d2.2) [lost:appointment_move]]` (R11).
- seed 55: shrunk to `[book(a, d2.0), cancel(#0) [lost:appointment_cancel]]` (INV-5, R12).
- default seed 1648608283: failed after 21 tests, path `20:11:1:1:1`, shrunk four times to `[book(a, d2.0) [lost:calendar_event_begin_service], connection(a, reconnect_other)]`: `INV-4: row 0 of the visit (reconciliation_required) (unknown) still has the write step_op create` after the drain. This one needs a ruling: the row stays on the replaced connection and nobody is asked. I read L2 and L4 as requiring needs_person, so I count it as a finding, but the spec has no sentence on rows of a replaced connection.
- Replay: `MODEL_SEED=<seed> MODEL_PATH=<path>`; sizes with `MODEL_RUNS`, `MODEL_BUDGET_MS`, `MODEL_SHRINK_MS`.

Concurrency file, failing on today's engine: (i) begin_external does not wait for the staff lock; (ii) a move Alice to Bob does not wait; (iii) a claim changes `appointments.updated_at` (claims are columns there today); (iv) confirm waits with and without a calendar, both fail; race "confirm vs hold" (21 busy or 40P01 events in 50 rounds), "swap" (48), "two holds from one call" (18).

Concurrency tests that PASS on today's engine (regression guards, honest about it): hold vs sweep, hold vs release, sweep vs a stale-hold call, merged move vs `contact_unmerge`, (vi) both variants, (vii). The spec does not claim today's engine fails these; they guard the fix.

## Review 5, the twelve items

| # | Item | Test and assertion | Fails on today's engine |
| --- | --- | --- | --- |
| 1 | Lock release on rollback | concurrency (vi), two variants (merged and unmerged, merged only): blockers hold both contacts; no 40P01 in any round, the move succeeds or answers `changed` | no, passes today (guard) |
| 2 | Merge and unmerge against the sweep | concurrency (vii), 50 rounds, `no 40P01`; race "a merged visit's move vs contact_unmerge" | no, passes today (guard) |
| 3 | Exclusion waits under R8 | concurrency (i) overlapping insert refused 23P01 at once and begin waits; (ii) move waits; (iii) a claim leaves `appointments.updated_at` alone; (iv) confirm waits, with and without a calendar; (v) the race rounds assert no 40P01 and no `busy` | yes: (i) (ii) (iii) (iv) x2 and three races |
| 4 | INV-10 histories | model tests "INV-10 (original)" and "(revised)": `R6/INV-10` release accepted while a write may land; `INV-10` a late delete landed after release. `ReleaseCmd` in the random run carries R5, R6 and R13 | yes, both |
| 5 | `present_late` | three tests in "R2 and R13": `record` refuses `present_late` without seen times and for a create; accepts a patch with the sent times, the row stays `exists` with a window, `begin` answers `wait`. Plus "a late patch that is overtaken by a later move" | positive test and the overtaken history fail; the refusals pass |
| 6 | INV-6 after every command | `checkInv6` inside `checkEvery`, run in `endStep` after each command. Relaxed once: a `check_after` already past may be cleared; only a window still open without a definite write answer is flagged. Reason: under A1 a passed window constrains nothing | covered by F1, 5xx and INV-10 histories |
| 7 | INV-8 after every command | `checkInv8` in `checkEvery`: `row ... became gone/absent while a late create ... is still to land` | yes (F1, 5xx create) |
| 8 | F1 and the named histories | F1 (2 commands), 5xx create, INV-4 (a) (b) (c), F2, F3, INV-10 are the 13 named histories; the random run also finds them | yes, all |
| 9 | Drain within 12 job runs | `Real.drain`: 12 runs of the job, 3 minutes apart; failing to settle reports `L2: the drain did not settle within 12 job runs` with the last run's counts | no case hit it on the generated worlds after the leak fix below |
| 10 | Q7 connection assertion | `checkDrain` L4 and Q7: a live row on a connection that stays dead reads needs_person or none (rr may read syncing); F2 history | yes (F2) |
| 11 | Google assumptions in the fake | header comment of `tests/support/fake-calendar.ts` states A1, A2, A3 and P1; `tests/unit/fake-calendar-late.test.ts` (14 tests): a late write lands within 120 s or never, ids never reused, an answered write is visible to a later get, a patch on a deleted event answers not_found and does not revive it | n/a, unit tests pass |
| 12 | Shrinking reliability | the random test prints seed, `path`, the shrunk sequence and the last failure text; `MODEL_SEED`, `MODEL_PATH` replay it; a time budget (55 s) and a shrink deadline (35 s) keep the file near 100 s; no check was relaxed except INV-6, with its reason above | n/a |

## Defects in my own tests found and fixed while running them

- The model's clock did not follow the drain's clock shifts, so a clean run failed with false INV-3 lines; the model now shifts with `r.shiftMs`.
- Other tests of the file left visits in the shared tenant, and the random run's drain then never settled on rows it did not own. `Real.create` now releases every live row and cancels every open visit of the tenant first; `dispose` also cancels the run's open visits.
- INV-7 set aside the event of a converged current row that asks a person; it now keeps the visit's own event.
- A failing random run printed no violation text; it now prints the last (shrunk) failure.

## Not done or not verified

- The converse of L4 (a visit asks a person exactly when it must, and not otherwise) is not tested; only "a dead connection must ask" is.
- The model reads each visit's status from the database after each command; it does not predict the status independently. It does predict slot overlap, move times, staff, the R11 and R12 answers, release (R5, R6) and finish/undo.
- Database clock against host clock skew was not probed.
- The random run may need tuning on a first CI run (size of the command pool, `MODEL_RUNS`). With 12 runs on seed 1647721791 it passed on today's engine; the default is 40 runs, and 60 runs found a failure on five of five seeds tried here. The named histories, not the random run, carry the guarantee that today's engine fails.
- Concurrency tests (vi) and (vii) and four races pass on today's engine, so they cannot show a fix; they guard it.
- The `connection(reconnect_other)` finding above needs a spec ruling before it is called an engine bug.
- Duration against the three minute target: the model file ran 98 s, the concurrency file about 180 s on this machine with 50 rounds. `CONC_ROUNDS` sizes the second.
- The stack was only the local stack named `ai-receptionist-s2`. I did not start, stop or reset any stack and did not touch `ai-receptionist`.

## Fix round 1 (review `S2-stepB-review-1.md`)

Changed (tests and test support only): `tests/integration/scheduling-model.test.ts`, `tests/integration/scheduling-concurrency.test.ts`,
`tests/support/model-invariants.ts`, `tests/support/model-real.ts`, `tests/support/fake-calendar.ts`,
`tests/unit/scheduling-model-invariants.test.ts`, and the two wording fixes in `S2-spec.md` section 5 (L4).

Done:
1. ReleaseCmd records `m.nullOk` whenever the released row was the visit's current row (all three success paths). New control history "a release of the current row ... leaves a null current row" passes on today's engine.
2. `releaseShouldSucceed` follows R6: refused only with a live claim, a window still open (`step_until` + SETTLE), no `step_until`, or `check_after` ahead; a passed window with no claim must release. Unit tests pin both sides.
3. Concurrency: the merged-move race now moves a CONFIRMED visit and waits (`pg_blocking_pids`) until both callers queue behind the blocker; (vi) is one three-session test (S2 holds the new contact, S1 moves the lead, a third session must lock the old contact within 1 s); (vii) holds both calls so unmerge and sweep queue on their first call. The variant "merged and unmerged" of (vi) was dropped (the lead ends on the old contact, so it could not fail). The race tests that cannot be paused between statements are renamed "smoke check" with the reason in the file; "hold vs release" now uses the same slot and expects `slot_taken`.
4. Status: the model predicts status (hold, move, cancel, release, finish, undo, keep, resolve-cancel) and asserts it; only confirm, the job, ticks, the drain and job races read it from the database, and then only along per-command edges (`EDGES_*`); held to expired only after its hold time; rr after confirm only if the connection was dead before it. Open places: the result of a confirm with a calendar (confirmed, pending, rr or failed), and what a job, tick or drain settles.
5. Replay: `MODEL_REPLAY` (the printed `replayPath`) is passed to `fc.commands`. Shown working: `MODEL_SEED=1651268898 MODEL_RUNS=40 MODEL_PATH=13:1:0:3 MODEL_REPLAY=CAC:F` ran one test and reproduced `book(a, d2.0) [create:rate_limited]` (INV-9).
Also: A1 (`landDue` at every fake call; INV-8 ignores a pending write past its deadline); dead connections include replaced, revoked and error ones.

Against today's engine (model file, run after the changes): the same 13 named histories and present_late still fail, each with the engine's own reason (INV-8, INV-4, R11, INV-9, R4, R5 invalid_state, R6/INV-10, INV-10 landed, L2/L3); none fails with INV-7/R9, an R6 misreading or a status line. The clean run and the control pass.

Gates: unit 379 passed (exit 0); typecheck and lint exit 0 before the last unit-test edit.

NOT verified at the time of hand-back: the two-in-a-row run of both new files was still running (run 1 had shown (i) to (iv) and two races failing as expected; the results for (vi), (vii) and the merged-move race were not yet read), and lint and typecheck were not rerun after the last unit-test edit. Not done: review finding 5's get-hook history and the release-answers-busy assertion after `present_late` (the release of a row that needs no person may answer invalid_state rather than busy, so I could not state it safely); `RaceCmd` `sync_job` setup; the finding 8 outcome assertion beyond the dead-connection change.

### Fix round 1, update after the hand-back

- First run of both files together: the merged-move race and (vi) timed out (280 s). Causes, both mine: (vi)'s second session held the new contact with FOR UPDATE, which blocked S1's own update of the lead through the foreign key (now FOR NO KEY UPDATE); the merged-move test waited 4 s per round for a queue that formed too slowly (now 1.5 s and 10 rounds).
- After the fix, on today's engine: (vi) fails 10 of 10 rounds with `55P03` on locking the old contact while the move waits for the new one (the lock-release defect of review 5 item 1); the confirmed merged-move race fails 4 of 10 rounds with `contact_unmerge` 40P01 (the cycle of item 2). Both now fail deterministically-in-kind, not by luck of a sweep.
- (vii) with the call blocker still PASSES on today's engine (50 of 50): the guard is deterministic but the spec's claimed break was not reproduced; the sweep may not lock calls in the order the spec says. Needs a ruling.
- Smoke checks still failing on today's engine: confirm vs hold, swap, two holds, and "hold of the released visit's own slot vs release" (hold and release answered busy in some rounds). Passing: hold vs sweep, sweep vs stale-hold call.
- Gates after these edits: lint exit 0, typecheck exit 0, unit 379 passed. The two-in-a-row run of both files was not repeated; the full model file ran once in the combined run with the same 14 failures and 3 passes plus the control.

## Fix round 2

Changed (tests and test support only): `tests/integration/scheduling-concurrency.test.ts`, `tests/integration/scheduling-model.test.ts`,
`tests/support/fake-calendar.ts` (new `beforeGet` hook), `tests/support/model-real.ts` (`clearFaults` resets it), and the section 7 sentence in `S2-spec.md`.

Done, per finding:
1. (vii) rebuilt. Per round: two calls, a hold on each (slots 15 and 17) made BEFORE either is aged, then both aged, then `contact_merge`.
   A blocker holds both calls; `contact_unmerge` starts alone and the database says which call it queued on (the tuple lock it holds). The sweep starts only if its first
   call (the call of the visit with the smaller id) is the OTHER call; otherwise the round is cancelled and set up again with new calls. Both waits are asserted with
   `waitBlocked` (pg_blocking_pids), and the test asserts `contact_unmerge` has no error. On today's engine it fails 10 of 10 rounds in every run with 40P01 in `contact_unmerge` (the cycle the spec names).
2. (i), (ii), (iv) x2: the "still waiting" millisecond check is gone. Each uses its own probe session and `expect(waitBlocked(probe, pid, 1, 3000)).toBe(true)`. Every ignored `waitBlocked` result
   the review listed is now asserted (vi twice, vii twice). On today's engine they fail on that assertion, because nothing waits on the staff lock (the R8 defect).
3. The merged-move race is labelled a smoke check, with the reason in a comment: the order in which the move and the unmerge queue on the blocker cannot be forced, so its waits are best effort. The describe title says
   "smoke checks unless marked a guard"; the other races carry "smoke check:". The random model run is also labelled a smoke check (new seed each run). The guards are (i) to (iv), (vi), (vii) and the named histories.
4. Replay (review 1, finding 5): shown working again: `MODEL_SEED=1651268898 MODEL_RUNS=40 MODEL_PATH=13:1:0:3 MODEL_REPLAY=CAC:F` runs one test and reproduces the `create:rate_limited` INV-9 failure.
   The reviewer also replayed seed 1653995858. The failure text prints all four variables.
5. `CONC_ROUNDS` stays at 15 (the file did not get faster with 20). Concurrency file alone: 189 s, NOT under 2 minutes. About 100 s of that is the 5 s `waitBlocked` timeouts of tests that fail on today's engine
   ((i), (ii), (iv) x2, (vi), (vii)). On a correct engine those waits succeed at once. Model file: about 88 s alone.
6. New named history in the model file: present_late via `beforeGet` ("a person moves the event to the sent times before the lookup of a 5xx patch; a later move's patch must not be overtaken"), and the
   present_late positive test asserts `releaseEvent` answers `busy` after it (R6). It cannot be shown passing: there is no correct engine.

Gates: unit 379 passed (exit 0), lint exit 0, typecheck exit 0, with the final code.

Two runs in a row of both new files together on today's engine (s2 stack), final code:
- Run 1: 27 failed, 6 passed, 394 s. Run 2: 25 failed, 8 passed, 327 s (wall time is longer than the sum alone because both files share the one database).
- Fail in both runs, each for an engine defect named in the spec: the 13 named model histories plus present_late (INV-4, INV-8, INV-9, INV-10, INV-11, R4, R5, R7, R11, F1 to F3), the present_late positive test,
  (i) (ii) (iv)x2 (no wait on the staff lock, R8), (iii) (the claim modifies `appointments`, R8), (vi) (55P03: the old contact stays locked while the move waits for the new one; 6 to 7 rounds of 10), (vii) (40P01),
  the two smoke checks "swap" and "two holds", the merged-move smoke check.
- Pass in both: the clean run, the control (release of the current row), the two present_late refusal tests, smoke "hold vs sweep" and "sweep vs a hold from a call with a stale hold".
- Differ between runs, all smoke checks, none of the guards: "confirm vs hold of the same slot" (fail in run 1, pass in run 2), "hold of the released visit's own slot vs a release" (fail in run 1, pass in run 2), and the
  random model run (new seed each run; it fails in both).

Not done: the `RaceCmd` `sync_job` set-up; a stronger outcome assertion for review-1 finding 8.
Note: (vi) fails in 6 to 7 of its 10 rounds per run on today's engine; the outcome (failure) is the same in every run.
