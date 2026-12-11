VERDICT: FAIL
DESIGN: KEEP

# Review 4 of `S2-spec.md` (revision 4, 304 lines; independent, read-only; fix/s2 at 51c031b, engine = 39c5146)

`S:` = a line of the page. `M:` = `supabase/migrations/20261209000500_scheduling.sql`. `C:` = `20261209000400_customers.sql`.
Nothing was run. I attacked the page and the code before reading reviews 1 to 3; the findings below are not in them.

Why FAIL: one outcome row lets a release succeed while our delete can still land (INV-10), and it contradicts INV-6
and INV-8 as written (finding 1). Two deadlocks remain under the stated order, both in customer-module locking the page
leans on (findings 2, 3). Two model lines reject a correct engine (findings 4, 5). The newest text itself (converged
with no outstanding write, `ok` = accepted, the single L4 rule, calls once/last/id order, both contacts first) held
under every history I built, apart from finding 6, which is a wording gap.

## Findings, most severe first

### 1. An unknown delete (and a lookup-proved patch) opens no window: a release succeeds while the write can still land (S:95, S:110-112, S:49, S:118-124; INV-6 S:155, INV-8 S:157, INV-10 S:159)

R2 covers only create and patch. For a delete answered 5xx, S:95 says "lookup: 404 absent, ok present, else in_doubt".
`in_doubt` and `present` set no `check_after` (M:1312, M:1333-1339), and R6 refuses a release only while a write
`step_op` stands or `check_after > now()`. History that obeys every rule:
1. V moves Alice -> Bob; the left-behind row R0 (E) gets a documented 4xx on delete: refused -> `needs_person` (S:96).
2. jobPass: R0 is due (M:1519, `or needs_person`); begin -> `delete`; the delete answers 5xx and lands late; the lookup
   times out -> `in_doubt` (R0 becomes U1, S:49, no window). Variant: the lookup answers 200 -> `present`, no window.
3. release(R0) by the owner: no write `step_op`, `check_after` null -> R6 lets it through; R0 is `released`.
4. tick: our delete lands on an event a person took over. INV-10 breaks. The model reaches this (faults "5xx landing
   late" on delete plus a timeout on the next get).
The same table rows contradict the page's own invariants: INV-8 forbids gone/absent from a lookup while "every write
that may still land" is pending, yet S:95 concludes absent from a 404 lookup after a 5xx delete (harmless: a late delete
only keeps it absent), and INV-8 names only "a lookup or delete" although a patch 404 also concludes absent (S:89). INV-6
says `check_after` never moves earlier while a write may land, yet `present` clears it after a 5xx delete. The patch
case of R2 has the same hole in a narrower form: a lookup can show the sent times because a person set them; R2 then
clears the window, the next move's patch succeeds, and the late first patch lands over it (calendar T2, database
"converged" T3, caller told "moved").

**Replace S:95 with:**
> | delete | 5xx, denied, other | lookup: 404 or cancelled -> absent; anything else -> timed_out (state unknown, R2) | absent: not there now; a late delete only keeps it absent |

**Replace S:91 with:**
> | patch | 5xx, denied, other | lookup: ok AND times = the times this patch sent -> present_late (R2); anything else -> timed_out (R2) | the event shows our times now; this patch may still land |

**Replace R2 (S:110-112) with:**
> - **R2** after an unknown answer to a write, the one lookup may conclude only what that write cannot undo by landing
>   later: a create only `present`; a patch only `present_late` (state exists, seen := the sent times, `check_after :=
>   greatest(check_after, now() + SETTLE)`: no further write and no release until it passes); a delete only `absent`.
>   Anything else is `timed_out`. Today book.ts:258-261 with :236 concludes `absent` at once after a 5xx create,
>   `present` with the old times after a 5xx patch, and `present` or `in_doubt` with no window after a 5xx delete.

**S:49 U1 "entered by":** replace "timed_out/in_doubt on delete from E" with "timed_out on delete from E (R2)".
**Replace INV-8 (S:157) rule text with:** "a row becomes gone/absent only when no create or patch of that event may
still land: from a get, patch or delete answered after the window of every such write (a late delete only keeps it
absent)".
**Add to INV-6 (S:155):** "`check_after` is cleared only by a definite answer (2xx, 404, 410, documented 4xx) to a write,
or by a get that began after it passed".
**Add to the INV-10 "today" cell and to the required shrunk failures (S:218-220):** "also with every rule of revision 4:
left-behind row needs_person; delete 5xx-late; lookup times out (or answers 200); release; tick: the delete lands".

### 2. The lead re-check takes a contact out of order: merge then unmerge deadlocks a visit write (S:228-232; C:243-248, M:639)

