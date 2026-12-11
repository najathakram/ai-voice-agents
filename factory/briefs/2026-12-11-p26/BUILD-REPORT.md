# P26 build report (O2 desired-state reconciler)

Builder run on worktree `s2` (branch `fix/s2`, base 8a12705). Nothing is staged or committed. `supabase/config.jsonc` shows as modified (local ports only) and must not be staged. Decision: `factory/briefs/2026-12-11-p26/decision.md` (in the product-build worktree).

## 1. Red first (against the old engine at 8a12705, before migration 0700)

Run from a copy of the old source with its own migrations, on the local `ai-receptionist-s2` stack only. Logs: `%TEMP%\p26\red-*.log`, `/tmp/p26-old/red-model.log`.

| File / test | Wrong value on the old engine | After |
|---|---|---|
| reconcile: 409 then cancelled GET bumps gen | status `failed`, wanted `pending_external` | pass |
| reconcile: 409 then 404 retries, no bump | status `failed`, wanted `pending_external` | pass |
| reconcile: confirm during backoff, no provider call | `confirm.ok` true, wanted false | pass |
| reconcile: Google down 60 min then recovers | status `failed`, wanted `confirmed` | pass |
| reconcile: record refuses a stale version (caller) | false, wanted true | pass |
| reconcile: record function answers stale | `PGRST202` (function missing) | pass |
| reconcile: cancel deletes inline, pass repairs a failed delete | 0 events, wanted 1 | pass |
| reconcile: undo of done keeps the event | `too_early` (setup could not reach done) | pass |
| reconcile: a person's delete asks, never re-inserts | problem null, wanted `removed_in_google` | pass |
| reconcile: our stale late patch repaired silently | ends 16:00, wanted 17:00 | pass |
| reconcile: two tenants on one calendar id | 0 list filters, wanted exactly 1 per list | pass |
| reconcile: same id twice | null, wanted `duplicate` | pass |
| reconcile: page 2 not fetched | gen undefined, wanted 0 | pass |
| reconcile: list lag omits a fresh insert | gen undefined, wanted 0 | pass |
| reconcile: revoked connection | problem null, wanted `no_calendar` | pass |
| reconcile: gen 255 asks instead of wrapping | column `calendar_connection_id` missing | pass |
| migration: legacy event without stamp is adopted | stamp undefined | pass |
| fixes2 J5: reconnect replaces, visit follows, event adopted | `connectionId` undefined | pass |
| model: F1 adopt, 5xx-late create, F3 429, late patch, late patch overtaken, F2 (INV-11) move to Bob down, person drags (restated present_late), F2 Alice down for good, late delete of old generation, smoke | 10 of 15 failed (e.g. `true` wanted `false`; time 17:00 wanted 16:00; problem undefined wanted `edited_in_google`; undefined wanted `off`; column missing) | pass |
| model controls (INV-4 a and c, R7, clean run, Keep control) | pass on the old engine too (they are controls) | pass |
| unit scheduling-plan | cannot import `@/modules/scheduling/sync` | pass |
| unit scheduling-status | `calendarStateFor is not a function` | pass |
| unit google-calendar (stamp, `sendUpdates=none`, list) | request had no stamp / list missing | pass |

Not recorded red (by construction these use 0700 columns, the new world helpers and the new record function, so they fail on the old engine at the first line): the restated ledger file (58 tests), the property file, concurrency guard (i), the smoke races and the new pgTAP file. I did not run them against the old engine one by one. They are reported as green-after only.

## 2. What changed (against the decision's expected diff)

| Area | Added / removed | Decision expected |
|---|---|---|
| src (`sync.ts` new 520, `book.ts`, `reconcile.ts`, `provider.ts`, `calendar.ts`, `queries.ts`, `status.ts`, `types.ts`, `actions.ts`, `resolver.ts`) | +819 / -360 | +600 / -500 |
| SQL (`20261211000700_scheduling_sync.sql`, new) | +1324 / -0 | +460 |
| tests (integration, unit, support, pgTAP 005) | +2227 / -3451 | +1900 / -2900 |
| docs (`provider-contracts.md` section 15, code map) | +46 / -20 | +40 |

