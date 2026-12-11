# S7 operations (recordings, reconciliation, status) and P14 queue ADR: panel decision 2026-12-11T06:00Z @ 4d04470 (tier: Full, weights: Default 25/25/20/15/15)

Item: S7 (row S6-9) with P14 and the B01 remainder (recording copy job, reconciliation poller). Risk class: db (four forward migrations, inbox claim functions) and tenancy (storage paths, tenant status RPC). Run: run (first). Wall clock: about 45 min, pack 23:25 to ruling 00:10 local (target 60, cap 120).
Weights row reason: infrastructure in shape (infra row 40/30/5/5/20), but it decides what a business owner sees about missing calls and recordings; a User weight of 5 would hide that. Default row. On the infra row O2 still wins (3.45 vs O1 1.85).

Verdict line: O2 one durable queue, with the cross-round and red-team amendments as conditions: the hand-built `webhook_inbox` stays the only queue (P14: keep, pgmq rejected for now, ADR-005), it gains lanes (`event`, `reconcile`, `job`) with live webhooks claimed first, Phonic reconciliation writes its own key and never revives a dead row, the recording copy is a fenced job that never loses a landed copy, and tenants see one calm "Delayed" line computed once a minute, never a status page. Owner boxes: 0 non-money (all ruled by the chair below), 1 money box.

## Options and scores

Red column: the red team scores nothing, so the chair scored it from red-team.md (O2 right shape once F1 to F3 land = 3; O1 inherits F1 and F2 and doubles F3 in a second engine = 1; O3 rebuilds 0300 on an alpha API and inherits F1 to F3 = 1; O0 leaves the false recording promise = 0).

| Option | Architect | Bug | User | Business | Red | Weighted (0.25A+0.25B+0.20U+0.15Bz+0.15R) |
|---|---|---|---|---|---|---|
| O0 do nothing | 0 | 1 | 0 | 0 | 0 | 0+0.25+0+0+0 = 0.25, VETO |
| O1 keep inbox, recording state machine on `calls` | 2 | 2 | 2 | 3 | 1 | 0.50+0.50+0.40+0.45+0.15 = 2.00 |
| O2 one queue with lanes, keep hand-built claim | 4 | 3 | 3 | 4 | 3 | 1.00+0.75+0.60+0.60+0.45 = **3.40** |
| O3 move to pgmq | 1 | 1 | 2 | 1 | 1 | 0.25+0.25+0.40+0.15+0.15 = 1.20 |

Vetoes: O0 vetoed by all four seats ("a customer-facing claim the code does not prove": `src/modules/calls/recording.ts:7 @4d04470` promises the audio "appears here once it has been copied", and nothing on main copies it; the provider link expires in 1 day, provider-contracts.md:146). No veto on O1 to O3.

## Decision

**Chosen: O2.** Final shape after the cross round (cross-architect.md) and red team (red-team.md):

**P14 (the written decision).** Keep the hand-built claim and retry. `webhook_inbox` plus `inbox_claim`/`inbox_fail`/`inbox_enqueue` (0200:89-108, 0300:140-220) already give a dedupe key, leased SKIP LOCKED claim, jittered backoff, max attempts, dead letter and payload scrub, with tests. pgmq gives none of dedupe, retry cap, backoff or dead letter (public-options.md:15), is labelled Public Alpha, and the hosted version against GHSA-mwqf-p4r3-798v is unknown (reuse-audit.md:38); moving costs about 3,200 lines and a live-inbox drain for no gain. The trigger stays pg_cron plus pg_net every minute into the existing routes (P26 owner answer 3). ADR-005 `docs/adr/ADR-005-durable-jobs.md` records this and the revisit triggers: ingest lag P95 above the Delayed threshold for a week at full batch, more than about 50 events a minute sustained, or a need to fan one event out to several consumers. `docs/00-decisions.md:3` "Queues" becomes "durable jobs (Postgres table claimed with SKIP LOCKED, fired by pg_cron)".

