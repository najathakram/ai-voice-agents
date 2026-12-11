VERDICT: FAIL

# Review 3 of `S2-spec.md` (revision 3, 289 lines; independent, read-only; fix/s2 at 51c031b)

`S:` = a line of the page. `M:` = `supabase/migrations/20261209000500_scheduling.sql`. `C:` = `20261209000400_customers.sql`.
I formed this view before reading reviews 1 and 2. Nothing was run.

Why FAIL: one safety rule is unsound. "Converged" ignores a write `step_op`, so a leftover patch can be hidden
for good and a caller is told "moved" on a false `synced` (finding 1). The model contradicts itself on what `ok`
means for a move, so it rejects a correct engine (finding 2). L4 contradicts itself in a case the drain reaches
(finding 3). Two deadlocks remain under the stated order (findings 4 and 5).

## Findings, most severe first

### 1. "Converged" ignores a write `step_op`: a revert hides a leftover patch for ever (S:18, S:65-66, S:111, S:148-149, S:158)

R1 runs only in begin, release and flag (b)/(c). The job only begins rows that are not converged, or that have
`needs_person` (`due_service`, M:1519). Flag (c) only takes rows with `unsettled_since` set, and flag (b) only
takes rows on dead connections. Converged (S:18, M:509-522) does not look at `step_op`. So a row that holds a
leftover patch, and whose visit times go back to the row's seen times, is never begun again. Here is a history
that obeys every rule:

1. Book A at T1. The row is E, seen T1, synced.
2. Move to T2 with faults: patch timeout-late, record never lands. `step_op = 'patch'` stays (S:100-101).
3. Move back to T1 (Undo). The move commits, but its answer is lost or the RPC errors. R11 reads the state:
   confirmed, T1. `calendar` is `synced`, because the row is E with seen T1 = visit T1, so it counts as converged.
   R12 holds, and the caller is told "moved". No `syncVisit` runs, because `thenSync` runs only on an ok answer
   (book.ts:339). The same happens when the Undo's `withClaim` loses the claim to a job adopt pass on another row
   of the visit: adopt never calls begin.
4. jobPass: `due_service` skips the row (converged). Flags (b) and (c) skip it too (connection healthy,
   `unsettled_since` null).
5. tick: the late patch lands. Google shows T2. The database still says converged at T1, and that never changes,
   even after the drain.

INV-4 breaks after the drain in two ways: a write `step_op` remains, and a converged row does not match the
calendar. R12 has told a caller "moved" without proof. The page's INV-4 example (S:158) is fixed only when a
begin happens to run after the Undo.

**Replace S:18 with:**
> - **live**: state unknown or exists. **converged**: no write `step_op`, and either wanted, exists and seen times =
>   visit times, or not wanted and not live. A row with a write `step_op` is never converged: it reads `syncing`,
>   `calendar_events_due_service` returns it (subject only to `check_after` and a dead connection, which flag (b)
>   handles), and begin's R1 runs on it. Today `calendar_event_converged` (M:509-522) ignores `step_op`.

**Add to the INV-4 "today" cell:** "Also, after R1: the same history with the Undo's answer lost, or its claim
busy: nothing begins the converged row again (M:1519)."

**Add to the faults (S:215-219):** "member write answer lost (the RPC commits, the client gets a network error)".

### 2. The model's `ok` contradicts the `move` postcondition and rejects a correct engine (S:192 against S:195, S:148-150)

S:192 says "`ok: true` ... only when R11 and R12 hold". R12 requires `status = confirmed` and `calendar` synced
or none. S:195 says a `move` of a held or confirmed visit answers ok. That gives two contradictions:

- **A move of a held visit.** The status is held, so R12 cannot hold, yet S:195 says ok.
- **A confirmed move whose patch timed out.** The calendar is `syncing`. A move is final at once (brief 3 decision
  2, book.ts:382), and the engine answers `ok: true, pending: true`. S:192 rejects that answer. INV-3 (S:157) still
  counts it as accepted.

Keep after rr has the same gap: the replacement row is usually still syncing.

Two builders will diverge here. One makes the engine answer ok:false for a move it accepted. The other writes a
model that fails today's correct behavior.

