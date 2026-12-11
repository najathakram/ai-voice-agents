# S4 evidence pack (mechanical, no judgment). Product source @4d04470, factory files @branch (feat/product-build)

## 1. Problem in the owner's words
OWNER-DECISIONS.md (@branch):
- L5: `| D1 | Text messages | Text the OWNER on urgent calls AND text the CALLER a booking confirmation. Email and calendar invites stay. | S4 notifications (sender, kinds `urgent_call` and `caller_confirmation` now SENT, not reserved), S3 (receptionist asks for text consent), S8 setup checklist |`
- L6: `| D2 | Spanish-speaking callers | The receptionist answers in Spanish too (English and Spanish). | S3 receptionist (language detection, Spanish prompt and tools, Spanish safety line, Spanish test calls), S4 (caller texts in the caller's language), dashboard summaries stay in English with the language shown |`
- L10-15 "Rules that follow from D1":
```
Rules that follow from D1 (not decisions, compliance facts to verify against current official docs before S4 builds):
- US business texting needs carrier registration (10DLC) for the sending number; that is outside setup done at
  hosting time, like the API keys. Build the sender on fixtures; nothing is sent until the owner approves live setup.
- Caller texts need the caller's consent captured on the call (the receptionist asks; the answer is stored with the
  call); no consent, no text. Every text carries opt-out wording, and STOP is honoured and recorded.
- Texts never include prices the AI invented, call recordings, or transcript text.
```
- L17-21 D2 rules: Spanish safety line fixed and reviewed, never generated; prices only from approved knowledge; evals in both languages.

TASKS.csv row S4 (@branch):
`S4,C,Texts to owner and caller; consent; STOP; no prices; sender registration noted (D1),,platform,IN_PROGRESS,factory/briefs/2026-12-09-build-all/S4-notifications.md,"Full panel running 2026-12-10 (factory/briefs/2026-12-11-s4); ","Texts to the owner and the caller, with consent, STOP handling and no prices (owner decision D1).",4h,2026-12-23`

