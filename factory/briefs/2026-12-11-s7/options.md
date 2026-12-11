# S7 plus P14: options (architect seat draft)

Evidence: `pack.md` in this folder; claims used below were re-checked at 4d04470 (tenancy.sql:212-222, calls_and_inbox.sql:50-66 and 89-120, security_hardening.sql:165-192, webhooks/phonic/route.ts:8-26, process.ts:40-75, ingest.ts:48-60, provider-contracts.md:140-147, docs/14-sds.md:20).

## Facts every option must respect

- Persist before ACK already holds for Phonic webhooks (ingest.ts:55-68). Dedupe key is `${eventType}:${conversation.id}` (ingest.ts:53) with `unique (provider, dedupe_key)` (0200:105). A reconcile-found call that reuses key `conversation.ended:<conv id>` gets exactly one business effect: if the real webhook came first the reconcile insert is a `duplicate`; if reconcile came first the late webhook is a `duplicate`. Same table, same worker, same `apply_call_snapshot`.
- Nothing stores the provider `audio_url`; the payload is scrubbed on complete (0200:179). A presigned URL is a bearer credential for caller audio, so no option stores it in a member-readable table. Every option mints a fresh URL through `GET /v1/conversations/{id}` (DOCS_VERIFIED, provider-contracts.md:142) at copy time. Re-mint after expiry is UNVERIFIED (:146), so the copy must normally finish inside 1 day.
- Format: ask the Get endpoint for `audio_container=wav` (contract :142). WAV is in the bucket mime list (0100:214) and plays in every current browser. If only `wav.gz` comes back, gunzip as a stream with Node `zlib` (no new package) and store `audio/wav`. No gzip mime, no transcoding (transcoding needs ffmpeg, an extra speech stack: CLAUDE.md never-rule). Sample rate and therefore size per minute is UNVERIFIED (BLK-06); bucket cap 100 MB (0100:214) is the hard limit.
- Serverless: stream download to upload, never buffer whole files; check `content-length` against the 100 MB cap before reading; one recording per claim, 45 s wall budget per invocation, lease 120 s so an overrun is retried, not doubled (upload with `upsert: true` to a fixed key `<tenant>/<call>/audio.wav`, so a retry overwrites the same object). Function duration and memory limits of the hosting plan are not written in the repo; builder records the plan values and Supabase's large-upload guidance (standard vs resumable) from current docs before coding.
- Twilio: no client, no CDR contract (provider-contracts.md:291 UNVERIFIED). A call that failed between Twilio and Phonic leaves no Phonic conversation, so Phonic reconciliation cannot see it. Every option ships Twilio as LATER behind a contract section, with the reconciler written against a `provider` + `scope` row in `provider_sync_state` (0200:112-118) so Twilio is a second scope, not a redesign. The status page must not claim "every call accounted for"; it says "checked against the voice provider".
- Consent: refused means `withheld` and no copy (recording.ts:25, BLK-04 neutral default).
- `tool_calls` is not on main. No option creates a view over it now (the migration would fail); the metric shows "Not measured yet" and is added by a later migration after S3 merges.
- P14 context: pgmq has no built-in dedupe key, max attempts, backoff or dead letter (public-options.md:15, verify), Queues labelled Public Alpha (verify), hosted pgmq version against GHSA high fixed in 1.13.1 unknown (reuse-audit.md:38). pg_cron plus pg_net as the trigger is already the owner's answer (P26 decision.md:126).

## O0 Do nothing

- Recordings stay `pending` forever and the panel keeps saying the audio "appears here once it has been copied" (recording.ts:5-12), a claim no code fulfils; after 1 day the provider URL is gone.
- No reconciliation: SRS-17 P0 ("Simulated dropped event recovered without duplicates", 13-srs.md:22) unmet. No lag or backlog view: SDS "Alert on lag and oldest pending event" (14-sds.md:20) unmet.
- P14: no ADR; docs/00-decisions.md:3 still names "Queues" while code uses a hand-built table.
- Diff 0. Replaced later by any other option.

## O1 Smallest change: keep inbox; recording copy as its own state machine on `calls`

