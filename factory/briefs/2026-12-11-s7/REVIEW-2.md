# S7 review 2: verifies fix round 1 @ feat/s7 worktree, base 4d04470, uncommitted

Read only, the same rules as review 1. Nothing was run. The pgTAP, integration and e2e tests were read, not run, and are judged by CI.

## Verdict: PASS

All 13 review 1 findings are fixed in the code. Nothing that review 1 cleared has regressed. The fix round introduced 7 new findings, all minor. None blocks merge; they can land with this PR or as a follow-up.

## Review 1 findings

| # | Fixed? | Evidence |
|---|---|---|
| 1 | Yes | `inbox_fail(..., p_claim_token, p_tenant_id uuid default null)` sets `tenant_id = coalesce(p_tenant_id, tenant_id)` (0100:95-118). `process.ts` records `ctx.tenantId` right after `resolveAgent` (line 77) and passes `p_tenant_id: ctx.tenantId` on fail. The grant and revoke use the new 5-argument signature (0100:202,209). |
| 2 | Yes, with gaps | The `heldInSlice` check refuses to close a slice and sets `listing_mismatch` (reconcile.ts:288-298). The contract note is corrected (provider-contracts.md:169). There is a unit test (reconcile.test.ts:176). The gaps are new findings N1 to N3. |
| 3 | Yes | `isFullReconciledSnapshot` now requires at least one user item (reconciled.ts:67-68). |
| 4 | Yes | A reconciled row is full only when `project.id` is present (process.ts:61-62). |
| 5 | Yes | Rechecks are claimed one at a time under `outOfTime()` (reconcile.ts:203-208). The repair loop checks `outOfTime()` before each GET (reconcile.ts:328). The reconcile client uses an 8 s timeout (reconcile/route.ts:18). |
| 6 | Yes | The deadline is `min(lease, maxDuration) - 15`, which is 285 s (recording-copy.ts:~305; recordings/route.ts:14,27). `maxDuration` stays a literal, so Next.js can still read it statically. `signal.aborted` is checked after the upload and before `markStored`. |
| 7 | Yes | A missing link is `TransientError("no_audio_yet")` and becomes final `no_audio` only on the last attempt (recording-copy.ts:146-149). There is a unit test (recording-copy.test.ts:148-150). |
| 8 | Yes | The catch path is wrapped and returns `retry` with `failed_rpc_failed` (recording-copy.ts:~163-170). There is a unit test (line 159). |
| 9 | Yes | `available` with the same key returns `stored` before the consent check (0200:50-58). No test pins this; see N7. |
| 10 | Yes | 022 now kills rows through `inbox_enqueue`, `inbox_claim` and `inbox_fail` (022:88-101). The new `tests/integration/ops-status.test.ts` drives the real worker path: it gets 23514 from `calls` check `ended_at >= started_at` (0200:65), then checks `tenant_id` and Delayed. |
| 11 | Yes | Column `last_unmapped` (0100:25) is written by `saveState` and shown by `ops_metrics` (0300:214) and `metrics-panel.tsx:66`. 022 checks it. The count is a run total, not per project; see N4. |
| 12 | Yes | The JS mirror functions are deleted (no references remain in src or tests). The 300/301 s, 180/181 s and 4-sample boundaries and the two-good clear are in pgTAP 022:118-147. |
| 13 | Yes | The index is now `calls_no_full_snapshot_idx on calls (sort_at) where not has_full_snapshot` (0300:36). |

## Regression check

- **Fencing:** still holds. Every settle passes `claim_token`. Callers that pass 4 named arguments, or 4 positional arguments in pgTAP 002, 003 and 020, resolve to the new 5-argument `inbox_fail` through its default.
- **Storage prefix check:** unchanged (0200:40-45).
- **Lanes:**
  - The two-argument claim takes lane `event` only.
  - The event lane is claimed before the reconcile lane.
  - Requeueing a row keeps its lane.
  - An insert-if-absent never revives a dead row.
  - The copy and recheck event-type filters are unchanged.