## 2. What the S4 brief already fixes (S4-notifications.md @branch)
- Packages P1 db/outbox/worker, P2 bell/inbox/prefs, P3 tests/ADR (L4-5). Outbox first: `notification_events` row in SAME transaction as the change; delivery in a worker, never inside a request (L9-11).
- Channels: in-app and email only; "SMS and push are not built (no contract verified)" (L12-13). **D1 overrides** this and L43-44 (`caller_confirmation` "reserved, not sent"); L97-98 says decisions win.
- In-app always on; email per person per kind, default on for owners/managers on urgent kinds (L14-15). No key => deliveries `waiting` reason `email_not_set_up`, never marked sent, UI "Not connected yet" (L16-18).
- Email: no caller details beyond first name and kind, link only; fixed templates (L18-19); exception B2: owner urgent email carries caller number tap-to-call + one-line reason (L39-41). A7 return path before email links (L41-42). B8 kinds `usage_80,usage_100,payment_failed` (L44-45).
- Idempotency-Key = delivery id (L20). Retries 1 min, 5 min, 30 min, 2 h then failed; non-429 4xx fails at once (L21-22). No digest; same kind+subject within 10 min updates unread alert (L23-24).
- Measurement: no open/click tracking (ADR-007); measure read_at, event-to-read for urgent, email switch-off (L26-31).
- Reuse: resend exact 6.43.1 (L34); L70 says "via fetch" (inconsistent). No react-email, no sonner (L35-36).
- Migration `20261209000700_notifications.sql` (L48): `notification_events` (kinds call_needs_you,new_job,visit_booked,visit_changed,visit_cancelled,booking_not_confirmed,calendar_disconnected,ingest_delayed; subject_type; urgent; dedupe_key; unique (tenant_id,dedupe_key)), `notifications` (event_id,user_id,read_at,dismissed_at), `notification_deliveries` (channel email; waiting/sending/sent/failed; attempts,next_attempt_at,last_error_code,provider_message_id,locked_at), `notification_prefs` (L49-56).
- `private.notify(tenant,kind,subject_type,subject_id,urgent,dedupe_key)` fans out to owners/managers + assignee; called from ingest triage, S1 link_call_contact, S2 transitions, S3 callback_request_service; actor not notified (L57-62). Member fns mark_read/mark_all_read/dismiss/restore/pref_set; service `notification_deliveries_claim_service(limit)` (skip locked), `notification_delivery_finish_service`, `notification_delivery_retry` (L63-66).
- Code: src/integrations/email/{provider.ts,resend.ts}, src/modules/notifications/*, worker src/app/api/jobs/notifications/route.ts, optional EMAIL_FROM, APP_BASE_URL (L68-73). Tests L75-79; screens L81-90.
- Absent from brief: Twilio/SMS sender, text consent, STOP, language.

## 3. What exists at 4d04470
Migrations (line counts): 20261209000100_tenancy.sql 222; 000200_calls_and_inbox.sql 293; 000300_security_hardening.sql 220; 000400_customers.sql 1213; 000500_scheduling.sql 2455; 000600_measurement.sql 262. No 0700 notifications migration.

Worker/job pattern: `src/app/api/jobs/process-inbox/route.ts` (POST Bearer JOB_RUNNER_SECRET, GET Bearer CRON_SECRET, `hasBearer` from @/server/bearer, `processInboxBatch({batch:25})`); other job routes jobs/maintenance, jobs/scheduling. `src/modules/calls/process.ts:109` rpc inbox_claim. `inbox_claim(p_batch,p_lease_seconds)` hardened at 000300:194-225 (skip locked L217, limit 100, dead-letter at max_attempts); table cols attempts L99, max_attempts 8 L100, next_attempt_at L101 (000200); backoff `least(3600,(2^least(attempts,12))::int*5)` + jitter (000300:154). inbox `provider` allows stripe, twilio, google; only phonic wired (inventory.md:30).

`src/server/env.ts` (@4d04470) lines: `:16 TWILIO_ACCOUNT_SID: optionalSecret,` `:17 TWILIO_AUTH_TOKEN: optionalSecret,` `:24 RESEND_API_KEY: optionalSecret,` also `:19 JOB_RUNNER_SECRET`-style (`JOB_RUNNER_SECRET`, `CRON_SECRET`), `TOKEN_ENCRYPTION_KEY`. No EMAIL_FROM, APP_BASE_URL, TWILIO_MESSAGING_SERVICE_SID.

`src/integrations/*`: google/{calendar 262, oauth 166, tokens 272}, phonic/{normalize 97, verify 41, webhook-schema 83}. No email/ or twilio/.

package.json (@4d04470): `libphonenumber-js` 1.13.18 (L46) present; no `twilio`, no `resend` (inventory.md:15 "Not installed: FullCalendar, Stripe, Twilio, Resend, any queue package"); `@supabase/supabase-js` 2.120.0, `next` 16.5.1, `zod` 4.6.7.

Modules: calls, customers, measurement, scheduling, tenancy; none for notifications.

consent_state (recording consent): `000200_calls_and_inbox.sql:52`: `consent_state text not null default 'unknown' check (consent_state in ('unknown', 'granted', 'refused')),`. Used `src/modules/calls/queries.ts:182,215`, `recording-actions.ts:25,29` (refuse hides audio). Only recording consent; no text consent.

calls (000200:34-65): caller_e164 L39, caller_withheld L40, dialed_e164 L41, summary, status, disposition L48-49 (unknown, lead_captured, booked, callback_requested, transferred, info_only, spam, abandoned), follow_up_status none/needs_action/done L50, consent_state L52, recording_state. No language column; no urgent flag beyond follow_up_status. contacts.phone_e164 000400:21.

Symbol search (caller_confirmation, urgent_call, notification, sms, opt_out) over src, supabase, tests, scripts, docs/contracts @4d04470: `caller_confirmation` NONE; `urgent_call` NONE; `notification` only measurement area enum (signals.ts:8, 000600:48,218) and Google calendar sendUpdates text; no SMS, text consent, STOP code.

## 4. Related slices and rulings
S3-receptionist.md (@branch): L123 "no `lead` without consent to be called back" (callback consent only); L48 conversation_intents kind callback (reason, best_time); L62-64 callback_request_service sets follow-up needs_action; L87 book takes callback_number?; L103 withheld number without callback number gives needs_info; L190 "the decisions win". No text-consent or language lines in S3.

p26/decision.md (@branch): L40 caller hears "Your new time is reserved; we'll text you when it's confirmed"; L57 "the text promised to a pending caller needs notifications not yet built (S3 ...)"; L66 box 4 same wording; L74 "pending caller's promised text must exist before release (S3)".

reuse-audit.md (build-all): L36 resend 6.43.1 MIT INSTALL, idempotencyKey option (use outbox row id), batch, webhooks.verify; L124 react-email pulls 19 deps. No Twilio rows. 2026-12-10-reuse-audit/AUDIT.md L63: "S4 texts | Twilio Messaging Service with Advanced Opt-Out (STOP, START and HELP handled by Twilio); Compliance Toolkit for quiet hours if its price is acceptable | a consent record (who agreed, when, from which call), a pre-send check the dashboard can explain, A2P brand registration per customer (a manual step)"; L72-73 RouteFlow lessons: consent, STOP and pause switches (L-306) for texts and settings.

public-options.md section 4 (L68-87): L74 Advanced Opt-Out (per Messaging Service, off by default): STOP-type keywords, START, HELP handled by Twilio, blocks number (error 21610), webhook has OptOutType so app must not send second reply, per-language keywords; cannot be disabled once on; does not store consent records. L76 Compliance Toolkit (GA 2026-07-01, US SMS, English only): quiet hours (9 pm to 8 am recipient local; error 30610); price not read (L197). L77 A2P 10DLC Brand+Campaign; fees to verify. L81 twilio Node SDK MIT, validateRequest, messages.create with messagingServiceSid. L85: "We still need our own consent ledger (who agreed, when, how, source call) because Advanced Opt-Out stores none, and our own pre-send check ... A2P registration is a manual process per customer brand, not code."

routeflow.md: L13 texts send gate (messaging.service.ts sendMessage 474 lines; MessageOptOut; Customer.smsConsent): "One ordered chain of skips: policy, no customer, no consent, opted out, no contact, quiet hours, no transport, then send, record, meter. Provider port send() never throws and transports(channel) says honestly whether a channel really leaves the building (else NO_TRANSPORT, never a fake sent)"; PATTERN; "There is NO real text sender. Only the stub". L21 owner alerts outbox PATTERN. L65 "Every text path goes through one send function with a fixed order of skips (consent, opt out, contact, transport); a provider must declare what it can really send, so a stub never reports sent". L70 L-306 pause switch: one fail-closed function before each writer plus census.

inventory.md: L15 Twilio, Resend not installed; L30 job queue reimplemented in SQL.

ux-audit/RANKED.md (@branch): `L27 | B1 | The caller gets nothing in writing (UC05 requires a confirmation; the calendar adapter sends no updates) | Confirmed | 3 | S2/S4; channel is an owner decision |`; `L28 | B2 | No per-call urgency: no field, no Today sort, no list of which alerts are urgent; no fixed safety line for gas or CO | Partly (alert flag and emergency script exist) | 3 | S3/S4 |`; `L34 | B8 | Usage and payment-failed alerts have no notification kind | Partly | 1 | S5 brief |`; `L17 | A7 | Sign-in always lands on Today and drops the page asked for | Confirmed | 2 | Carry a safe return path through sign-in (needed before email links) |`. Item C1: no row with id C1 found in RANKED.md (S4 brief L43 cites "RANKED.md C1").

M-measurement.md (@branch): nothing on texts; L34-35 signal area notifications allowed, no free text.

RULES.md (@branch, 71 lines): L5-6 keys/setup at hosting time, adapters say "not connected"; L16-19 no invented provider API, only contract-register + provider-contracts, stop if fact missing; L19-23 adapters in src/integrations/<provider>/ with fake, config via env.ts only, nothing shown sent unless it was; L24-33 DB: tenant_id, composite FKs, RLS, SECURITY DEFINER writes with audit_log in same tx, new migration files only, audit holds ids/enums only; L34-36 server-only, Zod, requireMembership/requireRole; L44-46 Undo toast 8 s; L47 no en or em dashes in user-visible text; synthetic 555-01xx numbers; gates lint, typecheck, test, test:integration, build, check:env-exposure, e2e, test:rls.

provider-contracts.md (@4d04470) headings: 1 PHONIC L23; 2 TWILIO (brief) L268 (2.1 SIP origination, 2.2 caller ID, 2.3 X-Twilio-Signature L286); 3 STRIPE L295; 4 GOOGLE CALENDAR L368; 5 CONTRACT REGISTER L406; 6 GCal pass 2 L447; 7 GOOGLE OAUTH L482; 8 RESEND L504; 9 STRIPE pass 2 L522; 10 FULLCALENDAR L535; 11 SUPABASE MFA L548; 12 UNVERIFIED L566; 13 GCal/OAuth pass 3 L576. **No Twilio messaging/SMS section**; L274 "npm twilio@6.4.0 MIT (not needed unless we use the REST API)"; L291 UNVERIFIED Twilio price list. Section 8 (L504-521): POST https://api.resend.com/emails, optional Idempotency-Key (24 h, max 256), success {"id"}, 10 req/s, SDK resend@6.43.0 (brief pins 6.43.1).

docs/13-srs.md: L14 SRS-09 "Display call history, speaker transcript, summary and permitted audio"; L15 SRS-10 "Track contacts, leads, follow-up, bookings and notes" (neither is about notifications). 15-use-cases.md L15 UC10 Review call (membership and recording consent), L16 UC11 Manage lead. docs/14-sds.md has no "Durable jobs" heading; L15 "| Notifications | enqueue, deliver, retry | Durable outbox; consent and deduplication |"; L20 "persist event and outbox in one transaction before 2xx. Worker claims bounded batches with leases ...". docs/00-decisions.md: no SMS/text lines.

## 5. Lessons and rulings
LESSONS-DIGEST.md is 4142 B (L-001..L-037, no entries mention notify/consent/outbox). Touching this work: L-003 domain (svix verify returns undefined; parse raw body, test real signing); L-010 security (audited writes = one SECURITY DEFINER RPC; scrub dead-letter payloads); L-008 testing (privileged-role counts filter by test's own ids); L-015 (one always-mounted role="status"); L-017 (lock parent row first); L-019 (append what you know about outside system); L-020 (timeout is not cancellation; abort before every send); L-027 (begun write with no recorded outcome is unknown: wait, then look up); L-025 (bounded retries once per input); L-013 (`corepack pnpm`). RouteFlow L-306 (pause switch) and L-407 (redact stored provider errors) are cited in reuse docs, not in this digest.

factory/CURRENT.md (@branch): L3-4 owner 2026-12-09 build all except keys/outside setup (hosting time); main protected (PR plus checks).

factory/PROCESS.md L26-34 slice loop: reuse check first; risky logic (scheduling, billing, tenancy, sign-in) states and safety rules first then fast-check model tests; brief from templates/BRIEF.md, one builder per file set; builders run affected tests only, never commit; independent Opus review; lead commits, CI is full check; scripts/record-run.mjs. No "6-hour size" rule found in PROCESS.md or BRIEF.md.

## 6. Constraints
CLAUDE.md @4d04470: L9 "service role server-only and explicitly scoped. No customer data/secrets in source or logs ... Never charge real cards, provision paid resources or alter live routing without approval."; L10 "Verify official provider contracts ... never invent APIs ... Authenticate webhooks, persist before ACK, dedupe, reconcile, process via durable jobs."; L12 "Human review before release."; L13 "No dummy data presented as real. Do not deploy to production without release sign-off." Project instruction (CLAUDE.md, line not grepped): "AI may never invent prices ... Tool writes require confirmed caller intent and server validation."
security.md (@branch): no secrets/customer data in git, no production effects without approval, never log tokens or raw sensitive payloads, stop on cross-tenant errors.
Shipped copy: RULES.md:47 no en or em dashes in user-visible text, sentence case; S4 brief L72, L77 templates no dashes.
Size ratchet: none found (git grep ratchet|max-lines|maxLines over scripts, eslint config, package.json, .github @4d04470).

## 7. Open bugs touching notifications/texting
No bug register file found (no factory/BUGS*, no docs/bugs*; only factory/briefs/2026-12-09-build-all/BUGS-brief-1.md). TASKS.csv hits: S4 (row 31, above); P15 (row 41, NOT_STARTED, recorded contract fixtures for Google, Twilio, Stripe adapters, 3h); H01 (row 46, DEFERRED, owner: hosting setup, keys and live Google/Twilio/Phonic/Stripe); C02 (row 47, umbrella: booking, billing, notifications and admin, delivered by scheduling tasks, S4, S5). P26 decision (L57, L74): promised "we'll text you" to a pending caller needs S4/S3 notifications before release.

## Pack facts index
1. D1: SMS to owner on urgent calls and to caller as booking confirmation (kinds urgent_call, caller_confirmation SENT); overrides S4 brief L12-13, L43-44. D2: caller texts in caller's language.
2. D1 rules: 10DLC registration at live setup, build on fixtures, consent captured on call and stored with call, opt-out wording, STOP honoured and recorded, no invented prices, recordings or transcripts.
3. S4 brief: outbox in same tx, 4 notification tables, private.notify, skip-locked worker, retries 1m/5m/30m/2h, idempotency key = delivery id, Resend 6.43.1, no tracking.
4. @4d04470 none of it built: no twilio/resend packages, no email/twilio integration dir, no notifications module, no 0700 migration; env.ts only RESEND_API_KEY, TWILIO_ACCOUNT_SID/AUTH_TOKEN (:16,17,24); libphonenumber-js present.
5. calls has caller_e164, caller_withheld, disposition, follow_up_status; consent_state (000200:52) is recording consent only; no language or text-consent column; caller_confirmation and urgent_call symbols absent.
6. Worker pattern: process-inbox route + inbox_claim skip-locked (000300:194-225) + backoff/dead-letter.
7. provider-contracts.md has Resend (L504) but no Twilio messaging section; Twilio texting facts only in public-options.md section 4 (docs-derived, price unread); P15 fixtures NOT_STARTED.
8. Reuse audit: Twilio Advanced Opt-Out stores no consent, so own consent ledger and pre-send check; RouteFlow one-send-function pattern only, no real sender.
9. P26 already promises callers a text; RANKED B1/B2/B8/A7 apply; RANKED has no C1 row.
10. Constraints: RULES.md, CLAUDE.md no live effects, no dashes; no size ratchet or bug register found; S4 4h due 2026-12-23.
