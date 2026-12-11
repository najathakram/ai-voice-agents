VERDICT: FAIL

Second review of P11 step B (model and concurrency tests), after fix round 1. Reviewer: independent, read and run
only. Worktree `.claude/worktrees/s2` (fix/s2), s2 stack (API 54421, DB 54422). Abbreviations: C = the test file
`tests/integration/scheduling-concurrency.test.ts`; M = `supabase/migrations/20261209000500_scheduling.sql`;
CU = `supabase/migrations/20261209000400_customers.sql`.

Why FAIL: test (vii) is still a guard that cannot fail on today's engine (finding 1). The spec's break is real: with
the set-up corrected, I reproduced it. Test (iv) can also pass on a broken engine through timing alone (finding 2).
Both fixes are small and stay inside the tests.

## Findings, most severe first

### 1. HIGH: (vii) cannot fail. The set-up expires the first stale hold before the sweep runs (C:397-402)

The loop holds the first visit and ages it, then holds the second visit on the same staff member. That second
`holdVisit` runs `appointment_hold_core`, which calls `private.expire_stale_holds(p_tenant_id, p_staff_id)` (M:844).
So the first stale hold is expired by the second hold. The job's sweep then finds one stale hold and locks one call.
With one call there is no cycle.

Evidence (reviewer probe, (vii)'s set-up with a `pg_locks` read while both callers wait on the blocker):
- **Today's set-up**, 16 rounds: the sweep answered `expired: 1` in every round after the first. Round 0 also swept
  older leftovers. There was no 40P01 in any round.
- **Same probe, both holds aged after both exist**, 16 rounds: 7 rounds hit 40P01 (6 in `contact_unmerge`, 1 in the
  sweep), with `expired: 2`. These were 7 of the 8 rounds where the visit-id order put the hold on c2 first.
- **Lock order seen in the probe:** the unmerge was always queued on c1, the first-inserted call (its UPDATE at
  CU:967-968 locks in scan order). The sweep locks in visit-id order (`order by a.id ... for update skip locked`,
  M:722-728, then `refresh_call_booking` FOR UPDATE at M:437).

Answer to the open point: the break the spec claims is real, and today's engine has it. The test does not reach it.

The alternation at C:397-398 ("which call's hold is older") does not control the sweep's order either. The sweep
orders by the visits' random UUIDs, not by age, so whether the orders differ is a coin toss in every round.

Smallest fix:
- Create both holds first, then age both.
- Keep only rounds where the visit on the later-inserted call has the smaller id: compare the two ids and re-create
  if needed.
- Assert the job reports `expired >= 2`.
- Assert `waitBlocked(...)` is true.

With that, every round should hit the cycle on today's engine.

Spec wording (section 7, "Breaks of R8 today"): replace "contact_unmerge locks the calls in plan order" with "in the
scan order of its UPDATE (CU:967), while the sweep locks them in visit-id order (M:726)". Also add that a hold on the
same staff member expires that person's stale holds first (M:844), so a test needs two stale holds that are still
stale when the job runs.

### 2. HIGH: (i), (ii) and (iv) measure wall-clock time, so a slow call passes without any lock wait (C:56-64, :139, :168, :202)

`isStillWaiting(p, 400 or 600)` only proves the call took longer than 400 or 600 ms. It does not prove that the call
waited for the staff lock.

I timed the same calls on today's engine with no lock held (reviewer probe, 6 rounds):

| Call | Unlocked time |
|---|---|
| Confirm with a calendar | 157 to 867 ms (the first call in the process: 867 ms) |
| Confirm without a calendar | 17 to 44 ms |
| Move from Alice to Bob | 62 to 182 ms |
| begin_external | 21 to 31 ms |

Only "(iv) confirm with a calendar" reaches the 600 ms threshold. It is also the first `confirmVisit` with a calendar
in the file, because (i) calls the `appointment_confirm` RPC directly, so it pays the cold-start cost.

Answer to (a): I could not see the lead's two logs. In my five runs ((i) to (iv) alone four times, plus the whole
file once) all five sub-tests failed every time. By the measurements, the sub-test that flipped is almost certainly
"(iv) confirm with a calendar". It is a test defect, a timing false pass. The engine's defect is present on every run:
today's confirm takes no staff lock (P19).

Smallest fix: replace `isStillWaiting` at C:139, :168 and :202 with
`expect(await waitBlocked(probe, await pidOf(a), 1, 3000)).toBe(true)`. This checks through `pg_blocking_pids` that
the caller is queued behind the blocker. It then fails every time on today's engine and passes on a correct one,
whatever the call's speed. Keep the 23P01 and `insert.ms < 800` checks in (i).

### 3. MEDIUM: the result of `waitBlocked` is ignored everywhere (C:330, :365, :367, :409)

When the queue does not form within 1.5 s, the round goes on unsynchronised and can pass.

Evidence: (vi) failed 9 of 10 rounds in my run. Round 1 passed. The builder reported 10 of 10.

Fix: `expect(await waitBlocked(...)).toBe(true)`. Raise the timeout to 3 s if CI is slow.

### 4. MEDIUM: the "deterministic guard" for the merged move is not deterministic (C:311-341)

It failed 3 of 10 rounds in my run, and 4 of 10 in the builder's. Two things make the outcome depend on order:
- `contact_unmerge` locks both contacts in id order (CU:933-934).
- The move locks the lead's contact (`into`) first, through `lock_lead` (CU:238), and the old contact (`from`) last,
  for history.

So if `into < from`, the unmerge queues on `into` behind the move rather than on the blocker. If both queue on
`from`, whichever queued first wins.

