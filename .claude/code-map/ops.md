# Ops area: durable queue, reconciliation, recording copy, status (S7)

Decision: factory/briefs/2026-12-11-s7/decision.md. ADR: docs/adr/ADR-005-durable-jobs.md (keep the hand-built queue; pgmq rejected for now).

## Queue (supabase/migrations/20261212030100_inbox_lanes.sql)
- `webhook_inbox.lane` event | reconcile | job; `claim_token uuid`. `provider_sync_state` + slice_start, page_cursor, slice_matched, last_unmapped.
- `inbox_claim(p_batch, p_lease_seconds, p_lane, p_event_type?)`; the 2-arg form = lane event only. `inbox_complete(p_id, p_tenant_id, p_claim_token)` returns boolean; `inbox_fail(p_id, p_error, p_permanent, p_claim_token, p_tenant_id?)`: stale token = no-op. `inbox_enqueue(..., p_lane)` never changes lane on requeue. `inbox_enqueue_if_absent(..., p_lane, p_delay_seconds?)` never revives dead rows. `reconcile_repair_candidates_service`.
- 20261213140100 Q05: partial index `webhook_inbox_lane_processing_idx (lane, locked_until)` for the claim scan (EXPLAIN seq to BitmapOr); pgTAP 034_q05_inbox_claim_index
- `src/modules/calls/process.ts` `processInboxBatch`: claims lane event, then fills from reconcile; passes the token; writes tenant on fail; enqueues `recording.copy:<conv>` (lane job, ids only) after a full snapshot with audio.
- `process.ts` `resolveAgent(db, ev)` (PR 75, Q42): an event with no `providerAgentId` (official Phonic analysis and transferred) takes agent and tenant from the `calls` row keyed by (phonic, provider_conversation_id); no row = throw `call_not_yet_known` (retried, backoff 5*2^n s, 8 attempts, about 21 min; never a guessed tenant), a lookup error = `call_lookup_failed`. Tests: tests/integration/phonic-contract-process.test.ts (official fixtures through the real processor).

## Dead events and deleted calls (20261215070000)
- `ops_status_refresh_service` also records one `billing_attention` platform alert (`inbox_dead:<provider>:<code>:<day>`, result = the error code or `dead`; one per provider, code and day, not per row) for dead lane-event rows with no tenant that is not Stripe (unmapped agent, bad payload, call never followed, refused text). `process.ts` `resolveAgent` returns `deleted` for an agentless event whose conversation is in `deleted_conversations`; `reconcile.ts` `hasFullCall` is true for it. Test: ops-status.test.ts, pgTAP 040.

## Reconcile
- `src/integrations/phonic/client.ts` `createPhonicClient()` -> `PhonicClient & PhonicWriter` (getConversation, listConversations; P50 writes getTool, createTool, updateTool, updateAgent, getAgent, see receptionist.md; optional `PHONIC_BASE_URL`; fetch, `not_configured` without key). `reconciled.ts`: `RECONCILED_EVENT_TYPE`, `buildReconciledPayload` (audio URL replaced by a marker), `isFullReconciledSnapshot`.
- `src/modules/calls/reconcile.ts` `runReconcile(deps, options)`, `supabaseReconcileStore(db)`: lease `reconcile`, 15 min slices per project (2 min overlap), stored page cursor, settle 15 min, keys `reconcile.ended:` / `reconcile.recheck:` / `reconcile.repair:`, 25 inserted per run, `heldInSlice` guard, fails closed (`listing_mismatch`, `held_check_failed`, `listing_mismatch_gone`). Route `src/app/api/jobs/reconcile/route.ts`.
- Fake: `tests/support/fake-phonic.ts`.

## Recording copy (20261212030200_recordings.sql)
- `call_recording_outcomes` (service only), `call_recording_stored_service` (prefix check; failed -> available; `discard`), `call_recording_failed_service`, `call_recording_sweep_candidates_service`; `apply_call_snapshot` redefined: recording_state never goes pending -> none.
- `src/modules/calls/recording-copy.ts` `copyRecording`, `runRecordingCopyBatch`, `audioKey(tenant, call)` = `<tenant>/<call>/audio.wav`, `MAX_AUDIO_BYTES`; `loopSeconds` keeps claiming, and 3 retried copies in a row end the run. `recording-sweep.ts` `sweepStaleRecordings` (26 h, never deletes). Route `src/app/api/jobs/recordings/route.ts` (loops 45 s: pg_net holds later jobs until a batch ends; maxDuration 300, lease 330); sweep runs from jobs/maintenance.

## Status (20261212030300_ops_status.sql)
- `ops_status` snapshot with hysteresis (2 bad / 2 good); `ops_status_refresh_service`, `ops_tenant_status(p_tenant_id)` (member; delayed, since), `ops_metrics_admin` (platform admin), `ops_metrics_service`, `ops_purge_inbox_service` (30 days); index `calls (sort_at) where not has_full_snapshot`.
- `src/modules/ops/thresholds.ts` (constants, `detailsStillComing`, copy), `metrics.ts` (refresh, purge, tenant status, metrics fetch). Route `src/app/api/jobs/ops/route.ts` (refresh + purge; `?metrics=1` JSON behind JOB_RUNNER_SECRET).
- UI: `src/components/ops/delayed-note.tsx` (under "Updated" via `screen-refresh.tsx` note slot on Today and Calls), `metrics-panel.tsx` (mounted on /admin page above Billing, `fetchOpsMetricsAdmin` on the admin session, a line when it fails), `DetailsBadge` in `components/calls/status-badges.tsx`.
- Schedules `20261212060000_job_schedules.sql`: `job_invoke(path, timeout_ms)` (allowlist, Vault `oiee_job_base_url` + `oiee_job_runner_secret`, null when unwired, pg_net POST); cron `oiee-*` jobs; test 023. S5-F2 `20261212110000_billing_job_schedules.sql`: re-creates `job_invoke` (+ `/api/jobs/billing`, `/api/jobs/billing-reconcile`), cron `oiee-billing` (*/15), `oiee-billing-reconcile` (37 * * * *); test 024. Live `job_invoke`: `20261213010000_launch_c_notification_claim_and_schedules.sql` (+ `/api/jobs/notifications`, `/api/jobs/texts`, each every minute); `/api/jobs/routing` stays unscheduled until the owner approves a real adapter.
