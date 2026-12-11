PASS

# S4 final independent review 2026-12-11 (worktree feat/s4, base origin/main 4d04470, all S4 work uncommitted)

Judged against decision.md (Failing tests, Builder briefs, Build notes 1 to 8; notes 7 and 8 not re-raised) and the
fixes asked for in review-db-1, review-server-1, review-ui-1 and review-db-2. Product source was not edited. One test-only
edit: 008_texts.test.sql (one new case, plan 191 to 194).

Blockers 0. Majors 0. Minors 4.

## pgTAP (run, not read)
Throwaway container `public.ecr.aws/supabase/postgres:17.12.0.006` (removed afterwards). Environment shims for the bare
image only: stub `storage.buckets` / `storage.objects`, and `auth.uid()` / `auth.role()` / `auth.jwt()` reading
`request.jwt.claims`. All 8 migrations applied in order with `ON_ERROR_STOP=1`, no error. Then every test file with psql:

| File | Result |
|---|---|
| 000_rls_all_tables | 1/1 |
| 001_tenancy_rls | 31/31 |
| 002_calls_inbox | 24/24 |
| 003_security_hardening | 37/37 |
| 004_customers | 138/138 |
| 004b_customer_list | 20/20 |
| 004c_stale_save | 35/35 |
| 005_scheduling | 426/426 |
| 006_measurement | 75/75 |
| 007_notifications | 196/196 |
| 008_texts | 194/194 (191 before the new case) |
| **Total** | **1177/1177, 0 not ok** |

### The added case (008, after the move section)
"consent given on an older call by the same phone does not cover a visit booked on a new call": conv-t-2
(+15550184002) said yes earlier; a new call conv-t-12 from the same number books a visit (day 20) and is confirmed. Three
assertions: the older call has a granted consent for the number (so the negative is not vacuous); `private.caller_consent_for`
finds nothing for call/conversation B; no `caller_texts` row is queued for the visit. Green 194/194.
Mutation check: with `caller_consent_for` swapped for a phone-only match, assertions 136 and 137 go red; restored from the
migration source, 194/194 again (007 196/196). This closes review-server-1 major 6.