**Replace S:192 with:**
> For `book`, `move` and `keep`, `ok: true` means the database accepted the request (for a lost answer: the R11
> read shows it done). The answer's status, staff, times and `calendar` equal the database's at the end of the
> command. The model derives what a caller may be told: "booked"/"moved" only if ok, status confirmed and
> `calendar` synced or none (R12); ok with `calendar` syncing is "pending"; ok on a held visit is "held". `book`
> answers ok only with status confirmed (pending_external is `calendar_unavailable`, as visitState does today).

### 3. L4 contradicts itself in a case the drain reaches (S:176-178)

L4 lists "a confirmed/finished visit's current row is gone/never_sent" as an ask. Then it says "Never for a row
where nothing was sent". A never_sent row is exactly a row where nothing was sent. That case is reachable after
the drain, and it is the page's own L3 path (S:173-174):

1. The connection is dead in the database.
2. Keep (R4) opens a row on the same connection, because `staff_calendar` still returns an `error` or unavailable
   connection.
3. Begin concludes never_sent.
4. M:536 shows `needs_person`.

Flag (c) also flags a U0 row that has answered `no_access` for 30 minutes, because R3 clears `sent_at` and record
sets `unsettled_since` (M:1348).

A model that checks the last sentence fails a correct engine.

**Replace S:176-178 with:**
> - L4 a person is asked exactly when: the visit is rr; a live row has needs_person; or a confirmed/finished
>   visit's current row is gone/refused or gone/never_sent. A live row gets needs_person only from: flag (b) on a
>   row with `sent_at` set, flag (c) (30 min unsettled, sent or not), or a refused patch or delete. Flag (b) never
>   flags a row with `sent_at` null; it concludes never_sent (after R3 a `no_access` create counts as not sent).
>   Every ask has a one-step exit (INV-11).

### 4. The hold sweep is exempted from the call-row pass, and that is a deadlock (S:254-255 against S:240-241)

S:254-255 says: "Expire sweeps keep `skip locked` and move visits out of range only, which never waits on a
peer." That is false. `appointments_expire_holds_service` (M:1908-1918) expires up to 500 holds in one
transaction. Each `appointment_transition` (M:485-486) locks that hold's call row as soon as the hold is expired
(M:437). So the sweep takes call rows in visit id order, interleaved with its visit locks. Step 6 makes every other
function take its call rows in call id order, last. Here is a cycle:

1. Call C_own has a stale hold H0 and the visit V that P holds. Call C_x has two stale holds, Hx on staff S and Hy.
   C_x < C_own.
2. Sweep: skip-locks H0, expires it, and locks C_own.
3. P, a new hold from C_own on S: staff S, then expire step 5 skip-locks Hx, insert. Then the call pass: it locks
   C_x, then waits on C_own.
4. Sweep: skip-locks Hy, expires it, and waits on C_x.

That is 40P01, and the hold answers `busy`. INV-12 breaks.

The page also never says that `appointment_transition` must stop locking the call itself. Without that, step 6
cannot be met by any caller that expires holds.

**Replace S:254-255 with:**
> `appointment_transition` no longer touches the call row; each caller collects the calls of every visit it changed
> and runs `refresh_call_booking` (`for no key update`) once per call, in call id order, as its last lock step (6).
> The sweep does the same: it expires its batch with `skip locked`, then refreshes the collected calls in one
> id-ordered pass. Visits it skipped are left to the next run. It waits on peers only in that pass, after which no
> function waits on a visit, staff or contact.

**Add a deterministic test (v):** 50 rounds of the hold sweep against a hold from a call that has a stale hold: no
`busy`, no 40P01.

### 5. A visit's contact may differ from its lead's contact; step 7 then locks a contact after the lead (S:233, S:241)

After `contact_merge`, a lead moves to the surviving contact (C:873). Its visits keep `contact_id` = the merged-away
contact. `lock_appointment` locks the lead's current contact and the lead (M:639 via C:238-239). It never locks the
visit's own `contact_id`.

`appointment_booked_effects`, `appointment_move` and `appointment_cancel_core` then call `add_event(visit.contact_id, ...)`
(M:761, :1775, :1810). That INSERTs into `contact_events`, which takes KEY SHARE on the contact, and UPDATEs the
contact (C:211-214), late, after the visit, staff and call locks.

Take K_from < K_into, a visit V with `contact_id` K_from and lead L, where L's contact is K_into. Two transactions
run at once:

