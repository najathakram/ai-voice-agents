VERDICT: DEADLOCK

# P19: `busy` in "mixed writers on one visit" (tests/integration/scheduling.test.ts:223-245)

Read-only investigation. Nothing was run against a database. Evidence comes from the code and from the CI logs.

## Evidence from CI

- Run 48510530378 (e02788a): round 5 failed. Run 48513309186 (94a1047): rounds 2 and 5 failed. All three show `expected [ 'slot_taken', 'invalid_state', …(2) ] to include 'busy'` at scheduling.test.ts:236:112.
- **Timing:** each failing round took **1021 ms, 1021 ms and 1018 ms**. Passing rounds took 16-26 ms. Postgres's default `deadlock_timeout` is 1 s, and the deadlock detector only runs after a waiter has blocked for that long. A 40001 (serialization failure) would not wait 1 s, and a lock timeout would give 55P03, which maps to `failed`, not `busy`. The ~1 s is the deadlock detector firing, so this is 40P01.
- **No 40001 possible:** nothing in `supabase/` or `src/` sets the isolation level (no `isolation`, `serializable`, `repeatable read` or `lock_timeout`). PostgREST runs at the default READ COMMITTED.

## 1. Operations in the test and the database functions they call

The test uses `newStaff(false)`, so there is no calendar. No engine path claims the visit, and every call is one RPC (`src/modules/scheduling/book.ts`):

| Writer | TS entry | DB function (supabase/migrations/20261209000500_scheduling.sql) |
|---|---|---|
| confirm | `confirmVisit` book.ts:501 | `public.appointment_confirm` :820 → `private.lock_appointment` :504 → `private.appointment_transition(...,'confirmed')` :389 |
| cancel | `cancelVisit` book.ts:850 (`needsEvent` false) | `public.appointment_cancel` :1512 → `lock_appointment` → `appointment_transition(...,'cancelled')` |
| move ×2 | `moveVisit` book.ts:673 (`pending` false) | `public.appointment_move` :1265 → `lock_appointment` → `private.lock_staff` :492 → `UPDATE appointments` |
| hold (same slot `when`, new key) | `holdVisit` book.ts:138 | `public.appointment_hold` :774 → `private.appointment_hold_core` :652 → `lock_staff` → `INSERT appointments` |

The test has no contact, lead or source call, so `lock_lead`, contacts `for update` and `refresh_call_booking` never run. `write_audit` (customers.sql:191) is a plain insert. `expire_stale_holds` finds nothing, because the hold runs 15 minutes on a future day.

## 2. Locks per function, in order

Exclusion constraint `appointments_no_overlap` (:164): `exclude using gist (tenant_id =, staff_id =, tstzrange(block_start, block_end) &&) where status in ('held','pending_external','confirmed','reconciliation_required')`.

How Postgres checks it: in `ExecInsertIndexTuples` each new index entry is inserted first and checked second. If the check finds an overlapping tuple whose inserting or deleting transaction is still running, it waits on that whole transaction (XactLockTableWait). A tuple that is only locked `FOR UPDATE` and not modified does not cause a wait. An UPDATE that changes `status` (an index-predicate column) or `updated_at` (indexed in `appointments_open_idx`) is not a HOT update, so it inserts a new gist entry and runs the exclusion check again.

- **hold** (`appointment_hold_core`):
  1. `lock_staff`: staff row `FOR NO KEY UPDATE` (:722)
  2. `expire_stale_holds`: `FOR UPDATE SKIP LOCKED`, which never waits (:612)
  3. `INSERT`: foreign-key `KEY SHARE` locks on tenants, staff and appointment_types (no conflict); unique check on the idempotency index; gist insert and **exclusion check, which waits on any running transaction that has written an overlapping row** (:732)
  4. audit insert