## Gates (run one at a time in the worktree)
- `corepack pnpm lint`: exit 0.
- `corepack pnpm typecheck`: exit 0.
- `corepack pnpm vitest run tests/unit`: **exit 1**. 456/457 pass, 37/38 files. The one failure is not S4:
  `tests/unit/unmeasured-merges.test.ts` "uses a fixed number of git processes however many merges there are" timed out
  (39.7 s against a 30 s limit) on the CPU-bound laptop. The file is untouched by S4 (main's P24 tooling). Rerun alone:
  11/11, exit 0. Every S4 unit file passes. See minor 4.

## Checked and correct
- **Tenancy and RLS:** RLS on all nine new tables (000 passes). Members read own rows only; events only for their recipients;
  `caller_texts` lead roles only, without provider ids; `text_consents` and `text_suppressions` have no client grant;
  `text_senders` hides the Messaging Service id; the verify code and its hash are not granted. Composite tenant FKs on every
  child table (consents to calls, caller_texts to appointments, calls, consents, itself). Every service function filters
  by tenant; the inbound and status tenant comes only from the Messaging Service mapping, and the status recorder rejects
  a sender of another business or scope.
- **SECURITY DEFINER:** queried in the container: every S4 function in public and private pins `search_path=""`. All
  `*_service` functions and both S3 seams execute for service_role only (anon and authenticated false); member functions
  are authenticated only; no private function is executable by a client.
- **S3 seams:** signatures exactly as decision.md: `text_consent_record_service(p_tenant_id, p_provider_conversation_id,
  p_phone_e164, p_granted, p_language, p_script_version)`, `caller_text_promise_allowed(p_tenant_id, p_phone_e164)`,
  `notify_urgent_call_service(p_tenant_id, p_provider_conversation_id, p_call_id, p_reason, p_callback_e164)`.
- **Consent and STOP:** ledger append-only by trigger (only a null `call_id` may be set once); consent is per call or
  conversation (now proved in pgTAP); START clears and never creates consent; suppression per scope (tenant A only, or the
  platform list by phone across businesses, which also stops every owner phone with that number); opt-out words EN and ES
  (STOP, STOPALL, UNSUBSCRIBE, END, QUIT, CANCEL, REVOKE, OPTOUT, PARAR, ALTO, DETENER, CANCELAR, BAJA), whole message or
  first word, accent folded; 21610 at send suppresses through `text_error_effects` and fails at once; 21211-class skips
  `bad_number`; HELP is left to the carrier; the app never replies.
- **Webhooks:** signature checked on `APP_BASE_URL` + path + query before anything is stored; precheck refuses a missing
  signature or an oversized body before reading it; then `inbox_enqueue` (dedupe `inbound:<sid>`, `status:<sid>:<status>`),
  500 on a failed insert, 200 empty TwiML only after persisting. Body never stored (only sids, From, To, OptOutType, our
  match, status, error code).
- **Census:** `messages.create` only in `src/integrations/twilio/sms.ts`, imported only by `src/modules/texts/send.ts`;
  `sendText` called only inside send.ts (census test passes).
- **Never sent twice / never falsely sent:** timeout, 5xx and unknown answers are `unknown` and never reclaimed; lease
  expiry turns `sending` into `unknown`; nothing is marked sent without a sid; `TEXTS_LIVE` must be exactly `on`
  (adapter tested).
- **Urgent fallback:** an urgent sms ending skipped, undelivered, failed or unknown adds one email per alert even with
  email off (unique per channel) and one `texts_not_reaching_you` per person per day; no verified phone gives the email
  at once; transport not set up skips an urgent text at once (review-server-1 M4 fixed).
- **Logs and audit:** no console or logger calls in any S4 file; audit metadata is enums and ids only (008 asserts no
  number); `trigger.failed` keeps only the sqlstate; job routes return counts.
- **Copy and config:** templates and consent words match rulings 1 to 3 and Build note 4 ("oiee"); no en or em dash in
  any S4 source, migration or ADR; no 10DLC, campaign or Messaging Service wording on screens; `.env.example` adds
  placeholders only (`example.com`, empty SID, `TEXTS_LIVE=off`); `twilio` 6.4.0 and `resend` 6.43.1 pinned exact.
- **Earlier reviews:** review-db-2 R2-B1/B2/M1/M2 fixed (files parse, 007 and 008 green); review-server-1 M1 to M6 fixed
  (M6 by the case above); review-ui-1 B-1 (bell live region without `role="status"`), M-1 (number shown and `tel:`), M-2
  (change number clears the shown phone) fixed in code. Browser and integration suites were not run here (CI owns them).

## Minors (none blocks the merge)
1. **A move text can be the first text a caller ever gets, without the rates and HELP lines.**
   `supabase/migrations/20261212020200_texts.sql:461-473` takes the last confirmation or move text whatever its status. If
   the confirmation ended `skipped` (sender not ready, opted out, too late), a later move queues `caller_moved`, which says
   only "Reply STOP to opt out" (ruling 1 puts HELP and "Msg and data rates" in the first text). Fix: in the moved branch,
   consider only texts in waiting, held, sending, unknown, sent or delivered (as the cancel branch does), and when none
   exists let `enqueue_caller_confirmation` queue a confirmation for the new start (it must then also ignore skipped rows).
2. **An urgent owner text that gets 429 waits up to about 36 minutes before the email fallback.**
   `supabase/migrations/20261212020100_notifications.sql:101-114` (1, 5, 30 min) with `src/modules/texts/send.ts:91-93`.
   The fallback fires only on a final status, so an owner with the urgent email switch off hears about a gas smell late.
   Fix: for `urgent_call`, finish the first `retryable` as `skipped` (code `rate_limited`) or let the fallback trigger also
   fire on the first retry.
3. **An unexpected Resend error name can strand an email as `unknown`.** `src/integrations/email/resend.ts:63-69` passes
   `error.name` as the code; `notification_delivery_finish_service` (notifications.sql, `v_code !~ '^[A-Za-z0-9_]{1,40}$'`)
   returns `invalid` for anything else, `deliver.ts:60` throws, and the lease turns the row `unknown` with no retry. Fix:
   in resend.ts map any name outside that pattern to `provider_error`.
4. **Unit gate flake (main, not S4).** `tests/unit/unmeasured-merges.test.ts:105` runs about 40 s under full-suite load
   against a 30 s timeout; the file takes 180 to 230 s on this laptop. Fix (main owner): give that test an explicit
   timeout (for example 120 s) or fewer git children.

## Files
- Added case: supabase/tests/database/008_texts.test.sql (plan 194; section "consent belongs to one call, not to a phone").
- This review: factory/briefs/2026-12-11-s4/review-final.md.