**Queue (one home: `webhook_inbox` and its RPCs).**
- `lane text not null default 'event' check (lane in ('event','reconcile','job'))`. `inbox_claim(p_batch, p_lease_seconds, p_lane)`; the two-argument form stays and claims lane `event` only, so a job row can never reach the webhook parser.
- `process-inbox` claims lane `event` first and fills the rest of its batch from `reconcile`; lane `job` is claimed only by its own route.
- Fencing (red F3): the claim returns a `claim_token uuid`; `inbox_complete` and `inbox_fail` match `(id, state = 'processing', claim_token)` and a stale call is a no-op. This is exactly S5's fence token (S5 options.md:8). Whichever brief merges first adds it; the other builds on it (seam note in the shared notes folder).
- `inbox_enqueue(..., p_lane)` never changes a row's lane on requeue. New `inbox_enqueue_if_absent(...)`: insert, `on conflict do nothing`, service role only; returns `inserted | exists`. Reconcile and the copy job use only this form, so nothing automatic ever revives a dead row (bug seat, red F2).
- Indexes: `(lane, next_attempt_at) where state in ('pending','failed')`; `(processed_at) where state = 'processed'`. Processed rows older than 30 days are purged by the ops route (Svix retries end after about 27 h, contract :74).

**Reconciliation (one home: `src/modules/calls/reconcile.ts`).**
- `job_leases` lease `reconcile` (pattern of scheduling/reconcile.ts:44-82): two overlapping runs cannot both walk the cursor.
- Lists Phonic conversations per distinct `agents.provider_project_id` in 15-minute `started_at` slices, slices overlapping by 2 minutes; the first cursor is the deploy time (no history backfill). `provider_sync_state('phonic', 'conversations:<project>')` stores slice start and `next_cursor`, so a slice of 60 conversations finishes over several runs instead of re-reading page 1 (red F2-A). The cursor moves only after every page of the slice was read.
- Per item: skip agents we do not map (counted on staff metrics). An item with `ended_at` older than 15 minutes (settle window, L-020) and no full call in our records: `inbox_enqueue_if_absent('phonic', 'reconcile.ended:<conv id>', lane reconcile)` with event type `conversation.reconciled`. Never the webhook's own key, so a late real `conversation.ended` is still `inserted` and fills gaps through `apply_call_snapshot`'s coalesce (red F1). An item not ended: park as lane `job` row `reconcile.recheck:<conv id>` (inherits backoff and dead letter) and move on (red F2-B). At most 25 inserted rows per run; only `inserted` counts toward the budget.
- Processing `conversation.reconciled`: same `applyEvent` and `apply_call_snapshot`. `p_full` is true only if the agent is mapped, the project matches, `ended_at` is set and every item has `post_call_transcript`; otherwise it lands as a partial snapshot. `conversation.reconciled` is internal: `ingest.ts` must keep ignoring it on the wire.
- Repair pass: calls with `has_full_snapshot = false`, 1 hour to 7 days old, at most 20 per run: one GET and `reconcile.repair:<conv id>` if absent. Once each; after that the call shows "Details still coming" and is counted for staff.
- Twilio: LATER, behind a DOCS_VERIFIED contract section for the Calls list (provider-contracts.md:291 is UNVERIFIED). Every option is blind to a call lost between Twilio and Phonic; no screen, site or sales text may say "every call accounted for".