- **`contact_unmerge(K_from)`** (C:929-930) locks K_from, then waits on K_into.
- **T, any write of V** that adds history (a move, a cancel, a confirm through follow) holds K_into and L (from
  `lock_lead`), V, S and the call. It then asks for K_from.

That is a deadlock. Step 1 ("at most one") does not cover it.

**Replace step 1 (S:233) with:**
> 1. contacts, in contact id order: the lead's current contact and, if it differs, the visit's own `contact_id`
>    (they differ after a merge); then the lead (`lock_lead` re-checks its contact). A function writes history or
>    updates only contacts it locked here.

**Add:** a deterministic test: a merged visit's move against `contact_unmerge`, with the blocker holding K_from.

### 6. Minor (not blocking on their own)

- **S:221: F1 shrinks to 2 commands, not 3.** INV-8 is checked after every command. On 39c5146 the jobPass
  concludes gone/absent while the model still holds the late create, so `book; jobPass` already fails INV-8. Write
  "F1 in 2 commands (INV-8 at the jobPass; INV-1 after a tick)". Otherwise a builder asserts a length the shrinker
  beats.
- **S:132-133: R9 says "an in-range ... visit" and "no live connection".** Held is in range and never has a current
  row. "Live" is defined for rows (S:18), not connections. **Replace R9 with:** "a pending_external visit always has
  a current row; a confirmed, rr, completed or no_show visit has `current_event` null only if `staff_calendar` found
  no connection when it was confirmed or last moved, or a person released its current row."
- **S:80: token `unknown` -> no_access needs an adapter change the page does not list.** calendar.ts:109 returns
  `{kind:'unknown'}`, which is the same shape as a 5xx after a send. Under R2 the engine can only map it to
  `timed_out`. That is safe, but it gives a false failure, and it is not what S:80 says. **Add:** "the adapter marks
  a token-source failure (`{kind:'unavailable'}` or `unknown` with `beforeSend: true`) so the engine can tell it
  from a sent request".
- **S:246: the outside-functions sentence forbids what `contact_merge` does (contacts -> calls -> leads, C:872-873).**
  That is safe, because merge holds the contact first. **Write:** "after a call row, never lock a visit or staff, or a
  lead or contact it did not lock before the call".
- **S:232: "one total order for every lock" omits some locks:**
  - connection rows (`for no key update`: save, rotate, refresh, status, M:2336, :2374, :2441, :2552);
  - staff/settings rows (staff then connection; no visit after);
  - the claim and the job lease (own transaction).

  None cycles, but list them so the order is total.
- **S:24 / S:220: the drain's "up to 6 job runs" is a guess.** The job caps 12 rows per run, and an R7 chain takes 2
  runs per row. **Write:** "the job runs every 3 minutes until a run steps no row, at most 12 runs; more is a
  failure (L2)."
- **S:219: the claim-lapse fault never stresses R1's arithmetic.** It moves the claim's `until`, not `step_until`,
  so the window starts from the original `until`. The model cannot tell a `step_until` taken from the claim from
  one taken from begin's `now()`, because locally begin and send are milliseconds apart. Keep the R10 pgTAP and
  unit tests as the guard, and say so.

## Review 1 and review 2: closed or not

| Finding | Status | Where |
|---|---|---|
| R1-1 lock order (transition-only lock, begin_external, claim, swap, flag batch) | Closed | S:232-264, S:272-277 |
| R1-2 R2 for patch; 5xx-late create | Closed | S:90, S:112-114, S:155, S:216 |
| R1-3 window under claim lapse (R10) | Closed | S:134-141; the arithmetic is checked below |
| R1-4 release busy for ever | Closed | S:120-129 |
| R1-5 outcome gaps, INV-9, 409 lookup error | Closed | S:78, S:98-102, S:163. Token `unknown`: see finding 6 |
| R1-6 model (book rr, release, tick, faults, P19, INV-10, drain, rr in L2) | Closed | S:192-223, S:170-171 |
| R1-7 notes (A1, greatest, R12, 900 ms) | Closed | S:6-7, S:59, S:148, S:214 |
| R2-1 flag R1 under a live claim | Closed | S:123-126, S:203, S:213-214 |
| R2-2 R10 needs a bound on begin's answer | Closed | S:135-141, A5 (S:9-10) |
| R2-3 R11/R12 "moved" after a rollback | Closed in R11 | Its model line (S:192) causes finding 2 |
| R2-4 hold call-row upgrade | Closed | S:240-242, S:259-262, S:198. The sweep: see finding 4 |
| R2-5 INV-7 and personEdit | Closed | S:161 |
| R2-6 tick | Closed | S:205-209 |
| R2-7 notes (L5 busy, R10 test, claim FK) | Closed | R13 at S:127-129, S:140-141, S:248-250 |

