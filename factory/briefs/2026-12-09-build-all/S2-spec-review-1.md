VERDICT: FAIL

# Review 1 of `S2-spec.md` (independent, read-only; fix/s2 at 51c031b; engine identical to 39c5146, checked by `git diff --stat`)

`M:` = `supabase/migrations/20261209000500_scheduling.sql`. `S:` = a line of `S2-spec.md`. Nothing was run. Every claim
below comes from reading the code.

Why FAIL: three safety rules are unsound as written. A builder who follows them exactly still ends with a
40P01, a calendar showing times the database calls converged, or a late write landing after a window that was
supposed to cover it. R8 (finding 1), R2 (finding 2) and R1 with Q5 (finding 3) each have a counterexample. The
model in section 6 also cannot reach two of them.

## Findings, most severe first

### 1. R8 / section 7 is incomplete, and its "simplest place" adds a new deadlock (S:110, S:174-198)

The page follows the P19 finding: put the staff lock in `appointment_transition`. But `private.set_updated_at`
(tenancy.sql:36) runs on every UPDATE of `appointments`, and `updated_at` is indexed (`appointments_open_idx`, M:159).
So every UPDATE of a visit is non-HOT. It re-inserts the gist entry and re-runs the exclusion check whenever the new
tuple is in the range. The FINDING says this itself (section 2), but the page only applies it to transitions.
Four counterexamples hold under R8 as written:

- **a. begin_external, a wide window that R8 creates.** `appointment_begin_external_service` calls `open_event_row`
  (M:1136), which UPDATEs `current_event` on the held visit V (M:1051). Only then does it call
  `appointment_transition` (M:1140). With the lock inside the transition, this happens:
  1. B (begin_external) modifies V, so V's old tuple gets xmax=B.
  2. H (a hold on the same staff S and an overlapping slot) takes `lock_staff(S)` and INSERTs. Its exclusion check
     finds V's tuple with xmax=B still running, so H waits on B.
  3. B reaches the transition and asks for `lock_staff(S)`, so B waits on H.

  That is a deadlock. The window is H's whole transaction after its staff lock, not the narrow gist window of P19.
  Today's code only has the narrow window here, so this fix makes `race(confirm, hold)` on a staff member who has a
  calendar worse.
- **b. Other writers into the range that are not on the page's list:**
  - the claim UPDATE (M:995) and its release (M:1009). These run on every `confirmVisit`, `syncVisit` and job step;
  - `calendar_event_release` (M:1619, `current_event := null` on a confirmed or rr visit);
  - follow's replacement `open_event_row` (M:1092, confirmed).

  Each modifies an in-range visit without the staff lock. Each has the same narrow crossing with a hold as P19: both
  sides insert their gist entries, then each check waits on the other.
- **c. Swapping two visits between two people deadlocks.** M1 moves V1 from Alice@T to Bob@T. M2 moves V2 from Bob@T
  to Alice@T. Move locks only the NEW staff (M:1740), so M1 holds Bob and M2 holds Alice. Each heap-updates its own
  row, which marks its OLD tuple in the other person's range. Each new-tuple check then finds the other's old tuple
  with xmax set and waits on it: 40P01. Visit-then-staff does not prevent this, because each mover modifies a tuple in
  a range whose lock it does not hold.
