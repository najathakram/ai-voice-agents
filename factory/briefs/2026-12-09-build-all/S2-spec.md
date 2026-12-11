# S2 scheduling engine: states and safety rules (step A of fix brief 4; revision 4 after S2-spec-review-3)

What must be true of visits, ledger rows and the outside calendar. Code is cited where fix/s2 (51c031b) differs.
`M:` = `supabase/migrations/20261209000500_scheduling.sql`, `C:` = `20261209000400_customers.sql`; `book.ts` is in
`src/modules/scheduling/`. Assumptions:
A1 a request we sent lands no later than SETTLE = 120 s after it was sent, or never; so every window must end at
least SETTLE after the send (R1, R10). A2 Google never reuses an event id (a used id answers 409 duplicate). A3 a
write that answered 2xx or a documented 4xx is visible to a later get. A4 windows use database time; durations the
engine measures use its monotonic clock. A5 the engine is not paused mid-step (a serverless handler returns only
after its steps finish), so its timers and aborts fire on time.

## 1. Vocabulary
- **visit**: a row of `appointments`; its staff, times and status are the truth; the calendar follows. **hold**: held.
- **event row**: a row of `calendar_events` (the ledger, the "record"): facts about one event id on one calendar.
- **current row**: the row `appointments.current_event` points at. **wanted**: current row of a visit in pending_external,
  confirmed, reconciliation_required (rr), completed or no_show (M:497). **left behind**: live and not wanted.
- **live**: state unknown or exists. **converged**: no write `step_op`, and either wanted, exists and seen times =
  visit times, or not wanted and not live. A row with a write `step_op` is never converged: it reads `syncing`,
  `calendar_events_due_service` returns it (gated only by `check_after` and a dead connection, which flag (b)
  handles), and begin's R1 runs on it. Today `calendar_event_converged` (M:509-522) ignores `step_op`.
- **in range**: status held, pending_external, confirmed or rr: the no-overlap constraint covers the visit (M:153-155).
- **claim**: one engine writer per visit, 60 s (book.ts:156); moves to its own table under R8.
- **step**: one begin (`calendar_event_begin_service`), at most one provider action plus one lookup, one record
  (`calendar_event_record_service`). **`step_op`**: the action begin handed out and record has not consumed; a write
  `step_op` (create, patch, delete) means a write may be in flight; `step_until` is its claim's end.
- **drain**: faults cleared, `setUnavailable` off for every connection, late writes land, time advances 31 min, the
  job runs every 3 min until a run steps no row, at most 12 runs (more is an L2 failure).
- **settle window**: `check_after`; until it passes no lookup may conclude "absent" and no write is sent for the row.

## 2. States
**Visit** (edges M:330-347; enter only through `appointment_transition`):

| state | meaning | entered by, from | true while in it |
|---|---|---|---|
| held | slot kept while caller decides | hold (new) | hold_expires_at set; no current row |
| pending_external | booking sent to the calendar | begin_external, from held, under claim | current row live; in range |
| confirmed | booked | confirm from held (no calendar); follow from pending/rr (current row converged); Keep from rr; undo finish | in range; current row null only per R9 |
| rr | a person must decide (itself the ask) | flag (a) from pending (30 min or dead); follow from pending (current gone/never_sent) | in range; engine still steps the current row |
| failed | calendar refused or event proven absent | follow from pending/rr | out of range; INV-9 held when entered |
| expired | hold ran out | sweep or lazy check, from held | out of range |
| cancelled | cancelled | cancel from held/pending/confirmed/rr; resolve-cancel from rr | out of range; its rows not wanted |
| completed, no_show | finished | finish from confirmed (starts_at <= now) | out of range; wanted like confirmed; undo within 24 h |

**Event row** (guard M:389-421; gone and released are final):

