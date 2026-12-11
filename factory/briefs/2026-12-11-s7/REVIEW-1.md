# S7 review 1 (independent, adversarial) @ feat/s7 worktree, base main 4d04470, uncommitted

Reviewer: read only. Nothing was run except `git diff`, `git status` and `git show 4d04470:<path>`; pgTAP, integration and browser tests are CI only and were read, not run.

## Verdict: FAIL

No blockers. Two majors: the per-tenant Delayed rule cannot fire in production, and reconciliation can silently do nothing while its cursor advances. Both need fixing before merge. Everything else is minor.

Counts: B1 1 major, 4 minor. B2 4 minor. B3 1 major (shared with B1 #1, see note), 3 minor.

## What was checked and holds (no finding)

- Storage and tenancy. The object key is built only from `tenant_id`/`call_id` that were re-read from `calls` with the tenant and id pair (`recording-copy.ts:19,148,215-228`). The conversation id comes from the row, never from the payload. `call_recording_stored_service` checks the `<tenant>/<call>/` prefix, rejects `..` and caps the length (`20261212030200_recordings.sql:40-45`). Members have read only (the existing `recordings_member_read` policy) and no write policy. `call_recording_outcomes` has RLS on, no policies, and is revoked from anon and authenticated. Every new SECURITY DEFINER function has `set search_path = ''`, is revoked from public, anon and authenticated, and is granted to service_role. The exceptions are `ops_tenant_status` (member checked, returns only `delayed` and `since`) and `ops_metrics_admin` (checks `private.is_platform_admin()`), which are granted to authenticated. `ops_status` has RLS on and no policies.
- The provider audio URL is never stored, logged or queued. The job payload holds ids only (`process.ts:143-150`). The reconciled payload replaces the URL with `AUDIO_PRESENT_MARKER` (`reconciled.ts:35`). Error strings are fixed words.
- Fence token. `inbox_complete` and `inbox_fail` match `(id, state='processing', claim_token)`. A stale or null token is a no-op. Every caller passes `claim_token`: `process.ts`, `reconcile.ts:425-427` and `recording-copy.ts:293,317,321`. No caller of the old `inbox_complete(bigint,uuid)` or `inbox_fail(bigint,text,boolean)` is left in src, tests, supabase/tests, scripts or the scheduling module.
- Lanes. The two-argument claim delegates to lane `event` only. Event rows are claimed before reconcile rows (`process.ts:169-174`). A requeue never changes `lane`. `inbox_enqueue_if_absent` uses `on conflict do nothing`. The copy route claims only `recording.copy` and reconcile claims only `reconcile.recheck`, so neither ever reaches the other's rows.
- `apply_call_snapshot` (0200 redefinition). Diffed against `4d04470:20261209000200_calls_and_inbox.sql:213-283`, the only redefinition at main. The body is byte-identical except the `recording_state` CASE (`c.recording_state = 'none'` instead of `in ('none','pending')`). `inbox_claim` and `inbox_fail` diffed against 0300:140-220: the only differences are the lane and event type filter, the `claim_token` writes and the token match.
- Reconcile. It uses its own key `reconcile.ended:<id>`, a 15-minute settle window, straggler parking as `reconcile.recheck:<id>` in lane `job`, a 25-row budget that counts only `inserted`, a stored `page_cursor` and `slice_start`, the `reconcile` lease (no collision with `scheduling`), listing per distinct `provider_project_id` that starts at deploy time, and one repair look per call (the repair key is excluded in `reconcile_repair_candidates_service`).
- Recording copy. Decompressed bytes are counted and the copy aborts above 104857600. A `discard` answer deletes the object. A late copy moves `failed` to `available` and is kept. The sweep never deletes, skips a job that is processing or held within one lease, and leaves storage alone when it cannot tell. A provider 404 or a set `audio_recordings_deleted_at` ends after one attempt as `provider_deleted`.
- Webhook path. `ingest.ts` is unchanged. `conversation.reconciled` is not in `PHONIC_EVENT_TYPES`, so a signed webhook claiming it is acknowledged and dropped. The data is still persisted before the ACK.
- Copy. The Delayed text is exact (`thresholds.ts:80`). It is not a live region and has no live-region ancestor in Today or Calls. Nothing renders when normal, and no "Up to date" or "Not checked yet" appears. The pending and failed recording copy matches the decision. No en or em dashes appear in the S7 source files. No product name appears in the new UI copy.

## B1 findings (queue lanes, client, reconcile, ADR)

1. **major** `supabase/migrations/20261212030100_inbox_lanes.sql:94-118` and `src/modules/calls/process.ts:179-199`. Dead event rows never carry a tenant, so the per-tenant Delayed rule (decision "Status") can never fire.
   - Cause: `webhook_inbox.tenant_id` is written only by `inbox_complete`. `inbox_enqueue` and `inbox_fail` never set it. `ops_status_refresh_service` (0300:124-126) selects dead rows with `tenant_id is not null`, so it always gets the empty set in production.
   - Scenario: a mapped agent's call keeps failing with `link_failed` and dead-letters, or hits `snapshot_rejected_23514`. The owner is never told new calls are late.
   - The pgTAP test hides the gap: 022 line 92-93 inserts the dead row with `tenant_id` set by hand.
   - Fix: add `p_tenant_id uuid default null` to `inbox_fail`, with `set tenant_id = coalesce(p_tenant_id, tenant_id)`.
   - Fix: in `process.ts`, capture the tenant once `resolveAgent` succeeds, for example `const ctx = { tenantId: null as string | null }` passed into `applyEvent` and set after line 72, and pass `p_tenant_id: ctx.tenantId` in the `inbox_fail` call at line 191.
   - Test (B1 integration, `phonic-ingest.test.ts`): a mapped event that dies permanently after tenant resolution has `tenant_id` = that tenant. B3 then adds the end-to-end case: two refreshes, and that tenant reads `delayed = true`.
2. **major** `src/modules/calls/reconcile.ts:259-265,279-285` and `src/integrations/phonic/client.ts:139`. Reconcile can silently do nothing while its cursor advances.
   - Cause: reconcile sends `agents.provider_project_id` as the list `project` parameter. The contract (provider-contracts.md 1.5) documents that parameter as a project name, default `main`.
   - Scenario: if Phonic answers with an empty page, or with `main`'s conversations (all counted as `unmapped`), `nextCursor` is null and the slice closes (`cursorAt = sliceEnd`). The cursor moves every run and nothing is ever reconciled. Staff metrics look healthy: fresh cursor and `last_result = ok`.
   - The builder's note in provider-contracts.md ("staff metrics show a stale cursor") is false for the empty-page case.
   - Fix: before closing a slice, count the calls we already hold for that project's agents with `started_at` in `[sliceStart - overlap, sliceEnd]`. Add a store method `heldInSlice(projectId, from, to)`; it is a service query on `calls` joined to `agents`. If we hold at least 1 such call and the listing returned 0 items whose `project.id` equals `projectId`, do not advance, save `last_result = 'listing_mismatch'` and count an error.
   - Fix: correct the contract note to say an empty page advances the cursor unless this check trips.
   - Unit test: "a listing that ignores the project parameter does not move the cursor".
3. **minor** `src/integrations/phonic/reconciled.ts:64-68` with `client.ts:40` (`items` defaults to `[]`). `isFullReconciledSnapshot` is vacuously true when there are no caller turns.
   - Scenario: a list or get answer that omits `items` lands a full snapshot with zero turns. `has_full_snapshot` is set for good, the repair pass never looks, "Details still coming" never shows, and if no webhook ever comes the call has no transcript and nothing says so.
   - Fix: return `c.items.some((i) => i.role === "user") && c.items.every(...)`. A call with no caller turn then lands partial and gets one repair look.
4. **minor** `src/modules/calls/reconcile.ts:309-319` and `src/modules/calls/process.ts:46`. Repair rows can land as full without the project being checked.
   - Cause: repair rows skip `isMapped`, and `resolveAgent` skips the project check when the payload has no `project`. The decision says `p_full` is true only if "the project matches".
   - Fix: in `parseEvent` (`process.ts:57-63`), set `full: false` for a reconciled row whose `data.conversation.project?.id` is missing.
5. **minor** `src/modules/calls/reconcile.ts:200-224,304-323`, `client.ts:12` and `reconcile/route.ts:8`. The time budget is not enforced inside the recheck and repair loops.
   - Scenario: in a Phonic outage, up to 10 recheck GETs and 20 repair GETs at a 20 s timeout each outlast `maxDuration = 60`. The function is killed with recheck rows still `processing`. Each kill burns an attempt, and after 8 the claim dead-letters them (`lease_expired_max_attempts`), so those conversations drop out of reconciliation without anyone being told.
   - Fix: claim rechecks one at a time inside the loop and stop when `outOfTime()`. Check `outOfTime()` before each repair GET. Construct the reconcile Phonic client with `timeoutMs: 8000`.

B1 deviations, judged:
- Optional `p_event_type` on `inbox_claim`: accept (it keeps recheck rows away from the copy route).
- `p_delay_seconds` on `inbox_enqueue_if_absent`: accept.
- `reconcile_repair_candidates_service`: accept (service role only, invoker).
- `inbox_complete` returning boolean and the two-argument form dropped: accept (no caller remains, verified).
- "Full" requiring `post_call_transcript` on caller turns only: accept with finding 3.
- Edits to pgTAP 002 and 003: accept (signature changes only, every assertion and expected value unchanged).

## B2 findings (recording copy)

6. **minor** `src/modules/calls/recording-copy.ts:299` and `src/app/api/jobs/recordings/route.ts:13`. The abort deadline can never fire before the platform kills the function.
   - Cause: the deadline is the lease minus 15 s (330 - 15 = 315 s), but the function is killed at `maxDuration = 300`.
   - Scenario: a slow copy is killed instead of returning `retry`. The row sits in `processing` for 330 s with no `last_error`. At the last attempt the claim dead-letters it without `markFailed`, so the call stays "being saved" until the 26 h sweep.
   - The upload is also not abortable.
   - The decision's formula has the same flaw, but its intent (stop and settle before the lease ends) is not met.
   - Fix: export the route's max duration and pass `deadlineSeconds = min(leaseSeconds, maxDuration) - 15` (that is, 285) to `runRecordingCopyBatch`, and compute `remainingMs` from it. Also check `signal.aborted` again before `markStored`.
7. **minor** `src/modules/calls/recording-copy.ts:142`. A null `audio_url` is treated as final `no_audio`, but the job is only queued when the ended event said audio exists (`process.ts:89` and `normalize.ts:64`).
   - Scenario: if Get briefly returns no link (UNVERIFIED), the job completes and the recording is lost for good, because if-absent never re-queues it.
   - Fix: throw `TransientError("no_audio_yet")` so the job retries with backoff. Mark `no_audio` only when `row.attempts >= row.max_attempts`, the same way `provider_error` is handled at line 309.
8. **minor** `src/modules/calls/recording-copy.ts:158-167`. `copyRecording` claims it never throws, but the `TooLargeError` branch calls `fail()` outside any try, and `markFailed` throws `TransientError` on an RPC error.
   - Effect: the error escapes `runRecordingCopyBatch`, the route returns 500, and the row waits out the 330 s lease.
   - Fix: in the catch branch, `try { return await fail(...) } catch { return { kind: "retry", error: "failed_rpc_failed" } }`.
9. **minor** `supabase/migrations/20261212030200_recordings.sql:50-52` with `recording-copy.ts:152-155`. `discard` on refused consent is answered before the `available` check.
   - Scenario: stale worker A loaded the call while it was pending. Worker B lands the copy (`available`). Consent is then set to `refused`. A's `markStored` gets `discard` and deletes the live object at the fixed key, leaving `calls` saying `available`. This is only reachable once a consent writer exists (accepted risk), but it is cheap to close now.
   - Fix: when `recording_state = 'available'` and `audio_object_key = p_key`, return `'stored'` before the consent check, and leave deletion to the LATER delete-on-refusal RPC.

B2 deviations, judged:
- Buffering the whole decompressed file (at most 100 MB) for one standard upload: accept. It is within the documented 2 GB and the standard upload limit is documented to 5 GB. Note that peak memory is about twice that, because of the Blob copy.
- Job payload key `conversation_id`: accept (unused; the call is re-read).
- Final provider outcomes completing the row instead of dead-lettering it: accept (the reason lives in `call_recording_outcomes`, and it is one attempt as the decision requires).

## B3 findings (ops status)

10. **major (fix lands in B1 #1)** `supabase/tests/database/022_s7_ops_status.test.sql:92-97`. The per-tenant test passes only because it writes `tenant_id` on the dead row by hand, which production never does.
    - Fix: after B1 #1 lands, add an integration test that drives the real path: a mapped event dies, `ops_status_refresh_service` runs twice, and that tenant's `ops_tenant_status` returns `delayed = true` while the other tenant's returns `false`.
11. **minor** `supabase/migrations/20261212030300_ops_status.sql:204-217`. The "unmapped agents" staff metric was dropped (builder deviation). The decision requires it twice: "skip agents we do not map (counted on staff metrics)" and in the staff list.
    - Verdict: defect, minor.
    - Fix: B1 adds `last_unmapped integer` to `provider_sync_state` in 0100 and writes `result.unmapped` through `saveState`. B3 adds `'unmapped', s.last_unmapped` to each project entry in `private.ops_metrics()`, plus a row in `metrics-panel.tsx`.
12. **minor** `tests/unit/ops-thresholds.test.ts:26-93` and `src/modules/ops/thresholds.ts:36-69`. The hysteresis and boundary tests exercise JS mirror functions that no shipped code uses. `isBadEvaluation`, `nextState`, `tenantsDelayedByDeadRows` and `tenantIsDelayed` have no caller in src. The real rules are the SQL at 0300:110-121.
    - The SQL boundaries are untested: 300 vs 301 s, 180 vs 181 s, and 4 samples.
    - Fix: add pgTAP cases to 022 with rows at exact ages (`now()` is constant inside the test transaction, so they are deterministic): `next_attempt_at = now() - interval '300 seconds'` is not bad and `301` is bad; P95 180 vs 181 with 5 samples; 4 samples at 600 s is not bad. Or delete the mirrors and keep only `detailsStillComing` and the copy constants.
13. **minor** `supabase/migrations/20261212030300_ops_status.sql:36`. The index is on `(tenant_id, started_at) where not has_full_snapshot`, but every reader filters on `sort_at`: `ops_metrics` line 203 and `reconcile_repair_candidates_service` (0100:185-186).
    - Fix: `create index calls_no_full_snapshot_idx on public.calls (sort_at) where not has_full_snapshot;`.

B3 deviations, judged:
- `ops_metrics_service()`: accept (service role only, feeds the JSON route behind `JOB_RUNNER_SECRET`).
- Unmapped-agents metric dropped: defect, see #11.
- e2e on the desktop project setting both widths: accept (covers 390 and 1280).
- Tenant Delayed = global row or tenant row, each with its own hysteresis: accept (matches "2 consecutive" for both staff and tenants).

## CI-only tests that look broken

None found by reading. Signatures, table names and plan counts were checked: 020 plan 17, 021 plan 32, 022 plan 29, all matching their assertion counts. The RPC argument names match the migrations. Note that `020_s7_inbox_lanes` and `022` delete or claim across the whole inbox inside their transaction, which is safe because they roll back.