Fix (my reading of the lock order; I did not run it):
1. Make `from` the contact with the smaller id: create two contacts and assign the roles by comparing the ids.
2. Start the unmerge first, then `waitBlocked(..., 1)`.
3. Start the move, then `waitBlocked(..., 2)`.
4. Release the blocker.

The unmerge then takes `from` and asks for `into`, which the move holds, while the move waits on `from`: a cycle in
every round. Until that is done, rename this test "smoke check" like the others.

### 5. MEDIUM, carried from review 1: finding 5 is still open

Review 5 item 5, bullets 3 and 4, are not carried: the get-hook history, and "release answers busy after
`present_late`". The builder states this openly (report, "Not done").

From finding 9 of review 1, these are also still open (LOW):
- the `sync_job` race has no set-up;
- finding 8's outcome assertion goes no further than the change to the dead set.

### 6. LOW: CI time. The concurrency file is too long for every push

The model file took 88 s, which is under its 3-minute budget. A correct engine spends the whole 55 s random budget,
which still adds up to under 3 minutes.

The concurrency file took 295 s. All of the following run 50 unsynchronised rounds and prove little when they pass:
- the six smoke checks;
- (vii), until it is fixed.

The four smoke checks that fail today fail within roughly the first 25 rounds.

Trim: set CI's `CONC_ROUNDS` default to 15 or 20 and keep 50 for a nightly or manual run. Once (vii) is
deterministic (finding 1), it needs about 10 rounds. Expected file time is about 2 minutes.

## Review-1 findings: rechecked against the current files

| Review-1 finding | Status | Where |
|---|---|---|
| 1. ReleaseCmd never adds nullOk | Fixed | model test :462-466: nullOk is added whenever the released row was current |
| 2. `releaseShouldSucceed` misreads R6 | Fixed | model-invariants.ts:465-476; matches spec R6 (S2-spec.md:120-126); unit tests pin both sides (:239-246) |
| 3(a). Merged move used a held visit | Fixed: the visit is confirmed (:322-323) | Deterministic only in name: see finding 4 |
| 3(b). (vi) had no contender | Fixed | Three sessions; fails 9 of 10 with 55P03 on today's engine |
| 3(c). Timing-only races | Partly fixed | Renamed "smoke check" with the reason (C:213-215); hold vs release now uses the same slot. (vii) is still void: finding 1 |
| 4. Status read from the database | Fixed | The model predicts status; `reconcile` :113-123; per-command `EDGES_*` (model-invariants.ts:110-129); "rr only if dead before confirm" checked (:283-285) |
| 5. Review 5 item 5 bullets 3 and 4 | Open | Finding 5 |
| 6. MODEL_PATH replay broken | Fixed | See the replay run below |
| 7. A1 enforced only at ticks | Fixed | `landDue` on every fake call (fake-calendar.ts:172); INV-8 ignores pending writes past their deadline (model-invariants.ts:255) |
| 8. Dead set excluded replaced and revoked | Fixed | Every status other than `connected` now counts as dead (model-invariants.ts:382) |
| 9. Vacuous pass, confirm vs hold, sync_job | Partly open | Finding 5 |

Replay run for finding 6: `MODEL_SEED=1653995858 MODEL_RUNS=40 MODEL_PATH=29:3:1:1:1:2 MODEL_REPLAY=AAABBJ:q`
reproduced the shrunk case in 1 test (16 s, exit 1).

The two spec wording fixes are in, at S2-spec.md:179-186:
- (a) the `step_op` sentence now covers sent rows through R6/R1;
- (b) "a reconnect (to another calendar id or to the same one) marks the old connection replaced".

Both are correct.

(b) Seed: it differs per run, as designed. My run used seed 1653995858. The random run failed with
`hold -> cancel [lost:appointment_cancel]`: "INV-5: cancel of a live visit answered failed". This is a right-reason
engine failure: R11 says to read the database after a lost answer, and R12 says a live cancel never answers failed.

## What I verified (exit codes, times)

Gates:
- typecheck: exit 0, 16 s.
- unit (`vitest --project unit`): exit 0, 16 s, 29 files, 379 tests passed.
- lint: not rerun by me (the builder and the lead report exit 0).

The two new integration files, run one after the other on the s2 stack:

| File | Exit | Time | Result |
|---|---|---|---|
| Model | 1 | 88 s | 14 failed, 4 passed (18). The named histories fail as in review 1, each for the engine's reason. None fails on INV-7/R9, R6 or a status line. |
| Concurrency | 1 | 295 s | 10 failed, 4 passed (14) |

Concurrency tests that failed:
- (i) to (iv): all 5;
- confirm vs hold: 40P01 and busy;
- swap: busy;
- hold vs release: busy, and the release hit 40P01;
- merged move: 3 of 10 rounds;
- (vi): 9 of 10 rounds.

Concurrency tests that passed: hold vs sweep, two holds from one call, sweep vs stale-hold call, and (vii).

Total: 24 failed and 8 passed, the same count as the lead's run 1. The smoke checks vary between runs: "two holds"
failed for the builder and passed 50 of 50 for me.

(i) to (iv) alone, four runs: all five sub-tests failed in every run (exit 1 each). Failing lines: :139, :168, :187
and :202.

Reviewer probes (scratchpad, outside the repo, each exit 0):
- `timing.scratch.test.ts`: the unlocked call times for finding 2.
- `vii2.scratch.test.ts`: (vii) with both holds aged after creation, plus `pg_locks`, for finding 1.
- An earlier variant with today's set-up order. I deleted that file after running it.

Hygiene: I changed no repository file except this report. I set no GIT_* variable, did not touch the stack's
state, and spawned no agents.
