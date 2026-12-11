# Pause and routing (S6 B3)
Entries describe the S6 branch (feat/s6). Trust the code.

| Path | What |
|---|---|
| supabase/migrations/20261212040300_pause.sql | `receptionist_pauses` (manual open row unique; scheduled rows hold dates + tz snapshot, span <= 59 days, exclusion on overlap; select owner/manager), `receptionist_routing` (service-written; members read own row). `private.receptionist_paused_at(tenant, at)` is the one paused-now definition (manual wins). RPCs lock the tenants row first (L-017); pause_now and pause_resume write greatest(now(), committed time) (L-056): `receptionist_pause_state`, `pause_now`, `pause_resume`, `pause_reopen` (60 s Undo), `pause_schedule`, `pause_cancel`, `pause_history`. `pause_resume(p_tenant_id, p_ids default null)` (a list ends only those: the Undo of pause now). Service only: `routing_desired_service(p_tenant_id default null)` (active and suspended, with status), `routing_claim_service` (30 s lease per business; a record releases it), `routing_observed_record_service` |
| supabase/tests/database/009_s6_pause.test.sql | pgTAP (147): structure/grants, DST windows, tz change, manual+scheduled, checks, [X] cross-tenant, Undo, overlap, too_many, history, service RPCs |
| src/integrations/voice-routing/ | `VoiceRouting {read, apply}` seam (`types.ts`); `notConnectedRouting` answers not_connected until S3/S8 |
| src/modules/pause/present.ts | Pure `pauseView`: the only place banner and settings words are chosen. "calls go to your voicemail" only when observed matches desired and is fresh (`FRESH_MS` 5 min). Keys: answering, upcoming, pausing, paused, not_active, could_not, resuming. Date helpers (`localDate`, `dayLabel`, `whenLabel`, `scheduleWindowLabel`) |
| src/modules/pause/{desired,schedule,types,model}.ts | `desiredFor`/`observedMatches`; `validateSchedule`, `confirmLine`, `addDays`; types; Zod parsers for RPC answers, `pauseMessage` |
| src/modules/pause/{queries,actions}.ts | server-only `loadPauseState`, `loadRouting`, `loadPauseView`, `loadScheduledPauses`, `loadHistory`; actions `pauseNow`, `resumeNow`, `reopenPause`, `schedulePause`, `cancelScheduledPause`, `retryRouting` |
| src/modules/pause/routing-job.ts | `runRoutingTick(db, routing, {tenantId?, budgetMs?})`: read, apply only if different, read again, record the second read (L-019, L-027). Claims each business, re-reads desired after the claim and before an apply, skips suspended (reads and records only). Audit `routing.applied` / `routing.reapplied` (service actor) |
| src/app/api/jobs/routing/route.ts | Bearer POST (JOB_RUNNER_SECRET) / GET (CRON_SECRET); trigger SQL in docs/09-operations.md |
| src/app/(app)/settings/(sections)/pause/page.tsx, src/components/pause/ | Pause section (`pause-screen.tsx`: switch, schedule form with confirm line, scheduled list, history, Undo toast); `tone.ts` |
| src/components/today/pause-banner.tsx | Async server banner on Today; always-mounted polite region; owner/manager get a link |
| tests | unit: pause-view, pause-routing-job, pause-model; integration: pause-routing; e2e: pause.spec.ts; support: tests/support/fake-routing.ts (CI only for the last three) |