- **confirm** (`appointment_confirm`):
  1. `lock_appointment`: plain read, then visit row `FOR UPDATE` (:527)
  2. `appointment_transition`: visit `FOR UPDATE` again (:398), then `UPDATE status='confirmed'`. This is a new tuple that is still in the predicate, so there is a gist insert and an **exclusion check that waits on any running transaction that has written an overlapping row**
  3. audit insert
  - It **never takes `lock_staff`**.
- **cancel** (`appointment_cancel`):
  1. visit row `FOR UPDATE`
  2. `UPDATE status='cancelled'`. The new tuple is outside the predicate, so there is no gist entry and no check.
  - It never takes `lock_staff`, and it never waits on another writer's row.
- **move** (`appointment_move`):
  1. visit row `FOR UPDATE` (:1296)
  2. `lock_staff` (:1334)
  3. `expire_stale_holds`
  4. `UPDATE` with gist insert and exclusion check (:1370)
  5. audit insert
  - This follows L-017: visit, then person.

## 3. The crossing: `appointment_confirm` against `appointment_hold`

The hold serializes against other holds and moves through the staff row. Confirm changes a gist-indexed live row without the staff lock, so nothing orders it against the hold. Both writers can get their index entries in before either check runs. Each check then finds the other's uncommitted overlapping tuple and waits on the other's transaction. That is a cycle, and after 1 s the detector aborts one of them.

Interleaving (visit V is `held` at `when` for staff S):

1. C (confirm): `lock_appointment` locks V `FOR UPDATE`. `appointment_transition` runs `UPDATE V set status='confirmed'`: the old tuple gets xmax=C, the new tuple gets xmin=C, and the gist entry for the new tuple is inserted (the check has not run yet).
2. H (hold): `lock_staff(S)` is granted, because C never asks for it. H inserts its row at `when`: heap tuple xmin=H, gist entry inserted.
3. C's exclusion check finds H's overlapping tuple (xmin=H, still running) and waits on transaction H.
4. H's exclusion check finds V's old tuple (xmax=C, still running) or C's new tuple (xmin=C) and waits on transaction C.
5. After `deadlock_timeout` (1 s), 40P01:
   - If H is the victim, the `when deadlock_detected` handler at :752 returns `{"error":"busy"}`.
   - If C is the victim, the raw 40P01 goes to `toVisitResult` (book.ts:89), which returns `busy`.
   - Either way one answer is `busy` and the round takes ~1 s.

The window is the gap between each writer's gist insert and its check, which is why only a few rounds fail. Other pairs cannot cycle:

- Move and move, and move and confirm or cancel, are serialized on V's row lock.
- Move and hold are serialized on the staff row.
- Cancel's new tuple is not indexed, so cancel never waits.

Strictly this is not two row locks taken in opposite orders. One side (hold, move) orders itself with `lock_staff`. The other (confirm, and every transition into a live status) writes into the constraint's range without that lock. The `lock_staff` comment at :486-490 already describes this class of exclusion-constraint deadlock.

The same gap exists in every other `appointment_transition` call into a live status that does not take `lock_staff` first: begin_external :936, confirm_service :977, reconcile_service :1165, :1245 and :1602. On this test those paths do not run (no calendar), but with a calendar the same pairing deadlocks against a hold or a move.

## 4. Verdict: (a), a real deadlock

The fix is a consistent lock order. The code itself treats this as the thing to remove: `lock_staff` exists "so Postgres does not have to break deadlocks one second at a time", and L-017 requires one lock order everywhere. The test name says "never deadlock".

What callers do with `busy` today:

- **Server actions** (`src/modules/scheduling/actions.ts:73-79`, `withBusyRetry`): retry once after 150 ms, then return `busy`.
- **UI:** none yet. Only `actions.ts` references `confirmSlot`, `holdSlot`, `moveSlot` and `cancelSlot`. No component maps `busy` to a message.
- **Voice tool path:** none on this branch. No code calls `appointment_hold_service` or `holdVisit` outside `actions.ts` and `book.ts`.

So a retry would usually hide the deadlock, but each deadlock costs the user a 1 s stall. Under load the retry can deadlock again, and the voice path will have no retry at all. Allowing `busy` in the test would hide a defect the project's own rule forbids.