The migration is about 2.9 times the estimate. Reasons: the backfill from the old ledger, drops of the ledger and its RPCs, full re-creation of the user RPCs that read the ledger (hold, confirm, move, cancel, resolve, finish, JSON and state helpers), the sync RPCs, and the lock-order `create or replace` of `lock_lead`, `refresh_call_booking`, `expire_stale_holds`, `contact_unmerge` (see 5). The tests are longer and the removals larger than estimated because the ledger and model files were rewritten, not trimmed.

## 3. Removed

- Table `calendar_events`; columns `current_event`, `settle_token`, `settle_until`.
- RPCs: `appointment_claim_settle_service`, `appointment_release_settle_service`, `appointment_begin_external_service`, `calendar_event_begin_service`, `calendar_event_record_service`, `calendar_events_flag_service`, `calendar_events_due_service`, `calendar_event_adopt_service`, `calendar_event_release`; private `open_event_row`, `appointment_follow_ledger`, `claim_holds`, `calendar_event_converged`, `calendar_event_wanted`, `calendar_events_guard`.
- Code: step protocol, claims, recheck and settle in `book.ts` and `reconcile.ts`; `tests/support/model-real.ts`.
- Tests dropped per the decision: model INV-10 (both), the present_late group, ledger T13, concurrency (iii), unit model-invariants lines 94-127 and 174-265 (INV-2 and edges kept). The ledger T-groups for claims, begin/follow tables, adopt, release and ledger guard were restated on the new columns or dropped because the thing they tested no longer exists.

## 4. Gates

| Gate | Exit | Result |
|---|---|---|
| `corepack pnpm lint` | 0 | no errors, no warnings (12 unused-import warnings in the new concurrency files were fixed) |
| `corepack pnpm typecheck` | 0 | clean |
| `corepack pnpm test` (unit) | 0 | 30 files, 380 tests |
| `corepack pnpm test:rls` (pgTAP) | 0 | 9 files, `005_scheduling` 472 of 472 (rewritten; was 569 planned, died at line 122 on the removed claim helper) |
| `corepack pnpm build` | 0 | compiled, TypeScript 2.3 min on the starved host |
| `corepack pnpm test:integration` (all files, default timeouts) | 1 | run 1 (about 15 min): 3 real failures, all fixed: `scheduling-fixes` busy test (`not_claimed` no longer exists, assertion dropped, title restated), `scheduling.test` console test (second booking now uses another slot because a failed create leaves the first visit waiting), smoke race `contact_unmerge` (57014 statement timeout while the test held a lock: helper waited by poll count, now by wall clock). 12 passed. Run 2 (66 min, host starved): 9 files failed on 10 s hook timeouts and 30 s test timeouts. |
| integration, local config with 120 s test and hook timeouts (scratch config, deleted) | n/a | every file except the property file ran; only failure: reconcile "Google down 60 min then recovers" timed out at 120 s (it passes in 1 to 2 s unloaded, 18 of 18 earlier). Ledger (58), model, concurrency guards, smoke, fixes, fixes2, migration reported no failure. I stopped this run on the lead's order before the last files finished. |
| `scheduling-ledger.property.test.ts` | not run to the end | one profile has a 1 hour timeout; on the starved host it ran for 54 minutes without finishing. Last complete run (before the final INV-2 fix): 5 of 7 passed; the two failing seeds (1006 and 7008) pass in isolation after the fix. Left to CI by the lead's order. |
| Double run of model and concurrency files, twice in a row | not done | host starved; lead moved the full suite to CI. Evidence: model and concurrency guards passed in each full run where the host let them start (run 1 and the local-config run); the guards plus smoke were 13 of 13 in isolation earlier. |

Ordering note: the property file and the double run are the two things the brief asked for that were not delivered locally. CI is the judge for them.


## 5. Design additions and deviations (for the lead)

