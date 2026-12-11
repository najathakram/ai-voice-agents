# S4 options (Architect seat), evidence pinned at main 4d04470

Scope: the whole S4 brief (outbox in the same transaction, in-app alerts, email via Resend, bell, inbox, preferences)
plus D1 texts: owner text on urgent calls, caller booking confirmation, the P26 promise "we'll text you when it's
confirmed" and "customer texted" on a move, caller consent captured on the call, STOP honoured and recorded, no
prices, caller's language (D2), sender registration readiness, honest delivery states.

Shared by every option except O0 (so the options differ only where they say so):
- Email part exactly as the S4 brief (P1 tables, `private.notify`, Resend `resend@6.43.1`, retries 1m/5m/30m/2h).
- Twilio adapter `src/integrations/twilio/{sms.ts,verify.ts}` on the official `twilio` SDK (MIT; pin the version in
  provider-contracts), `messages.create({ messagingServiceSid, to, body, statusCallback })` and `validateRequest`.
  Fake in `tests/support/fake-sms.ts`. New provider-contracts section "Twilio Messaging" from twilio-docs.md, plus
  recorded fixtures (P15).
- Honest transport: `SmsProvider.transports()` is true only when `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and a
  Messaging Service SID are set AND `TEXTS_LIVE=on` (owner approval of live setup). Otherwise rows stay `waiting`
  with reason `sms_not_set_up`; the UI says "Texts not set up yet". Never a fake "sent".
- Twilio has no idempotency key. Before the API call the row is `sending`; a timeout or network error makes it
  `unknown` (L-027), never re-sent automatically. The status callback URL carries our row id
  (`?d=<id>`, signed with the rest of the URL), so a late callback resolves it; no callback in 15 min makes it
  `failed` with "Could not confirm" and a manual "Try again".
- Webhooks: `src/app/api/webhooks/twilio/inbound/route.ts` and `.../twilio/status/route.ts`. Verify
  `X-Twilio-Signature` on the exact URL, insert into `webhook_inbox` (provider `twilio`, already allowed;
  event_type `sms.inbound` or `sms.status`; dedupe `inbound:<MessageSid>` or `status:<MessageSid>:<MessageStatus>`),
  store only sids, From, To, OptOutType, MessageStatus, ErrorCode (never Body), reply 200 with empty TwiML (the app
  never answers STOP, START or HELP; Advanced Opt-Out does). The existing `process-inbox` job dispatches provider
  `twilio` to `src/modules/texts/inbox.ts`. Tenant comes from the MessagingServiceSid mapping, never from the body.
- Templates: fixed, versioned, en and es, in `src/modules/texts/templates.ts`. Typed variables only (business name,
  first name, day and time). No amount, price or free text variable exists, so a price cannot be put in. Every text
  names the business and ends with "Reply STOP to opt out" (es: "Responde STOP para cancelar"); the first text to
  a caller adds "Msg and data rates may apply. HELP for help". Unit test: no currency sign, no dash characters.
- S3 seam: S4 owns `text_consent_record_service(p_tenant_id, p_call_id, p_phone_e164, p_granted, p_language,
  p_script_version)` and a read `caller_text_promise_allowed(p_tenant_id, p_phone_e164)` that S3 calls before the
  receptionist says "we'll text you". If false (no consent, sender not ready, opted out) S3 says "we'll call you to
  confirm" instead. This is what keeps the P26 promise true.

## O0 Do nothing (S4 brief as written)
In-app plus email only; `caller_confirmation` reserved; no Twilio code; no consent capture.
- Paths and diff: brief only (migration `..._notifications.sql`, about 2,500 lines with tests).
- D1: not met. Owner urgent text absent; caller confirmation absent; P26 already tells callers "we'll text you".
- Replaces later: nothing; texts become a second slice that re-opens the same tables and the S3 prompt.

## O1 Smallest change: one outbox, one platform sender, consent on the call row
- Outbox: `notification_deliveries` gains `channel in ('email','sms')`, nullable `user_id`, `to_e164`, `language`.
  Caller texts are deliveries with no user. One claim function, one worker route `jobs/notifications`.
- Sender: one platform Messaging Service (`TWILIO_MESSAGING_SERVICE_SID` in env.ts) for owner and caller texts.
- Consent: columns on `calls`: `text_consent boolean`, `text_consent_at`, `text_consent_script`. STOP: Advanced
  Opt-Out on the one service; inbound `OptOutType=STOP` sets `contacts.text_opted_out_at`; 21610 marks the delivery
  failed. Quiet hours: Twilio Compliance Toolkit (English only, price unconfirmed).
- Logic lives in: `src/modules/notifications/deliver.ts` (branch per channel).
- Migration: brief's notifications migration plus about 80 lines. Diff about +1,300 lines over O0.
- D1 rules: owner text yes; caller text yes; consent stored with the call yes; STOP honoured by Twilio, recorded on
  contacts only when the caller is a known contact; no prices by template; es templates yes; registration readiness
  is one env flag.
- Problems: Twilio's ISV flow registers a brand and campaign PER customer business, so caller texts sent under our
  own brand do not match what carriers approve and will be replaced by per-tenant senders. One shared service means a
  STOP to one business blocks every business's texts to that caller. Toolkit does not cover Spanish texts. A caller
  who STOPs but is not a contact is not recorded by us. Member RLS ("own rows only") now has caller phone rows in the
  same table.
- Replaces later: sender resolution, consent columns (migrate to a ledger), opt-out storage. A plaster.

## O2 Split outboxes, two sender scopes, own consent ledger and one ordered send gate (RouteFlow pattern)
- Outboxes:
  - Members (owner, manager, assignee): brief's `notification_deliveries` with `channel in ('email','sms')`.
    `notification_prefs` gains `sms boolean` (default on for owners for `urgent_call`, needs a phone and consent).
    Members keep "own rows only".
  - Callers: new `caller_texts` (tenant_id, id, kind `caller_confirmation|caller_pending|caller_moved|
    caller_cancelled`, call_id, appointment_id, to_e164, language `en|es`, template_version, status `waiting|held|
    sending|sent|delivered|undelivered|failed|unknown|skipped`, skip_reason, held_until, attempts, next_attempt_at,
    locked_at, provider_message_sid, error_code, dedupe_key, unique (tenant_id, dedupe_key)). Lead roles read, nobody
    writes from the client. Enqueued by `private.enqueue_caller_text(...)` in the SAME transaction as the S2
    transition that confirms the calendar write (pending is not success), or the P26 move that confirms.
- Senders: platform scope (our brand, our campaign) for owner alerts, env `TWILIO_PLATFORM_MESSAGING_SERVICE_SID`.
  Tenant scope for caller texts: `tenant_text_senders` (tenant_id pk, messaging_service_sid unique, brand_sid,
  campaign_sid, phone_e164, state `not_set_up|pending|ready|suspended`, state_changed_at, note). Set only by a
  platform-admin service function with audit; S8 checklist shows the state. Inbound mapping: MessagingServiceSid to
  tenant or platform.
- Consent and suppression (ours, because Advanced Opt-Out stores no consent):
  - `text_consents` append-only (tenant_id, phone_e164, scope `platform|tenant`, granted, source `call_verbal|
    settings`, call_id, user_id, language, script_version, captured_at). Latest row wins.
  - `text_suppressions` (tenant_id, phone_e164, scope, reason `stop|21610|manual`, created_at, cleared_at, source
    message sid). STOP inserts, START clears, 21610 inserts. Scope matches the sender, so a STOP to one business does
    not block another business.
- The one send function: `src/modules/texts/send.ts` `sendText(job)` calls the pure ordered gate
  `src/modules/texts/gate.ts` `decideText()`: policy (kind allowed for this recipient, D3 pause does not stop
  confirmations), recipient (E.164, not withheld), consent, opted out, quiet hours (caller texts held to 8 am to
  9 pm in the tenant's time zone, `held_until` shown), sender ready (scope state `ready`), transport
  (`transports()`), then send, then record. Each skip has a reason enum the dashboard shows in plain words. Both
  outboxes call the same function; there is no other path to `messages.create` (census test greps for it).
- Workers: `src/app/api/jobs/notifications/route.ts` claims email and member sms deliveries;
  `src/app/api/jobs/texts/route.ts` claims `caller_texts` (`caller_texts_claim_service(limit)`, skip locked, same
  guard as `process-inbox`). Status inbox processing calls `text_status_record_service` (monotonic: never moves
  `delivered` back) for either table, chosen by the `d` id prefix.
- Honest states: bell and appointment history show "Customer texted" only at `sent` or `delivered`; otherwise
  "Text not sent: no consent / opted out / sender not set up / waiting until 8 am / could not deliver".
  Owner urgent text failures raise the in-app alert anyway (in-app is always on).
- Migrations: the brief's notifications migration plus `..._texts.sql` (about 450 lines). Take the next free numbers
  at build time; commit 781962e records 0700 approved for P26, so check before naming.
- Diff: about +3,000 lines over O0 (SQL 450, TS 1,300, tests 1,200 including pgTAP for scopes and RLS).
- Packages: P1 as brief; P1t texts (adapter, gate, `caller_texts`, consent, webhooks); P2 adds the sms switch, phone
  and status lines; P3 adds text cases. P1 and P1t touch different files after the migration lands.
- D1 rules: every rule met by a named table or function above; registration readiness is a per-tenant state the gate
  reads, plus `TEXTS_LIVE` for the platform.
- Replaces later: nothing planned. LATER: owner quiet hours, Compliance Toolkit as an extra check, push channel as one
  more `notification_deliveries` channel, subaccounts per tenant.

## O3 One unified outbox for every channel and recipient, same gate and senders as O2
- Outbox: one `outbound_messages` (tenant_id, channel `email|sms`, recipient_kind `member|caller`, user_id null for
  callers, to_address, language, kind, template_version, the O2 status set, retry and sid columns). Replaces the
  brief's `notification_deliveries`. In-app `notifications` stays.
- Senders, consent ledger, suppressions, `sendText` gate, webhooks: as O2. One claim function and one worker route.
- Diff: about +3,300 lines over O0 (brief's tables reworked, RLS split by recipient_kind in policies).
- D1 rules: met as in O2.
- Trade: one claim and one retry path instead of two; but member "own rows only" RLS and caller phone rows share a
  table, so policies branch by recipient_kind, and the brief's reviewed P1 schema is rewritten.
- Replaces later: nothing planned.