- Recordings: migration `20261211000800` adds to `calls` `recording_attempts`, `recording_next_at`, `recording_locked_until`, `recording_error`, plus `recording_copy_claim_service(batch)` (SKIP LOCKED over calls), `recording_copy_done_service`, `recording_copy_fail_service` with its own backoff. Files: `src/modules/calls/recording-copy.ts`, `src/app/api/jobs/recordings/route.ts`, `src/integrations/phonic/client.ts` (get, list) plus `tests/support/fake-phonic.ts`.
- Reconcile: `src/modules/calls/reconcile.ts` and `src/app/api/jobs/reconcile/route.ts` take the `job_leases` lease (pattern of scheduling/reconcile.ts:44-82), walk `provider_sync_state('phonic','conversations')` in 15 min `started_at` slices, filter client-side to our agent ids, and `inbox_enqueue` a synthetic `conversation.ended` row per conversation. Cursor advances only after every enqueue in the slice succeeded (persist before cursor). A repair pass re-fetches calls with `has_full_snapshot = false` older than 1 h (bounded 20 per run).
- Ops: SQL view plus `ops_metrics_service()`; one page.
- Diff: about 1,700 lines (migration 220, src 750, tests 650, ui 250). Smallest code, but a second claim/lease/backoff/dead-letter implementation beside `inbox_claim` (two homes for retry logic); retry state and error text land on `calls`, a member-readable table, so column grants must exclude them.
- Replaced later: the recording state machine is thrown away if a second internal job type arrives (outbox notifications, 14-sds.md:15, or Twilio recording copies).

## O2 One durable queue: the existing inbox gets a `lane`; KEEP hand-built claim (recommended by this seat)

- P14 answer: keep `webhook_inbox` and `inbox_claim` as the single queue for provider events and internal jobs. ADR-005 `docs/adr/ADR-005-durable-jobs.md` records pgmq as rejected for now (would still need our own dedupe, backoff, dead letter, scrub; alpha and CVE unverified), the revisit triggers (sustained ingest P95 over the Delayed threshold at full worker batch, or more than about 50 events per minute, or a need for fan-out to several consumers), and amends docs/00-decisions.md:3 wording to "durable jobs (Postgres table claimed with SKIP LOCKED, fired by pg_cron)".
- Migration `20261211000800_job_lanes.sql`: `webhook_inbox.lane text not null default 'event' check (lane in ('event','job'))`; `inbox_claim(p_batch, p_lease_seconds, p_lane)` new overload filtering by lane (old two-argument form kept as a wrapper for lane `event`); partial index on `(lane, next_attempt_at)` for pending/failed; `provider_sync_state` gets nothing new (slices make a page cursor unnecessary).
- Recordings (`20261211000810_recordings.sql`): `call_recording_stored_service(call, key)` and `call_recording_failed_service(call, reason)`, SECURITY DEFINER, audited (L-010), tenant checked by the composite key. The worker, after a full snapshot with `recording_state = pending` and consent not refused, calls `inbox_enqueue('phonic', 'recording.copy:<conv id>', lane job)` before `inbox_complete`; a crash between them leaves the event row unfinished and the retry enqueues again (dedupe makes it one job). Handler in `src/modules/calls/recording-copy.ts`; route `src/app/api/jobs/recordings/route.ts` claims lane `job` with batch 1. Retry, backoff, dead letter, payload scrub: all inherited from 0300 unchanged. Dead job or lease-expired dead letter: the maintenance job turns `pending` recordings older than 26 h with no live job into `failed` so the panel never promises forever.
- Reconcile: same as O1 (synthetic `conversation.ended` rows, lane `event`, same dedupe key, same worker, same RPC). The list item is "the full conversation" (contract :143) but the webhook envelope also carries `data.call_info` (webhook-schema.ts:42-59); the adapter that wraps a list item into the envelope is the one risky mapping and is tested against `phonic-fixtures.ts`. A schema mismatch dead-letters loudly and shows on the status page.
- Ops (`20261211000820_ops_metrics.sql`): `ops_metrics_service()` (service role only) over lane `event`: lag P50/P95 from `processed_at - received_at` last 60 min; failed and dead counts; oldest due pending age; calls `has_full_snapshot = false` older than 1 h; reconcile cursor age and slices behind; recording jobs pending/dead; tool P95 returns null until S3. `ops_tenant_status()` (SECURITY DEFINER, `is_member` checked) returns only a status word, a since time and that tenant's own incomplete-call count: no other tenant's numbers.
- Diff: about 1,900 lines (migrations 260, src 800, tests 650, ui 200). Slightly more SQL than O1, one fewer retry engine.
- Replaces later: nothing planned; the notification outbox and Twilio jobs become more `job` lane rows.

## O3 Move to Supabase Queues (pgmq plus pg_cron)

