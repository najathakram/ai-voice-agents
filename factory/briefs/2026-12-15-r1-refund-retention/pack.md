# Evidence pack: Q51 refund (D4) and Q58 retention. Sha 4ec34c4. Facts only.

Paths under supabase/migrations/ are written short. "bill" = 20261212050000_billing.sql. "del" = 20261215030000_contact_delete_records.sql.
Latest definition is reported where several exist. 48 migrations exist; `del` is the newest.

# SECTION A. REFUND (Q51, owner rule D4)

## A1. Tables and columns

### calls (20261209000200_calls_and_inbox.sql:33-67, plus later alters)
- id uuid pk; tenant_id uuid not null FK tenants ON DELETE CASCADE; agent_id uuid (composite FK agents).
- provider text 'phonic'; provider_conversation_id text 1..200 not null; unique (provider, provider_conversation_id); unique (tenant_id, id).
- caller_e164 text null (E.164 check); caller_withheld bool not null false; dialed_e164 text null (E.164).
- started_at, ended_at timestamptz null (check ended_at >= started_at); duration_seconds int null (>= 0); ended_by text null.
- summary text null; status text not null default 'in_progress' in (in_progress, completed, failed).
- disposition text not null default 'unknown'. Latest check (20261209000550_scheduling_v2.sql:372-374): unknown, lead_captured, booked, booking_pending, callback_requested, transferred, info_only, spam, abandoned.
- follow_up_status text not null 'none' in (none, needs_action, done); transferred_to_e164 text null.
- consent_state text not null 'unknown' in (unknown, granted, refused).
- recording_state text not null 'none' in (none, pending, available, failed, deleted, withheld).
- audio_object_key text null (check: like tenant_id || '/%'); has_full_snapshot bool not null false; last_event_at timestamptz null.
- created_at, updated_at; sort_at generated coalesce(started_at, created_at).
- Added later: contact_id uuid (20261209000400_customers.sql:97); urgency text not null 'normal' in (normal, urgent) (20261212010000_receptionist.sql:20); language text null en|es (:21); follow_up_need text null in (callback, lead, booking_pending, failed, transfer_check) (20261212010100_transfer.sql:10-11).