Step 1 reads the lead's contact unlocked, locks the contacts, then "the lead (`lock_lead` re-checks its contact)". On a
mismatch `lock_lead` loops and locks the new contact while still holding the old one (C:243-248). With K_b < K_a, lead L
on K_a, visit V (contact K_a, lead L):
1. T (a move of V) reads L.contact = K_a. 2. `contact_merge(K_a into K_b)` locks both, moves L to K_b, commits.
3. T locks K_a and L; the re-check sees K_b; T asks for K_b while holding K_a (and L).
4. `contact_unmerge(K_a)` locks K_b (id order first), then waits on K_a. T waits on K_b: 40P01, `busy` (INV-12).
Also `lock_appointment` calls `perform private.lock_lead` (M:639) and ignores a null result, so after two mismatches it
locks the visit with no lead lock and `appointment_booked_effects` later updates the lead out of order.

**Append to step 1 (after S:232):**
> If the re-check fails (a merge or unmerge moved the lead after the unlocked read), the attempt was taken inside a
> subtransaction (a PL/pgSQL `begin ... exception` block) that is rolled back, releasing its contact and lead locks, and
> step 1 starts again with the contacts read anew. After two failed attempts the function writes nothing and answers
> `changed` (engine RPCs: nothing written; R1 covers a begun write). No function continues without the lead lock.

**Add deterministic test (vi):** the lead of a visit is merged and then unmerged between a move's unlocked read and its
lock (blockers holding both contacts): no 40P01, the move succeeds or answers `changed`.

### 3. Merge and unmerge lock several call rows in plan order; every scheduling caller now locks several in id order (S:238-239, S:246-248; C:872, C:963)

The new step 6 makes the sweep, and every hold, move or undo that expired holds, lock two or more call rows in one
id-ordered pass. `contact_merge` (C:872, `id = any(...)`) and `contact_unmerge` (C:963, `contact_id = ... and (...)`)
update several call rows in whatever order the plan reads them. A contact K with calls C1 < C2, each the source of a
stale hold: the sweep locks C1 and waits on C2; unmerge(K) has already updated C2 and waits on C1. 40P01. S:247-248
calls merge "fine" because it is right across lock classes; within the call class it is not ordered.

**Replace "(`contact_merge`, contacts -> calls -> leads, C:872-873, is fine)" (S:247-248) with:**
> (`contact_merge` and `contact_unmerge` run contacts -> calls -> leads, and first lock the calls they will move with
> one `select ... order by id for no key update`; today C:872 and C:963 lock them in plan order, which cycles with any
> function holding two call rows in id order)

**Add deterministic test (vii):** 50 rounds of `contact_unmerge` of a contact with two calls, each the source of a stale
hold, against the hold sweep: no 40P01.

### 4. The `move` postcondition rejects a correct engine on an expired hold (S:195-196)

"hold_expired with nothing changed": `appointment_move` transitions the hold to `expired` and audits it before answering
(M:1720-1723). Ticks make this reachable. **Replace S:195-196 with:**
> - `move(visit, slot, staff?)`: held or confirmed and the slot free -> ok: model times updated (INV-3); otherwise
>   changed, slot_taken or invalid_state with nothing changed, or hold_expired with the visit now expired and nothing
>   else changed.

### 5. Q7's model assertion fails a correct engine (S:175-176)

"the model asserts its visits read `needs_person`": a booking made while the connection is dead goes rr, and rr with a
gone/never_sent current row reads `syncing` (M:536; L2 itself exempts it); a cancelled visit whose row ended never_sent
reads `none`; so does a visit whose row a person released. **Replace the end of S:175-176 with:**
> ...; the model asserts: every live row on it has `needs_person`, and each visit on it reads `needs_person` or `none`
> (R9, a release, or no live row), except rr, which reads `syncing` (Q7).

### 6. L4's "only from" list omits begin's dead branch (S:172-174 against S:62, M:1201-1203)

Begin sets `needs_person` on a sent row of a dead connection (S:62), for example a cancel's `syncVisit` before the next
job run. **Replace "only from flag (b) on a row with `sent_at` set" with:** "only from flag (b) or begin's dead branch on a
row with `sent_at` set".

### 7. Q7's probe does not bring back visits concluded never_sent during the outage (S:287-289; not blocking)

R7 replaces only a gone/absent current row (S:128). A confirmed or finished visit whose current row became never_sent
while the connection was dead keeps reading `needs_person` after the probe clears the connection, and its release leaves
it `none`, with no event ever written. Either extend R7 to "a gone/never_sent current row once its connection is not
dead", or record this as accepted in Q7.

## Design judgement (section 9)

