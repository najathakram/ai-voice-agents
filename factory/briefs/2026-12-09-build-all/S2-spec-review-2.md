VERDICT: FAIL

# Review 2 of `S2-spec.md` (revision 2, 259 lines; independent, read-only; fix/s2 at 51c031b)

`S:` = a line of the revised page. `M:` = `supabase/migrations/20261209000500_scheduling.sql`. I re-read the whole
page. Nothing was run.

Why FAIL: one new rule is unsound. Flag (b) and (c) apply R1 "to any row they flag" (S:114), including a row whose
write is in flight under another worker's claim. That loses a calendar event (finding 1). Two more rules depend on
things the page does not state or require, and each can end wrong:
- R10's 20 s margin depends on an unstated bound on how long begin's answer takes to arrive (finding 2).
- R11 combined with R12 tells a caller "moved" after a move that was rolled back (finding 3).

## Review 1 findings: closed or not

| R1 finding | Status | Where |
|---|---|---|
| 1 Lock order (R8) | Closed, with one gap | S:196-244. The total order, the claim table, one visit per transaction, the swap case, begin_external, the full list of breaks and the deterministic tests are all there. The gap: hold is listed as "already right" (S:228), but it is not (finding 4). |
| 2 R2 for patch | Closed | S:86, S:105-107, S:131, S:134, S:186 |
| 3 R1 window under claim lapse | Partly closed | R10 is at S:58-59 and S:120-122. Its 20 s margin rests on an unstated bound (finding 2). |
| 4 R6 busy for ever | Closed for release | S:113-115 and S:141. The flag part of the same rule opens a new hole (finding 1). |
| 5 Outcome table gaps, INV-9 | Closed | S:74, S:76, S:94-100, S:123-124, S:139. R11 as written is ambiguous (finding 3). |
| 6 Model | Mostly closed | S:22, S:146-147, S:137, S:162-194. The new `personEdit` command breaks INV-7 (finding 5), and the tick statement cannot run as described (finding 6). |
| 7 Notes | Closed | A1 S:6-7; R1 `greatest` S:56; R12 S:125; 900 ms S:184; Q3 S:253; Q5 removed; Q6 S:256 |

## Findings, most severe first

### 1. Flag (b)/(c) apply R1 under a live claim, so a window starts before the send (S:114-115). INV-1 and INV-8 break

R6 limits release's R1 to "no claim is held". The flag clause has no such limit. The flag work now runs as a
per-visit service with no claim (S:218-219), so it can run while a member's `syncVisit` holds the claim mid-step.
Here is a history that obeys every rule as written and ends wrong:

1. A confirmed visit's replacement row R (R7) is U0. Its creates have answered `no_access` (429) for 30 min. R3 keeps
   it U0, and record sets `unsettled_since` (M:1348).
2. t=0: the owner moves the visit's time. `syncVisit` claims the visit (60 s).
3. t=1: begin hands out `create`. R10 passes, with 59 s left.
4. t=2: the job's per-visit flag (c) locks the visit after begin committed. It sees R unsettled for 30 min, sets
   `needs_person`, and applies R1: `check_after = t+122`, `step_op` cleared.
5. t=5: the create is sent and times out. It will land late, at t=124. Its record answers `invalid_state` (`step_op`
   was cleared), so the outcome is discarded and the window is not extended.
6. t=123: the job begins: get, 404, `gone/absent` (outside the window). Follow (R7) opens a replacement row and
   creates a second event.
7. t=124: the first create lands. An event of ours is on a row that is gone, and it is a duplicate.

Flag (b) does the same on a connection that the database counts as dead while a step is mid-flight.

