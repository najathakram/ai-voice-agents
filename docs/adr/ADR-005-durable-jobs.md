# ADR-005: Durable jobs on one Postgres queue

Status: Accepted (2026-12-11). Panel decision `factory/briefs/2026-12-11-s7/decision.md` (item S7, with P14). Extends the persist-before-ACK rule in docs/14.

## Context
Phone-service events must never be lost, and the work that follows a call (storing the recording, reading calls the webhook never delivered, showing a delay) needs the same guarantees: a unique key, a leased claim, retries with backoff, a dead letter, and no caller data left in the queue once it is dead. `webhook_inbox` and its functions already give all of that, with tests. The question (P14) was whether to keep it or move to `pgmq`.

## Decision
- **Keep the hand-built queue.** `webhook_inbox` plus `inbox_claim`, `inbox_complete`, `inbox_fail` and `inbox_enqueue` stay the only queue. `pgmq` is not adopted for now: it gives no dedupe key, retry cap, backoff or dead letter of its own, it is marked Public Alpha, whether the hosted version has the fix for GHSA-mwqf-p4r3-798v is unknown, and moving costs about 3,200 lines and a live-inbox drain for no gain.
- **Trigger.** pg_cron plus pg_net call our job routes every minute (P26 owner answer 3). The Vercel Cron fallback was never wired; it and `CRON_SECRET` were removed on 2026-12-22.
- **Lanes.** `webhook_inbox.lane` is `event` (live webhooks), `reconcile` (rows our own polling wrote) or `job` (recording copy, recheck). The two-argument `inbox_claim` claims lane `event` only, so a job row can never reach the webhook parser. `process-inbox` claims `event` first and fills the rest of its batch from `reconcile`, so a backlog of reads we made ourselves never holds up a live call. Lane `job` is claimed only by its own routes, which may also filter by event type.
- **Fence token.** `inbox_claim` sets `claim_token`; `inbox_complete` and `inbox_fail` match `(id, state = 'processing', claim_token)`. A worker whose lease ran out and whose row was claimed again changes nothing.
- **Never revive by accident.** `inbox_enqueue` (live webhooks) requeues a dead row and keeps its lane. `inbox_enqueue_if_absent` (our own polling and jobs) inserts or does nothing; nothing automatic touches a dead, failed or processed row.
- **Indexes.** `(lane, next_attempt_at)` for claims; `(processed_at)` for the 30 day purge of processed rows (Svix retries end after about 27 hours).
- **Reconciliation** is in `src/modules/calls/reconcile.ts`: a lease, 15 minute slices of `started_at` with 2 minutes of overlap, a stored cursor that survives a slice larger than one run, its own keys (`reconcile.ended:<id>`, `reconcile.recheck:<id>`, `reconcile.repair:<id>`) and an internal event type `conversation.reconciled` that ingest never accepts from the wire. Details and budgets are in the decision record.

## Wiring (migration 20261212060000_job_schedules.sql)
- pg_cron runs `public.job_invoke(path, timeout_ms)`, which POSTs `{}` to one of ten listed routes (the six S7 routes, the two billing routes added by `20261212110000_billing_job_schedules.sql`, and notifications and texts added by `20261213010000_launch_c_notification_claim_and_schedules.sql`) with `Authorization: Bearer <JOB_RUNNER_SECRET>` through pg_net. Schedules: process-inbox, recordings, ops, scheduling, notifications and texts every minute; reconcile every 5 minutes; maintenance hourly at :17; a daily purge keeps 7 days of `cron.job_run_details`.
- The address and secret live only in Supabase Vault, never in Git: `oiee_job_base_url` (the deployed origin, https, no path) and `oiee_job_runner_secret` (equal to the app's `JOB_RUNNER_SECRET`). An operator stores both per environment with `select vault.create_secret('<value>', '<name>');` in the SQL editor, staging first; that is the switch that starts the jobs.
- Neither stored: every run does nothing (local, CI, an environment not wired yet). One stored, or an address that is not https (a local http host is allowed): the run raises and shows as failed in `cron.job_run_details`.
- pg_net is fire and forget: a route that fails is retried by the next run, and the queue's own leases and backoff stay the guarantee. Billing routes are scheduled by `20261212110000_billing_job_schedules.sql` (S5-F2): `oiee-billing` every 15 minutes (`/api/jobs/billing`) and `oiee-billing-reconcile` hourly at :37 (`/api/jobs/billing-reconcile`), the intervals the billing heartbeats expect; that migration re-creates `job_invoke` with the two paths added. Scheduling moves no money: overage charging is off (`overage_mode` 'off'), a refund needs a platform admin, and Stripe stays in test mode. The first billing run before the first reconcile run can raise one `billing_job_stale` alert (a heartbeat never written counts as stale); it clears itself within the hour. Notifications and texts are scheduled by `20261213010000_launch_c_notification_claim_and_schedules.sql`; the routing route is not scheduled (its adapter is not connected, and turning it on needs the owner).
- After wiring, check the answers, because a wrong secret still shows every cron run as succeeded: `select status_code, count(*) from net._http_response where created > now() - interval '10 minutes' group by 1;` must show only 200. A 401 means the Vault secret and `JOB_RUNNER_SECRET` differ (answers are kept about 6 hours).

## Revisit triggers
Look at `pgmq` (or any other queue) again when one of these holds:
- ingest lag P95 stays above the Delayed threshold (3 minutes) for a week at full batch;
- more than about 50 events a minute are sustained;
- one event must fan out to several consumers.

## Consequences
- One claim, lease and backoff engine to maintain and test; new job types are rows in lane `job`, dispatched by `event_type`.
- Every caller of `inbox_complete` and `inbox_fail` passes the claim token it was given.
- Calls lost between Twilio and Phonic stay invisible until a verified Twilio Calls contract exists. No screen, site or sales text may say every call is accounted for.
