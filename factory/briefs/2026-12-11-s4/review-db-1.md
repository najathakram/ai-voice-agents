# S4 B1 database review 1 (independent, read-only) 2026-12-11

Scope: `supabase/migrations/20261212020100_notifications.sql` (A), `supabase/migrations/20261212020200_texts.sql` (B),
`supabase/tests/database/007_notifications.test.sql`, `supabase/tests/database/008_texts.test.sql`, against
`decision.md` (including Build notes and the B1 failing-test list). `000_rls_all_tables.test.sql` is unchanged and
covers the nine new tables (all have RLS on). No database was available; everything below is from reading, checked
against migrations 0100 to 0600 at main 4d04470.

**Verdict: FAIL.** 1 blocker, 2 major, 7 minor.

## Blocker

### B-1. A caller who agrees to texts after the booking is set never gets a confirmation (the ruled call order)
- Where: B:404-422 (the trigger enqueues `caller_confirmation` only if a granted consent already exists when the
  visit becomes booked) and B:489-535 (`text_consent_record_service` records the consent and enqueues nothing).
- What is wrong: chair ruling 1 has the receptionist ask the consent question "after the booking is set". At main a
  visit is confirmed inside the booking call (only after the calendar write, or at once with no calendar), so the
  booked transition happens before the consent row exists. The trigger finds no consent and returns. When the consent
  arrives a moment later, nothing looks for the visit. Nothing ever retries it.
- Failing scenario: S3 books a visit mid-call (held to confirmed, no calendar connection). The receptionist asks
  "Can {Business} text you...?" The caller says yes. `text_consent_record_service(tenant, conv, phone, true, 'en',
  'consent-v1')` returns `created: true`. `caller_texts` for the visit: 0 rows, permanently. The caller was promised
  a text and gets none. `caller_text_not_sent` never fires either, because no row exists to fail, so no one is told
  to call. D1 ("text the CALLER a booking confirmation") fails silently on the main path.
- Why the tests miss it: 008:224-231 records every consent before it confirms the visit, which is the one order the
  ruling does not use.
- Smallest fix: move the confirmation insert into one private function, for example
  `private.enqueue_caller_confirmation(p_tenant_id, p_appointment_id)`. It locks the appointment row first (L-017),
  checks booked, checks that no `caller_confirmation`/`caller_moved` row exists, finds the consent and inserts. Call
  it from the trigger (as now) and from `text_consent_record_service` when `p_granted` is true, once for each booked
  visit whose `source_conversation_id` (through `to_jsonb`) equals the conversation or whose `source_call_id` equals
  the resolved call id. Add the 008 test "consent recorded after the visit is booked enqueues one
  caller_confirmation". The naive build gives 0; it must give 1.

## Major

### M-1. At main a pending move counts as booked, so a reverted move sends a caller_moved text
- Where: B:340-352 (`private.appointment_is_booked`), B:404-428.
- What is wrong: at main, `appointment_move` keeps `status = 'confirmed'`, sets the new `starts_at` and stores the old
  values in `pending_change` until the calendar accepts (scheduling.sql:1367-1373).
  `appointment_revert_change_service` then puts the old start back (scheduling.sql:1478-1485). Build note 2 says
  "at main booked = confirmed". That does not hold during a pending move: the visit is confirmed but not settled.
- Failing scenario: a confirmed visit at A (with a calendar) has its confirmation sent. The owner moves it to B. The
  trigger sees booked with start B, which differs from A, and enqueues `caller_moved(B)` at once, before the
  calendar answers. The calendar refuses, and the revert sets the start back to A. The last texted start is now B,
  which differs from A, so the trigger enqueues `caller_moved(A)` and supersedes B if it is still unsent. The caller
  gets "your visit is now {A}" for a visit that never changed. If the worker sent B in between, they get "now B" and
  then "now A". The ruling's named test "reverted move enqueues no caller_moved" (naive 1, must 0) fails on the real
  revert path.
- Why the tests miss it: 008:264-268 models the revert as confirmed to reconciliation_required to confirmed with an
  unchanged start. That is not how main reverts a move.
