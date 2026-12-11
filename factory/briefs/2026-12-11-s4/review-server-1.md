# S4 server (B2) review 1: independent, read-only

Reviewed 2026-12-11 against `decision.md` (including Build notes 1 to 6) and `twilio-docs.md`, worktree `feat/s4` on main 4d04470, uncommitted tree. SQL calls were judged against the FUNCTION CONTRACT header blocks of `20261212020100_notifications.sql` and `20261212020200_texts.sql`, with the bodies read where a call's behaviour mattered.

**Verdict: FAIL.** Blocker 0, major 6, minor 5.

Unit run: `npx vitest run --project unit` on the 7 B2 unit files gave 7 files and 69 tests passed, exit 0. Integration tests were not run (CI only), and findings 1 and 2 below say why two of them will go red.

## Findings

### Major

**1. The urgent fallback integration test cannot pass: the status call omits the Messaging Service.**
- Where: `tests/integration/notifications-urgent-fallback.test.ts:167`.
- What is wrong: `recordTextStatus(db, { table: "d", ..., errorCode: 30007 })` passes no `messagingServiceSid`. The texts header says "The sender is required and must map to ... the platform (d)". The body of `text_status_record_service` (texts.sql ~L770) returns `{"result":"rejected","reason":"unknown_sender"}` when the sid is null.
- Failing scenario: in CI, `expect(recorded.result).toBe("applied")` gets `"rejected"`. The test the ruling names, "undelivered urgent sms falls back to email when email is off", is red.
- Smallest fix: pass `messagingServiceSid`, the platform row's `messaging_service_sid` that the test sets in `beforeAll`.

**2. The same test's `afterAll` deletes from the append-only consent ledger, so the hook throws.**
- Where: `tests/integration/notifications-urgent-fallback.test.ts:140`.
- What is wrong: `delete from public.text_consents where phone_e164 = ...` hits `text_consents_append_only`, a BEFORE UPDATE OR DELETE trigger that raises 42501 for every role. `ownerSql` runs `psql -v ON_ERROR_STOP=1` through `execFileSync`, so it throws and vitest fails the file.
- Cross-reference for B1, not counted here: the same trigger also blocks the `on delete cascade` from `tenants`. `deleteTenant` in `texts-supersede.test.ts:34` fails silently and leaks the tenant. In production, a business with any consent row can never be deleted.
- Smallest fix (B2): drop the delete. Use a per-run phone number, or leave the platform consent row, which is synthetic and local only.
- Smallest fix (B1, its call): let the trigger pass a cascade, for example `if tg_op = 'DELETE' and pg_trigger_depth() > 1 then return old;`.

**3. The real Twilio adapter has no test, so the ruling's "transports() false without TEXTS_LIVE" test cannot fail on the wrong value.**
- Where: `src/integrations/twilio/sms.ts:44-86`, `src/modules/texts/send.ts:110-113`, `tests/unit/texts-send.test.ts:30-38`.
- What is wrong: the test sets `FakeSms.live = false` and never touches `createTwilioSms` or `defaultSmsProvider`. Nothing exercises `ready()` or `classify()`. These are where "never a fake sent" and "unknown on timeout never re-sent" actually live.
- Failing scenario: someone writes `live: true` in `defaultSmsProvider`, or changes `classify` so a 500 or `ECONNABORTED` becomes `retryable`. The second change causes a double send, because SQL retries `retryable` at 1, 5 and 30 min. All 69 unit tests still pass.
- Smallest fix: add a unit test that drives `createTwilioSms` with a stub `client`:
  - `live:false`: `transports()` is false and `send` returns `not_configured` without calling `create`.
  - A null sid: false.
  - `{status:429}` gives retryable; `{status:500}` gives unknown; `{code:"ECONNABORTED"}` gives unknown with `timedOut`; `{status:400, code:21610}` gives rejected `opted_out`; `{status:400, code:21211}` gives `bad_number`.
  - Run `defaultSmsProvider()` with `TEXTS_LIVE` unset, `"true"` and `"on"`; only `"on"` transports.

**4. An urgent owner text waits up to 6 hours as `not_set_up` instead of falling back to email.**
- Where: `src/modules/texts/gate.ts:76-78`, `src/modules/texts/send.ts:61-67`.
- What is wrong: when `transports()` is false (TEXTS_LIVE off, keys missing) or `APP_BASE_URL` is unset, the gate holds every text, owner urgent included. The finish is `not_configured`, so SQL sets `waiting` and rechecks in 10 min. The email fallback (ruling, red F3c) fires only on `skipped|undelivered|failed|unknown`. The deliveries claim skips the row as `too_late` only after 6 hours.
- Failing scenario: an owner has a verified phone and has turned the urgent email switch off. The settings line promises "If a text cannot reach you, we email you instead." Operations sets `TEXTS_LIVE=off`, which is the kill switch the ruling makes an approval. A gas-smell call comes in at 21:00. The sms row waits, and the fallback email goes out at about 03:00. Ruling 3 and 6 say owner urgent texts are never held.
- Smallest fix: in `sendText`, when `decision.reason === "not_set_up"` and `job.kind === "urgent_call"`, finish `skipped` with code `not_set_up`, so the SQL fallback fires now. Caller texts and `verify_code` keep waiting. Add the matching unit test.

