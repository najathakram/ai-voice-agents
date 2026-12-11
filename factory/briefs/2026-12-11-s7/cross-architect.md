# Architect seat: cross-examination answers (S7, O2)

Checked at 4d04470: 0300:178-182 (requeue only `where w.state = 'dead'`, resets attempts, rewrites payload), 0300:207-216 (claim order `next_attempt_at, id`), src/components/refresh/screen-refresh.tsx:62-67 ("Updated" line).

## (1) Reconcile steals the real webhook's key; backfill starves live webhooks: ACCEPT, AMEND
- Reconcile stops using `conversation.ended:<id>`. It uses its own key `reconcile:<conv id>` and event type `conversation.reconciled`, so the real webhook is never a duplicate. Both apply through the same `apply_call_snapshot` upsert on (provider, conversation id) with `p_event_at` precedence (0200:62); `recording.copy:<conv id>` dedupes the recording job, so effects stay single. Enqueue only when the item has `ended_at` older than 15 min (settle window, L-020) and the call is missing or `has_full_snapshot = false`.
- Starvation: migration 0800 makes `lane` take `event | reconcile | job`. `process-inbox` claims lane `event` first and fills the rest of the batch from `reconcile`. Reconcile enqueues at most 25 rows per run.
- Tests: an in-progress conversation is not enqueued; reconcile first, then the real ended webhook, gives `inserted` both times, one call row and one transcript set. 200 backfill rows plus 1 live webhook: the live row is processed in the first batch.

## (2) Drop the tenant /status page; calm note under "Updated": ACCEPT, AMEND
- Remove `src/app/(app)/status/page.tsx` and the tenant words "Up to date" and "Not checked yet". Staff JSON still reports "never ran". Tenants see one plain-text line under "Updated" on Today and Calls, shown only when Delayed: "New calls may take a few minutes longer to appear." No aria-live, no icon.
- Hysteresis without stored state: Delayed while any due event-lane row is older than 5 min, or any event-lane row processed in the last 10 min took longer than 5 min. Recovery therefore clears after 10 calm minutes. One test per boundary in `src/modules/ops/thresholds.ts`.
- Files: `screen-refresh.tsx` gets an optional `note` prop. New `src/components/ops/delayed-note.tsx`. One line each in `src/app/(app)/page.tsx` and `src/app/(app)/calls/page.tsx`. `ops_tenant_status()` returns only `delayed boolean` and `since`.

## (3) The repair pass must not requeue dead rows: ACCEPT, AMEND
- Reconcile never calls `inbox_enqueue` (it requeues dead rows at 0300:180-182). 0800 adds `inbox_enqueue_if_absent(...)`, an insert with `on conflict do nothing`, service role only. Only an operator's explicit requeue revives a dead reconcile row. Calls with a dead reconcile row are counted on the staff metrics as "needs a person".
- Test: a dead `reconcile:<id>` row after three repair runs keeps `state = dead`, keeps its `attempts`, and keeps its scrubbed payload (no PII rewritten).

## Builder split
- Same three briefs, still disjoint, same size estimates (within 6 h).
- B1 adds, in 0800: the `reconcile` lane value, `inbox_enqueue_if_absent`, and the lane-priority claim. In `process-inbox/route.ts`: a two-step claim. In `reconcile.ts`: the new key, the settle window and the 25-row cap.
- B3 drops `src/app/(app)/status/page.tsx` and `status-line.tsx`. It adds `delayed-note.tsx`, the `screen-refresh.tsx` prop, and one-line edits to `src/app/(app)/page.tsx` and `src/app/(app)/calls/page.tsx`. The lead checks those two page files against S6 before merge.
- B2 unchanged.