- Calendar identity is calendar id plus account (`account_email`, else the connection id), not the calendar id alone: due grouping, the gen-bump trigger and `visitsFor` use it. Two accounts that both use "primary" were treated as one calendar otherwise (found by test H5). A reconnect without an account e-mail therefore counts as another calendar and takes the next generation (only tests save a connection without an e-mail).
- Extra columns: `sync_dirty_since`, `sync_seen_starts_at`, `sync_seen_ends_at`. Extra service RPCs: `calendar_sync_load_service`, `calendar_sync_note_service`, `calendar_sync_backoff_service`. Record kinds `present`, `removed`, `problem`, `bump_gen`.
- `no_calendar` and `off` show calendar state "none". `no_calendar` is not answerable on a card; a reconnect clears it.
- A refused or unclear create never fails a visit: it stays pending and goes to a person after 30 minutes plus a run (old tests that expected "failed, slot freed" were restated; `scheduling.test.ts` console-silence test now books a second slot).
- A `reconciliation_required` visit self-heals to `confirmed` when Google shows it with the row's times.
- Keep on a visit that needs checking = `off` (no more Google writes). Audit reasons are `stale` and `no_calendar`.
- Lock order (P19/R8): `lock_visit_ordered` rewritten (contacts by id, job, staff, visit; each attempt in a sub-transaction, retry on `LL001`), plus ordered locks in `lock_lead`, `refresh_call_booking`, `expire_stale_holds`, `contact_unmerge`. Found by the restated concurrency guards (40P01 and 55P03 before the change).
- `tests/support/owner-sql.ts`: `OwnerSession.send` waits for its marker on stdout and stderr (an error arriving after the stdout marker was lost). New `waitBlockedWithin` (wall-clock bound) for the smoke race that holds a lock under the 8 s role statement timeout.

## 6. Not done or not verified

- The pg_cron plus pg_net job (owner answer 3) is not wired: it needs a deployed URL and a Vault secret. The route `/api/jobs/scheduling` and `runSchedulingJobs` are ready.
- Google contract facts (section 15 of `provider-contracts.md`) are carried from the decision, not re-fetched; no live Google call was made. Live behaviour of `privateExtendedProperty`, `sendUpdates=none` and cancelled stubs is unverified.
- No website page in the repo carries a Google sync claim, so the owner's website sentence was not placed anywhere. The pending words are in `status.ts` (`pendingWords`).
- No calendar card UI was added beyond the server action `answerCalendarCard` and `listCalendarLeftovers`; the screen work belongs to P27/P28.
- Old events left behind after a reconnect to a different calendar (the old connection is replaced, so unreachable) are not tracked as leftovers.
- No whole-suite baseline of the old engine was taken.
- The restated ledger, property, concurrency (i), smoke and pgTAP files were not run red (see section 1).
- Lessons register not edited (the register on this branch ends at L-035 and the lead's branch has L-036 and L-037, so ids would collide). Candidate lessons: (1) every lock path that locks a parent and a child takes them in one order and retries in a sub-transaction; (2) a calendar is identified by id plus account; (3) a test helper that holds a lock under a role statement timeout must bound its waits by wall clock; (4) a helper that reads stderr and stdout from one process needs a marker on both pipes.
- The host was saturated by other sessions during the gates (two stray `python -` processes at 100 percent CPU, PIDs 11332 and 18572, not started by me and not stopped, plus other worktrees running tsc and eslint). One whole-suite run took 66 minutes and 9 files failed on hook and test timeouts that are not product failures; see section 4 for the run that counts.

## 7. Migration ruling (P26 forward migration, `factory/briefs/2026-12-11-p26-migration/decision.md`)

`20261209000500_scheduling.sql` is restored byte for byte from origin/main; the branch shape lives in the new `20261209000550_scheduling_v2.sql` (explicit drops of the 15 triggers, 7 policies, 53 functions and 9 tables that 0500 created, no cascade, then the former edited 0500 body verbatim). It sorts before 0600, which is unchanged.

| Check | Result |
|---|---|
| `git diff origin/main -- supabase/migrations/20261209000500_scheduling.sql` | empty |
| `node scripts/check-migrations-immutable.mjs` (after commit) | exit 0, 0 changed migrations |
| Fresh `corepack pnpm db:reset` (local s2 stack, 11 migrations incl. 0550) | applies cleanly |
| pg_dump --schema-only (schemas public, private, with grants, policies, triggers) before the change (branch 0500, 7583 lines) against after (0500 + 0550, 7583 lines) | identical; the only differing lines are the two random `\restrict` tokens; no ordering noise at all |
| pgTAP (`corepack pnpm test:rls`) | 12 files, 922 tests, PASS |
| lint, typecheck, unit (43 files, 523 tests) | exit 0, 0, 0 |

Limit: 0550 deletes scheduling rows if applied to a database that already ran main's 0500 with data. None exists (no staging or production); only throwaway local and CI stacks have run it. Integration suite and the property file were not run here (CI).