### Who writes each calls column
- Provider path: `public.apply_call_snapshot` (latest 20261212030200_recordings.sql:144-210, security invoker; called from src/modules/calls/process.ts:106). Insert, then ON CONFLICT update. It writes: agent_id, caller_e164, caller_withheld, dialed_e164, started_at, ended_at, duration_seconds, ended_by, summary, status, transferred_to_e164, recording_state (none to pending only), has_full_snapshot (OR), last_event_at, disposition ('transferred' when a transfer number is set, else 'unknown').
- Every update is `coalesce(excluded.x, c.x)`: a null never overwrites a value, and a non-null provider value overwrites a blank.
- status never goes from completed/failed back to in_progress. A completed call CAN have null duration_seconds, started_at or ended_at: the columns are nullable and only coalesce-fed. usage_book_calls books nothing for a null duration (bill, "a null duration waits" comment in the book loop).
- disposition, urgency, language, follow_up_status: intent function (20261212010000_receptionist.sql:1349-1356). Disposition moves only while unknown/transferred; precedence callback > lead > transferred > info_only; it never writes 'spam'. Scheduling writes disposition = v_new (20261211000700_scheduling_sync.sql:323).
- follow_up_status by business users: RPC at 20261209000300_security_hardening.sql:58 (any member, audited) and bulk at :123. Also `grant update (follow_up_status) on public.calls to authenticated` (20261209000200:139). It is the ONLY calls column a business user can write. follow_up_need: transfer checks (20261212010100_transfer.sql:132,140).
- contact_id: merge and link functions (20261209000400:876,967,1081; 20261213150000_contact_merge_calls_id_order.sql:50).
- recording_state available/failed and audio_object_key: `call_recording_stored_service`, `call_recording_failed_service` (20261212030200:31,78; service role only). recording_state 'deleted' is written only by the blanking in `del` (del:163-166).
- spam: `grep -n "'spam'" supabase/migrations/*.sql` finds only check constraints, the plan exclusion list, an export filter and `disposition <> 'spam'` counts (20261213030000_platform_admin.sql:109; 20261213030100_pilot_review.sql:107,153; 20261213060100_pilot_reopened_plain_count.sql:64,110). Nothing sets disposition to 'spam'. A business user cannot edit disposition.
- consent_state: grep shows only reads (process.ts:193,198; queries.ts:226; recordings.sql:57). No writer exists; the value stays 'unknown'.
- Test calls / test callers: `grep -rniE "test.?call|test_caller|is_test"` over supabase/, src/, docs/*.md finds no column, table or flag. Only the comment at bill:394-395 and docs/18-release.md:9.

### phone_numbers (20261212010000_receptionist.sql:138-152; no later alter)
- id, tenant_id (cascade), public_number text not null (E.164), forwarding_did text null (E.164), carrier text <=80, note text <=300, created_at, updated_at.
- unique (tenant_id, public_number); unique index on public_number; unique partial index on forwarding_did.
- Edited from /settings/forwarding (src/modules/settings/forwarding.ts).
- Forwarding verification: `grep -rniE "forwarding_verified|verified_at"` over supabase/ src/ docs/ finds only bill:395 (a comment naming it as a future seam input). The column DOES NOT EXIST. No writer, no reset.
- Other number table: transfer_destinations (label, phone_e164, active; 20261212010000:128-133; one active per tenant, 20261212010100).

### memberships (20261209000100_tenancy.sql:56-66)
- tenant_id, user_id (auth.users cascade), role member_role, active, invited_by, created_at, updated_at; pk (tenant_id, user_id). NO phone column.
- `grep -rniE "member_phone|mobile" supabase/migrations` finds nothing. A member phone number DOES NOT EXIST.
- contacts.phone_e164 exists (unique per tenant among unmerged contacts, 20261209000400:37-38). tenants.voicemail_number (alter at 20261212040100_settings.sql:13) is the owner's voicemail number.

### tenants and pause and platform admin
- tenants (20261209000100:42-52): id, slug unique, name, timezone, status enum (onboarding, active, suspended; :18), created_at, updated_at, plus voicemail_number.
- receptionist_pauses (20261212040300_pause.sql:23-): id, tenant_id, kind (manual|scheduled), started_at, first_day, last_day, timezone, cancelled_at, ended_at, created_by, ended_by, created_at. Rows are kept, so history = rows. One open manual pause per tenant (:51). No overlapping scheduled days (:46).
- `private.receptionist_paused_at(tenant, at)` (:101) is the one definition of paused at a moment. receptionist_routing (:73) holds observed_paused.
- platform_admins (20261209000100:72-75): user_id pk, created_at.
- `private.is_platform_admin()` newest body is 20261213110000_platform_admin_token_after_grant.sql. Rules: admin row, jwt aal2, a totp amr entry under 8 hours old, jwt iat >= admin row created_at (earlier body 20261213030000_platform_admin.sql:21-40).

### billing_plans (bill ~30-60; seed bill ~325-340)
- Later migrations only read it (launch_c, launch_j functions); no UPDATE of seed values.
- Columns: code pk, currency, monthly_price_id, setup_price_id, portal_configuration_id, monthly_cents, setup_cents, allowance_minutes, overage_cents_per_minute, alert_thresholds int[] {80,100}, grace_days (0..60, default 7), rounding (period_ceil|per_call_ceil), min_real_call_seconds (0..600, default 10), refund_window_hours (1..2160, not null), settle_hours (0..72, default 2), refund_mode (dry_run|approve|auto, default approve), auto_approve_after_hours (0..720, default 72), overage_mode (off|review|auto, default off), cancel_after_refund bool false, second_setup_fee bool false, excluded_dispositions text[] default {} (subset of the 9 dispositions), active, created_at, updated_at.
- Seed row 'standard': usd, monthly 29900, setup 59900, allowance 1000, overage 25 c/min, thresholds {80,100}, grace 7, period_ceil, min_real_call_seconds 10, refund_window_hours 336 (14 days), settle_hours 2, refund_mode 'approve', auto_approve_after_hours 72, overage_mode 'off', cancel_after_refund false, second_setup_fee false, excluded_dispositions '{}'. Price ids null.

### billing_payments (bill ~118-140)
- id, tenant_id, subscription_id (unique), stripe_invoice_id unique, payment_intent_id, charge_id, currency, setup_line_cents (null = no setup line on invoice, 0 = waived), setup_tax_cents default 0, amount_captured_cents, amount_refunded_cents default 0, paid_at not null, disputed bool false, created_at, updated_at. Check refunded <= captured.

### setup_fee_refunds (bill:211-244)
- id; tenant_id (cascade; UNIQUE per tenant = one row per business, ever); payment_id (composite FK billing_payments).
- state in (eligible, ended_live, proposed, approved, submitted, succeeded, failed, canceled, held, not_offered); window_ends_at not null.
- first_real_call_id uuid null (composite FK calls (tenant_id, id), no ON DELETE = NO ACTION).
- evidence jsonb default {} ("ids and counts only"); amount_cents not null >= 0 (from the invoice); amount_source in (setup_line, admin).
- hold_reason in (setup_line_missing, setup_mismatch, already_refunded, disputed, amount_too_large, charge_missing, manual); check (state = 'held') = (hold_reason is not null).
- stripe_refund_id unique (^(re|pyr)_); idempotency_key unique not null; proposed_at; decided_by (auth.users, set null); decided_at; created_at; updated_at.
- RLS: owner reads own row, platform admin reads (policy at bill:281); no client writes.
- Row created on first paid invoice by billing_record_first_payment (bill ~610-710); window_ends_at = paid_at + refund_window_hours (bill:703).

### Customer deletion: calls columns blanked (del:163-166) on a "kept" call
- SQL: `update public.calls set caller_e164 = null, summary = null, transferred_to_e164 = null, audio_object_key = null, recording_state = 'deleted', contact_id = null, follow_up_status = 'done', follow_up_need = null, has_full_snapshot = true`.
- STAY on the blanked row: id, tenant_id, provider, provider_conversation_id, agent_id, dialed_e164, caller_withheld, started_at, ended_at, duration_seconds, ended_by, status, disposition, consent_state, urgency, language, last_event_at, created_at, updated_at, sort_at.
- A call is kept blank (not deleted) when referenced by usage_entries, setup_fee_refunds.first_real_call_id, text_consents, leads.source_call_id of another customer, appointments.source_call_id of another customer, or caller_texts (del:152-162).
- Other calls of the customer are deleted (del:170). The function also deletes transcript_turns, call_recording_outcomes, call_feedback, conversation_intents, tool_calls, caller_texts of their visits, notification_events, contact_events, appointments, leads, contacts (del:119-171).

## A2. Refund state machine (all in bill unless noted)

- `private.refund_transition_allowed(from, to)` (bill:365-381, immutable sql). Allowed pairs: eligible to ended_live | proposed | held; proposed to approved | canceled | held; approved to proposed | submitted | held; submitted to submitted | succeeded | failed | held; failed to approved | held; held to canceled. Comment :377: a held row leaves only by admin decline.
- `private.first_real_call(tenant)` (bill ~397-404): body is `select jsonb_build_object('result', 'unknown')`. No later migration redefines it (`grep first_real_call` in later files hits only del). Service-role wrapper `public.billing_first_real_call(tenant)`. Comment bill:394-396: S8 replaces the body (phone_numbers, forwarding_verified_at, test callers, pause rule) and keeps the signature. Result is one of live, none, unknown.
- `public.refund_transition(p_id, p_from, p_to, p_evidence jsonb, p_first_real_call_id uuid, p_stripe_refund_id text, p_hold_reason text)` (bill:1145-1235).
  - security definer; service_role only (grant bill:1493). Returns boolean; false for: no row, lock failed, state <> p_from, refund id differs from stored one, or a guard says no.
  - Raises 22023 for: null arguments; a pair not allowed; the pairs (failed, approved), (proposed, canceled), (held, canceled) (these belong to the admin functions); a hold without a valid reason; a proposal without evidence. Raises 23503 when the plan is not found.
  - Guards: eligible to ended_live only while seam = 'live'. eligible to proposed only when now() >= window_ends_at + settle_hours, with evidence. proposed to approved (automatic path) only when refund_mode = 'auto' AND seam = 'none' AND proposed_at set AND now() >= proposed_at + auto_approve_after_hours. approved to submitted refused in dry_run.
  - Locks parent via private.billing_lock(tenant), then the row FOR UPDATE. Audit: private.billing_audit(..., 'service', 'billing.refund_transition', {from, to}) (bill:1231).
- `public.billing_approve_refund(p_id, p_from default 'proposed')` (bill:1238-1275). Granted to authenticated (bill:1496). Raises 42501 unless uid not null AND private.is_platform_admin(). 22023 unless p_from in (proposed, failed). Returns false if row missing, lock failed, or state <> p_from. Sets approved, hold_reason null, decided_by, decided_at; from failed also nulls stripe_refund_id. Audit 'billing.refund_approved', actor 'platform_admin' (bill:1271).
- `public.billing_decline_refund(p_id, p_from default 'proposed')` (bill:1339-1372). Same admin guard. p_from in (proposed, held). Sets 'canceled', hold_reason null, decided_by, decided_at. Audit 'billing.refund_declined'.
  - canceled has no outgoing pair in refund_transition_allowed, and billing_release_hold requires state 'held'. No function in migrations moves a canceled row. A decline cannot be undone in SQL.
- `public.billing_release_hold(p_id, p_amount_cents bigint)` (bill:1277-1336; grant bill:1498 to authenticated). Admin only (42501); amount > 0 else 22023; state must be 'held'; payment not disputed; amount <= captured - refunded else 22023; now() >= window_ends_at + settle_hours AND seam <> 'live', else false. Sets proposed, amount_cents = p_amount, amount_source 'admin', stripe_refund_id null, proposed_at now(), decided_by/at. Audit 'billing.refund_hold_released'.
- `public.billing_record_refund_event(...)` (bill:716-): service role. Moves a SUBMITTED row from Stripe's refund status; sets amount_refunded_cents from the re-fetched charge; ignores refunds whose metadata does not name our row. A dispute holds non-submitted rows with 'disputed' (bill ~820).
- Callers in the app: `grep -rn "billing_approve_refund\|billing_decline_refund\|billing_release_hold" src scripts` finds only a comment line in src/modules/billing/refund.ts. NO server action, route or screen calls any of the three. decision.md LATER rows: "admin buttons for the three approvals (S6; until then a documented call of the RPC by a platform admin)".

## A3. The job, notices, customer words

- Schedule: pg_cron 'oiee-billing' `*/15 * * * *` calls /api/jobs/billing (20261212110000_billing_job_schedules.sql:84-85). Reconcile 'oiee-billing-reconcile' at minute 37 hourly (:88). Route src/app/api/jobs/billing/route.ts; job src/modules/billing/job.ts, refunds at job.ts:231 `runRefundSteps`.
- Order (src/modules/billing/refund.ts, runRefundSteps ~488-501): stepEligible, stepAutoApprove, stepSubmit, stepAnnounce. A step that throws is counted; the rest run.
  - stepEligible: for each eligible row, seam via billing_first_real_call. 'live': evidence, then eligible to ended_live with first_call_in_window_id. Otherwise wait until window_ends_at + settleHours, then eligible to proposed with evidence.
  - Evidence (buildEvidence ~215-232) from callFacts: completed calls ever (count) and a sample of the 200 oldest completed calls with started_at not null. Keys: completed_calls_ever, first_completed_call_id, first_completed_at, completed_calls_before_payment, completed_calls_in_window, long_calls_in_window (>= min_real_call_seconds), first_call_in_window_id, sample_truncated. Window is half open (call at exactly window_ends_at is outside).
  - stepAutoApprove: only refund_mode 'auto'; needs seam 'none' and the wait.
  - stepSubmit: dry_run only counts. Re-fetches the charge; holds on charge_missing, setup_mismatch, setup_line_missing, already_refunded, disputed, amount_too_large; adopts a live Stripe refund with metadata refund_row_id; else creates one. Idempotency key `d4:<row id>:<dead attempts>` (~364).
  - stepAnnounce (~455-480): proposed rows (any age) plus succeeded/failed/held rows updated within ANNOUNCE_DAYS = 7. Kind: proposed gives refund_proposed; succeeded gives setup_fee_refunded; failed AND held give refund_failed. Dedupe keys refundAlertKeys (~340), held key `refund_held:<id>:<reason>:<updated_at>`.
- Audiences (src/modules/billing/notifier.ts:36-48): refund_proposed = owner + platform_admin; setup_fee_refunded = owner; refund_failed = platform_admin. Owner retry kinds at :71. Kind check list: 20261213070000_launch_g_owner_billing_notices.sql:16,21.
- Owner words refund_proposed (email, src/modules/notifications/templates.ts:44-47): subject "We are reviewing your setup fee refund"; line "We are reviewing your setup fee refund. Nothing has been refunded yet. You can see the result on your Billing page." Bell (src/modules/notifications/present.ts:114-118): same name and sentence, line "We are reviewing your setup fee refund".
- Owner words setup_fee_refunded (templates.ts:48): subject "Your setup fee was refunded"; line "We refunded your setup fee. Banks usually show refunds within 5 to 10 business days." present.ts:119: sentence "We refunded your setup fee."
- refund_failed: platform admin only; no owner text (platform alert path, src/modules/billing/platform-alerts.ts).
- Billing page panel: src/components/billing/refund-panel.tsx (no buttons) with src/modules/billing/copy.ts:196-271 `refundCopy(state)`:
  - not_offered: null.
  - eligible: "If no real customer call is answered for you by {date}, we review your account and refund your {$fee} setup fee." Detail (realCallDefinition, copy.ts:222): "A person reviews your calls before deciding."
  - ended_live: "Your first real customer call came in on {date}, so the setup fee refund no longer applies." (or "has come in, so ...").
  - proposed, approved, failed: "Your setup fee refund window ended on {date}. We are reviewing your setup fee refund and will let you know."
  - held: "We are checking your setup fee refund and will let you know."
  - submitted: "We sent a {$amount} refund{ on date}. Your bank shows it when it clears."
  - succeeded: "We refunded your {$amount} setup fee{ on date}." Detail: "{Your monthly plan keeps running. }Banks usually show refunds within 5 to 10 business days."
  - canceled: "Your setup fee refund was not approved. Contact us at {support}." or "... Contact us if you have questions."
  - copy.ts:10 header: the refund is never described as "automatic".

## A4. Platform admin area

- Routes under src/app/admin: page.tsx (/admin start), keys/page.tsx, tenants/new/page.tsx, tenants/[id]/page.tsx, tenants/[id]/pilot/{page.tsx, load.ts}, verify/page.tsx (code check).
- Business detail: src/app/admin/tenants/[id]/page.tsx. Shows Status, Short name, Time zone, Created, Active people, Owners, Open invitations, Calls answered 7 days; a "Pilot review" link; component src/components/admin/tenant-controls.tsx (Activate/Suspend/Resume and first-owner invitations, each behind one confirm dialog). No billing or refund section.
- Gate: every page calls requirePlatformAdmin() (src/modules/platform/context.ts:39-44): signed out goes to /auth/login; not admin gets notFound(); not aal2/fresh code goes to /admin/verify. loadAdminState (context.ts:18-37) calls rpc platform_access; the DB decides via private.is_platform_admin.
- Action pattern, src/modules/platform/actions.ts:131-151 `setTenantStatus`: zod parse; `adminOk()` (actions.ts:42; loadAdminState().access === "ok"); user-scoped `createClient()`; `supabase.rpc("platform_tenant_set_status", {p_tenant_id, p_status, p_expected_status})`; parse answer; revalidatePath. No service role. Result `{ok}` or Fail (invalid, forbidden, stale, failed).
- Confirm dialog is client side in tenant-controls.tsx: text from `ask.change.confirm`; confirm() at :49 calls setTenantStatus (:66) with `expected: status`.
- SQL pattern `platform_tenant_set_status` (20261213030000_platform_admin.sql:214-249): security definer; null uid raises 42501; not private.is_platform_admin() returns {error:'not_found'}; lock tenant row, re-check admin after the lock; stale check on p_expected_status returns {error:'stale'}; audit via private.write_audit(..., 'platform_admin', 'platform.tenant_status_changed').
- Grant / token: platform_admin_grant_service (service only; needs a VERIFIED TOTP factor, :42); tokens issued before the grant are refused (20261213110000...). Other platform RPCs: platform_access, platform_tenants_list, platform_tenant_create, platform_first_owner_invitation_revoke, platform_billing_health (20261213090000), platform_paused_senders (20261213130000).
- Billing health panel (src/modules/platform/billing-health.ts on /admin): answer {ok, undelivered, billing_job beat, reconcile_job beat}. Lines: undelivered alert count, whether alert address/email key/sender and Stripe are set, last run of the billing job (every 15 min) and reconcile job. `grep -ni refund` in billing-health.ts and 20261213090000_platform_billing_health.sql finds nothing: the panel shows no refund rows, states or counts.

## A5. Existing tests that assert `unknown` or the present refund behaviour

- tests/integration/billing-refund.test.ts:6-7 (header: seam answers "unknown" until S8); :137 "unknown never auto-approves, even in auto mode after the wait"; :254-256 two it.todo ("a late call inside the window ends eligibility within settle_hours", "a real call before payment means not eligible once the seam is live"), both "needs the S8 body of private.first_real_call".
- tests/unit/billing-refund.test.ts: makeStore default seam "unknown" (:114); :173 ended_live when seam "live"; :183 and :193 eligible + "unknown" gives a proposal at window end; :216 proposed + "unknown" never auto-approves; :224 "live" not approved; :231, :240, :247 seam "none" auto-approve paths.
- tests/unit/billing-job.test.ts:41 and tests/unit/billing-alert-flow.test.ts:112 stub `seam: async () => "unknown"`.
- `grep -rn "billing_first_real_call" tests` finds nothing apart from these. No test exercises approve/decline/release_hold from a screen (none exists). refundCopy unit tests not enumerated.

# SECTION B. RETENTION (Q58)

## B1. Every mention of retention (short quotes)

- docs/15-use-cases.md:25 UC20: "Export/delete records | Authorized request/retention policy | Scoped export or deletion evidence". :34 UC10: "Audio is available only when consent and retention allow... Deleted or delayed audio gets explicit state."
- docs/07-security.md:5: "configure notice/consent and retention appropriate to caller jurisdictions and company counsel". :9: "recording access and retention, deletion".
- docs/18-release.md:3: "approved trade, service area, pricing, escalation, recording policy and retention".
- docs/03-data.md:41: "Keep retention/deletion state and audit trail; never retain raw secrets in..."
- docs/13-srs.md:30: "Data retention: agree policy with client and verify deletion in all provid[er systems]" (non-functional line).
- docs/09-operations.md:5: "Sign managed-service agreement, recording/retention policy and plan". :10: "Offboard: export authorized records, restore original routing and test, then disable agent/DID, revoke OAuth, apply retention policy and settle billing."
- docs/06-ui.md:35: "Settings | Team invites, roles, calendar OAuth, telephone forwarding instructions, notifications, retention".
- templates/customer-onboarding.md:2 and templates/approval-register.md:6 ("Provider terms and privacy/retention") list retention as a customer fact / approval.
- factory/BLOCKERS.md:7 BLK-04 "...recording/consent policy by state, retention perio[d]"; :8 BLK-05 "custom retention and redaction Enterprise-only"; :9 BLK-06 "audio_url retention behavior" unverified.
- docs/25-provider-verification.md:2 (verify list). docs/26-measurement.md:48,78: customer retention (cancellation), not data retention. docs/00-decisions.md and docs/10-economics.md: no match.
- src/modules/calls/recording.ts:9 customer copy `deleted: "The recording was deleted under your retention policy."` (no retention policy or period exists in code). src/modules/measurement/maintenance.ts:4 USAGE_SIGNAL_RETENTION_DAYS = 180. src/modules/ops/thresholds.ts:22 INBOX_RETENTION_DAYS = 30. src/modules/ops/metrics.ts:43 purgeProcessedInbox. supabase 20261209000300_security_hardening.sql:139 "F3 inbox retention + requeue".

## B2. Personal data tables, FK to calls, ON DELETE

- calls: caller_e164, dialed_e164, summary, transferred_to_e164, audio_object_key. No immutability trigger (only calls_updated_at, 0200:69). Users select only; one writable column (follow_up_status).
- transcript_turns: text (every spoken line), speaker, times; FK (tenant_id, call_id) ON DELETE CASCADE (0200:82).
- call_recording_outcomes: reason text; FK ON DELETE CASCADE (20261212030200:22).
- Storage bucket 'recordings' (private); key `<tenant_id>/<call_id>/audio.wav` (AUDIO_FILE_NAME, src/modules/calls/recording-copy.ts:13). Deleting a calls row does not touch storage.
- webhook_inbox: payload jsonb (whole provider events); FK tenants cascade; NO FK to calls. Only state 'processed' older than 30 days is purged (ops_purge_inbox_service, 20261212030300:263-276); pending/failed/dead rows are never purged. `del` does not touch webhook_inbox.
- leads: scope <=2000, site_address, timeline, budget_note, next_step; source_call_id FK calls NO ACTION (0400:65). appointments: address/notes; source_call_id FK NO ACTION (20261209000550:251). contacts: name, phone_e164, email, address (0400:17-30; no FK to calls; calls.contact_id FK contacts). contact_events: body <=2000, meta jsonb.
- call_feedback: reason enum only; FK calls NO ACTION (20261209000600:22).
- conversation_intents: provider_conversation_id, reason <=300, best_time, callback_e164, phone_e164; call_id FK ON DELETE SET NULL (call_id) (20261212010000:207). tool_calls: provider_conversation_id, request_key, topic, status; no FK to calls.
- caller_texts: to_e164, call_id FK NO ACTION (20261212020200:184). text_consents: phone_e164, call_id FK NO ACTION (:109); trigger text_consents_append_only blocks update and delete (:133). text_suppressions: phone_e164, reason; no call FK; truncate blocked (:219).
- notification_events (phone_e164, provider_conversation_id, subject ids; 20261212020100:140), notifications, notification_deliveries; no FK to calls (del deletes them by subject/conversation).
- usage_entries: call_id FK calls NO ACTION (bill:189). Trigger usage_entries_no_update raises 42501 on UPDATE; truncate blocked; DELETE is not trigger-blocked but the FK to periods/calls governs. usage_signals: closed lists only, no personal data.
- audit_log: metadata jsonb; trigger audit_log_no_update blocks update and delete (20261209000100:174-175); truncate blocked (0300:24).
- setup_fee_refunds.first_real_call_id FK calls NO ACTION (bill:240).
- Exports: calls_export_record (20261212040500_calls_export.sql:20) and customers export (20261215000000_customers_export.sql) record counts; no table of export files found.
- `grep -n "create table public\.\(agent_evidence\|booking_holds\)"` finds nothing. agent_releases exists (20261212010000:221).

## B3. Present maintenance job

- Route src/app/api/jobs/maintenance/route.ts: POST bearer JOB_RUNNER_SECRET; GET bearer CRON_SECRET. Schedule 'oiee-maintenance' `17 * * * *` (20261212060000_job_schedules.sql:96-97).
- Steps in order: (1) purgeUsageSignals -> rpc purge_usage_signals(180) (src/modules/measurement/maintenance.ts:7; SQL 20261209000600_measurement.sql:244-258: deletes usage_signals older than N days; N < 1 raises 22023; service role only; returns count). A failure here returns 500 {error:'failed'}. (2) sweepStaleRecordings (src/modules/calls/recording-sweep.ts; recordings still pending after 26 hours) with .catch(() => null). (3) purgeOAuthStates with .catch(() => null) (oauth_states_purge_service, 20261212120000:109; row kept a day after expiry).
- Report: counts only `{purged, recordings, oauthStates}`, Cache-Control no-store.
- Webhook purge is NOT in this route. src/app/api/jobs/ops/route.ts:21 calls purgeProcessedInbox (src/modules/ops/metrics.ts:43) -> ops_purge_inbox_service(30). Neither job has a batch limit (single DELETE, no limit clause).
- No step touches calls, transcript_turns, recordings or contacts.

## B4. Recordings

- Copy: src/modules/calls/recording-copy.ts downloads Phonic audio_url, uploads to bucket 'recordings' with upsert:true (:208-215); stored via call_recording_stored_service (20261212030200:31). It reads Phonic `deletion_info.audio_recordings_deleted_at` (recording-copy.ts:201).
- recording_state 'deleted': set only by `del` blanking. apply_call_snapshot moves it only none to pending ("available / failed / deleted / withheld are written only by the storage functions"). No retention path sets it.
- Deletes of storage objects: recording-copy.ts:165 and :215 `remove` (cleanup of a failed copy); src/modules/customers/actions.ts:355 `storage.from("recordings").remove(keys)` (after delete-on-request). No others.
- Re-fetch after deletion: process.ts:193-198 returns unless recording_state = 'pending'. reconcile hasFullCall (src/modules/calls/reconcile.ts:~452-462) skips conversations where calls.has_full_snapshot = true. A fully DELETED call row has no marker: a replayed webhook or reconcile page runs `apply_call_snapshot` (process.ts:106; no deleted/blank check in process.ts) and re-INSERTS it with caller, summary, status and, when p_full, transcript turns. For a kept-blank call, has_full_snapshot is true, but the upsert still coalesces non-null provider values into the blank columns (recordings.sql:187-199) and, with p_full, deletes and reinserts transcript_turns (:204-209). This is open row Q56.
- oiee never deletes the Phonic copy: `grep -rn "conversations/" src | grep -i delete` finds nothing.

## B5. Contact deletion feature

- Action src/modules/customers/actions.ts ~331-375 `deleteCustomerRecords`: owner only (OWNER_ONLY), rpc contact_delete_records, then storage remove of the returned keys; failures counted as recordingsNotRemoved. SQL del:1-183: security definer; auth.uid required (42501); non-owner returns null (same as unknown id); recursive merged contacts; ordered locks; 40001 if a merge changed the set; granted to authenticated (del:182).
- Recorded as one audit row 'contact.records_deleted' (counts only, actor_kind 'user', del:176-178).
- Refill protection today: kept calls get has_full_snapshot = true and follow_up_status = 'done' (so reconcile hasFullCall skips and the repair pass leaves it, del:160-162) and recording_state = 'deleted'. Deleted calls leave no marker.
- Reuse for retention: the blanking UPDATE is inline text in contact_delete_records (del:163-166), not a separate function, scoped to p_tenant_id and v_kept. The function needs auth.uid() and an owner role, so a service-role job cannot call it (raises 42501 'not authenticated').

## B6. docs/contracts/provider-contracts.md section 1.11 (lines 245-253)

- Source https://docs.phonic.ai/docs/platform/retention and OpenAPI DELETE /conversations/{id}.
- `DELETE /v1/conversations/{id}` returns 200 {success}; schedules transcript and audio deletion regardless of policy; asynchronous and irreversible; the conversation must have ended (409 "Cannot delete an active conversation"); 404 if unknown.
- Policy per agent via `data_retention_policy`: Standard (default, kept indefinitely); custom {zero_data_retention:false, transcripts:{delete_after_hours|null}, audio_recordings:{delete_after_hours|null}} (whole hours > 0, both fields required); zero data retention {zero_data_retention:true} (content deleted at call end; metadata and billing aggregates kept; replay, async evals and extractions unavailable; webhooks still fire and conversation.ended carries the transcript).
- Custom retention and ZDR are Enterprise-only (403 data_retention_not_allowed; also :225). Per-conversation override via the STS WebSocket config message (not for phone calls).
- Observable state: conversation.deletion_info.{transcripts_deleted_at, audio_recordings_deleted_at}; is_redacted. Redaction (enable_redaction, redaction_entities) Enterprise-only.
- Transcript deletion removes tool calls, evals, extractions, summaries, system prompt, welcome message, template variables, debug logs. Audio deletion removes the .wav (and redacted one), buffered chunks, TTS generations.
- External storage (ZDR only): policies under /external_storage_policies; output <key_prefix>/<conversation_id>/conversation.wav and conversation.json (JSON written last as completion marker).
- UNVERIFIED (:252, :271 item 8): a bulk delete or per-phone-number erase API (only per-conversation delete seen); backups retention window; subprocessors list; DPA and SLA details.
- Register rows provider-contracts.md:427-428 (seen 2026-12-09, Bearer API key).

## B7. Usage and billing evidence

- usage_book_calls (bill:837-) reads from calls: id, started_at, duration_seconds, disposition, status, updated_at, for rows with started_at not null, started_at >= subscription usage_start_at, after a keyset cursor (updated_at, id). Books only status = 'completed' with duration not null and disposition not in the period's excluded_dispositions. Compares desired with already booked usage_entries and writes only the delta. A call whose period is closed books an adjustment in the open period. A call that fits no period waits.
- A blanked kept call keeps started_at, duration_seconds, status, disposition, so booking is unchanged. A call row with usage_entries cannot be deleted (FK NO ACTION), which is why `del` keeps it blank (del:157).
- Period close: usage_periods.closed_at set with overage_minutes/overage_cents (bill:1038); closed at period_end + settle_hours per factory/briefs/2026-12-11-s5/decision.md (Overage bullet). A closed period never changes.
- If started_at or duration is gone: nothing is booked for that call (null duration waits); if status or duration changes later, the delta is booked as an adjustment.
- Text opt-outs: text_suppressions (scope platform|tenant, phone_e164, reason stop|app_keyword|error_21610|manual, cleared_at; 20261212020200:137); no call FK. Opt-in evidence text_consents is append-only with call_id FK.
- Refund evidence: setup_fee_refunds.evidence jsonb (ids and counts), first_real_call_id FK calls; billing_payments holds money and Stripe ids.

## B8. Settings screens

- Registry src/app/(app)/settings/sections.ts:17-24: business, team, scheduling, pause, receptionist, forwarding (all roles owner + manager), plus /settings/notifications (every role, outside the group). A new section = one line in SETTINGS_SECTIONS plus src/app/(app)/settings/(sections)/<id>/page.tsx (per the sections.ts header). No privacy/data/retention section exists.
- Simple setting pattern (Business): page src/app/(app)/settings/(sections)/business/page.tsx; form src/components/settings/business-settings.tsx; action src/modules/settings/actions.ts:22-60 `saveBusinessSettings` (zod; `requireRole(["owner"])`; rpc `tenant_settings_save(p_tenant_id, p_name, p_timezone, p_voicemail_number, p_expected_updated_at)`; 42501 maps to forbidden, 22007/22023 to invalid; revalidatePath).
- SQL 20261212040100_settings.sql:43-: security definer; owner only (manager, staff, other tenant, suspended all return {error:'not_found'}); locks tenant row; compares expected updated_at (L-025) and returns {error:'stale'}; audit 'tenant.settings_saved' with field names only; returns `previous` so the screen offers Undo. Column added by alter table public.tenants (:13).
- Managers can open the section but save is owner-only for Business.

# SECTION C. RULINGS, LESSONS, OTHER ROWS

- D4 text: factory/briefs/2026-12-09-build-all/OWNER-DECISIONS.md:8 "Full refund if we have not taken a real call for the customer within 14 days of payment; no refund once live." Also in factory/briefs/2026-12-11-pricing/decision.md, S3 and S4 briefs, .claude/code-map/billing.md, bill header line 2. docs/00-decisions.md and docs/10-economics.md have no "D4"/"refund" match.
- factory/briefs/2026-12-11-s5/decision.md: M5 :79 refund the setup line plus its tax only; subscription keeps running. M6 :80 "14 x 24 hours from payment time (UTC); a real call is the first completed call of at least 10 seconds, not marked spam, from a caller who is not a member, to the business number after its forwarding is verified, at any time in the business's history (a business already live before paying gets no refund); a D3 pause does not extend the window." M7 :81 system proposes at day 14 plus settle time; a platform admin approves in one step; automatic only after S8 and only when it says no real call; a failed refund alerts the same day, owner sees "we are reviewing", a person retries after checking Stripe (no automatic retry). M8 :82 one setup fee and one D4 window per business, ever. :89 "unknown never auto-approves (red F2)".
- decision.md lines 43-57: first payment record, usage definition, alerts, overage, the D4 refund bullet, reconcile, billing page. Accepted risk: "D4 needs a person per refund until S8". LATER rows: "admin buttons for the three approvals (S6...)" and "first_real_call body with phone_numbers, forwarding_verified_at, test callers, D3 pause rule (S8)".
- factory/briefs/2026-12-11-s5/OWNER-QUESTIONS.md:11-14 repeats M5-M8 with the config knobs: cancel_after_refund; refund_window_hours + min_real_call_seconds; refund_mode + auto_approve_after_hours; second_setup_fee.
- Lessons (LESSONS-DIGEST.md) that apply:
  - L-084 list every FK into each deleted table, give each a verdict, test merge/act/unmerge/delete.
  - L-048 every read a destructive plan depends on fails closed; a missing key is unknown.
  - L-017 lock the parent first, re-check after locking.
  - L-069 count implicit FK locks; shared ordered lock; forced-overlap test.
  - L-038 each column a rule reads needs a test through the real write path, never direct insert.
  - L-066 a regression test must be seen failing on the old code.
  - L-075 before showing a time, find every writer of that event.
  - L-010 audited writes via one SECURITY DEFINER RPC; clients select only.
  - L-062 restate role sets inside the DEFINER function; neutral refusal before any write.
  - L-068 admin token iat vs grant time.
  - L-044 apply and run migration and pgTAP before review is done.
  - L-025 version from the browser.
  - L-081 identity from the carrier; spoken value only fills a field.
  - L-073 a pass-on-zero gate checks its input is present and non-empty.
  - L-056 time compared after a lock uses greatest(now(), committed time).
- Open rows in factory/TASKS.md: Q51 (:38, BLOCKED_OWNER, "Give first_real_call its body and add Approve and Decline on the admin business page"; "Proven with 40 real calls: refund still proposed, because first_real_call always answers unknown"; needs owner meaning of a real call, S5 M6). Q58 (:39, BLOCKED_OWNER, "A retention period and one step in the hourly maintenance job"; "only webhooks (30 days) and usage signals (180 days) expire"). Q56 (:52, NOT_STARTED, "Deleted calls leave a blank marker that every later write skips", builder on fix/r1-data; touches contact_delete_records, apply_call_snapshot, reconcile). Q55 (:51, customers export paging, fix/r1-data). Q59 (:54, dead call event matching no business, fix/r1-data). Q50 (:14, IN_PROGRESS, emergency alert, fix/r1-call-tools). Q57 (:53, job alert when source_call_id goes null to set, fix/r1-call-tools). Q52, Q53, Q54 (call tools and text consent; Q54 waits for P51). Q60 DEFERRED (Customers page count).