- Ingest calls `pgmq.send` instead of `inbox_enqueue`; a separate dedupe table keeps `unique (provider, dedupe_key)` because pgmq has none; worker uses `pgmq.read` with visibility timeout, our own `read_ct` max attempts, backoff via `set_vt`, a dead-letter queue, and scrub on archive. Recordings and reconcile as two more queues.
- Persist before ACK holds only if dedupe insert and `pgmq.send` run in one RPC. Rewrites tested code (process.ts, ingest.ts, 0200/0300 functions and their pgTAP), drops `webhook_inbox` after a drain and export.
- Diff: about 3,200 lines plus a data migration. Needs the hosted pgmq version check first (reuse-audit.md:38 GHSA).
- Gains: native SQL queue API. Loses: everything 0300 already does gets rebuilt beside it.

## Shared across O1 to O3: status page and thresholds

- Who sees what: platform staff see the full metrics (JSON at `src/app/api/jobs/ops-metrics/route.ts` behind `JOB_RUNNER_SECRET` now, for a monitor; S6's platform admin mounts `src/components/ops/metrics-panel.tsx` after S6 lands, so S7 adds no admin page and no admin guard). Tenant members see one status line on a new `src/app/(app)/status/page.tsx`: "Up to date", "Delayed: new calls may take a few minutes longer to appear", or "Not checked yet" (no reconcile run, no Phonic key: never "Up to date" on no evidence). Nav link added by the lead after S6's shell changes merge.
- Delayed when any holds (cron every 1 min plus the `after()` nudge, so normal lag is under 2 min): oldest due event-lane row older than 5 min; lag P95 over the last 30 min above 3 min with at least 5 samples; any event-lane `dead` row in the last 24 h not yet requeued; reconcile cursor older than 30 min while a Phonic key is set; the tenant's own calls without a full snapshot after 1 h. Thresholds live in one TypeScript constant file with a test per boundary. No SLA wording (13-srs.md:30 "no SLA implied").

## What waits for P26 migration 0700 to merge

- Final migration numbers (0800, 0810, 0820 must sort after 0700 on main). Builders write SQL now under placeholder names; the lead renames at integration.
- The pg_cron plus pg_net schedule rows and their secret handling: reuse whatever helper and Vault secret 0700 (or its runbook) introduces; S7 adds schedules for process-inbox (1 min), recordings (1 min), reconcile (5 min). If 0700 does not create the extensions, the schedule migration is the first to do so and needs the owner's dry-run rule.
- Shared route conventions (`hasBearer` POST, `CRON_SECRET` GET) stay as on main.

## Builder split for O2 (one Sonnet builder each, 6 h or less; lint, typecheck, unit only)

1. **B1 Phonic client, lanes, reconcile, ADR (about 5 h):** `src/integrations/phonic/client.ts`, `tests/support/fake-phonic.ts`, `docs/contracts/provider-contracts.md` (a "used by" note only), migration 0800, `src/modules/calls/process.ts` (lane argument, enqueue `recording.copy`), `src/modules/calls/reconcile.ts`, `src/app/api/jobs/reconcile/route.ts`, `src/app/api/jobs/process-inbox/route.ts`, `docs/adr/ADR-005-durable-jobs.md`, `docs/00-decisions.md`.
2. **B2 Recording copy (about 4 h, codes against B1's client interface written into its brief):** migration 0810, `src/modules/calls/recording-copy.ts`, `src/app/api/jobs/recordings/route.ts`, maintenance sweep in `src/modules/calls/recording-sweep.ts` plus one line in `src/app/api/jobs/maintenance/route.ts`.
3. **B3 Ops metrics and status (about 5 h, after 0700 merge for the schedule part):** migration 0820 (metrics functions and cron schedules), `src/modules/ops/metrics.ts`, `src/modules/ops/thresholds.ts`, `src/app/api/jobs/ops-metrics/route.ts`, `src/components/ops/metrics-panel.tsx`, `src/components/ops/status-line.tsx`, `src/app/(app)/status/page.tsx`.

Files are disjoint. CI runs integration and browser tests: dropped-event recovery without duplicates (SRS-17), recording copy idempotency, cross-tenant status read denied.

## LATER (behind a contract section)

- Twilio Calls list as a second reconcile scope, once `provider-contracts.md` gains a DOCS_VERIFIED section for it.
- Tool call P95 once S3's `tool_calls` lands. Purge of processed inbox rows older than 30 days (keep the metric window).
