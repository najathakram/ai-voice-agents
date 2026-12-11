# P26 review 1: independent adversarial review (HIGH risk: scheduling, database, tenancy)

Reviewer: Opus, read-only. Branch `fix/s2`, worktree `.claude/worktrees/s2`, HEAD 3c1535d. Scope: 89fd748 (reconciler, migration 0700)
and 9e5c875 (forward migration 0550). Inputs read: `product-build/factory/briefs/2026-12-11-p26/decision.md`,
`2026-12-11-p26-migration/decision.md`, `BUILD-REPORT.md`, `0550`, `0700`, `sync.ts`, `reconcile.ts`, `book.ts`, `provider.ts`,
the Google adapter's outcome mapping, `scheduling-reconcile.test.ts`, `scheduling-plan.test.ts`.

## Verdict: FAIL (1 blocker, 2 majors)

The design is the ruled O2 and most of it holds: one gate (`calendar_sync_record_service`) compares version, connection,
generation and times under the R8 lock order; a timeout is `unknown` and is looked up by id (409 then GET), never treated
as a cancel; a listing that is incomplete decides nothing; ownership is id-parse plus tenant-scoped row plus tenant stamp;
no cross-tenant read or write found. But one error path turns a failed database read into deletes of live bookings'
Google events, which is the opposite of the owner requirement.

## Blocker

**B1. A failed read of `calendar_connections` during a pass deletes the current event of every listed live visit.**
`src/modules/scheduling/sync.ts:480-485` reads the tenant's connections and drops the error (`conns.data ?? []`). With an
empty list `calOf` is empty, so every visit loaded through `extra` (`:491`, which still succeeds) gets `calendarId: null`
(`:502`). The planner reads `calendarId === null` as "this live visit has no calendar any more" and plans `delete` for its
current generation (`:129-131`). The listing itself was complete, so nothing stops it, and the pass reports `errors: 0`.
A statement timeout or a PostgREST blip (the role has an 8 s statement timeout) is enough.
Result: the Google copy of every confirmed visit on that calendar is deleted. The next pass probes and records
`removed_in_google` ("a person deleted it"), which is a false card, and the visits stay off Google (freeBusy no longer blocks
them) until a person presses Put back. Same class: the reads of `mine` and `extra` (`:487-491`) also drop their errors
(those fail safe today but hide the error).
Reproduced (scratch script, no repo change): stub service, `calendar_connections` select returns an error, one confirmed
synced visit with its event listed. `reconcileCalendar` → `{"listed":1,"complete":true,"writes":1,"errors":0}` and
`DELETE 3333...3300`. Control with the read succeeding: 0 writes.
Fix direction: any read error in `visitsFor` makes the pass incomplete (decides nothing, counts an error); a connection id
missing from `calOf` is "unknown", never "no calendar" (plan `none`); only a row whose `calendar_connection_id` is null may
plan the current-generation delete.
**Failing test needed** (unit, `tests/unit/scheduling-reconcile-errors.test.ts` or in `scheduling-plan.test.ts` with a stub
service): "a failed connections read during a pass deletes nothing": calendar_connections select returns an error, one
confirmed synced visit whose current event is listed → expect 0 `deleteEvent` calls and `result.errors >= 1`.
Today: 1 delete, errors 0. Add the twin for a visit whose connection id is absent from the connections answer.

## Majors

**M1. A visit moved through a person without a calendar never reaches the next calendar; the owner gets a false
"removed in Google" card (or the sync sticks).**
`0700:103-119`: the generation is bumped only when the connection changes between two non-null connections. A move
Alice (calendar) → Carol (no calendar) sets `calendar_connection_id` null (`0700:628`) and leaves `synced_version` at its
old non-null value. The pass then deletes the gen-0 event on Alice's calendar (planner `calendarId === null`, correct). A
later move Carol → Dave (calendar) sets the connection again with no generation bump, and `syncVisit` takes the patch path
because `synced` is non-null (`sync.ts:297-300`). Dave's calendar has no such event: 404 → `removed_in_google` ask
(`sync.ts:323-326`). On a shared calendar the id is held by our own cancelled stub, and a patch of a cancelled event is
undocumented (adapter answers `unknown`), so the visit is retried every run without end. If the pass did not run during
Carol's interval, Alice's gen-0 event also stays forever (planner `:133-135`: current gen on another calendar is only
reported).
Fix direction: when the connection becomes null, or changes from null to non-null after an event existed, take the next
generation and null `synced_version` (or treat `synced` as belonging to a connection).
**Failing test needed** (`scheduling-reconcile.test.ts`): "move Alice → Carol (no calendar) → Dave: within 10 minutes Dave's
calendar has 1 event at the row's times, Alice's has 0, no ask". Today: `removed_in_google`, 0 events on Dave's calendar.