**Replace S:113-115 (the second sentence onward) with:**
> If the row has a write `step_op` and NO claim is held, release applies R1 to it and answers `busy`. Flag (b) and (c)
> apply R1 to a row they flag under the same condition. While a claim is held they leave `step_op` alone: the
> holder's record or the next begin handles it. Neither may shorten or start a window for a write that a live claim
> may still send (R10 guarantees only that sends precede the claim's lapse). Release's `busy` from one claim plus its
> window lasts at most 60 s + SETTLE.

**Add a model postcondition:**
"`jobPass`: a row whose visit's claim is held keeps its `step_op`."

**Add a targeted test:**
`race(syncVisit with create timeout-late, jobPass)` with the row's `unsettled_since` aged 31 min. After the drain the
event is on a live row.

### 2. R10's 20 s is not justified without a bound on begin's answer arriving (S:6-7, S:58-59, S:99, S:120-122)

R10 needs every send to happen before `settle_until`.
- Begin checks `settle_until - now() >= 20 s` in database time.
- The 8 s budget starts when the engine RECEIVES begin's answer.

So the rule is sound only if begin's answer arrives within 12 s of begin's `now()`. Nothing on the page bounds that
time: PostgREST queueing, a slow network or a stalled function can exceed it. Here is a history:

1. Begin commits at t0, with 20 s of the claim left.
2. The answer arrives at t0 + 15.
3. The send happens at up to t0 + 23. The claim lapsed at t0 + 20.
4. Worker W2 applies R1 at t0 + 21, so its window ends at t0 + 141.
5. The write lands at up to t0 + 143, after W2's get said 404.

"With R10 every send precedes the lapse" (S:99) is false in this history. The engine can make the bound
self-enforcing.

**Replace the second clause of R10 (S:120-122) with:**
> ...and the engine measures the begin RPC from the moment it sends the request to the moment the answer arrives. If
> that took more than 10 s it sends nothing: it records nothing, stops, and R1 handles the leftover. Otherwise the
> call budget (8 s, abort included) starts when the answer arrives, before `forConnection`. Begin's `now()` is at or
> after the request time, so every send happens at most 18 s after begin's `now()`, which is before `settle_until`.

**Add assumption A5:**
"The engine process is not paused mid-step: timers and sends run on time (serverless functions return only after
every step finishes)."

**Add tests:**
- pgTAP: begin with `settle_until = now() + 15 s` answers `wait` and changes nothing.
- Unit: a begin RPC stub that answers after 11 s leads to no provider call.

### 3. R11 with R12 tells a caller "moved" after a rolled-back move (S:123-126)

"Answered by reading `appointment_state_service`" does not say how the engine reports what it reads. Here is a
history:

1. A move to T2 hits a 40P01 backstop or a connection error, and the transaction is rolled back.
2. R11 reads the state: confirmed, T1, synced.
3. `toVisitResult` turns that into `ok: true`.
4. R12's condition (`confirmed` and `synced`) holds, so the caller hears "moved" while the visit is still at T1.

A builder following the page can ship this. The same gap applies to a lost confirm answer: the state reads `held`,
and the page does not say what to report.

Separately, a hold has no visit id until its answer arrives, so R11 cannot apply to it.

**Replace R11 with:**
> **R11** An RPC error (or a lost answer) from begin_external, begin, record or a member write is followed by one read
> of `appointment_state_service`. The engine reports success only if that state shows the request done:
> - move: staff and times equal the request;
> - confirm: confirmed (or pending_external, reported as pending);
> - cancel: cancelled;
> - keep: confirmed.
>
> Otherwise it reports `failed` with the actual status. A hold whose answer is lost is reported `failed`; the hold, if
> it committed, expires.

**Add to the `book`, `move` and `keep` postconditions:**
"`ok: true` only when R12 holds and the state shows the request done."

### 4. Hold is not "already right": its call-row lock is taken in the wrong order (S:211, S:228). INV-12

`appointment_hold_core` INSERTs the visit (M:847). The foreign key on `source_call_id` takes KEY SHARE on the call
row. Only after that does `refresh_call_booking` take `FOR UPDATE` on the same call (M:880, M:437). Taking a weak lock
and then a strong one on the same row is a lock upgrade. Two holds from the same call deadlock:

1. Both holds come from one call with no contact, so there is no step-1 lock. Each is on a different staff member, so
   the staff locks do not serialize them.
2. Each holds KEY SHARE on the call row.
3. Each then waits for `FOR UPDATE`.

The result is 40P01. It surfaces as `busy` (book.ts:79), because M:880 is outside the exception block.

The R8 order on the page is right (the call row at step 6, before the inserts at step 7). But the page tells the
builder that hold already follows it.

A related order gap: inside one hold or move, `expire_stale_holds` locks the call rows of expiring holds (through
their transitions), then the function's own call row. Two such functions can take two call rows in opposite orders.

