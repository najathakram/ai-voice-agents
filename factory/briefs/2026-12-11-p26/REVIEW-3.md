# P26 review 3: re-review of fix round 2 (7a47c56) for M1-R (HIGH risk: scheduling, database)

Reviewer: Opus, read-only. Worktree `.claude/worktrees/s2`, HEAD 7a47c56. Unit: `corepack pnpm exec vitest run
tests/unit/scheduling-plan.test.ts tests/unit/scheduling-reconcile-errors.test.ts` exit 0, 23 of 23. Integration,
property and pgTAP not run (CI). CI run 48781504569 on fix/s2 was in progress when this was written. A green run on
7a47c56 is a merge condition.

## Verdict: PASS (0 blockers, 0 majors)

M1-R is closed in two ways. The trigger stops a stranded copy from staying the current generation. The planner stops
an older generation from waiting forever while the visit has no calendar. Each new test fails on the old code. The new
destructive path is no wider than the current-generation rule that already existed, and it keeps B1's fail-closed reads.

## M1-R closed: each test fails on the old code (traced)

- **Integration test, "a create that timed out but was applied at Bob, then Carol, then Dave"** (`scheduling-reconcile.test.ts`).
  - Old code (781c2af): the step to Carol leaves gen 1 with `synced_version` null, so the step to Dave takes no new generation, and Dave's create writes gen 1.
  - Bob's gen 1 is then the current generation on a calendar that is not the visit's, which `sync.ts:133` plans as `none` forever. The result is `{alice: 0, bob: 1, dave: 1}`, so the test fails.
  - New code: the step to Dave takes gen 2. Bob's gen 1 is an older generation, and it is deleted once Dave's copy is synced.
  - The precondition assert (an event exists on Bob) rules out a vacuous pass.
- **Unit test, "no calendar wants no copy"**: the old planner gives `["none", "delete"]`, so the test fails.
- **pgTAP `mvn` `1/2/-/-` and `mvh` `0/2/-/-`**: the old trigger gives `0/2/-/-` for `mvn`, so the test fails. The held control shows the bump is not unconditional.
- **The planner change closes a second phantom.** Path: Alice (gen 0, synced) -> Bob (gen 1) -> Carol, then the visit stays with Carol. Alice's gen 0 is an older generation, and the old rule (`calendarId !== null && synced`) planned `none` for it forever. The new rule deletes it on the next pass.

## The new destructive path (`sync.ts:125`: older generation, visit with no calendar -> delete)

- **Never the visit's current event.** The rule applies only to `parsed.gen < visit.gen`, and generations only go up (INV-6). A stale row read cannot make an older generation current again.
  - The fix also narrows the race in the current-generation rule that already existed. Before, a visit read as having no calendar could regain one with the same generation. Now every non-held null -> connection change takes a new generation, so the copy that was current at the read can never be current again.
  - The exception is generation 255 (see the first minor).
- **Never an event on a calendar we cannot write to.** The delete goes only through the connection whose listing showed the event (`ctx`).
  - An id reaches the plan only if it parses as one of our visits, the visit was loaded with `.eq("tenant_id")`, and any tenant stamp on the event matches.
  - A Google "change calendar" keeps the id, but that event is still ours, and the existing current-generation rule already deletes it the same way.
- **Never another visit's or another tenant's event.** The visit uuid is encoded in the event id. Another tenant's visit does not load, so it gets `none`. A foreign stamp gets `none`.
- **Never on a failed or partial read (B1).**
  - `calendarId` is null only when the row's own `calendar_connection_id` is null (`sync.ts:552`).
  - A connection missing from the answer leaves the visit out, any read error ends the pass with no writes, and an incomplete listing gives `none`.
  - The FK has no `ON DELETE`, and nothing in 0700 sets the column to null, so null comes only from a move to a person with no usable calendar. "No copy anywhere" is then the intended state, the same rule that already governs the current generation.
  - A `mine` read cut off at the row cap loses only probes, because every listed event's visit is loaded through the fail-closed `named` chunks.
- **What the rule gives up.** For a visit with no calendar, it drops "keep the old copy until the new one is synced". That protection (F2/INV-11) exists for a move to a calendar that is down. A visit with no calendar has no new copy to wait for, so keeping the old one would only leave a phantom on someone else's free/busy.

## INV-7b (strong enough for the M1-R class)

- **It catches the phantom.** The M1-R end state is a confirmed visit, synced on Dave, with no ask. INV-7b checks that visit and fails on Bob's gen 1, because Bob's calendar is still connected (in `env.connIds`). It also catches the second phantom (a confirmed visit with no calendar and an older copy on a connected calendar).
- **The deterministic proof is the integration test.** The property profiles reach the M1-R sequence only by chance (P7: moveCal, moveNone and unknown_after_apply). The invariant can detect the state, but a given seed may never produce it.
- **Accepted exclusions.** It skips confirmed visits that are not yet synced, asked visits, completed, no_show and reconciliation_required visits, and calendars whose connection is gone. The exclusions are reasonable for "after the drain". Adding completed and no_show to the checked statuses would cost nothing (minor).

## Minors

- **Generation 255 edge.** A visit at gen 255 that goes null -> connection is set `refused` with no bump. A pass that read the row while it had no calendar can then delete gen 255 on the calendar the visit just returned to. This needs about 255 calendar changes, and `refused` already puts it in front of a person. Note it, or recheck the row's connection before a null-rule delete.
- **Reconnect does not pick up visits with no calendar.** Reconnect (0700 ~1235) re-points only visits that already have a connection. A person who first connects a calendar never gets their confirmed visits that have none, which already happened before this round. It is not destructive, but it is a product gap to record.
- **INV-7b could also check completed and no_show visits**, which are live states that keep their event.
- **Fixed.** REVIEW-2's L-048 citation (`sync.ts:507`) and the 404-after-409 visit-only charge are both fixed.
