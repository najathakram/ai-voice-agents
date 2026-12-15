# Notifications and texts (S4: migrations 20261212020100, 20261212020200)
Ruling: factory/briefs/2026-12-11-s4/decision.md (O2 split outboxes). ADR: docs/adr/ADR-007-notifications.md.

## Server
- modules/texts/types.ts: `CALLER_TEXT_KINDS`, `OWNER_TEXT_KINDS`, `URGENT_REASONS`, `TEXT_SKIP_REASONS`, `STATUS_RANK`, `SmsProvider`, `GateInput`, `GateDecision`
- texts/gate.ts: `decideText(input)` the one ordered send gate (policy, current, recipient, consent, suppressed, quiet hours 8-21 tenant tz caller only, sender ready, transport); `quietHoursUntil`
- texts/send.ts: `sendText` (only caller of sms.ts `messages.create`; census test), `processCallerTexts`, `sendOwnerDelivery`, `jobOptions`
- texts/templates.ts: `renderText`, `segmentCount`, `formatTextDate/Time`; consent-script.ts: `CONSENT_SCRIPT_VERSION` (consent-v1), `consentQuestion`
- texts/optout-words.ts: `matchOptOut` (EN+ES; a stop word plus filler words only); inbound.ts: `ingestTwilioWebhook`, `applyTwilioInboxRow` (persist, then job); status.ts: `recordTextStatus`, `mapTwilioStatus`, `buildStatusCallbackUrl`
- modules/notifications/deliver.ts: `deliverNotificationsBatch` (email via Resend with idempotency key, sms via send.ts; a thrown email send finishes the row retryable `send_failed`, S4-F1); templates.ts: `renderEmail` (`callReason` in `EmailContext`: a call alert says why, from the call read in `deliverEmail`; failed read retries `lookup_failed`); types.ts: `NOTIFICATION_KINDS`
- notifications/queries.ts: `withEvents` adds one batched `calls` read (call alerts only) -> `NotificationItem.callReason`; `bellData`, `listNotifications`, `listCouldNotDeliver`, `effectivePrefs`, `memberPhone`, `platformSenderState`, `callTextFor`
- notifications/bell.ts: `loadBellData` -> `BellAnswer` 200/403 (AuthorizationError)/500; read by GET /api/notifications/bell; use-bell polls with fetch (not an action), not offline, newest answer only
- notifications/actions.ts ("use server"): mark/dismiss/restore, `retryDelivery`, `setEmailPref`, `setTextAlerts`, `startPhoneVerify`, `confirmPhone`
- notifications/present.ts: `callAlertReason(call)` (same rule as `private.call_needs_person`), `CALL_ALERT_LINE`, `notificationLine(kind, reason, n, callReason)` (null keeps the neutral "A call needs you"); labels and pure view helpers (`SENDER_LABEL`, `callTextLine`, `deliveryTroubleText`, `groupByDay`); `tooOldToTryAgain`, `TRY_AGAIN_MAX_AGE_HOURS` (text 6, email 24; SQL twin in 20261213070100 answers `too_old`)
- Adapters: integrations/email/{provider,resend}.ts `createResendEmail` (listed rejected names are permanent; any unlisted name is retryable, PR 48); integrations/twilio/sms.ts `createTwilioSms`, verify.ts `verifyTwilioRequest`
- Routes (bearer): api/jobs/notifications, api/jobs/texts. Session: api/notifications/bell (GET, no-store). Webhooks (X-Twilio-Signature): api/webhooks/twilio/inbound, /status
- calls/process.ts dispatches Twilio inbox rows; env.ts adds EMAIL_FROM, APP_BASE_URL, TWILIO_PLATFORM_MESSAGING_SERVICE_SID, TEXTS_LIVE

## UI
- components/notifications/: notification-bell (+ use-bell), notifications-screen, could-not-deliver, text-alerts, notification-settings, call-text-status, toggle, call-back-link, use-notice
- Pages: (app)/notifications, (app)/settings/notifications; mounted in app-sidebar, mobile-nav, calls/call-detail-view

## DB
- 0100 notifications: tables notification_events, notifications, notification_deliveries (outbox), notification_prefs, member_text_phones; RPCs notify_service, notify_urgent_call_service (S3 seam), notification_deliveries_claim/finish_service (claim: live copy in 20261213010000; skips `not_a_member` and alerts over 24 h, texts before emails because a skipped urgent text queues a fallback email; test 026), member mark/dismiss/restore/pref_set/prefs_effective/delivery_retry; triggers on calls, leads, appointments, calendar_connections. 20261213070000 is the live copy of `notify_service` (7 kinds), `private.notify`, `notify_default_email`, `notification_prefs_effective`: payment and refund kinds go to owners only, usage kinds to owner and manager (pgTAP 028, 029)
- 0200 texts: tables text_senders, text_consents (append-only), text_suppressions, caller_texts (outbox); RPCs text_consent_record_service, caller_text_promise_allowed (S3 seams), text_sender_set_state_service, text_inbound_record_service (live copy in 20261213050000: a keyword stop on a business's own number also raises `customer_replied`; a failing notice is logged as `trigger.failed` and never undoes the opt-out), text_status_record_service (monotonic), caller_texts_claim/finish_service, caller/owner_text_context_service, member_text_phone_start/confirm; private.enqueue_caller_confirmation, caller_consent_for, text_breaker_check
- 20261212070000 db_followups: `notification_pref_set` answers `forbidden` to staff for any non-null p_sms (owner/manager only; S4-F3); tests 025_s4_pref_switch (23)
- 20261213140000 S6-F6: `private.is_platform_admin_user(p_user_id)` (service helper, no session, no MFA/iat; revoked from all roles) used by `text_sender_set_state_service`; no src caller yet, so a future texting-setup route must check `is_platform_admin()` on the session first; pgTAP 033_s6f6_sender_admin_helper
- Tests: supabase/tests/database/007_notifications, 008_texts, 025_s4_pref_switch; tests/unit/texts-*, twilio-*, email-resend, notifications-*; tests/integration/texts-supersede, notifications-deliver, notifications-urgent-fallback; tests/e2e/notifications.spec.ts
