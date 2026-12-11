# P26 review 2: independent adversarial re-review of fix round 1 (HIGH risk: scheduling, database)

Reviewer: Opus, read-only. Branch `fix/s2`, worktree `.claude/worktrees/s2`, HEAD 781c2af (merge of main after ec40699).
Scope: `git show ec40699`. Inputs: REVIEW-1.md, the fix diff, `sync.ts`, `reconcile.ts`, 0700 trigger / note / due / move
functions, `tests/support/confirm-proof.ts`, `tests/support/fake-calendar.ts`, the property file, CI run 48761568952
(`gh run view --log-failed`, head 3c1535d). Unit: `corepack pnpm exec vitest run tests/unit/scheduling-reconcile-errors.test.ts
tests/unit/scheduling-plan.test.ts` exit 0, 22 of 22. Integration, property and pgTAP not run (CI, per brief); the fix commit
has no CI run yet.

## Verdict: FAIL (0 blockers, 1 major)

B1 and M2 are closed and their tests are red on the old code. The INV-2 proof change and the pgTAP change are legitimate
(evidence below). M1 is closed for the path review 1 named, but the fix keys "a copy may exist" on `synced_version`, and
a sibling path with an unrecorded copy still leaves a permanent stray event on another person's calendar that no
invariant sees.

## Major

**M1-R. A copy that exists but was never recorded still strands its event when a visit moves through a person without a
calendar.** `supabase/migrations/20261211000700_scheduling_sync.sql:112` bumps the generation on null -> non-null only when
`old.synced_version is not null`. Path: confirmed visit on Alice (gen 0, synced) -> move to Bob (gen 1, `synced_version`
null) -> Bob's create of gen 1 times out but applies (`unknown_after_apply`; the timeout also puts Bob's connection in
backoff, so no pass lists Bob's calendar for at least 1 minute) -> move to Carol (no calendar; gen stays 1, synced null) ->
move to Dave within that window. No bump, so Dave gets gen 1. On Bob's calendar the planner sees the current generation of
a visit whose calendar is Dave's: `sync.ts:133` plans `none`, and nothing else ever deletes a current-generation event. Bob
keeps a phantom booking forever, and it blocks his free/busy. Alice's gen 0 is cleaned (older generation). Not a
regression (pre-fix code did the same), but it is the class M1 asked to close, and the fix comment states the wrong
premise ("Otherwise `synced_version` would claim an event...": the stranded copy is the case where `synced_version` claims
nothing).
Fix direction: bump on every null -> non-null connection change (drop the `synced_version` condition; a visit that never
had a copy spends one generation, which is harmless below 255), and update the pgTAP `mvn` expectation at
`005_scheduling.test.sql:1138`. Failing test needed (`scheduling-reconcile.test.ts`): Alice -> Bob with `failNext("create",
"unknown_after_apply")` -> Carol -> Dave, no pass between: after 10 minutes, 0 events on Bob's and Alice's calendars, 1 on
Dave's.
Coverage gap behind it: the property suite cannot see this class. INV-7 (`scheduling-ledger.property.test.ts:357`) counts
events only on the visit's current calendar, and no invariant says a `removed_in_google` card follows a person's delete.
Add INV-7b: after the drain no visit has an event on any calendar other than its current one (P7 already mixes moveCal,
moveNone and unknown_after_apply).

## Claim 1: INV-2 proof change (legitimate, not weakened)

- The CI failures were a checker race, not an engine defect. Both failing trails begin with `personDeletes` (seed 1003:
  `personDeletes,moveSame,...`; seed 1006: `personDeletes,cancel,...`), and the failing visit is the run's first one. The old
  loop did not await the first visit's proof check before action 0 (the `await` at property file :310 is new). The
  `personDeletes` branch has no `await` before `env.fake.remove`, while the old check awaited two database reads before it
  read the live calendar. So whenever action 0 deletes the first event, the old check fails every time.