| state | meaning | entered by, from | true while in it |
|---|---|---|---|
| unknown, sent_at null (U0) | nothing of ours can be on the calendar | open_event_row (insert); record no_access on create, from U1 (R3) | no create handed out that may have applied |
| unknown, sent_at set (U1) | may or may not exist | begin create from U0; timed_out on delete from E (R2); R1 on a leftover delete | lookups decide; a create is never re-sent |
| exists (E) | seen on the calendar | record present from U1 or E | seen null after a patch whose outcome is unknown |
| gone/absent | proven not there | record absent from U1/E, outside every window, no write step_op | the event is not on the calendar (INV-1) |
| gone/refused | calendar refused the create | record refused on create, from U1 | nothing was written |
| gone/never_sent | never sent and never will be | begin or flag (b), from U0 (dead connection or not wanted) | nothing was written |
| released | a person took it over | calendar_event_release from U0/U1/E with needs_person | we never write to it again (INV-10) |

Overlays on live rows: `step_op`, `step_until`, `check_after`, `needs_person`, `unsettled_since`, `release_refused_at`.

## 3. Step protocol
**begin answers** (first match wins): `not_found`; `not_claimed`; gone/released -> `none`; **R1** write `step_op` left
over -> timed out (`check_after = greatest(check_after, step_until + SETTLE)`; `step_until` is a new column begin sets
with every write `step_op`: its claim's `until`; create/delete: state unknown; patch: seen := null), clear it, `wait`;
`check_after` future -> `wait`; dead and U0 -> conclude never_sent, follow, `none`; dead and sent -> needs_person,
`none`; wanted and converged -> clear flags, `none`; **R10** a write would follow and `until - now() < 20 s` -> `wait`;
**R13** a write would follow and a release of the row was refused in the last 10 min -> `get` if U1 or E, else
`wait`; wanted E, seen != visit -> `patch`; wanted E seen null, or U1 -> `get`; wanted U0 -> stamp sent_at, `create`;
not wanted U0 -> never_sent, follow, `none`; not wanted -> `delete`. Today R1, R10, R13 are missing (M:1194-1219): a
leftover create answers `get` (M:1209); a converged row clears a leftover patch (M:1204, :1228-1231).

**record answers**: `invalid` (bad arguments, `refused` on get), `not_found`, `not_claimed` (claim lapsed or foreign
token), `invalid_state` (`p_op` != `step_op`: the outcome is discarded), else the visit json with `row {answer, state}`.
The database turns `absent` into `in_doubt` while `check_after > now()` (M:1305).

**Engine mapping** (what the worker tells record). "proves" = what the outcome establishes outside; nothing else is
proven. The next step is always the database's; the engine stops unless the answer is present or absent.

| op | calendar outcome | told | proves |
|---|---|---|---|
| create | 2xx with our id and times | present | event exists with those times |
| create | 409 duplicate | lookup: ok present, 404 absent, else in_doubt (as book.ts:236) | the id was used (A2), so no write of ours is pending |
| create | documented 4xx refusal | refused | nothing written by this create |
| create | 401 twice, 429/403-rate after retries, token source unusable or `unknown` (calendar.ts:109), resolver not ready | no_access | nothing applied (calendar.ts:138-155); R3. Needs an adapter change: today a token failure is `{kind:'unknown'}` (calendar.ts:109), the shape of a 5xx after a send, so it must be marked `beforeSend` (until then R2 maps it to timed_out: safe, a false failure) |
| create | timeout, dropped, budget fired | timed_out | nothing; may land (A1) |
| create | 5xx, unreadable, 403 denied, other 4xx, 404 | lookup: ok present, else timed_out (R2) | nothing; may land (A1) |
| get | 200 event | present | exists now with those times |
| get | 404 or cancelled | absent | not there now; final only outside every window and with no write step_op |
| get | timeout, 5xx, unknown | in_doubt | nothing |
| get | 401/429/unusable/other 4xx | no_access | nothing |
| patch | 2xx | present | exists with the returned times |
| patch | 404 | absent | event gone (a patch cannot create) |
| patch | timeout | timed_out (seen := null) | nothing |
| patch | 5xx, denied, other | lookup: ok AND times = the times this patch sent -> present_late (R2); anything else -> timed_out (R2) | the event shows our times now; this patch may still land |
| patch | documented 4xx | refused -> needs_person | our times were refused |
| delete | 2xx, 410, 404 | absent | not there (a late delete only keeps it absent) |
| delete | timeout | timed_out (state unknown) | nothing |
| delete | 5xx, denied, other | lookup: 404 or cancelled -> absent; anything else -> timed_out (state unknown, R2) | absent: not there now; a late delete only keeps it absent |
| delete | documented 4xx | refused -> needs_person | it stays on the calendar |
| patch, delete | 401/429/unusable | no_access | nothing applied by this call |

DB-side outcomes. **begin committed, answer lost**: nothing sent; R1 times it out; a create then ends absent (INV-9
allows it: a false failure). **record never lands** (RPC error, `not_claimed`, `invalid_state`, M:1286 null): the
write `step_op` stays, so the row is not converged and is due; R1 at the next begin. **record landed, answer lost**:
harmless. **begin_external or a member write committed, answer lost**: R11 (today book.ts:362 says `failed`).
**Claim lapse**: the late record gets `not_claimed`; the send preceded `step_until` (R10). Under a live claim only
its holder changes `step_op` or `check_after` (R6); a release of a row with no write `step_op` may still release it.

Corrected rules (replacing the special cases of brief 3):
- **R1** (F1, L-027) a begun write without a recorded outcome is a timed-out write; checked before the window test,
  the dead branch and "converged". The window never moves earlier and ends no sooner than `step_until` + SETTLE; by
  R10 the send precedes `step_until`, so it covers the send whoever applies R1, and later claims do not stretch it.
- **R2** after an unknown answer to a write, the one lookup may conclude only what that write cannot undo by landing
  later: a create only `present`; a patch only `present_late` (state exists, seen := the sent times, `check_after :=
  greatest(check_after, now() + SETTLE)`: no further write and no release until it passes); a delete only `absent`.
  Anything else is `timed_out`. Today book.ts:258-261 with :236 concludes `absent` at once after a 5xx create,
  `present` with the old times after a 5xx patch, and `present` or `in_doubt` with no window after a 5xx delete.
- **R3** (F3) record `no_access` for `create` clears `sent_at` (U1 -> U0). Today M:1340-1341 keeps it.
- **R4** (F2) Keep: current row gone/never_sent -> `open_event_row`; current row null or released -> stays null.
  Today M:1663-1669 nulls it for any gone row.
- **R5** (F2) release also accepts the current row of a confirmed, completed or no_show visit in gone/refused or
  gone/never_sent: `current_event := null`, the row unchanged. Today M:1609 refuses.
- **R6** if the row has a write `step_op` and no claim is held (any token, `until >= now()`), release first applies
  R1. It then answers `busy` with `retry_at` while a write `step_op` stands or `check_after > now()`, and stamps the
  row's new `release_refused_at` (R13); `retry_at` = the later of `check_after` and, with a write `step_op`,
  `step_until + SETTLE`. Flag (b) and (c) apply R1 under the same no-claim condition, also to rows already flagged that
  still carry a write `step_op`; under a live claim they only set `needs_person` and leave `step_op` and `check_after`
  to the holder, whose send may still be ahead. A live claim alone does not refuse a release: a later begin sees
  `released` and answers `none`. Today M:1617 releases mid-write; flag (c) (M:1473) never touches `step_op`.
- **R13** after a refused release, begin hands out no write for that row for 10 min (gets still run), so nothing can
  move `retry_at` (at most 60 s + SETTLE away) and a release repeated then succeeds; the screen shows the time.
  Not "no writes to needs_person rows": adoption (J5a) relies on ordinary steps converging those.
- **R7** follow opens a replacement row when the current row of a confirmed, completed or no_show visit is
  gone/absent. Today only confirmed (M:1090), so a completed visit can read `syncing` for ever.
- **R8** lock order, section 7. **R9** a pending_external visit always has a current row; a confirmed, rr, completed
  or no_show visit has it null only if `staff_calendar` found no connection when it was confirmed or last moved, or
  a person released its current row.
- **R10** (safety; was Q5) begin hands out a write only while the claim's `until - now() >= 20 s`. The engine times
  the begin RPC from sending the request to receiving the answer; over 10 s, it sends nothing, records nothing and
  stops (R1 handles the leftover). Otherwise the call budget (8 s, abort, adapter retries and token refresh inside
  it) starts when the answer arrives, before `forConnection` (today at the provider call, book.ts:289-290,
  provider.ts:123). Arithmetic: begin's `now()` >= request time, so the answer arrives by now() + 10 s and every send
  happens by now() + 18 s < now() + 20 s <= `until` = `step_until`; R1's window ends at or after `step_until` +
  SETTLE. Tests: pgTAP, `until = now() + 15 s` answers `wait`; unit, a begin answering after 11 s sends nothing.
- **R11** after an RPC error or lost answer (begin_external, begin, record, a member write) the engine reads
  `appointment_state_service` once; done only if the state shows it (move: staff and times equal the request;
  confirm: confirmed, pending_external reported pending; cancel: cancelled; keep: confirmed), else `failed` with the
  actual status. A lost hold answer is retried once with its idempotency key (replay, M:791-797); without one, failed.
- **R12** (product) a caller hears "booked" or "moved" only from an answer or R11 read showing the request done,
  `confirmed` and `calendar` synced or none; done but syncing is "pending"; never from the request alone (Q6).

## 4. Safety rules (checked after every command unless marked)
| id | rule (checkable) | fix/s2 today |
|---|---|---|
| INV-1 | no event of ours is on the calendar while its row is gone; every event of ours has a row that is live or released (calendar = staff + calendar id, so adoption keeps it) | VIOLATED (F1): create timeout-late plus record dropped, book A; job pass (get 404, gone/absent, failed); tick: the create lands. Also: create 5xx-late, book A (lookup 404, absent, failed); tick: it lands |
| INV-2 | when follow moves a visit from pending/rr to confirmed, the calendar held the current row's event with the visit's times at the answer recorded. Exempt: Keep, held->confirmed with no calendar, undo finish | holds |
| INV-3 | staff and times equal the last accepted move (or the hold), shifted by ticks | holds |
| INV-4 | after drain: nothing pending_external; no write `step_op`; every live row converged or needs_person; every row the database calls converged matches the calendar (ignoring a person's edits in Google: converged rows are never read again, M:1519) | VIOLATED: book A at T1; move to T2 with patch timeout-late and record dropped; Undo to T1 (begin sees converged, clears step_op); tick: T2 lands. Also: move to T2 with patch 5xx-late (lookup T1 is `present`); next loop patches T2; Undo to T1; tick: T2 lands. Also, even with R1: the first sequence with the Undo's answer lost or its claim busy: nothing begins the converged row again (M:1519) and R11 says "moved" |
| INV-5 | cancel and resolve-cancel of held, pending, confirmed, rr answer `cancelled`, never busy (step 1's `changed` aside: the customer was merged or unmerged twice during the call; the caller retries) | holds |
| INV-6 | no row disappears; appointment_id, seq, calendar_id, event_id fixed; gone/released never change; sent_at cleared only by R3; check_after never moves earlier while a write may land; `check_after` is cleared only by a definite answer (2xx, 404, 410, documented 4xx) to a write, or by a get that began after it passed | holds |
| INV-7 | after drain, ignoring events of needs_person or released rows, and visits whose event a person deleted or moved in Google since its row last converged: a cancelled, failed or expired visit has no event; a confirmed/completed/no_show visit with a converged current row has exactly that one event; any other such visit reads `needs_person` or is null by R9; rr is an ask and needs only INV-1 | VIOLATED (F1: a failed visit keeps an event); F2 hidden by the `current &&` skip (property:424) |
| INV-8 | a row becomes gone/absent only when no create or patch of that event may still land: from a get, patch or delete answered after the window of every such write (a late delete only keeps it absent) | VIOLATED (both INV-1 sequences, at the conclusion) |
| INV-9 | a visit becomes failed only if a create of its current row was refused, or its current row became gone/absent under INV-8 after begin handed out a create for it and no `no_access` record for that create landed | VIOLATED (F3): create 429, book A (no_access recorded); job pass: get 404, failed though nothing was sent |
| INV-10 | after a release, no write to that event is sent or lands | VIOLATED: left-behind row needs_person (delete refused); job's next delete timeout-late; release (allowed, M:1617); tick: the delete lands. Also with every rule of revision 4: left-behind row needs_person; delete 5xx-late; lookup times out (or answers 200); release; tick: the delete lands |
| INV-11 | after drain (no claim held, every window past): whenever a visit reads `needs_person` and is not pending_external, one release by an owner on one of its rows succeeds | VIOLATED (F2): book A on Alice; move to Bob with create refused (gone/refused, `needs_person`); release: invalid_state (M:1609) |
| INV-12 | no answer is caused by 40P01 or 40001 | VIOLATED (P19, section 7): confirm and hold of one slot in parallel |

## 5. Liveness (once faults stop; the job runs every few minutes)
- L1 every visit leaves pending_external within 30 min of its row's creation plus one job run (flag (a)).
- L2 after drain every live row is converged or needs_person; nothing outside rr reads `syncing` for ever (rr with a
  gone/never_sent current row reads `syncing`, M:536; rr is itself the ask).
- L3 a confirmed/completed/no_show visit whose person has a usable connection ends with a converged current row, or a
  person is asked, or R9 applies. VIOLATED (F2): setUnavailable A, book A; dead after 31 min and 3 tries; job (rr, row
  gone/never_sent); Keep (current null); drain: no event, nobody asked. VIOLATED (R7): move A to Bob with create
  timeout that never lands; tick past start; finish; tick; job: gone/absent, `syncing` for ever.
- L4 a person is asked exactly when: the visit is rr; a live row has needs_person; or a confirmed/finished visit's
  current row is gone/refused or gone/never_sent. A live row gets needs_person only from flag (b) or begin's dead branch on a row with
  `sent_at` set, flag (c) (30 min unsettled, sent or not), or a refused patch or delete. Flag (b) never flags a row
  with `sent_at` null; it concludes never_sent (after R3 a `no_access` create counts as not sent). Every ask has a
  one-step exit (INV-11). A connection dead only by unavailability stays dead after the drain (nothing calls the
  provider on it, M:1520); the model asserts: every live row on it has `needs_person`, and each visit on it reads
  `needs_person` or `none` (R9, a release, or no live row), or, for rr only, `syncing` (Q7). A reconnect (to another calendar id or to the
  same one) marks the old connection replaced, and every live row on a replaced connection is dead at once (lead ruling
  2026-12-10, from the step B random run): flag (b) applies to it on the next job pass, before adoption, so a row with
  `sent_at` set gets `needs_person` and a row with `sent_at` null concludes never_sent. A row with `sent_at` null
  cannot carry a write `step_op`; what ends the `step_op` of a row with `sent_at` set is R6 (flag (b) applies R1 when no
  claim is held), and INV-4 then holds after the drain. After a reconnect to the same calendar id a sent row is flagged
  before it is adopted and its flag clears when it converges after adoption; an unsent current row of a confirmed visit
  concludes never_sent and asks a person: accepted.
- L5 a claim ends within 60 s; a write `step_op` and its window by `step_until` + SETTLE; a release repeated at its
  `retry_at` succeeds (R13); replacement rows are bounded (Q3). A person's edit to a converged event goes unnoticed
  (nothing re-reads converged rows): accepted.

## 6. The model for step B (`fc.commands`)
**Real system**: local stack, one tenant, Alice and Bob with connections, Carol without; the fake calendar behind the
call budget (120 ms) and the reporting resolver, keyed by (staff, calendar id) so adoption sees the same calendar
(today by connection, tests/support/fake-calendar.ts:342); late writes are held and applied only by `tick`.
**Model state**: per visit: staff, times, status, person edits; per event id: creates handed out, `no_access`
records, refusals, pending late writes; per connection: dead in the database, usable in the fake; released rows.
**Commands** (precondition -> postcondition; then the per-command INVs; the database is read after each):
For `book`, `move` and `keep`, `ok: true` means the database accepted the request (after a lost answer, the R11 read
shows it done); the answer's status, staff, times and `calendar` equal the database's at the end of the command. The
model derives the caller's words: "booked"/"moved" only if ok, confirmed and `calendar` synced or none (R12); ok
with `syncing` is "pending"; ok on a held visit is "held". `book` is ok only when confirmed (visitState maps
pending_external and rr to `calendar_unavailable`, held to claim-busy, book.ts:188-199).
- `book(staff, slot)`: slot free -> no calendar: confirmed, current null. Else pending, confirmed (INV-2) or failed
  (INV-9); rr only if the connection was dead in the database when book ran; busy only as claim-busy.
- `move(visit, slot, staff?)`: held or confirmed and the slot free -> ok: model times updated (INV-3); otherwise
  changed, slot_taken or invalid_state with nothing changed, or hold_expired with the visit now expired and nothing
  else changed.
- `cancel(visit)` -> INV-5. `keep(visit)`: rr -> confirmed, current row per R4.
- `release(row)`: owner -> succeeds iff (R5 or (live and needs_person)) and not R6 and not (current row of a
  pending_external visit, M:1613); then INV-10 is armed for that event.
- `finish`: confirmed, started -> completed/no_show; `undoFinish`: within 24 h -> confirmed or slot_taken.
- `jobPass`: no staff or time changes; under a live claim a row keeps `step_op` and `check_after`; lease released.
- `tick(seconds)`: one owner transaction (write flags on), visit by visit in ascending `block_start` order (no
  half-shifted pair meets the no-overlap check), shifts back by the same amount: visit times, blocks, hold_expires_at,
  finished_at; claim until; ledger sent_at, check_after, step_until, release_refused_at, unsettled_since, created_at,
  seen times; unavailable_since; every fake event and pending late write (land time at most SETTLE after its send).
  Not `updated_at` (the trigger rewrites it; it only orders work). Then due late writes land. Between commands only.
- `connection(staff, op)`: setUnavailable on/off, disconnect, reconnect same or other calendar id.
- `personEdit(event, delete | move)`: a person changes the event in Google (R7, Q3, brief 3 T12).
- `race(a, b)` smoke check, `Promise.all` of: confirm vs hold, hold vs jobPass, hold vs release, swap moves, move vs
  jobPass, cancel vs jobPass, and syncVisit (create timeout-late) vs jobPass with `unsettled_since` aged 31 min (after
  drain the event is on a live row). No 40P01/busy except claim-busy and R6; over 900 ms is a warning only.
**Faults** (queued, consumed by the next matching call): abort before send; timeout with late landing; timeout that
never lands; 5xx applied, not applied, or landing late (create, patch, delete); 401 twice; 403 denied; documented
4xx; 429 after retries; token source `unknown`; resolver unavailable; begin, begin_external or member write (move,
cancel, keep) answer lost (the RPC commits, the client gets a network error); record never lands; claim lapse (the
fake sets the claim's until to now() on receiving the request; it cannot test R10's arithmetic, R10's tests do).
**Drain** (section 1), then INV-4, INV-7, INV-11 and L1 to L4.
**Required shrunk failures on 39c5146**: F1 in 2 commands (create timeout-late plus record dropped, book; jobPass:
INV-8; INV-1 after a tick); the create 5xx-late; the three INV-4 sequences; F3; F2 (INV-11, L3); INV-10, also with
every rule of revision 4 (left-behind row needs_person; delete 5xx-late; lookup times out or answers 200; release;
tick: the delete lands). Lock-order
defects are proven by the deterministic tests of section 7, not by shrinking a race.

## 7. Concurrency
Facts: `set_updated_at` (tenancy.sql:36) and the index on `updated_at` (M:159) make every visit UPDATE non-HOT, so it
re-runs the exclusion check when in range; that check waits on a running writer of an overlapping tuple, not on a
row lock. So a writer into a range must hold that range's staff lock before it modifies anything in it.

**R8 one total order** for every lock a function can take:
1. contacts, in contact id order: the lead's current contact and, if it differs, the visit's own `contact_id` (they
   differ after `contact_merge`, C:873; a visit's `contact_id` is never updated, so reading it unlocked is safe);
   then the lead (`lock_lead` re-checks its contact). History (`add_event`: insert plus a contact UPDATE, C:211-214,
   called at M:761, :1775, :1810) goes only to contacts locked here; today a merged visit's history locks its old
   contact last and cycles with `contact_unmerge` (C:929-930). If the re-check fails (a merge or unmerge moved the
   lead after the unlocked read), the attempt was taken inside a subtransaction (a PL/pgSQL `begin ... exception`
   block) that is rolled back, releasing its contact and lead locks, and step 1 starts again with the contacts read
   anew. After two failed attempts the function writes nothing and answers `changed` (engine RPCs: nothing written;
   R1 covers a begun write). No function continues without the lead lock (today C:243-248 locks the new contact
   while holding the old, and M:639 ignores a null `lock_lead`);
2. the visit row, `for update` (lock only; it does not block exclusion checks);
3. every staff row it may write into, in staff id order (the visit's, and a move's target), taken by
   `lock_appointment` (new optional target argument); the staff id is read from the locked visit, which only a move
   (holding the visit) changes;
4. the visit's ledger rows `for update`; 5. other held visits, `skip locked` only (`expire_stale_holds`);
6. call rows, `for no key update`, all in one pass in call id order after everything above (the visit's own call and
   the calls of holds expired in step 5); 7. inserts (audit, history, new ledger rows, a hold's own row). The KEY SHARE
   a foreign key takes on insert does not conflict with `for no key update`, so inserts may precede step 6.
   `appointment_transition` no longer refreshes the call (today M:485-486, inside the loop of any multi-visit
   caller); each caller collects the calls of the visits it changed and refreshes each once, in call id order, last.
   The refresh then reads the final status, never an older one.
A hold has no visit row: contact -> lead -> staff -> expire -> insert -> call pass. Visit before staff, not staff
first, because the staff id comes from the visit and a visit lock does not block exclusion checks; staff first would
need an unlocked read, a staff lock and a re-check loop for nothing. After a call row nobody locks a visit or staff,
or a lead or contact it did not lock before the call (`contact_merge` and `contact_unmerge` run contacts -> calls -> leads, and first lock the calls they will move with
one `select ... order by id for no key update`; today `contact_unmerge` locks them in the scan order of its UPDATE (CU:967) while the sweep locks them in visit-id order (M:726), which cycles with any
function holding two call rows in another order; a hold on a person first expires that person's stale holds (M:844), so a test needs two stale holds that are both still stale when the job runs). Outside the chain, each in its own transaction and waiting on nothing after: connection rows (`for no key
update`, M:2336, :2374, :2441, :2552; staff then connection, never a visit after), the claim, the job lease.
**The claim** moves to a table `appointment_claims (tenant_id, appointment_id pk, token, until)`: taken by one upsert
(only where `until < now()`), released by one update, holding no other lock; begin, record, adopt and release only
read it, so it cannot cycle. Today M:995 and M:1009 UPDATE the in-range visit without the staff lock.
**One visit per transaction** for the flag job: candidate ids first, then a per-visit service (today M:1410, :1433,
:1463 lock visit after visit, which cycles against a hold once staff locks exist). The hold sweep (M:1908-1918, 500
per run) expires its batch with `skip locked` (out of range, no exclusion wait), then refreshes the collected calls
in one id-ordered pass; today each expiry locks its call at once (M:485-486), in visit order: a cycle with a hold.

Breaks of R8 today. Modify an in-range visit without its staff lock: confirm M:973 (P19), transition M:459,
begin_external M:1136 (its UPDATE at M:1051 precedes the transition at M:1140), follow M:1077, :1086, :1092, flag
(a) M:1420, release M:1619, resolve keep M:1662-1666, claim M:995 and M:1009. One staff of two: move M:1740 (a swap of
two visits between Alice and Bob: each waits on the other's old tuple). Call row: hold's INSERT (M:847) takes KEY
SHARE and `refresh_call_booking` (M:880 -> M:437) then asks FOR UPDATE, a lock upgrade: two holds from one call with
no contact on different staff deadlock, outside the exception block, so book.ts:79 says `busy`; the sweep and expiry
inside hold, move and undo lock calls in visit order; merged-visit history (step 1). Right for the staff lock: hold
M:838, undo M:1878, expire M:728. A staff lock in `appointment_transition` alone is not enough.

**Ruling on P19** (agrees with the finding, checked on fix/s2, widened above): the CI `busy` is a real 40P01 between
a confirm (visit -> UPDATE into range, no staff lock) and a hold (staff -> INSERT); READ COMMITTED, so never 40001.
Once R8 holds, `busy` from 40P01/40001 (book.ts:79, the hold, move and undo handlers) is allowed for no caller; the
handlers stay as a backstop tests assert never fires. `busy` stays only as claim-busy (`not_claimed`, book.ts:87;
confirm left `held` without the claim, book.ts:194-195) and for release under R6.
**Deterministic tests** (each fails today): (i) A takes `lock_staff(S)`; begin_external on V (held on S) starts; A
inserts an overlap on S: 23P01 at once, then begin_external finishes (today 40P01 after 1 s). (ii) with Alice's staff
locked, a move from Alice to Bob waits. (iii) a claim does not modify `appointments`. (iv) confirm, with and without
a calendar, waits on a held staff lock. (v) 50 parallel rounds each of confirm vs hold, swap moves, hold vs jobPass,
hold vs release, two holds from one call with no contact, the sweep vs a hold from a call with a stale hold, a
merged visit's move vs `contact_unmerge` (blocker holding the old contact): no `busy`, no 40P01. (vi) the lead of a
visit is merged and then unmerged between a move's unlocked read and its lock (blockers holding both contacts): no
40P01, the move succeeds or answers `changed`. (vii) 50 rounds of `contact_unmerge` of a contact with two calls, each
the source of a stale hold, against the hold sweep: no 40P01.

## 8. Open questions (all for the lead except Q4)
- Q1, Q2 R2 changes tests B4, M5 (a 5xx create or patch waits out the window unless the lookup proves it); R3 changes
  B9 (after 429 or 401 the booking is retried, not failed). Recommend adopt both; the lost-answer case B3 stays fast.
- Q3 a visit whose event keeps vanishing opens rows until seq 255, where `open_event_row` raises 22023 inside record
  (M:1044 via M:1092). Recommend: the third replacement in 24 h sets needs_person; follow catches 22023 the same way.
- Q4 (owner) visits confirmed before their person connected a calendar never get an event (R9). Recommend: a known
  limit for the first customer; backfill later if asked.
- Q6 R12 words for "done, still syncing": recommend "your new time is kept; the calendar is catching up" (S3's).
- Q7 a connection dead only by unavailability recovers only through a slot search's freeBusy or a reconnect, so its
  visits stay `needs_person` and new bookings go rr. Recommend: the job probes a dead connection with one read
  (calendar get) every 15 min and clears `unavailable_since` on success.
- Harness note for step B: property:399 derives `wanted` with held and without completed/no_show; use M:497.

## 9. Simpler design to consider
**One serialized writer per calendar connection, fed by an ordered outbox.** Member writes (book, move, cancel,
keep, release, finish) change only the visit and append an intent row; they never claim, begin or record. One lease
per connection runs its intents strictly in order, one provider call in flight, and alone writes ledger rows and the
pending/rr/confirmed follow-ups. No intent runs while an earlier outcome is unknown, so nothing skips work on
"converged". Removes: the claim table, R6, R13, flag-under-claim, the release-mid-write race (INV-10), the
converged-revert class (review 3 finding 1) and the engine's share of the lock order. Keeps: R1 to R3 and the windows
(provider uncertainty is inherent), R10 (a serverless lease still lapses), R11, R12, and every lock-order fix for
member writes (P19, swaps, call rows, contacts). Costs: a rewrite of begin, record, flag, adopt, release and the
book.ts step loop; a booking's calendar answer comes a job run later unless the writer is kicked inline; one stuck
unknown blocks that person's queue for up to SETTLE. Recommendation: finish the current design (each review found
narrower faults; R10 and the order are verified); take the outbox to the panel only if review 4 finds another
engine-race class. Review 4 ruled KEEP: it found no engine-race fault (the only class the outbox removes); its
fixes were table lines and sentences. Tripwire: a shrunk two-engine-writer failure that is not an outcome-table line.