- **d. "Skips a locked visit" (S:181-183) is not enough.** `lock_appointment` takes the lead or contact lock first
  (M:639-641) and blocks while doing so.
  1. The flag service holds staff S1 (from V1's transition, once R8 is in) and V1's call row (from
     `refresh_call_booking`, M:437).
  2. It moves on to V2 and blocks on `lock_lead(L2)`.
  3. A hold that already holds L2 waits on `lock_staff(S1)`. That is a cycle.

  A builder who reads "skip locked" as applying to the visit row only will keep this cycle.
- **e. The model cannot find a-c.** The race list (S:164) has confirm vs hold, move vs job, cancel vs job and release
  vs job. It has no hold vs job (claim or record), no move vs move, and no hold vs release.

Verified as fine: the hold order (lead -> staff -> insert, M:820-849) is consistent with visit -> staff. Hold's
`expire_stale_holds` only takes `skip locked` (M:728). Cancel, expire, fail and finish leave the range, so they never
wait after modifying. Their call-row lock (M:437) cannot cycle with an inserter, because an insert's foreign-key
KEY SHARE is taken by the AFTER trigger, after its exclusion check. Nothing else conflicts: there are no advisory
locks (grep), `lock_staff` uses `for no key update` against KEY SHARE, and connection saves are no-key updates
(M:2327-2336).

**Replace S:174-189 (keep the P19 ruling paragraph S:191-198, but change its test list as shown below) with:**

> **R8 lock order**: lead (job) or contact -> the visit row (`lock_appointment`, re-checked) -> its ledger rows `for
> update` -> staff rows (`lock_staff`; at most two, in staff-id order) -> other held visits (`skip locked` only) -> the
> call row -> inserts. A hold has no visit row: lead -> staff -> insert is the same order.
> **Staff-lock rule.** Every UPDATE of `appointments` is non-HOT (`set_updated_at`), so it re-runs the exclusion check
> when its new status is in the range (held, pending_external, confirmed, rr). Therefore a transaction holds the
> visit's staff lock BEFORE ITS FIRST STATEMENT THAT MODIFIES THE VISIT ROW (any column: status, times, staff,
> `current_event`, `external_conflict`, the claim) whenever the new status is in the range. A move that changes staff
> holds the old AND the new staff lock, taken together in staff-id order, before its UPDATE. Writes whose new status is
> outside the range (cancel, expire, fail, finish) need none.
> A lock inside `appointment_transition` is a backstop, not the fix. Call sites:
> - `begin_external` locks the staff before `open_event_row` (M:1136), not at M:1140.
> - follow's replacement (M:1092), `calendar_event_release` (M:1619) and `appointment_resolve` keep (M:1662) lock it
>   before their first visit UPDATE.
> - The claim moves to its own table `appointment_claims (tenant_id, appointment_id primary key, token, until)`, so
>   M:995 and M:1009 no longer touch `appointments`. (The alternative is select-for-update, then the staff lock, then
>   the update, which puts every claim in the staff queue.)
>
> **Multi-visit functions** (`calendar_events_flag_service`, M:1410, :1433, :1463) handle one visit per transaction:
> the job calls the service once per visit. Or, after the first visit in a transaction, every lock of a later visit
> (lead, contact, visit, staff, call row) is taken with NOWAIT inside a sub-block that skips that visit on
> `lock_not_available`.
>
> **Deterministic tests** (no timing luck; each fails today or under "lock in transition only"):
> - (i) Session A: `begin; lock_staff(S)`. Start `appointment_begin_external_service(V)` (V is held on S). A then
>   inserts an overlapping visit on S. Expect A to get 23P01 at once and begin_external to finish afterwards.
>   Before the fix the result is 40P01 after 1 s.
> - (ii) Swap: a blocker holds Alice's staff lock. A move of V1 from Alice to Bob must wait.
> - (iii) A claim must not modify `appointments`, or it must wait on a held staff lock.
> - (iv) 50 parallel rounds each of confirm (staff with and without a calendar) vs hold, move vs move (swap), hold vs
>   job pass and hold vs release. No `busy`, each round under 900 ms.
>
> Add `race(move, move)`, `race(hold, jobPass)` and `race(hold, release)` to the model.

### 2. R2 is unsound for patch (S:83, S:99-100). Today's code also breaks INV-1 through a 5xx create, and that is not listed

A3 covers only answered writes, and the page itself says "a 5xx may still have applied". So a 5xx patch can land
after the lookup. Here is a history that obeys every rule as written and ends wrong:

1. Book A at T1 and sync it.
2. Move to T2. The patch answers 5xx and is applied late.
3. The lookup shows T1. R2 allows `present` (seen T1), so the next loop patches T2 successfully.
4. Undo to T1. The patch succeeds and the row is converged at T1.
5. Tick. The first patch lands, and Google shows T2.