- The new check copies the calendar in the same tick the record function's answer arrives (`confirm-proof.ts`), which is
  the earliest moment after the confirm can be seen. For the owner rule ("confirmed only after the real write succeeded; the
  engine never confirms an event it did not write") it is at least as strict as the old check. A confirm recorded before
  the write, or from a stale listing taken before a person's delete, has no event in the copy and still fails. Against a
  write that lands just after the confirm, it is stricter than the old live read, which could have seen the late event.
- The only thing it no longer catches is an event that existed at the confirm and vanished during the same step's two
  database reads. That is a different property (engine deleting its own current copy). The old check caught it only
  inside a millisecond-scale window, and INV-7b above is the right guard.
- Key format checked: `hexOf(id) + gen.toString(16).padStart(2,"0")` equals `w.eventId` and `eventIdFor`. The snapshot is keyed
  by the fake's store key, which is `scopedCalendarId`, the same as the lookup. The new integration test removes the event
  synchronously after the answer (proven red for the old check, and `removed === 1` rules out a vacuous pass). The
  control proves a confirm with no event is still reported.

## Claim 2: pgTAP "a waiting visit is due on every run" (legitimate spec change)

The old expectation encoded the M2 defect: a visit that keeps failing stays at the head of the due list. Now `note` sets
`next_sync_at = now() + least(2^least(attempts,10), 10) min` (old `sync_attempts` on the right-hand side, so 1, 2, 4, 8,
then 10 minutes). That is bounded at 10 minutes, so no visit waits forever. Any change (trigger :130-131) or success
(record :840, :851, :876) nulls it, and only a failure sets it. `calendar_sync_due_service` filters it (:957), so a waiting
visit no longer takes the limit from healthy ones. The replacement asserts both halves: not due while waiting, due once
the wait has passed. The new M2 block also proves the refused visit is out while its sibling on the same connection is in.

## Fix verification (each red on the old code, traced)

- B1: old `conns.data ?? []` with an error makes `calOf` empty and gives `calendarId` null, which plans a delete. So the new
  test sees 1 delete (red). Missing-connection twin: `calOf.get` is undefined, so null, so delete (red). Failed visits read:
  old code had 0 writes and 0 errors, so `errors >= 1` is red. The controls (a row-level null still deletes; in-step
  visit, no write) rule out a vacuous stub. A truncated `mine` read now counts an error but still acts, which is safe
  because every listed event's visit is loaded through the `named` chunks and only probes are lost.
- M1: pgTAP `mv` expects `1/3/-/-` (old gave `0/3/1/-`). Both integration cases would hit the patch 404 and then
  `removed_in_google` on the old code.
- M2: the old `note` charged the connection, so `sync_backoff_until` is not null and `next_sync_at` is null (red at both
  first asserts).

## Minors

- `sync.ts:507`: the comment cites L-019 for fail-closed. The rule is L-048.
- `sync.ts:352`: a plain 404 after a 409 (not a cancelled stub) still charges the connection's backoff. It is transient by
  contract, but one visit stuck there would hold its connection again (the M2 shape). Make it visit-only.
- `sync.ts:262`: a 403 `forbiddenForNonOrganizer`, or writer access lost, is a `failed` outcome, so it is treated as
  visit-only. A calendar-wide permission loss then never backs off the connection. Each visit retries on its own clock of at
  most 10 minutes, which is acceptable. Note it on the card or in the contracts.
- `tests/support/confirm-proof.ts:32`: with the snapshot in place, the early return on "the visit moved on" is no longer
  needed. Inside one action (`jobWithMove`) it can skip a real confirm-without-event. Compare the copy with the answer's own
  `gen`, `connection_id` and `starts_at`. Also compare `ends_at` ("with its times").
- The commit message ties L-048 to the INV-2 change. The harness lesson (an asynchronous invariant check copies what it
  observes in the same tick, and checks drain before the next step) is recorded nowhere.
- L-048 (`.claude/lessons/LESSONS.md:221-225`) is accurate for B1 and distinct from L-019. The digest line matches. The
  archive of L-029 is whole and verbatim, and there are 40 active entries (at cap).
