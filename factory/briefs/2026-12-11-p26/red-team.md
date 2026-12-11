# P26 Red team: three strongest ways O2 fails

Pinned fix/s2 @8a12705 (worktree s2, `git rev-parse` checked). `M:` = `supabase/migrations/20261209000500_scheduling.sql`.
Google facts checked 2026-12-10 at developers.google.com: events.list reference (`privateExtendedProperty` "Matches only private
properties"; cannot be combined with `syncToken`, and neither can timeMin/timeMax/updatedMin; maxResults default 250, max 2500;
showDeleted returns `status=cancelled`). events.move reference ("moves an event to another calendar", needs access to both).
Verdict: O2 is still the right shape, but as written in options.md:55-60 it breaks two owner rules and one cross-staff
invariant. The three fixes below are small. Make them conditions of the ruling, not later work.

## F1. Move Alice -> Bob: the old event is deleted before the new one exists, and the visit still reads "confirmed"

- **Code facts:** there is no `confirmed -> pending_external` edge (M:338-350). O2 makes `gen + 1` on a connection change and
  treats every event with `gen < current` as a stray to delete (options.md:55, 58). docs/05-booking.md:21 says "Reschedule
  safely without dropping existing booking before replacement confirmed". CLAUDE.md:11 says "pending is not success".
- **Scenario:** at 09:00 the owner moves Tue 14:00 from Alice to Bob. The DB commits (gen 1, connection Bob). Bob's
  connection is in backoff (Google 503 for him, or his token is refreshing), so the inline insert on Bob fails. At 09:03
  Alice's 5-minute list pass sees gen-0 for a live visit at gen 1, calls it a stray and deletes it. Bob's backoff runs
  2, 4, 8, 10 min. **What people see:** neither calendar shows the visit for up to about 25 minutes. Bob adds a private
  dentist slot at 14:00 because his Google Calendar shows him free. The dashboard says **confirmed**. Nobody is asked,
  because only pending visits go to rr after 30 minutes (L1), and this visit is not pending. If Bob's connection is
  revoked rather than slow, it stays this way until a person notices `sync_problem`.
- **Fix:** delete the old-gen event only after the record RPC has stored `synced_version = sync_version` on the new
  connection. A confirmed visit whose current gen is not yet synced reads "syncing" on the dashboard and in R12 answers
  ("reserved, we'll text you"). It goes to a person after 30 minutes, exactly like a pending visit.
- **Test:** existing `scheduling-model.test.ts:837` "F2 (INV-11): move to Bob with the create refused…". Restate it as:
  move to Bob, Bob create fails with 503 for 60 min, run Alice's pass, then drain. **Wrong value (naive O2):** after
  Alice's pass, `fake.events("alice").length === 0 && fake.events("bob").length === 0` while the status reads
  `confirmed` and no ask is open. **Right value:** Alice still holds gen-0 until Bob's gen-1 is recorded synced, at every
  step. If Bob is still failing at 30 minutes plus one run, a person is asked. Today (O0) this history passes, because
  the ledger keeps Alice's row until the replacement converges. O2 must not regress it. Add the same history to the
  `:1005` fc.commands drain check: "a live visit always has ≥1 event of ours on some reachable calendar after its first
  confirm".

## F2. Two staff (or two tenants) on one Google calendar: the pass deletes live events, then blames a person

- **Code facts:** the only uniqueness is `calendar_connections_live_uidx (tenant_id, staff_id)` (M:191-192). Nothing is
  unique on `provider_calendar_id` (M:169). Small trades often point every tech at the owner's one calendar.
- **Scenario:** Alice and Bob both connect `owner@shop` primary. Alice's pass lists tenant-A events. It finds Bob's
  confirmed Wed 10:00 visit, and no live visit *on Alice's connection* wants it, so it deletes the event. Bob's pass then
  sees his visit's event missing, bumps gen and re-inserts it. Alice's pass deletes it again. On the second removal
  within 24 h, O2 sets `sync_problem = removed_by_person` (options.md:56). **What people see:** Wed 10:00 flickers on and
  off the owner's calendar. The owner is told "a person removed this event", which is false. Every pass costs quota.
  With two tenants on one calendar and a filter on an app-wide property (not tenant), the pass deletes the other
  tenant's events. That is a cross-tenant effect (security.md: stop on cross-tenant errors).