**Recording copy (one home: `src/modules/calls/recording-copy.ts`).**
- After a full snapshot with `recording_state = pending` and consent not refused, `process.ts` enqueues lane `job` row `recording.copy:<conv id>` (if absent) before `inbox_complete`. The job payload holds ids only (tenant, call, conversation), never the provider URL (a bearer link to caller audio).
- `src/app/api/jobs/recordings/route.ts` claims lane `job`, batch 1. Lease = the hosting plan's function maximum (recorded from current docs in provider-contracts.md before coding) plus 30 s; the handler aborts 15 s before its lease ends.
- Handler: re-read the call; GET conversation with `audio_container=wav`; if `wav.gz` comes back, gunzip as a stream with Node `zlib`; count decompressed bytes and abort at 104857600 as final `too_large`; stream the upload to the fixed key `<tenant_id>/<call_id>/audio.wav` with upsert (upload method per current Supabase docs, recorded; UNVERIFIED today). GET 404 or a set `deletion_info.audio_recordings_deleted_at`: final `failed` with reason `provider_deleted`, no retries.
- `call_recording_stored_service(p_tenant_id, p_call_id, p_key)`, SECURITY DEFINER, audited (L-010): checks the key starts with `<tenant_id>/<call_id>/`, moves `pending` or `failed` to `available` (red F3: a late landing copy is kept, never deleted); answers `discard` if the call is gone or consent is refused, and the handler then deletes the object. `call_recording_failed_service(p_tenant_id, p_call_id, p_reason)`: reason enum, never error text on `calls`.
- Sweep (maintenance route): `pending` older than 26 h whose copy job is not `processing` and not updated within one lease: if the object exists, mark `available` through the stored RPC (L-027); otherwise `failed`. The sweep never deletes an object.
- Bundled bug (same function): `apply_call_snapshot` lets a later analysis or transferred event turn `pending` back to `none` (0200:265 with normalize.ts:79,93). Redefined forward-only: `none -> pending`, never back to `none`.
- Panel copy (`recording.ts`): pending "The recording is being saved. It will appear here soon."; failed "The recording could not be saved from the phone service." No retry button on failed (nothing the owner can do); the existing "Try again" stays only on the expired-link state (A8, shipped).

**Status (one home: `ops_status` snapshot plus `src/modules/ops/thresholds.ts`).**
- The ops job (every minute) runs `ops_status_refresh_service()`: computes the metrics once and writes the snapshot with a hysteresis counter. Delayed after 2 consecutive bad evaluations, cleared after 2 consecutive good ones. Pages read the snapshot; no percentile per page view (red, metrics cost).
- Global Delayed when: the oldest due lane `event` row is older than 5 minutes, or lag P95 (`processed_at - received_at`, lane event, last 30 minutes, at least 5 samples) is above 3 minutes. Per tenant Delayed also when that tenant has a lane `event` dead row in the last 24 h not requeued. A dead row with no tenant affects staff metrics only.
- Tenants: `ops_tenant_status(p_tenant_id)` (member checked) returns only `delayed boolean` and `since`. One plain paragraph under the existing "Updated" line on Today and Calls (screen-refresh.tsx:63), only while Delayed: "New calls are taking longer than usual to show here." With an icon, not color alone; not aria-live; normal reading order. Nothing is shown when normal, and tenants never see "Up to date", "Not checked yet", percentiles or counts. A call with `has_full_snapshot = false` older than 1 hour shows the muted label "Details still coming" in the Calls list and on Today.
- Staff: `ops_metrics_admin()` gated by `private.is_platform_admin()` (S6 adds the aal2 check there) and a JSON route behind `JOB_RUNNER_SECRET` for an outside monitor: lag P50 and P95, failed and dead counts by lane, oldest due age, calls without a full snapshot after 1 h, reconcile cursor age and backlog per project, "never ran", unmapped agents, recording jobs pending and dead, oldest recording job (warn after 1 h: the provider link lasts 1 day), tool call P95 "Not measured yet" until S3's `tool_calls` is on main. `src/components/ops/metrics-panel.tsx` is mounted by S6's `/admin`; S7 adds no admin page and no admin guard.