Across the four page reviews there are about 22 findings. By class:
- Lock order (R1-1, R2-4, R3-4, R3-5, this review's 2 and 3): six, all in member writes, holds, the sweep or the
  customer module. The outbox keeps every one of them (S:299-300 says so).
- Provider uncertainty (R1-2, R1-3, R2-2, this review's 1): four. The outbox keeps R1 to R3, the windows and R10.
- Model and wording (R1-5/6, R2-5/6, R3-2/3, this review's 4 to 6): about eight. An outbox page would need its own.
- Engine concurrency, the only class the outbox removes (R1-4 release busy for ever, R2-1 flag under a live claim,
  R3-1 the converged revert, plus the release-mid-write case): four. This round found none. The newest text held.
This round's defects are all in text present since revision 1 (the delete row, `lock_lead`, merge). They are not new
rules failing. The page is converging, and each fix here is one table line or one sentence.
What the outbox would cost:
- schema: an ordered intent table per connection with compaction (move T2 then T3 should run once), and a
  per-connection lease in place of the claim table;
- rework: begin, record, follow, flag (a)-(c), adopt, release and the due service, then book.ts (confirmVisit,
  syncVisit, stepRow, thenSync), reconcile.ts and the ledger test files on fix/s2.
What it would make worse:
- One unknown write blocks every booking on that person's calendar for at least SETTLE (120 s).
- A booking's proof arrives a job run later unless the writer is kicked inline, and an inline kick brings the lease
  and R10 back. More callers would hear "pending" where they hear "booked" today, which weakens the core product.
Keep the current design. Tripwire: if the step B model shrinks a failure that involves two engine writers (claim,
flag or release against a live write) and that is not an outcome-table line, stop and take the outbox to the panel.

## Verified as sound

- **"Converged" with no write `step_op`** closes review 3 finding 1. I replayed the three INV-4 histories of S:153: the
  row stays due, R1 runs, R11 and R12 give "pending", and the drain converges.
- **Only R1 paths clear a write `step_op`:** begin, release (R6), flag (b)/(c) without a claim, and record. Adopt,
  move, open_event_row and undo never touch it. So no path can make a row "converged" behind an outstanding write.
- **`ok` = accepted, words derived** (S:188-192) matches book.ts:188-199 and :338-343, including move-of-held and
  keep-then-syncing.
- **L4 as one rule** matches M:536 and flag (b)/(c) (M:1426-1476), except finding 6.
- **Calls once, last, in id order:**
  - The sweep against a hold works: the hold's INSERT takes KEY SHARE, and its call pass comes after the insert.
  - Two holds from one call work.
  - The refresh is correct because the last refresher reads every committed visit.
- **Exclusion waits under R8.** A staff-lock holder's check can wait only on an out-of-range transition: cancel,
  expire, fail, finish or the sweep. None of these waits on anything after its own call pass, so no cycle closes.
  Visit updates that keep their times never meet an overlapping in-range tuple.
- **Foreign-key share locks:**
  - the hold insert (tenants, staff, types, contacts, leads, calls) and the ledger insert (visit, connection);
  - the `current_event` foreign key on a ledger row, taken only by a holder of the visit lock;
  - `contact_events` (contact and lead, both held), and the claim insert (nobody waits on a claim row);
  - `lead_undo_create`'s check on a held visit waits, but cannot cycle.
  Connection status updates are not key updates (partial index).
- **Both contacts of a merged visit locked first** closes review 3 finding 5, apart from the retry in finding 2.
- **The R1, R6, R10 and R13 arithmetic, and the claim table.**
- **R3 against calendar.ts:100-158.** `no_access` follows only 401 or 429 answers, or nothing sent. A 401 then a
  timeout is `timed_out`.
- **Create 409 followed by `in_doubt`** is safe by A2.
- **The model reaches F1 on 39c5146 in 2 commands.** `book` then jobPass: M:1209 answers get, the fake answers 404,
  and M:1315 concludes absent while a late write is held. The 5xx-late create, the three INV-4 histories, F2, F3 and
  INV-10 are also reachable.
- **Every closure in review 3's table, and its findings 1 to 6,** is present at S:17-20, S:153, S:188-192, S:171-176,
  S:236-243, S:228-232, S:218, S:131-132, S:81, S:246-249, S:26-27 and S:216.

## Cannot be settled without running code (model-test checks, not page failures)

- That rolling back a PL/pgSQL exception block releases the row locks taken inside it (finding 2's fix). Prove it with
  test (vi).
- The plan order of the call UPDATEs in merge and unmerge (finding 3). Test (vii) settles this either way.
- Google: whether a 5xx delete can land after a 200 lookup within SETTLE (A1); whether a patch on a deleted event
  revives it (calendar.ts:21).
- Whether the drain finishes within 12 runs for the largest generated worlds; the non-HOT exclusion re-check against
  the sweep's xmax.
- Whether fast-check shrinks F1 and the new INV-10 sequence to their minimal lengths against the local stack.