**M2. One visit that always fails holds its whole connection in backoff and blocks that calendar's listing: no per-visit
backoff exists.** `next_sync_at` is never set to a non-null value anywhere (only nulled: `0700:122, 832, 843, 868, 1093, 1152,
1157`), so the due list (`0700:942-945`, oldest `sync_dirty_since` first) puts a poisoned visit at the head of every run.
Every failure of it calls `calendar_sync_note_service(ok=false)` (`sync.ts:328, 341, 356`), which backs off the shared
connection; `reconcile.ts:119` then skips every later visit on that connection, and `calendar_reconcile_due_service`
excludes connections in backoff (`0700:968`), and the visit phase runs before the calendar phase each run. A deterministic
refusal (a 4xx the contracts record as `failed`, or the patch-on-cancelled case in M1) therefore keeps the listing of that
calendar from running for as long as the visit fails: other visits' person-edits, person-deletes and late-patch repairs on
that calendar are not repaired within 10 minutes, and nothing flags them. The poisoned visit itself gets a `stale` card at
30 minutes, but stays in the due list for ever (`stale` is included).
Fix direction: set `next_sync_at` from `sync_attempts` on a per-visit failure (1, 2, 4, 8, 10 minutes) and charge the
connection backoff only for connection-level outcomes (`unavailable`, `auth_revoked`, `rate_limited`, timeouts, 5xx), not
for a visit-specific refusal; run due calendars even when a visit failed earlier in the same run.
**Failing test needed** (`scheduling-reconcile.test.ts`): "one visit whose create is refused every time does not stop the
others": visit X create `failAlways("create", "failed")`, visit Y on the same connection moved, visit Z's event dragged by a
person → within 10 minutes Y is synced at its new time and Z is asked `edited_in_google`; X has `stale` and its
`next_sync_at` is in the future. Predicted today (not executed): Y and Z unrepaired in some orderings, listing of the
calendar skipped while X fails.

## Minors

- `0700:1045-1051` the dead-connection outer loop selects every visit on a dead connection whose problem is not
  `no_calendar` (cancelled history included) but the inner function (`:999-1001`) ignores those, so the same connections
  are selected every minute for ever; with `limit 200` and no order, real ones can starve (each `replaced` connection adds
  to the set). It also calls `connection_dead()` per appointment row over the whole table every minute.
- `0700:1007` and `:1005-1008`: a dead visit on a dead connection is recorded synced ("removed") though its event still
  exists. Safe today only because the planner deletes dead visits' events regardless of `synced`; the column now states
  something untrue (L-019 spirit). Comment it or use a separate marker.
- `0700:124-126`: a held visit that was moved keeps the move time as `sync_dirty_since` through confirm, so its pending
  booking can go to a person up to the hold length early (rule (b), `:1057`).
- `0700:179-242` `lock_visit_ordered` returns null after 3 lock retries; every caller answers `not_found` (users) or nothing
  (record RPC). Answer `busy` instead.
- `sync.ts:488-491`: `mine` is capped at 2000 rows and `extra` is `.in("id", named)` with up to 5,000 ids in one URL; both fail
  silently (no probe, no cleanup, no error counted). Folds into the B1 fix.
- `reconcile.ts:52, 128-131` + `sync.ts:386, 431`: a calendar pass can run 40 s after the 50 s cut, past the 90 s lease, so
  two runs can overlap. Safe by the record gate, but repeat provider calls; cap the pass by the remaining run time.
- Gen 255: after `refused`, Put back patches gen 255 on the new calendar (404 → `removed_in_google` → Put back → `refused`),
  a card loop; and Alice's gen-255 event is never removed (`sync.ts:133-135`).
- `planCalendar` 'duplicate' Put back re-asks next pass (expected) but there is no way out except Keep; say so on the card.
- `0550:1`: header says "(public.calendar_events) replaces the old event ledger"; 0550 creates the ledger and 0700 drops it.
- Tests: every test connection gets a distinct account e-mail (`tests/support/scheduling-world.ts:135`), so the common
  shared case (one Google account, several staff on one calendar = one identity, one listing) is never exercised; add one
  run of "two connections on one calendar id" with the same e-mail. The builder reports the restated ledger (58), property,
  concurrency (i), smoke and pgTAP files green-after only, never red; the integration suite and the 1-hour property file
  did not finish locally. CI green on both is a merge condition.
- 0700 on a database holding a `pending_external` visit without a live ledger row fails at the new check (`:1296`): fine
  today (no shared database), worth one line in the header next to the export instruction.

## 0550 migration check (no finding)

- `git diff origin/main -- supabase/migrations/20261209000500_scheduling.sql`: empty (0 lines).
- 0550 body after the drops is byte-identical to the pre-9e5c875 branch 0500 (`diff` exit 0 on the trailing 2675 lines).
- Every function main's 0500 creates (53) is dropped with the exact signature main's 0500 revokes (set difference empty
  both ways); 15 triggers, 7 policies, 9 tables match main's 0500. Indexes, grants and RLS go with the tables and are
  re-created by the body. Main's 0500 alters only `calls_disposition_check` and `contact_events_kind_check` outside its
  tables; the body re-applies both. No view, type, sequence or comment to leave behind. No later migration (0600,
  20261212030x) references any object 0700 drops; no function left in 0550 still references the ledger after 0700.
- I did not re-run the pg_dump comparison; the builder's evidence plus the above is consistent with it.

## Checked and holding

- Confirmed only by the record RPC: `0700:819-836`; `book.ts:203-208` answers success only from the state read after it.
- L-020 / L-027: timeouts are `unknown` (`provider.ts:165-183`); create 409 → GET; 404 after 409 → retry without bump;
  probe treats only a definite 404 or cancelled stub as absence; a 5xx/timeout on a probe counts an error only.
- Late or overtaken writes: every record compares version + connection + gen + times under locks (`0700:813-823`); a stale
  patch that lands late is re-patched by the pass (older stamp → silent repair).
- Old generation deleted only after the current one is synced: inline (`book.ts:190`) and planner (`sync.ts:124-126`).
- Ownership: event id must parse to a visit loaded with `.eq("tenant_id")`; listings carry exactly one `rcpt_tenant`
  filter; a foreign tenant stamp is left alone. Service RPCs revoked from `authenticated`; the card RPC checks owner or
  manager; the new FK is composite with `tenant_id`.
- Unit: `corepack pnpm exec vitest run tests/unit/scheduling-plan.test.ts tests/unit/scheduling-status.test.ts` exit 0,
  23 of 23 (04:17). Integration and property suites not run (CI, per brief).