- **Files:** about 30 (see briefs). **Expected diff:** about +2,300 (migrations 420, src 950, tests 800, docs 130). **Migrations** (date prefix `20261213`, after S5's `20261212000100_billing.sql` and P26's `20261211000700`; the lead renumbers at integration if needed): `000100_inbox_lanes`, `000200_recordings`, `000300_ops_status`, `000400_job_schedules`.
- **Rejected:** O0: vetoed. O1: a second claim, lease and backoff engine beside 0300, retry text on member-readable `calls`, thrown away at the next job type. O3: rebuilds what 0300 already does on an alpha API with an unverified CVE fix, rewrites the tested persist-before-ACK path, does not fit 3 days.
- **Bundled fixes (same files only):** recording_state regression in `apply_call_snapshot` (new id, above). A8 and P16 are already handled (P09 evidence, TASKS.csv:16); P27 (unused `phonic` SDK) is decided in its own row: B1 writes a fetch client and does not import the SDK.
- **Accepted risks:** calls lost between Twilio and Phonic stay invisible until the Twilio contract exists; re-minting an expired audio link is UNVERIFIED, so a copy backlog over 1 day may lose audio (staff warning at 1 h); recording size per minute and the real webhook shape are UNVERIFIED until the first real call (BLK-06), checked by hand on that call; consent is never written on main yet, so "refused after copy" is covered by the `discard` answer and a delete-on-refusal RPC is LATER, required before any path writes `refused`.
- **LATER:** Twilio Calls reconcile scope; tool call P95 after S3; recording retention purge after BLK-04; deleting the Phonic copy after ours lands (L-027, after a live proof); delete-on-refusal RPC.

## Design Gate
- BUILD NOW: lanes and fencing on the one queue; Phonic reconcile with stored cursor; fenced recording copy with sweep; ops snapshot, tenant Delayed line, staff metrics; ADR-005.
- SEAM NOW: `provider_sync_state` scope per provider and project (Twilio becomes a second scope); lane `job` dispatched by `event_type` (notification outbox and Twilio jobs become rows); `metrics-panel.tsx` for S6; tool P95 slot returning "Not measured yet".
- LATER: Twilio scope, retention purge, Phonic-side deletion, pgmq revisit on the ADR triggers.
- Size and scale: claim cost unchanged (index per lane); metrics computed once a minute; per-run budgets (25 reconcile rows, 20 repairs, 1 recording per invocation).

## Chair rulings on questions that would have been owner boxes (non-money, owner ruling 2026-12-10)
1. **Where a business owner learns of a delay.** Ruled: one line under "Updated" on Today and Calls, no status page, no "Up to date". Reason: the owner never opens a status page and the "Updated" line alone reads as current (user seat); a green word on no evidence is a claim the code cannot prove.
2. **Delayed wording.** Ruled: "New calls are taking longer than usual to show here." Reason: true whatever the cause; the longer version's "they will appear once this clears" is not provable for a call lost before Phonic.
3. **Recording retention period (BLK-04).** Ruled: S7 stores recordings and builds no purge; retention stays BLK-04's neutral default until the policy is agreed with the client; no website or sales retention claim until then. Reason: deletion rules are legal and per client; storage cost is near zero at one customer (money box).
4. **Phonic-side copy after ours lands.** Ruled: keep it (Standard tier, BLK-05); delete only LATER after a live proof. Reason: L-027, a copy never proven live is not a copy.
5. **Twilio reconcile now or later.** Ruled: later, behind a verified contract. Reason: CLAUDE.md "never invent APIs"; no Twilio client exists on main.
6. **Paid monitoring.** Ruled out (money question with a $0 recommended answer and no spend): the staff JSON route serves a free monitor; any paid tool returns as a money box.

## Money boxes for the owner
1. **Recording storage on the existing Supabase Pro plan.** Recommended: A, store recordings as WAV on the Supabase Pro plan already budgeted ($25 a month, docs/10-economics.md:2), no new spend. Estimate for the first customer: 600 to 1,000 minutes a month at about 1 to 3 MB a minute (UNVERIFIED, BLK-06) = about 0.6 to 3 GB a month; the Pro storage allowance is believed to cover a year of this (UNVERIFIED; check supabase.com/pricing before quoting). B: keep recordings 90 days only once BLK-04 allows it (caps storage near 3 to 9 GB per customer; needs the retention policy). C: do not store recordings, play only from Phonic within its link life (no storage cost; breaks UC10 and BLK-05; not recommended).