**5. The email worker turns a transient lookup error into a permanent failure.**
- Where: `src/modules/notifications/deliver.ts:80-95`.
- What is wrong: the `error` values of the `notifications`, `notification_events` and `tenants` reads and of `auth.admin.getUserById` are ignored. A failed read finishes `skipped not_allowed`, and a failed user lookup finishes `rejected no_address`. Both are terminal: no retry, no alert.
- Failing scenario: the urgent sms comes back `undelivered`, the fallback email row is claimed, and `getUserById` fails during a short Supabase Auth blip. The delivery becomes `failed`. The owner gets neither the text nor the email for a gas alarm.
- Smallest fix: check each `error`. On any read error, finish `retryable` with code `lookup_failed`. SQL already schedules 1, 5, 30 min and 2 h, and the idempotency key, which is the delivery id, makes a resend safe. Keep `rejected no_address` only for a user that exists and has no email.

**6. Nothing tests consent scope after B2 moved the matching into SQL. The deviation is accepted; the missing test is the finding.**
- Where: `tests/unit/texts-gate.test.ts:19-23`, `supabase/tests/database/008_texts.test.sql:238-263`.
- What is wrong: the ruling's test "consent from an older call does not cover a new visit" now only feeds `consentGranted:false` into the gate, so it is tautological. Its comment says "pgTAP 008 proves an older call does not cover a new visit", but 008 has no such case. Every call there uses its own phone number, and no visit's call differs from the consenting call for the same number.
- Failing scenario: `private.caller_consent_for` drops the call and conversation condition and matches by phone only. Every unit, integration and pgTAP test stays green, and a caller who agreed on last month's call is texted about a new visit without being asked.
- Smallest fix: add one pgTAP row. Number P grants on call 1. A visit from call 2, with the same P and no consent on call 2, is booked. Expect 0 `caller_confirmation` rows, and `caller_text_context_service(...) ->> 'consent_granted' = 'false'` for a row forced in.
  - This goes to B1's file. Coordinate with the builder revising 008.
  - Then correct the unit test comment.

### Minor

**7. Segment caps break for real business names.**
- Where: `src/modules/texts/templates.ts:18-22`.
- What is wrong: `cleanBusiness` truncates to 40 characters but keeps non GSM-7 characters. Á, í, ó, ú and the curly ’ are outside GSM-7, so one of them turns the whole text into UCS-2 (67 characters per segment).
- Failing scenario: with business "Plomería García" or "Joe’s Plumbing" and the longest date, time and phone, the English confirmation is about 194 characters, which is 3 segments (cap 2). The Spanish one is about 242 characters, which is 4 segments (cap 3). The ruling's test passes only because it uses ASCII names.
- Smallest fix: map the business name to GSM-7 in `cleanBusiness` (curly quotes to `'`, strip accents not in the GSM set). Add "Plomería García’s" to the segment test.

**8. The census test misses some import forms.**
- Where: `tests/unit/texts-census.test.ts:205-209`.
- What is wrong: it matches only `from "@/integrations/twilio/sms"` and `from "twilio"`.
- Failing scenario: `import { createTwilioSms } from "../../integrations/twilio/sms"` in a new module, or `await import("twilio")`, passes the census.
- Smallest fix: match `/integrations\/twilio\/sms["']/` in any import or require form, and `(from|import\(|require\()\s*["']twilio["']`.

**9. That status callbacks carry `MessagingServiceSid` is a load-bearing contract fact that was never verified.**
- Where: `docs/contracts/provider-contracts.md` section 14.1 and 14.4, `src/modules/texts/inbound.ts:73`.
- What is wrong: the recorder refuses any callback without a sender, so this field is load-bearing. Section 14 neither lists it nor marks it UNVERIFIED.
- Failing scenario: if a status callback arrives without it, every callback dead-letters as `status_rejected_unknown_sender`. No `delivered` or `undelivered` is ever applied, and the fallback on `undelivered` never fires.
- Smallest fix: add a contract register row for the status-callback `MessagingServiceSid` (UNVERIFIED until read). Add a unit test that a status payload without it is stored, so the reason it dead-letters is visible.

**10. The new configuration is not documented.**
- Where: `.env.example`, which is outside B2's file list, so the lead assigns it.
- What is wrong: it lacks `EMAIL_FROM`, `APP_BASE_URL`, `TWILIO_PLATFORM_MESSAGING_SERVICE_SID` and `TEXTS_LIVE`. The product name "oiee" as the email sender (Build note 4) exists only in an undocumented variable, and nothing says `TEXTS_LIVE` must be exactly `on`.
- Smallest fix: add the four keys with empty values and a one-line comment each, including `EMAIL_FROM="oiee <alerts@your-domain>"`.