**Replace "Already right: hold M:838" (S:228) with:**
> hold M:838 is right for the staff lock, but takes the call row in the wrong order. Its INSERT takes KEY SHARE on the
> call row before `refresh_call_booking` (M:437) takes FOR UPDATE on it. Two holds from one call with no contact then
> deadlock. Fix: `refresh_call_booking` locks the call `for no key update`, which does not conflict with KEY SHARE.
> Expire sweeps inside a hold or move refresh their calls the same way. Test: 50 rounds of two parallel holds from one
> call with no contact, on different staff: no `busy`.

### 5. INV-7 fails a correct engine once `personEdit` is in the model (S:137, S:181)

Take a confirmed visit with a converged row. A person deletes its event in Google. Nothing reads converged rows again
(M:1519, as the page notes for INV-4). So after the drain the visit has a converged current row and zero events, and
INV-7's "exactly that one event" fails. INV-4 got the exemption; INV-7 did not.

**Add to INV-7:**
"...ignoring visits whose event a person deleted or moved in Google since its row last converged."

The alternative is a rule that the drain re-reads converged rows. If the page wants that, it must add it as a rule.

### 6. `tick` cannot be the "one owner statement" the page describes (S:176-179)

There are two problems:
- **It breaks the no-overlap constraint.** The constraint is not deferrable, so a multi-row UPDATE checks each row as
  it goes. Take two back-to-back visits of one staff member, [9:00-10:00] and [10:00-11:00]. Shifting the later one back
  by 61 s first overlaps the earlier one, which has not moved yet: 23P01. Row order in an UPDATE is not controlled.
- **It cannot shift `updated_at`.** `set_updated_at` overwrites `updated_at` on every UPDATE, so it cannot be shifted
  through an UPDATE.

**Replace "one owner statement shifts back" with:**
> one owner transaction (write flags on) shifts back, visit by visit in ascending `block_start` order, ... (`updated_at`
> is not shifted; it only orders work).

### 7. Notes (not blocking)

- **L5 is true per episode only.** "Release `busy` ... at most 60 s + SETTLE" (S:115) holds for one claim plus one
  window. A row whose delete keeps timing out reopens a window on every job pass, so a person can see `busy` again and
  again. Consider: begin hands out no write for a row that has `needs_person`, or the UI says "try again in 2 minutes".
- **No R10 test is listed.** Add the pgTAP from finding 2.
- **The claims table foreign key.** If `appointment_claims` has a foreign key to `appointments`, its first INSERT takes
  KEY SHARE, which waits behind `lock_appointment`'s FOR UPDATE. Nobody waits on a claim row, so there is no cycle. But
  "touch nothing else" (S:216) is then not literally true.

## Sound now

- **The R8 total order** (S:203-214) holds for every pair on fix/s2 rewritten to follow it, apart from finding 4:
  - Hold (lead -> staff -> insert) against any visit writer: the writer's visit lock is lock-only, and the exclusion
    check does not wait on it.
  - The swap move: both staff are locked in id order.
  - begin_external: the staff lock comes before `open_event_row`.
  - Batch functions: one visit per transaction.
- **Foreign-key share locks are clear** for staff (NO KEY UPDATE), contact and lead (already held), connections
  (no-key updates, M:2327-2336), tenants and the own ledger row.
- **Customers functions** lock contact -> call (customers.sql:1063-1077, :852-872), which matches step 1 before step 6.
- **"Visit before staff" survives a staff change.** The staff id is read after the visit lock, and only a move
  changes it while holding that lock (S:207-209). No unlocked read decides a lock.
- **The claim table preserves R6's safety.** A claim taken after release's read cannot send before begin, and begin
  waits on the visit lock.
- **The patch rule** (S:86): "present only if the lookup shows the times this patch sent" has no counterexample. A
  matching lookup means the patch applied (a write applies once), or the event already showed those times, so the
  late patch is a no-op.
- **The other rules:** the R1 ordering, the reworded INV-9 (it now allows the lost-begin and the claim-lapse failures,
  and still catches F3), the corrected `book` and `release` postconditions, the added faults, the drain definition,
  and moving P19 to deterministic tests.
- **Every "today" sequence** on the page is still real on 51c031b.

## Cannot be checked without running code

- Google's late-landing bound (A1), and how long PostgREST takes to return begin's answer (finding 2).
- The Postgres lock behavior: lock upgrade (finding 4), per-row exclusion checks during a multi-row UPDATE
  (finding 6), and non-HOT re-checks. I took these from Postgres semantics; I did not run them.
- The Phonic call-ingest functions' lock order on `calls` (outside this migration).
- Whether fast-check shrinks reliably against the local stack.
