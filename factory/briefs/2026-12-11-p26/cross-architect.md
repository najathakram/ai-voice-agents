# Cross-examination: Architect seat answers on O2

## 1. Shared calendars and OR-ed filters (Bug seat)

- **Filter:** each list call uses ONE `privateExtendedProperty`, `rcpt_tenant=<tenant_id>`. With one constraint, the OR behaviour cannot matter. Everything else is checked in code.
- **Stamp on every write:** `extendedProperties.private` carries `rcpt_tenant`, `rcpt_conn` (connection id) and `rcpt_v` (the sync_version the write carried). Whether a patch merges or replaces this map must go into provider-contracts.md before the build (CLAUDE.md:10).
- **Which events the pass may touch:** the pass for connection C may write or delete an event only if all of these hold:
  - its id parses as `eventIdFor(visit, gen)`;
  - the visit exists in C's tenant;
  - `rcpt_tenant` matches;
  - `rcpt_conn = C`.

  Allowed actions:
  - **Delete** only when the gen is lower than the visit's current gen, or the visit is terminal (cancelled, failed or expired). completed and no_show can go back to confirmed, so they never trigger a delete.
  - **Compare and patch** only when the event is the visit's current gen and `calendar_connection_id = C`.

  Anything else that carries our property gets reported to a person and is never changed. That covers a foreign id, another connection's stamp or an id we cannot map.
- **Result:** staff or tenants sharing one Google calendar never touch each other's events. No uniqueness rule on calendar_id: a shared team calendar is normal.
- **Owner question:** two staff sharing a calendar means freeBusy blocks both.
- **Absence is not deletion:** a missing event in a list never counts as deleted. Only a GET of the exact id answering 404 or cancelled does. If a pass runs out of budget before the last page, it makes no delete or gen decisions for that calendar in that run.
- **Schema and diff:** no new table. The gen check constraint (`<= 255`) is new. About +60 src lines.

## 2. A person's edit, saying "moved", and duplicates (User seat)

- **Detecting a person's edit:** the pass finds the current-gen event with times different from the row's.
  - If `rcpt_v` is below the row's sync_version, our own stale or late write landed. The pass repairs it silently.
  - If `rcpt_v` equals the last version we wrote, someone changed the event after our write. A drag in Google does not change private properties. This is a person's edit.
  - A person's deletion is detected by a GET answering 404 or cancelled on a live confirmed visit.
- **Respecting a person's edit:** we never revert it silently.
  - `sync_problem` becomes `edited_in_google` or `removed_in_google`, and the pass stops writing that visit.
  - An open-items card names the change. It offers "Use 11:00", which is an ordinary move with a slot check and a text to the customer, or "Put it back". For a deletion it offers "Cancel the visit" or "Put it back".
  - Our records keep the visit's time meanwhile (DB is truth, the exclusion holds).
  - **Fallback:** if nobody answers by 60 minutes before the visit starts, we put it back and notify. The card says so. This replaces my earlier "revert once, then ask".
- **Saying "moved":**
  - **Caller:** hears "moved" only after the new write (a patch, or an insert on the new person's calendar) answered 2xx, or 409 then a GET that is ours, not cancelled and at the row's times, and the record RPC accepted it. Otherwise the caller hears: "Your new time is reserved; we'll text you when it's confirmed."
  - **Visit:** stays confirmed in our records. The old booking is not dropped (docs/05:21). R12 is kept.
  - **Owner:** sees "updating Google Calendar" until the write is recorded.
  - Cancel and move send the delete for the old event inline (best effort), and the pass is the backstop.
- **Duplicates:**
  - Two of our events for one live visit with different gens: keep the current gen and delete the lower one (the pass rule above).
  - Two events with the same id (a collision Google did not detect): delete neither, and ask a person. A delete by id cannot pick between them.
  - An event that carries our properties under a foreign id (a person's copy): report only.
- **Schema and diff:** sync_problem gets three values (`edited_in_google`, `removed_in_google`, `duplicate`). The card uses existing open items plus two server actions. About +120 src lines, +150 test lines.

## 3. Other risks that change O2's shape

- **409 path and the record RPC:** confirm needs status not cancelled, our tenant and connection stamp, the current gen id and the row's times. A 409 followed by a cancelled GET bumps gen and inserts again.

  The record RPC follows R8: it takes the staff lock first, because pending_external to confirmed re-checks the exclusion constraint (the P19 shape). Then it compares sync_version, connection and gen in the same transaction (RouteFlow L-301).
- **Two writers, no claim:** the pass compares Google's times with the row, never trusting synced_version alone. Acceptance test: a stale late patch is repaired within 10 minutes, visit stays confirmed.
- **Google down:** a connection in backoff skips the inline insert; confirm answers "pending" at once.
- **Old data:** events written today carry no property. The migration backfills `calendar_connection_id` and gen from the current ledger row and marks those visits dirty. The first sync of each one does an insert, which gets 409, then a GET by exact id, then a patch that adds the stamp.

  Non-current ledger rows are synthetic only (nothing released): export on staging, dry-run, drop. About +40 SQL lines.
- **Contracts first:** provider-contracts.md gains an events.list section, and the fake calendar gains paging, OR filtering, list lag and id-only cancelled events (Bug seat bundle).

## Net effect on O2

- **Schema:** one forward migration, owner-approved first: gen check, three sync_problem values, backfill, staff lock in the record RPC. No new table.
- **Diff:** about +430 lines over my estimate (src +180, SQL +60, tests +190 net). New total about +2,950/-3,400; still the smallest end state.
- **Scores:** unchanged. O2 = 3 (one home 4, simplicity 3), top. The veto on O0 stands.