The database calls the row converged, and `due_service` never picks converged rows again (M:1519). INV-4 breaks
for ever. Steps 4-5 also work without Undo: move T2 -> T3 within 120 s. Today's code fails the same way
(book.ts:261 -> :235), and the page's INV-4 row does not list it.

The page also misses this violation on today's code: put a 5xx with late landing on a create and book A. The lookup
answers 404, so the row becomes absent and the visit fails (book.ts:261, :236; M:1315; M:1082). The event then lands
after a tick. That breaks INV-1 and INV-8. The page's fault list (S:166-169) has "5xx applied" and "5xx not applied"
but no late 5xx, so the model reaches neither counterexample.

**Replace S:83 with:**
`| patch | 5xx, denied, other | lookup: ok AND seen = the times this patch sent -> present; anything else (ok with other times, 404, error) -> timed_out (R2) | nothing until the window passes |`

**Replace R2 (S:99-100) with:**
> **R2** After an unknown answer to a create or a patch, the one lookup may conclude only `present`. For a patch it
> must also show the times this patch sent. Anything else is told `timed_out`, which opens the window (for a patch,
> seen := null). Today book.ts:258-261 with :236 concludes `absent` at once after a 5xx, and `present` with the old
> times after a patch.

**Add to the INV-1 "today" cell:**
"; also fault 5xx-late on create, book A: lookup 404, so absent and failed; tick: the event lands."

**Add to the INV-4 "today" cell:** the patch sequence above.

**Add to the faults:** "5xx with late landing (create, patch, delete)".

### 3. R1's window does not cover a write sent after the claim lapsed; Q5 is a safety rule, not a liveness question (S:6-7, S:91-93, S:209-210)

R1 sets `check_after = now() + SETTLE` at the NEXT begin. A1 measures SETTLE from the send. So a send can happen
after another worker's R1, and the window ends too early:

1. Worker W1's begin answers `create` at t0, with r < 8 s of the 60 s claim left (`claim_holds` only needs
   `settle_until >= now()`, M:601).
2. The call budget starts at `createEvent`, after `forConnection` (book.ts:289-290, provider.ts:123). W1 sends at up to
   t0 + ε + 8 s.
3. The claim lapses at t0 + r.
4. Worker W2 (job or `syncVisit`) claims, and its begin applies R1: window up to t0 + r + 120.
5. W1's create lands by t0 + ε + 8 + 120.
6. Any lookup between the end of W2's window and the landing answers 404, so the row becomes absent and the visit
   fails. Then the event lands. That breaks INV-1 and INV-8.