## Dissent
- User: wanted the hysteresis without stored state and a longer, more helpful Delayed sentence; the chair took the stored snapshot (red team, cost) and the shorter sentence (provable).
- Architect: its stateless 10-minute window was replaced by the stored counter; its `conversation.ended` key for reconcile was replaced (bug seat, red F1).
- Bug: would accept reconcile freshness of 1 to 2 hours; the chair took a 15-minute settle plus straggler parking, which closes the same hole without the delay.
- Business: wanted every unverified number in the contract file before any website recording claim; adopted as a condition, not a box.
- Red team: wanted a 2-consecutive rule on the tenant line only; the chair applies it to the snapshot for both staff and tenants.

## Failing tests (file, name, today's or naive wrong value -> right value)

"Today" = main 4d04470; "naive" = O2 without the amendments. CI runs integration, pgTAP and browser tests; builders run lint, typecheck and unit tests locally.

Brief B1:
- `supabase/tests/database/020_s7_inbox_lanes.test.sql` "a lane job row is never returned by the two-argument claim": column missing -> 0 job rows returned.
- same file "requeue on conflict keeps the lane": -> lane unchanged after a dead row is re-enqueued.
- same file "inbox_enqueue_if_absent never revives a dead row": function missing -> state dead, attempts and scrubbed payload unchanged after 3 calls.
- same file "a stale claim token cannot complete or fail a row": naive completes -> 0 rows changed, state processing.
- `tests/integration/reconcile.test.ts` "late real ended webhook after reconcile fills caller number": naive `duplicate`, caller_e164 null -> `inserted`, caller_e164 = fixture number, one call row, one transcript set.
- same file "an in-progress conversation is not enqueued and parks a recheck": naive enqueued under the ended key -> 0 reconcile rows, 1 `reconcile.recheck:<id>` job row, cursor moved.
- same file "200 backfill rows plus 1 live webhook: the live row is in the first batch": naive claimed after the backlog -> claimed in batch 1.
- same file "a dead reconcile row stays dead across 3 runs": naive requeued each run -> state dead, attempts unchanged.
- same file "a list item without post_call_transcript lands as partial": naive has_full_snapshot true -> false, repair pass fetches once.
- `tests/unit/reconcile.test.ts` "60-conversation slice completes in 3 runs": naive cursor at slice start after 10 runs -> cursor advanced after run 3, 60 rows inserted once.
- same file "two runs do not both walk the cursor": -> second run `skipped`.
- same file "an unmapped agent is skipped and counted": -> 0 rows, unmapped count 1.
- `tests/integration/phonic-ingest.test.ts` (add) "a signed webhook of type conversation.reconciled is ignored": -> 200 ignored, 0 inbox rows.

Brief B2:
- `supabase/tests/database/021_s7_recordings.test.sql` "an analysis event after ended keeps pending": today `none` -> `pending`.
- same file "stored RPC rejects a key outside the call's own folder": function missing -> error, state unchanged.
- same file "a member cannot read recording failure reasons": -> no error text column on `calls`.
- `tests/integration/recording-copy.test.ts` "a full snapshot with audio enqueues one copy job": today 0 -> 1 row `recording.copy:<id>`, payload ids only, no URL.
- same file "a copy lands, the call reads available with the fixed key": today pending -> available, key `<tenant>/<call>/audio.wav`.
- same file "sweep during an in-flight copy keeps the copy": naive failed, object deleted -> available, object present.
- same file "a pending call at 26 h 1 min with no live job reads failed": today pending -> failed.
- same file "provider audio deleted ends as failed with no retries": naive 8 attempts -> 1 attempt, reason provider_deleted.
- same file "call deleted mid-copy leaves no object": naive orphan object -> 0 objects.
- `tests/unit/recording-copy.test.ts` "gzip stream over 100 MB decompressed aborts as too_large": -> final too_large, upload aborted.
- `tests/unit/recording.test.ts` "pending copy says it is being saved": today "has not been stored yet..." -> "The recording is being saved. It will appear here soon."
- same file "failed copy has no retry control": -> message panel, no Try again.