- **Webhook path:** `ingest.ts` is untouched.
- **`apply_call_snapshot`:** re-diffed against `4d04470:20261209000200` lines 213-283. Only the `recording_state` CASE differs.
- **Copy:** the Delayed sentence is unchanged and is not a live region. The recording pending and failed text is unchanged. No en or em dashes appear in the shipped S7 source; the only match is the regex in `s7-copy-dashes.test.ts`.
- **pgTAP plan counts:** each count matches the number of assertions in its file: 020 plan 17 = 17, 021 plan 32 = 32, 022 plan 38 = 38.

## New findings (all minor)

### B1

- **N1, minor, `src/modules/calls/reconcile.ts:259`.** `matched = Boolean(pageCursor)` assumes the pages read in earlier runs matched this project.
  - Failure scenario: Phonic ignores the `project` parameter and a slice has more conversations than one run reads. The run that reads the last page starts with `matched = true` and closes the slice without the held check, which is exactly the case finding 2 targets.
  - Fix: add `slice_matched boolean not null default false` to `provider_sync_state` in 0100. Set it once any item has `project.id === projectId`, reset it when the slice closes, and initialise `matched` from it instead of from `pageCursor`.
- **N2, minor, `src/modules/calls/reconcile.ts:293`.** `heldInSlice(...).catch(() => 0)` fails open: a database error closes the slice without the check.
  - Fix: on error, set `lastResult = "held_check_failed"`, add 1 to `result.errors`, and `break` without advancing.
- **N3, minor, `src/modules/calls/reconcile.ts:294-297`.** A slice in which we hold a call that Phonic no longer lists never closes. That happens if the conversation was deleted at the provider or was discarded under zero data retention (contract 1.4 note). Reconcile for that project then stops for good. It is visible to staff through `listing_mismatch` and the cursor age, so it is not silent.
  - Fix: on a mismatch, have `heldInSlice` also return one held `provider_conversation_id` and `getConversation` it.
    - If the answer is `not_found`, the held call proves nothing: close the slice with `last_result = "listing_mismatch_gone"`.
    - If it comes back with `project.id === projectId`, the listing really ignores the project: keep the slice open, as now.
- **N4, minor, `src/modules/calls/reconcile.ts:304,307`.** `last_unmapped` saves `result.unmapped`, which is the run total across every project plus the recheck loop. So each project shows the sum. That is correct with one project today, but wrong with two.
  - Fix: keep a per-project counter inside `readProject` (count when `place` returns unmapped for that project's pages) and pass that instead.

### B2

- **N5, minor, `src/app/api/jobs/recordings/route.ts:9-12`.** The comment still says the copy stops 15 s before the lease ends. It now stops 15 s before `maxDuration`, which is 285 s.
  - Fix: reword it to "the copy stops 15 s before the function limit (285 s), inside the 330 s lease".
- **N7, minor, `supabase/tests/database/021_s7_recordings.test.sql`.** No test pins finding 9.
  - Fix: add a case where the call is `available` with key K and consent is then refused. `call_recording_stored_service(t, c, K)` must return `'stored'` and the state must stay `available`. Raise the plan to 34 (or 33 for one assertion).

### B3

- **N6, minor, `tests/integration/ops-status.test.ts:59` and `supabase/tests/database/022_s7_ops_status.test.sql:154`.**
  - The integration test reads `ops_tenant_status`, which also folds in the global row. If any other test leaves the global row Delayed in the shared CI database, the assertion that one evaluation is not enough fails for a reason unrelated to the code.
    - Fix: assert on `ops_status` where `scope = 'tenant:<alpha>'`: `delayed` must be false after the first refresh and true after the second.
  - The pgTAP test's `-> 'projects' -> 0` assumes `conversations:proj_ops` sorts first among all `conversations:%` rows, but a leftover row would sort ahead of it.
    - Fix: `select (p ->> 'unmapped')::int from jsonb_array_elements(public.ops_metrics_service() -> 'reconcile' -> 'projects') p where p ->> 'scope' = 'conversations:proj_ops'`.