This happens in normal running, not only under faults: Q5's own arithmetic (2 rows x 3 steps x 2 calls x 8 s) puts a
syncVisit past 60 s. So S:92-93 ("so two workers never write one event at once") and S:209 ("R1 makes it safe, not
quick") are false as written. The model is sequential, so it never runs a second begin before W1's send. It cannot
find this.

**Insert after R1 (S:98):**
> **R10** (safety; replaces Q5) begin hands out a write (create, patch or delete) only while
> `settle_until - now() >= 20 s`. Otherwise it answers `wait` and changes nothing. The engine's abort signal for that
> write fires at most 8 s after it RECEIVES begin's answer: the budget starts before `forConnection`. Together these
> mean every send happens before the claim can lapse. So any later R1 window starts after the send, and A1 covers it.
> pgTAP: begin with `settle_until = now() + 15 s` answers `wait`. Integration: a fake that holds the send 7 s, with the
> claim set to lapse at 1 s, and a second worker's begin at 2 s. After the drain the event is on a live row.

**Change S:93 to:** "...waits (R1); with R10 every send precedes the lapse, so the window covers it."

**Delete Q5.**

### 4. R6 plus "only begin clears a leftover" leaves `busy` for ever (S:106-107, S:126, S:139)

R6 makes release answer `busy` while the row has a write `step_op`. Only begin clears a leftover (R1). The job never
begins a row on a dead connection (`not private.connection_dead`, M:1520). So this history ends with release `busy`
for ever:

1. A create's record never lands, so `step_op = 'create'` stays.
2. The connection dies, and flag (b) sets `needs_person` (M:1449).

Nobody ever begins the row again, which breaks INV-11 and L5.

INV-11 as written ("one release ... succeeds") also contradicts R6 in every window.

**Replace R6 with:**
> **R6** Release answers `busy` while the visit's claim is held (any token, `settle_until >= now()`) or
> `check_after > now()`. If the row has a write `step_op` and the claim is not held, release applies R1 to it (the same
> update begin makes) and answers `busy`. Flag (b) and (c) apply R1 the same way to any row they flag.

**INV-11:** prefix it with "After drain (no claim held, every window past):".

### 5. The outcome table is missing pairs; one difference from the code is unmarked; INV-9 as worded fails a correct engine (S:68-94, S:124)

Missing outcomes:

- **begin committed, its answer lost.** `step_op` and `sent_at` are set but nothing was sent. R1 then times it out,
  the get answers 404, and the booking fails. That is safe, but under INV-9 it counts as a violation.
- **begin_external committed, its answer lost.** book.ts:362 returns `failed` to the caller, while the visit is
  pending_external and the job later confirms it. The caller is told "not booked" for a visit that ends up booked.
  Add **R11**: "an RPC error from begin_external, begin, record or a member write is answered by reading
  `appointment_state_service`, never by reporting `failed`."
- **The token source answers `unknown`** (calendar.ts:109). Nothing was sent, but the outcome reaches the 5xx lookup
  path (book.ts:261) as an unknown answer. Map it to `no_access`, the R3 row.
- **record landed, its answer lost.** The engine stops, which is harmless. List it anyway.

Unmarked difference: for create 409 followed by a lookup error, the table says `timed_out`, while the code says
`in_doubt` (book.ts:236). Both are safe. State which one the builder should implement.

INV-9 as worded: with a claim lapse, a 429 create's `no_access` record is refused (`not_claimed`). R1 then times the
row out and the visit fails. The engine cannot know what happened, but the model's `mayApply` = false, so INV-9 fails a
correct engine.

**Replace INV-9 with:**
> A visit becomes failed only if a create of its current row was refused, or its current row became gone/absent under
> INV-8 after begin handed out a create for it and no `no_access` record for that create landed.

The model tracks "handed out" and "recorded" in place of `mayApply`.

### 6. The model (section 6) would fail a correct engine in some places and miss defects in others (S:141-171)

- **`book` says "never rr".** This is false when the database still counts the connection as dead but the fake is
  ready again: begin's dead branch concludes never_sent, and follow moves the visit to rr (M:1198, :1085). Write
  "rr only if the connection was dead in the database when book ran."
- **`release` postcondition.** It misses the code's refusal for the current row of a pending_external visit (M:1613).
  Write "succeeds iff (R5 or (live and needs_person)) and not R6 and not (current row of a pending_external visit)".
- **`tick` columns.** The shifted list misses `seen_starts_at`/`seen_ends_at`. Without them every tick un-converges
  every row and causes spurious patches. It should also name `hold_expires_at` and `updated_at`, the times of pending
  late writes, and `job_leases.until` (or say that the lease is released).
- **Faults to add:**
  - 5xx with late landing (finding 2);
  - the begin answer lost and the begin_external answer lost (finding 5);
  - a person deleting or moving an event in Google. This is needed for R7, Q3 and T12 of brief 3. INV-4's last clause
    must then say "ignoring a person's edits in Google", because converged rows are never read again (M:1519).
- **Duplicate fault entries.** "timeout (nothing applied)" and "timeout that never lands" are the same from outside.
  Merge them, or say "abort before send" for the first.
- **P19 as a shrunk model failure.** S:170-171 requires it. A race shrunk by fast-check is timing-dependent and will
  not shrink reliably. Require the deterministic tests of finding 1 instead, and keep the model's `race` as a smoke
  check.
- **INV-10 can be reached in sequence.** That is easier to shrink than the race:
  1. A left-behind row needs a person (its delete was refused).
  2. The job's next delete times out with late landing.
  3. A person releases the row (allowed today, M:1617).
  4. Tick: the delete lands after the release.
- **The model does reach F1.** It does so in 3 commands: create timeout-late plus record dropped, then book; job
  pass; tick. F3, F2 and the patch leftover are also reachable in sequence.
- **The drain.** It does not say whether `setUnavailable` is turned off. State it.
- **rr visits.** INV-7 says nothing about rr. L2 ("nothing is syncing for ever") is broken by every rr visit whose
  current row is gone/never_sent: `appointment_calendar_state` says `syncing`, because only confirmed, completed and
  no_show get `needs_person` (M:536). Either exempt rr in L2 ("rr is itself the ask") or make rr read `needs_person`.
  Two builders will choose differently.

### 7. Notes

- **A1 (S:6).** "within SETTLE of any moment after it was sent" is unclear. Write "no later than SETTLE after it was
  sent, or never; every window is measured from a moment at or after the send (R10 ensures this for R1)."
- **R1 and INV-6.** R1 should set `check_after = greatest(coalesce(check_after, now()), now() + SETTLE)`. INV-6 says a
  window never moves earlier.
- **The product rule for moves.** The page checks proof only for pending/rr -> confirmed (INV-2). A move leaves the
  visit `confirmed` with `calendar = syncing` while the new event is unproven, and `refresh_call_booking` still says
  "booked". Add a line saying any caller-facing "booked" or "moved" requires `status = confirmed` and `calendar` in
  (synced, none). This is consistent with CLAUDE.md "pending is not success".
- **The 900 ms bound.** It is a proxy for `deadlock_timeout`. On a loaded CI runner it may be flaky. Assert "no
  40P01/busy" as the rule and keep the time limit as a warning.

## The open questions

| Q | Is the recommendation safe? | Who decides |
|---|---|---|
| Q1 | Yes. Extend R2 to patch as in finding 2. | Lead |
| Q2 | Yes. calendar.ts:24-25 and :138-155 never retry a write after a 5xx or a timeout, and a 401 twice or a 429 applied nothing. It also needs the token `unknown` -> `no_access` mapping (finding 5). | Lead |
| Q3 | Yes. Also: follow must catch 22023 and set `needs_person`, never abort the record (M:1044 inside M:1092). | Lead |
| Q4 | The recommendation is acceptable. It decides what the first customer's Google calendar shows. | **Owner** |
| Q5 | Not a question: it is R10 (finding 3). | Lead now, before step B |
| Q6 (new) | What a caller may be told after a move while the calendar is still syncing (finding 7). The rule follows from CLAUDE.md; the wording is S3's. | Lead; the owner only if they want a different behavior |

## Verified as sound

I replayed every "today" sequence against the code and each one is real:

- **F1 (INV-1/8).** M:1209 answers `get` for U1, M:1315 concludes absent and M:1082 fails the visit. It is minimal.
- **Patch leftover (INV-4).** M:1204 and M:1228-1231 clear `step_op`.
- **F3 (INV-9).** book.ts:268 records `no_access`, M:1340-1341 keep `sent_at`, then a get answers 404.
- **F2 (INV-11).** M:1609 refuses a gone row.
- **L3 / F2.** M:1663-1669 nulls the current row on Keep.
- **L3 / R7.** M:1090 handles confirmed only.
- **INV-10.** M:1617 clears `step_op` and releases mid-write.
- **INV-12.** This is P19, as the FINDING describes.

Other checks:

- **R3 is sound** given the adapter's retry rules.
- **The state tables match the code:** the edges (M:336-347), the guard (M:389-421) and `wanted` (M:497-506). The
  harness note on property:399 is correct.
- **R1's ordering is right:** it comes before the window test and the dead branch, so a dead connection never clears
  a leftover without a window.
- **R4, R5, R7 and R9 are consistent** with each other and with follow.
- **Only one row ever has a write in flight.** begin never hands out a write inside a window, so R1 plus R10 covers
  every write.

## Could not check

- Google behavior: A1 (a late landing bound of 120 s), A3, and whether a 404 can follow an applied 5xx.
- The Postgres claims: non-HOT updates re-running the exclusion check, and waits on xmax versus lock-only xmax. I
  checked these against the FINDING's description and the Postgres source behavior as I know it. I did not run them.
- Whether fast-check shrinking is stable against the local stack. I ran nothing.