## 5. fix/s2 has the same crossing

In `../s2/supabase/migrations/20261209000500_scheduling.sql`:

- The exclusion constraint is unchanged (:153-155).
- `appointment_hold_core` still runs `lock_staff`, then `INSERT` (:838 and :849), with the same `deadlock_detected` → `busy` handler.
- `appointment_confirm` (:936-976) still runs `lock_appointment`, then `appointment_transition(...,'confirmed')` (:973) with **no `lock_staff`**.
- `appointment_transition` (:459) has no staff lock.
- `lock_staff` is called only at :838 (hold), :1740 (move) and :1878 (finish-undo).
- The ledger's `appointment_follow_ledger` (:1058) also moves visits into `confirmed`, `reconciliation_required` and `pending_external` (:1077, :1086, :1140, :1420, :1662) without `lock_staff`.

The rebuilt engine has the same crossing, and more call sites for it.

## 6. Smallest fix and a test that fails before it

**Fix:** take the person's lock inside `private.appointment_transition`, after the visit row and before the UPDATE, whenever the target status is in the constraint's predicate. This gives one order everywhere (L-017): customer, then visit row, then person.

```sql
-- in private.appointment_transition, right after the `for update` / not-found check:
if p_to in ('held', 'pending_external', 'confirmed', 'reconciliation_required') then
  perform private.lock_staff(p_tenant_id, v_row.staff_id);   -- the person last (L-017); a no-op when the caller holds it
end if;
```

- Effect on the race: C now waits on S's staff row while H holds it. H's check then sees V only row-locked (C has not modified it yet), so H does not wait and gets `slot_taken`. H commits and C proceeds. If C gets the staff row first, H queues on it. There is no cycle.
- Callers that already hold `lock_staff` (move, finish-undo, resolve_found :1030) re-take a lock they own, which is harmless.
- `expire_stale_holds` transitions to `expired` (not live), so it takes no extra lock.
- Smaller alternative that only fixes this test: add `perform private.lock_staff(p_tenant_id, v_row.staff_id);` before :857 in `appointment_confirm`. This leaves the `_service` paths exposed.
- Apply the same change to s2's `appointment_transition` (:459).
- Record it as a lesson or guard under L-017: "a write that puts a row into an exclusion constraint's range takes the person lock, after the visit."

**Test that fails before the fix**, in `tests/integration/scheduling.test.ts`, inside "the overlap protection holds under a race":

1. **Deterministic lock-order test.** The deadlock window is inside the executor, between the gist insert and the check, so no SQL hook can pause a writer there without changing product code. Instead, assert the order that removes the cycle:
   - Hold a visit V for a fresh staff S.
   - In the background, run `begin; select 1 from staff where id=S for no key update; select pg_sleep(2); commit;` in its own psql. Use `docker exec ... psql` like `tests/support/owner-sql.ts`, but spawned without blocking.
   - Start `confirmVisit(V)` without awaiting it.
   - Poll `pg_stat_activity` for up to 1.5 s for a backend with `wait_event_type = 'Lock'` whose query mentions `appointment_confirm`.
   - Expect it to be found, and expect `confirmVisit` to resolve `confirmed` after the blocker commits.
   - Before the fix, confirm never waits on the staff row: it returns in ~20 ms and the poll finds nothing, so the test fails. After the fix it passes every time.
2. **Parallel repro.** Run 50 rounds of only `Promise.all([confirmVisit(V), holdVisit(same S, same when, new key)])`. Assert:
   - no result is `busy`;
   - each round takes under 900 ms (a 40P01 costs ~1000 ms because of `deadlock_timeout`);
   - confirm is ok or `invalid_state`, and hold is `slot_taken`.
   Before the fix this should fail within a few runs (2-3 of 15 mixed rounds failed in CI). After the fix it should never fail.
3. Leave the existing mixed-writer assertion unchanged. `busy` stays disallowed.