- Smallest fix: in `private.appointment_is_booked`, also require `(p_row ->> 'pending_change') is null`. The apply
  step (`appointment_apply_change_service` clears `pending_change`) then enqueues exactly one `caller_moved`, and a
  revert enqueues nothing. Replace the 008 case with the real shape: move with `pending_change` set (expect 0), then
  revert with the old start and `pending_change` null (expect 0). Add "move then apply" (expect 1).

### M-2. An urgent alert reaches no one outside the app when texts cannot go and the email switch is off
- Where: A:390-401 (`private.notify`), with B:1020-1029 (`member_text_phone_start` sets a verified phone back to
  `unverified` as soon as a new number is typed).
- What is wrong: the SMS delivery is created only for a `verified` phone, and the email fallback (A:645-680) fires only
  when an SMS row ends badly. When the person wants texts (`v_sms` true) but has no verified phone (STOP set it to
  `stopped`, a re-verify left it `unverified`, or it was never verified) and has turned urgent email off (allowed by
  `notification_pref_set`), neither row is created. The alert is in-app only. This breaks ruling F3c and chair ruling
  4: "If a text cannot reach you, we email you instead."
- Failing scenario: an owner turns urgent email off and relies on texts. They start changing their alert number and
  never type the code. A gas-smell call arrives: no SMS, no email, no `texts_not_reaching_you` alert.
- Smallest fix: in `private.notify`, after computing `v_sms`, when `v_sms` is true and no verified phone exists, set
  `v_email := true` (this path only applies to `urgent_call`). Add the 007 test "urgent_call with sms wanted, phone
  stopped, email off enqueues one email". The naive build gives 0; it must give 1.

## Minor

- **m-1. The append-only ledger blocks deleting a tenant** (B:114-130). The BEFORE DELETE trigger raises on every
  delete, including the cascade from `tenants`, so deleting a tenant that has a consent row fails with 42501.
  `audit_log` already does the same at main (tenancy.sql:165-175), so tenant deletion is already impossible today.
  This adds a second blocker to the same path. Fix: allow `DELETE` when `pg_trigger_depth() > 1` and
  `not exists (select 1 from public.tenants where id = old.tenant_id)`. Platform rows (`tenant_id` null) stay
  blocked. Do the same for `audit_log` as a separate item.
- **m-2. S4's own `booking_waiting` alert never fires in the S3 shape** (A:588-601). It only looks at
  `source_call_id` and a `calls` row in `in_progress`. Per decision L41 no call row exists during the call, and S3
  visits carry `source_conversation_id`. Scenario: a mid-call booking goes `failed` and no urgent alert is raised
  unless S3 also calls the seam with `booking_waiting`. Fix: when `source_call_id` is null and
  `to_jsonb(new) ->> 'source_conversation_id'` is set (and no completed call exists for it), call
  `private.notify_urgent_call(tenant, conv, null, 'booking_waiting', null)`.
- **m-3. The status recorder's check from sender to tenant is optional** (B:661, B:703-711).
  `p_messaging_service_sid default null` skips it entirely. B2 passes it today (src/modules/texts/status.ts:34), but
  the database does not require it, while the ruling says "the recorder checks the tenant from the sender mapping
  too." The signed URL limits the risk. Fix: make the argument required, and have sendText's own record step pass
  the Messaging Service SID it sent with.
- **m-4. The breaker raises no alert** (B:274-300). Ruling F3a says it "raises a platform-admin alert". The
  implementation writes only an audit row. A suspended business sender tells its owner nothing; the only signal is a
  `caller_text_not_sent` alert per skipped text. Fix: raise an alert (tenant owners for tenant scope; a
  platform-admin surface for the platform sender), or record the deviation in ADR-007.
- **m-5. The defaults on the settings screen disagree with what is sent** (A:390 compared with A:825).
  `notification_prefs_effective` shows email on for `booking_not_confirmed` for owners and managers and off for
  `usage_100` and `payment_failed`. `private.notify` emails `booking_not_confirmed` only when it is urgent, and does
  email `usage_100` and `payment_failed`, because `notify_service` marks them urgent. Fix: one private function for
  the default, used by both.
- **m-6. A verify code survives in plain text on `unknown` rows** (A:883-884, A:988-989). Lease expiry and the
  `unknown` outcome leave `verify_code` set; only sent, skipped, failed or confirm clear it. This contradicts the
  header ("only until it is sent"). Fix: set `verify_code = null` in both unknown paths.