Brief B3:
- `tests/unit/ops-thresholds.test.ts` "one Delayed evaluation shows no note": naive shown -> hidden until the second.
- same file, one test per boundary: oldest due event 4:59 normal, 5:01 bad; P95 3:00 normal, 3:01 bad; 4 samples never bad; 2 good evaluations clear.
- same file "a dead row with no tenant does not delay any tenant": naive every tenant delayed -> 0 tenants.
- `supabase/tests/database/022_s7_ops_status.test.sql` "a member reads only their own tenant status": -> other tenant id raises, own returns delayed and since only.
- same file "ops_metrics_admin refuses a non platform admin": -> refused.
- same file "processed rows older than 30 days are purged, newer kept": -> 1 kept, 1 gone.
- `tests/e2e/ops-delayed-note.spec.ts` "Delayed shows one line under Updated on Today and Calls, phone and desktop, axe clean": today absent -> present at 390 and 1280; absent when normal.
- `tests/unit/status-badges.test.ts` "a call without full snapshot after 1 hour says Details still coming": -> label present; at 59 min absent.
- `tests/unit/s7-copy-dashes.test.ts` (new) "S7 copy has no en or em dashes": -> pass.

## Builder briefs

Split into three briefs with disjoint files, each one Sonnet builder at 6 hours or less. Order: B1 merges first (B2 and B3 use its lane column and RPC signatures, written here, so they can build in parallel and merge after B1). B1 starts after S5 brief A merges, or adds the fence token itself as specified above if S5 A has not merged (the lead decides at start). B3's `000400_job_schedules.sql` waits for P26 (migration `20261211000700`) to merge and reuses its pg_cron plus pg_net helper and secret; the rest of B3 does not wait. Lead merge note: S3 and S5 also edit `src/modules/calls/process.ts`; S6 also edits `src/app/(app)/calls/page.tsx`.

### Brief B1: queue lanes, Phonic client, reconciliation, ADR (about 6 h)
role: builder
Item S7 B1 (with P14), decision `factory/briefs/2026-12-11-s7/decision.md`. Files: `supabase/migrations/20261213000100_inbox_lanes.sql`, `supabase/tests/database/020_s7_inbox_lanes.test.sql`, `src/integrations/phonic/client.ts` (get and list only, fetch, no SDK), `tests/support/fake-phonic.ts`, `src/modules/calls/process.ts`, `src/modules/calls/reconcile.ts`, `src/app/api/jobs/reconcile/route.ts`, `src/app/api/jobs/process-inbox/route.ts`, `tests/unit/reconcile.test.ts`, `tests/integration/reconcile.test.ts`, `tests/integration/phonic-ingest.test.ts` (one added test), `docs/contracts/provider-contracts.md` (used-by lines; record list paging and window edges as UNVERIFIED), `docs/adr/ADR-005-durable-jobs.md`, `docs/00-decisions.md`. Make every B1 test under "Failing tests" pass, red first on 4d04470 with command, exit code and wrong value. Synthetic data only, no live Phonic call. Do not change the design; a blocker goes to the lead. Update the code map and lessons in the same PR.

### Brief B2: recording copy (about 5 h)
role: builder
Item S7 B2, decision `factory/briefs/2026-12-11-s7/decision.md`. Codes against B1's `client.ts` interface and lane RPC signatures as written above; merges after B1. First record in `docs/contracts/provider-contracts.md` (own section, B1 touches only used-by lines) the hosting function time and memory limits and the Supabase upload method for large files, from current docs. Files: `supabase/migrations/20261213000200_recordings.sql`, `supabase/tests/database/021_s7_recordings.test.sql`, `src/modules/calls/recording-copy.ts`, `src/modules/calls/recording-sweep.ts`, `src/app/api/jobs/recordings/route.ts`, `src/app/api/jobs/maintenance/route.ts`, `src/modules/calls/recording.ts`, `tests/unit/recording-copy.test.ts`, `tests/unit/recording.test.ts`, `tests/integration/recording-copy.test.ts`. Make every B2 test pass, red first. Never store or log the provider URL. Synthetic audio fixtures only. Do not change the design; a blocker goes to the lead. Update the code map and lessons in the same PR.