- **Fix:** key the reconcile per *calendar* (tenant + provider_calendar_id), not per connection. Delete only an id that
  parses as `eventIdFor(visit, gen)` for a visit in this tenant, where that visit is non-live or the event's gen is below
  the visit's current gen *and* the current gen is synced (see F1). Filter on ONE private property (tenant id). Never
  touch an id that cannot be mapped.
- **Test (new):** `tests/integration/scheduling-reconcile.test.ts`, "two connections on one calendar id keep both
  visits". **Wrong value (naive per-connection O2):** after two passes `fake.events(cal).length === 1` and Bob's visit
  has `sync_problem = 'removed_by_person'`. **Right:** 2 events, no ask, 0 deletes. A sibling test, "two tenants on one
  calendar id", must show 0 cross-tenant deletes and 0 cross-tenant reads.

## F3. Today's events carry no private property: after the switch, every pass sees them as missing

- **Code facts:** the insert body today sets id, summary, location, start and end, with no `extendedProperties`
  (src/integrations/google/calendar.ts:210-216). A `privateExtendedProperty` list "matches only private properties", so
  it can never return a legacy event. Event ids today are `visit hex + seq` (book.ts:152), and the ledger may hold
  several seqs per visit (late creates, moved rows).
- **Scenario:** the 0700 migration runs on staging, which holds synthetic visits booked by today's code. First pass:
  every confirmed upcoming visit's event is "not listed", so it is treated as deleted by a person. Gen + 1 and a
  re-insert give **two events per visit** on the staff calendar. The "second removal → ask" rule then floods open items.
  Old-seq strays from today's ledger (late creates for cancelled visits) are invisible to the filtered list for ever,
  so "no event of ours for a non-live visit" (INV-7, kept in the `:1005` drain) is false on migrated data. The same
  thing happens after a reconnect, when J5 adoption "by listing" (options.md:60) cannot see legacy events.
- **Fix:** (a) Never bump gen on "not listed". GET the exact id first; only 404 or `status=cancelled` counts as
  removed. This also covers list lag and a pass that ran out of budget before page 2 (`nextPageToken`). (b) The
  migration job PATCHes every exists/unknown ledger row's event to add the tenant property (current seq → gen; other
  seqs → delete if the visit is non-live), exports `calendar_events`, and only then drops the table. Dry-run it on
  staging with synthetic data.
- **Test (new):** `tests/integration/scheduling-migration.test.ts`, "legacy event without property is adopted, not
  duplicated". Seed a confirmed visit plus a property-less event `visit+00`, and a cancelled visit plus a stray
  `visit+01`, then run the migration and two passes. **Wrong value (naive O2):** 2 events for the confirmed visit,
  `gen = 1`, the stray still present. **Right:** 1 event (`visit+00`, now with the property), gen 0, the stray deleted,
  0 asks. Also a paging variant in the new reconcile file: page 2 is not fetched within the budget, giving 0 gen bumps.

## Weaker attacks checked (O2 holds if the fixes above land)

- **Confirm timed out, event really created:** the caller hears pending. The next run re-sends the same id, gets 409,
  then a GET, then confirmed (options.md:54). The risk is a GET that lags after a 409: treat 409 + 404 as "retry next
  run", never as gen + 1. Google says it "cannot guarantee ID collisions are detected", so the pass must delete a second
  event of ours for one visit (user seat).
- **Google down for an hour:** it holds if the inline insert is skipped while the connection is in backoff (bug seat).
  Otherwise every caller waits the 8 s budget. rr -> confirmed exists (M:340).
- **Person edit or delete:** a ping-pong is bounded by "second time asks". The user seat's ask-first card is better
  for the owner.
- **Clock skew:** every window in O2 runs on the DB clock (`next_sync_at`, the 30 min rr). Google's `updated` time must
  never be compared with `now()`. If "edited within 24 h" is decided from Google's `updated`, use our own pass timestamps.
- **events.move** is atomic and keeps one event, but it needs one token with access to both calendars, which separate
  staff OAuth connections do not give. F1's "delete only after the new one is synced" is the general rule.