- **m-7. Test precision:** (a) 008:220 "nothing else changes with it" passes because `call_id` is already set, not
  because `granted` changed; use a fresh row whose `call_id` is null. (b) The global counts at 007:417, 007:533,
  008:471 and 008:505 should filter by the test's own tenant or ids (L-008). (c) 007:321 is sequential, so it proves
  "nothing left to claim" but not skip-locked concurrency (acceptable in pgTAP; the integration test should cover
  it). B-1 and M-1 already cover 008:224-231 and 008:264-268.

## Checked and found correct
- **Apply on a fresh database after the six migrations:** every referenced object exists at main. That covers
  `private.set_updated_at`, `forbid_truncate`, `is_member`, `has_role`, `write_audit(uuid,uuid,text,text,text,uuid,jsonb)`,
  `appointment_write_on/off`, `public.member_role`, `platform_admins`, `calls.disposition` including
  `booking_pending` (scheduling.sql:233-235), and the `calendar_connections` statuses.
  - The SQL-language bodies reference only objects created earlier in the same file.
  - `private.notify` resolves its defaults for every call site.
  - Every revoke and grant signature matches its function.
  - The `on conflict` targets match the partial and expression indexes (`notification_deliveries_channel_uidx`,
    `text_suppressions_active_uidx`).
  - The trigger WHEN clauses are valid (`old.* is distinct from new.*` works on appointments: every column type has
    equality).
  - B's `create or replace private.text_error_effects` keeps the signature and re-revokes it.
  - `to_jsonb` reads of `source_conversation_id`, `sync_version`, `synced_version` and `calendar_connection_id` are
    null-safe at main.
- **Tenancy:**
  - RLS is on for all nine tables, clients have column-scoped SELECT only, and nothing is granted to anon.
  - Composite FKs to `memberships`, `appointments`, `calls` and `text_consents` are in place.
  - Inbound tenant and scope come only from `text_senders.messaging_service_sid`.
  - Platform STOP stops every tenant's phone with that number and touches no tenant list; tenant STOP is per
    business.
  - `caller_texts` is readable by lead roles only.
  - Unknown and foreign ids give the same answer in the context, finish and retry functions.
- **Consent:**
  - Consent is matched by call id or conversation, and by phone at send time (`caller_text_context_service`).
  - START clears the suppression and writes no consent (008:418, 008:421).
  - The ledger is append-only apart from one fill of `call_id`.
- **Hook:** first booked only; undo from completed or no_show enqueues nothing; a new row supersedes the visit's
  waiting and held rows; superseded rows raise no `caller_text_not_sent`; the claim takes one row per visit, oldest
  first, and skips a visit that has a row in `sending`. M-1 and B-1 are the exceptions.
- **Concurrency:**
  - Both claims use `for update skip locked` and never take a `sending` row.
  - Lease expiry moves the row to `unknown`, and a late finish from the worker that held the row is a no-op.
  - The recorder is monotonic, rejects a mismatched sid, adopts a sid on `sending`/`unknown`, and treats a callback
    for a row that never went out as `unexpected`.
  - `notify_urgent_call_service` is idempotent on `urgent:<conv>:<reason>` through the unique
    `(tenant_id, dedupe_key)` with `on conflict do nothing`.
- **Seams:** `text_consent_record_service(p_tenant_id, p_provider_conversation_id, p_phone_e164, p_granted,
  p_language, p_script_version)`, `notify_urgent_call_service(p_tenant_id, p_provider_conversation_id, p_call_id,
  p_reason, p_callback_e164)` and `caller_text_promise_allowed(p_tenant_id, p_phone_e164)` match exactly; all three
  are service role only.
- **pgTAP:** the plan counts match the assertion counts (007: 191/191, 008: 180/180). The helpers exist. Each file
  runs in one transaction that is rolled back. The test names match the ruling's B1 list, and every named wrong
  value is asserted (B-1 and M-1 show where the scenario itself is the wrong one).
- **Stored data:** no message body or free text is stored. Audit metadata holds only enums and ids (reason,
  `has_call`, kind, channel, scope, from/to, granted, language, script_version, errors). Phone numbers are kept only
  where the ruling allows (event callback number, `to_e164`, opt-out list).