**11. When the dialed number is unknown, the caller texts leave the ruling's fixed words.**
- Where: `src/modules/texts/templates.ts:96-107`.
- What is wrong: with `dialed_e164` null, the confirmation and cancelled texts drop "To change it, call {business phone}." The campaign filing (error 30979 and the sample messages) carries the ruling's words.
- Smallest fix: this is the honest direction, so keep it. Record it in the Build notes or ADR-007 so the campaign samples include the variant, or have SQL fall back to the tenant sender's `phone_e164`.

## B2's stated deviations, judged against the ruling

**Consent matching moved to SQL (`private.caller_consent_for`): accepted.**
- It reads live consent at send time and shares one definition with the enqueue trigger.
- It matches the ruling's rule (the conversation or call is the visit's, the phone equals `to_e164`, the newest row wins, so a later "no" overrides).
- A null `to_e164` matches any number, but gate step 3 catches it first.
- Condition: finding 6, a test that can fail.

**5xx treated as `unknown`: accepted.**
- The ruling says "retryable (429, 5xx before send)". A 5xx from `messages.create` cannot show it came before the send. Twilio documents no idempotency key for create, so `unknown` is the only reading consistent with "unknown never re-sent" and L-020/L-027.
- The cost is small: owner texts fall back to email, and caller texts raise `caller_text_not_sent`.
- Contracts 14.1 records it. The lead should add one line to the Build notes so the ruling and the code agree.

**Owner text language fixed to `en`: accepted.**
- Ruling 3 gives English words only. The `es` owner branches in `templates.ts` are dead code. If they are ever turned on, they contain non GSM-7 characters ("código", "monóxido").

**Urgent email carries the caller's number (UX audit B2): accepted, but record it.**
- The fallback email replaces the urgent text, which by ruling 3 carries "Call back {number}", so the fallback is useless without the number.
- It goes only to members of that business, and every other kind is tested to carry no number.
- It overrides the brief's "no caller details" line, so it belongs in the Build notes or ADR-007.

## Checked and correct
- **Signature check:** the URL is built from `APP_BASE_URL` plus `nextUrl.pathname` and `nextUrl.search`, never from the Host header, so it works behind a proxy. The params are the received form fields. The SDK's `validateRequest` (twilio 6.4.0, deep import verified) tries the URL with and without the port. A shared-key header fails closed. Tests cover the query, the host, the body and the token.
- **Persist before ACK:** precheck returns 401 or 413, then the body is verified, then `inbox_enqueue` runs, then 200 with empty TwiML. A failed insert returns 500. The dedupe keys are `inbound:<sid>` and `status:<sid>:<status>`. Irrelevant statuses get 200 and are not stored.
  - `webhook_inbox.provider` already allows `twilio`. `inbox_complete` accepts a null tenant and scrubs the payload. `/api/webhooks/` is public in `route-access.ts`.
- **Stored fields:** only sids, From, To, OptOutType, `opt_out_match`, MessageStatus and ErrorCode. The body is never stored or logged (tested). No console logging anywhere in the reviewed files.
- **Tenant:** comes only from the sender mapping. The inbound row carries none, and the recorder checks the `?d=` row against the Messaging Service's tenant.
- **Gate:** the order is exactly the ruling's eight steps, and the skip reasons are as named (plus `not_allowed` for policy). The quiet-hours daylight-saving case is tested at 08:00.
- **Never re-sent and never falsely sent:** a timeout or unknown is never retried. The claims never take `sending` or `unknown` rows, and a lease expiry sets `unknown`. A lost finish leaves `sending`. A row is never marked sent without a sid.
- **Resend:** `idempotencyKey` equals the delivery id, the body keys are only from, to, subject, text and html (tested on the wire), and `resend@6.43.1` has that signature.
- **Retries and refusals:** 429 retries at 1, 5 and 30 min, then `failed` (SQL). 21610 gives `rejected`, which suppresses through `text_error_effects`. 21211-class errors give a `bad_number` skip.
- **Fixed words:** the caller and owner templates and both consent questions match rulings 1 to 3 word for word. There is no price or free-text variable and no en or em dash. The verify text is exactly Build note 4.
- **Packages and secrets:** `twilio` 6.4.0 and `resend` 6.43.1 are pinned exact. The new variables sit in `env.ts` behind `server-only`, with no `NEXT_PUBLIC_` prefix.
- **SQL calls:** every call in B2 matches the header signatures and argument names: `caller_texts_claim_service`, `caller_text_context_service`, `caller_text_finish_service`, `owner_text_context_service`, `notification_deliveries_claim_service`, `notification_delivery_finish_service`, `text_status_record_service`, `text_inbound_record_service`, `inbox_enqueue`, plus `text_consent_record_service` and `notify_urgent_call_service` in the tests. The Zod shapes match the JSON that the two context functions build. The only mismatch is finding 1.