Findings 1, 3, 4 and 5 are new: neither earlier review raised them. Finding 2 follows from adopting review 2's
suggested postcondition as written.

## Verified as sound

- **R10 arithmetic against the code.**
  - The budget is 8 s (resolver.ts:8). It wraps the whole adapter call, and its abort fires at the deadline
    (provider.ts:123-141).
  - The adapter checks the abort before every send: after a token fetch, a 401 refresh and a rate-limit sleep
    (calendar.ts:107, :111).
  - A write is never retried after a 5xx or a timeout. The post-5xx/409 lookup is a read.
  - SETTLE is 120 s (M:1327). The claim is 60 s (book.ts:156).
  - So begin's `now()` <= request time, the answer arrives by `now()` + 10 s, every send happens by `now()` + 18 s,
    and `now()` + 18 s < `until` = `step_until`.
- **R1 timing.** R1 is applied only by someone who runs after the old claim lapsed or after its holder released it,
  and a holder releases only after its send. So `step_until` + SETTLE always covers the landing, and
  `greatest(...)` keeps INV-6.
- **R2, R3, INV-9.** A row gets a second create only through R3, after the only create handed out answered
  `no_access`, and that answer is produced only when every attempt was answered 401 or 429, or nothing was sent
  (calendar.ts:138-155).
- **R6, R13, INV-10.** A holder's record must commit before `step_until`, so its `timed_out` window ends by
  `retry_at`. The visit lock serializes begin and release. Gets never move `check_after`.
- **Flag (b)/(c) under a live claim.** They only set `needs_person`. A U0 row under a live claim has no create in
  flight, because begin stamps `sent_at` and `step_op` in one transaction under the visit lock.
- **Exclusion waits under R8.** With every visit writer under its staff lock, the only transaction an exclusion
  check can wait on without a staff lock is the sweep. The sweep never enters an exclusion check itself (it moves
  visits out of range).
- **Other lock-order cases.**
  - A hold with no visit row.
  - A swap move between two people (both staff in id order).
  - The staff id read after the visit lock.
  - The claim table (its KEY SHARE waits only behind a visit lock, and nobody waits on it).
  - KEY SHARE against NO KEY UPDATE on calls, staff and connections.
  - The status update of a connection is not a key update (partial unique index).
- **Today's sequences.** F1, the 5xx-late create, both INV-4 patch sequences, F3, F2 (INV-11 and L3), the R7
  `syncing`-for-ever case, INV-10 and P19 are all real on 51c031b. The model's faults and commands reach each of
  them in sequence.
- **INV-7's person-edit exemption** gives no false pass. A row that converges again after the edit is checked
  again.
- **The ascending `block_start` order of tick** never meets the non-deferrable exclusion check.

## Cannot be settled without running code (checks for the model tests, not page failures)

- **Postgres behavior:**
  - whether a `for update skip locked` cursor locks as it fetches (finding 4's interleaving);
  - the KEY SHARE against FOR UPDATE wait on `contact_events` inserts (finding 5);
  - the non-HOT exclusion re-check on a `current_event` update.
- **The drain's run count** for the longest generated sequences (finding 6).
- **A connection that is dead only by unavailability never recovers through the engine.** Nothing calls the
  provider on a dead connection (M:1520, begin's dead branch), so only a slot search's freeBusy or a reconnect
  clears it. After the drain such a person's visits read `needs_person`, and new bookings go to rr. The model
  should assert this explicitly, and the lead should decide whether it is acceptable.
- **Whether moving the call refresh out of `appointment_transition` changes any call disposition.** Today the
  refresh reads the new status inside the transition.
- **Google facts:** A1, A3, and whether a late patch on a deleted event can bring it back (calendar.ts:21 marks
  this unknown; S:88 assumes it cannot).
- **How stable fast-check's shrinking is** against the local stack.
