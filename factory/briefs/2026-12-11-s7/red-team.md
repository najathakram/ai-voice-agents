# Red team: O2 with bug seat changes and user seat placement adopted

Pins @4d04470. UNVERIFIED = no fetched page backs it.

## F1. Synthetic row takes the ended key for good, with worse data than the webhook it blocks

Scenario: endpoint down 40 min; reconcile (after settle) wraps a list item as `conversation.ended:<id>`. Svix retries for about 27 h (contract :74), so the real webhook lands later as `duplicate` (ingest.ts:53-68). The envelope is lossy: caller number and SID live in `data.call_info` (webhook-schema.ts:15-21), and list items carrying call_info is UNVERIFIED; agent/project shape on list items too. `resolveAgent` skips the project check when project is null (process.ts:35); list `project` defaults to `main` (contract :143), so other-project agents are never listed while the cursor moves. p_full true sets `has_full_snapshot` for good and replaces turns (0200:267-278), so if post_call_transcript is not ready the repair pass never fires.
Not closed: the settle window is a time gate, not a content gate; the same key still makes the synthetic copy final.
Fix: synthetic rows use key `reconcile.ended:<id>`. Every effect is already an idempotent upsert by conversation (0200:225-270) and the copy job dedupes on `recording.copy:<id>`, so the late webhook is inserted and fills gaps via coalesce. p_full true only if agent mapped, project equal, ended_at set, every item has post_call_transcript. List per distinct `agents.provider_project_id`. Future outbox effects key on call id.
Red: `tests/integration/calls/reconcile.test.ts` "late real ended webhook after reconcile fills caller number": naive `duplicate`, caller_e164 null; right `inserted`, caller_e164 = fixture number.

## F2. Reconcile cursor livelocks or silently skips

A: a 15 min slice holds 60 ended conversations; the 25-per-run cap plus "read every page before the cursor moves", with no page cursor stored (O2 adds nothing to `provider_sync_state`), means each run re-lists page 1 and spends its budget on the same rows; `inbox_enqueue` also requeues any `dead` row on conflict (0300:180-182), which the repair-pass guard does not cover. Cursor never moves; every tenant Delayed for good.
B: one conversation never shows ended_at (longer than the assumed max call, or stuck at provider): the cursor blocks all tenants, or the slice closes and the call is lost. Inclusive/exclusive `started_at_min/max` is undocumented; DB vs provider clock skew can open a gap.
Not closed: conditions bound work but do not persist progress or park stragglers.
Fix: store `next_cursor` and slice start in `provider_sync_state`; budget counts only `inserted`; reconcile never requeues dead (no-requeue flag on `inbox_enqueue`); park a not-ended item as lane `job` row `reconcile.recheck:<id>` (inherits backoff, dead letter) and move on; overlap slices 2 min.
Red: `tests/unit/calls/reconcile.test.ts` "60-conversation slice completes in 3 runs": naive cursor at slice start after 10 runs; right advanced after run 3. "in-progress straggler parks, cursor moves": naive held or no row; right moved plus one recheck row.

## F3. Slow copy runs twice; the 26 h sweep deletes a good copy

Scenario: long call, WAV tens of MB (size UNVERIFIED, BLK-06), streamed from a serverless function; Supabase favours resumable upload for larger files and the plan's function limit is unrecorded (both UNVERIFIED). Upload passes the 120 s row lease; `inbox_claim` hands the row to a second worker (0300:213-214); both upsert the same key. `inbox_complete`/`inbox_fail` guard only `state = 'processing'`, no owner token (0200:172-185, 0300:140-163). Eight slow reclaims dead-letter it (`lease_expired_max_attempts`) while a copy is landing. At 26 h an in-flight upload is not yet a visible object, so the bug seat's storage-checking sweep sets `failed`; the copy lands; the bug seat's stored RPC sees not-pending and deletes the object. Audio lost; provider URL gone after 1 day.
Not closed: "check storage first" and "delete if not pending" are each right; together they turn an in-flight copy into a deletion.
Fix: fencing (claim returns `attempts`; stored, failed, complete RPCs require a match, stale writes are no-ops); job lease = recorded function max + 30 s, handler aborts 15 s before; sweep skips a call whose job is `processing` or updated within one lease; stored RPC allows `failed` to `available` on a key match instead of deleting.
Red: `tests/integration/calls/recording-copy.test.ts` "sweep during in-flight copy keeps the copy": naive `failed`, object deleted; right `available`, object present.

## Metrics cost: not cheap as placed

Only index is partial on next_attempt_at for pending/failed (0200:107-108); lag P95 scans processed rows by time, unindexed, kept forever (purge is LATER). User placement renders the tenant line on Today and Calls, refreshed every 60 s per open screen (screen-refresh.tsx:7): a percentile per member per minute. The "2 consecutive evaluations" hysteresis has no home in a per-request function.
Fix: cron writes one `ops_status` snapshot row a minute with the hysteresis counter; pages read the snapshot plus the tenant count via index `calls (tenant_id) where not has_full_snapshot`; partial index `webhook_inbox (processed_at) where state = 'processed'`; 30-day purge moves into S7.
Red: `tests/unit/ops/thresholds.test.ts` "one Delayed evaluation shows no note": naive shown; right hidden until the second.

## Checked, not ranked

pg_cron overlap on process-inbox is safe per row (SKIP LOCKED, lease reclaim); only cost is F3's missing fencing. Consent refused after copy: nothing writes consent_state yet; ship a delete-on-refusal RPC before any path does. Call or tenant deleted mid-copy: stored RPC raises not-found and retries re-upload orphan audio; treat missing call as final and delete the object ("call deleted mid-copy leaves no object", same file as F3).