### Brief B3: ops status and schedules (about 5 h)
role: builder
Item S7 B3, decision `factory/briefs/2026-12-11-s7/decision.md`. Merges after B1; `000400_job_schedules.sql` only after P26's 0700 is on the branch. Files: `supabase/migrations/20261213000300_ops_status.sql`, `supabase/migrations/20261213000400_job_schedules.sql` (process-inbox 1 min, recordings 1 min, ops 1 min, reconcile 5 min), `supabase/tests/database/022_s7_ops_status.test.sql`, `src/modules/ops/metrics.ts`, `src/modules/ops/thresholds.ts`, `src/app/api/jobs/ops/route.ts` (refresh, purge, and GET metrics JSON behind `JOB_RUNNER_SECRET`), `src/components/ops/metrics-panel.tsx`, `src/components/ops/delayed-note.tsx`, `src/components/refresh/screen-refresh.tsx` (optional note slot), `src/app/(app)/page.tsx` and `src/app/(app)/calls/page.tsx` (one line each), `src/components/calls/status-badges.tsx`, `src/modules/calls/queries.ts` (select `has_full_snapshot`), `tests/unit/ops-thresholds.test.ts`, `tests/unit/status-badges.test.ts`, `tests/unit/s7-copy-dashes.test.ts`, `tests/e2e/ops-delayed-note.spec.ts`. Screenshots at 390 and 1280 into `factory/evidence/screenshots/S7/`. Make every B3 test pass, red first. Do not change the design; a blocker goes to the lead. Update the code map and lessons in the same PR.

## Build addendum (lead, 2026-12-11; overrides the briefs above where they differ)
- Branch `feat/s7` from main 4d04470, worktree `.claude/worktrees/s7`. Builders share this folder: touch only your brief's files.
- Migration stamps (lead rule, range 20261212030000 to 20261212039999): B1 `20261212030100_inbox_lanes.sql`, B2 `20261212030200_recordings.sql`, B3 `20261212030300_ops_status.sql`, held `20261212030400_job_schedules.sql` (waits for P26; NOT built now).
- S5 brief A is not on main: B1 adds the fence token itself (`webhook_inbox.claim_token uuid` set by `inbox_claim`; `inbox_complete(p_id, p_tenant_id)` and `inbox_fail(p_id, p_error, p_permanent)` gain `p_claim_token uuid` and match `(id, state = 'processing', claim_token)`; keep the existing signatures working by overloads only if a caller still needs them, else update `process.ts`).
- Money box answered: store recordings as WAV on the existing Supabase Pro plan; no new spend, nothing provisioned.
- Local gates only: `corepack pnpm lint`, `corepack pnpm typecheck`, and the affected unit tests (`corepack pnpm vitest run --project unit <files>`). No database stack, no integration, pgTAP or browser runs locally; write those tests, CI judges them. Do not mark a red-first proof for CI-only tests as run; say "CI".
- Shipped copy: plain words, no en or em dashes; the product name is "oiee".
- The lead updates the code map and lessons; builders do not touch `.claude/code-map/` or `.claude/lessons/`. Never commit; the lead commits.

## Schedules addendum (lead, 2026-12-11, after P26 merged at 0f5d302)
`20261212060000_job_schedules.sql` (renamed from the held 030400 stamp so it sorts after every migration on main, including `20261212050000_billing.sql`) is built as ruled (pg_cron plus pg_net; process-inbox, recordings and ops every minute, reconcile every 5 minutes). P26 left no pg_cron helper or secret, so this file adds `job_invoke` with the address and secret in Vault, doing nothing until an operator stores both. Added beyond brief B3, on the lead's instruction: `/api/jobs/scheduling` every minute (P26 BUILD-REPORT open item, owner answer 3) and `/api/jobs/maintenance` hourly (the 26 hour recording sweep lives there). Billing routes stay unscheduled; their cadence is S5's call. Review: `REVIEW-SCHEDULES-1.md`.

