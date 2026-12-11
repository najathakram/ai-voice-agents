# S4 B1 database review 2 (independent, read-only) 2026-12-11

Scope: `supabase/migrations/20261212020100_notifications.sql` (A), `supabase/migrations/20261212020200_texts.sql` (B),
`supabase/tests/database/007_notifications.test.sql` (007), `supabase/tests/database/008_texts.test.sql` (008), against
`decision.md` (all of it, including Build notes 1 to 7) and `review-db-1.md`.

Method: read all four files, then ran them. A throwaway container from the local image
`public.ecr.aws/supabase/postgres:17.12.0.006` (no download, removed afterwards) got the six main migrations (with a
stub `storage.buckets`/`storage.objects` and the current `auth.uid()`/`auth.role()`/`auth.jwt()` that read
`request.jwt.claims`: both are environment gaps of the bare image, not S4). Then the two S4 files as written, then
scratch copies with only the defects below repaired, then every pgTAP file. Nothing in the repo was changed except
this file.

**Verdict: FAIL.** 2 blockers, 2 major, 2 minor. The fixes themselves are right. The files do not parse, and the tests
were not run after the fixes.

## Blockers

### R2-B1. Neither S4 migration applies: two functions are quoted with `$` instead of `$$`
- Where: A:323 (`as $`) and A:325 (`$;`), which is `private.notify_default_email`, the m-5 fix. B:379 (`as $`) and B:421
  (`$;`), which is `private.enqueue_caller_confirmation`, the B-1 fix. Every other body in both files uses `$$`.
- Scenario: `supabase db reset` (or CI) on main plus these files. Measured: A stops with
  `ERROR: syntax error at or near "$" LINE 6: as $` at A:324. With A repaired, B stops the same way at B:381. No S4 table
  exists, so every 007 and 008 assertion fails, and the B-1 and m-5 fixes have never run anywhere.
- Smallest fix: `as $$` at A:323 and B:379, and `$$;` at A:325 and B:421. With only that change, both files apply
  cleanly after the six main migrations. Main's 002, 003, 004, 004b, 004c, 005 (426/426) and 006 (75/75) still pass with
  the S4 triggers in place, and 000 passes.
- Guard (lesson candidate): the builder's local gate must parse SQL, not just lint TS. For example, apply the
  migrations to a scratch database, or at least run `grep -nE '^(as \$|\$;)$' supabase/migrations/*.sql` (zero lines
  expected) in verify.

### R2-B2. 008 does not parse: the m-7(a) test is quoted with `$`
- Where: 008:234-235, `throws_ok($update public.text_consents ... 'conv-t-late2'$, ...`.
- Scenario: even with R2-B1 fixed, 008 stops at 008:235 with `syntax error at or near "$"`. The transaction aborts, so
  138 of 190 assertions never run (measured: 52 ok, then aborted). That includes every B-1 and M-1 test.
- Smallest fix: `throws_ok($$update ... 'conv-t-late2'$$, '42501', null, ...)`.

## Major

### R2-M1. The urgent fallback test in 007 fails (4 assertions): a signed-in claim leaks, and 007 never sets a platform sender
- Where: 007:384-391, 007:396, and the m-3 fix at B:770-773.
- What is wrong:
  - (a) 007:385 sets `request.jwt.claims` to the owner and 007:387 only does `reset role`, so the claim survives the
    transaction. At 007:391 `notify_urgent_call_service` therefore runs with `auth.uid()` = the owner. `private.notify`
    drops the owner as "the actor" (A:392), so the owner gets no notification, no email and no sms.
  - (b) m-3 made the sender mandatory, and 007:396 passes `'MGplatform0001'`. Only 008 registers that sid, and each
    file rolls back, so in 007 the platform sender has no sid and the recorder returns `unknown_sender`.
- Measured: `not ok 133 and one sms` (0), `134 the carrier says undelivered` (rejected), `135 urgent sms ending
  undelivered enqueues email even with email off` (0), `136 and the email is waiting to go` (NULL). Test 135 is one of
  the ruling's named B1 tests.
- Smallest fix: after 007:387 add `select set_config('request.jwt.claims', '', true);` (as 007:241 already does), and in
  the 007 setup (after 007:27) add
  `update public.text_senders set messaging_service_sid = 'MGplatform0001' where scope = 'platform';`
  (allowed by the check while the state is `not_set_up`). Measured with both lines added: 196/196.
- Not a product defect. In production a service-role call carries no `sub`.

### R2-M2. Two 008 expectations were not updated for the B-1 fix, so 008 is red and the undo test changed meaning
- Where: 008:261-267 and 008:321.
- What is wrong: 008:264 records the conv-t-3 yes after ap(3) is already confirmed. With the B-1 fix this correctly
  queues a `caller_confirmation` (measured: `caller_confirmation|waiting`). So:
  - 008:267 "completed to confirmed undo enqueues nothing" gets 1 instead of 0.
  - 008:321 "claim takes one row per visit: five visits" gets 6 instead of 5.
- The product behaviour is right. The tests are stale.
- Smallest fix: 008:267 expect 1 (the visit keeps its one confirmation and the undo adds nothing), and add one
  assertion after 008:264, `consent after booking queues the confirmation` = 1 (plan 191). That keeps the undo test
  meaningful. Then 008:321 expect 6 (six visits). Measured with the two value changes: 190/190.

## Minor

- **m-7(b) is only partly done.** The global counts that remain have no tenant or id filter (L-008):
  - 007:417 (`verify_started`), 007:465 (`verified`) and 007:525 (`delivery_retried`) count all of `audit_log`.
  - 008:338-339 counts every `caller_text_not_sent` delivery.
  - 008:511 counts every `text_sender.suspended`.

  Fix: add `and tenant_id = pg_temp.ta()` (audit rows carry the tenant) or join through the test's own ids. 008:202
  (filtered by the admin id) and the 007:549/008:545 `trigger.failed` checks (global on purpose) are fine.
- **m-4 (LATER) is recorded only in SQL comments** (A:39, B:47). Ruling F3a says the breaker "raises a platform-admin
  alert". A deviation from a ruling belongs in the decision's Build notes or in ADR-007, and ADR-007 does not mention it.
  Fix: one Build note line from the lead. The code can stay as it is. m-1 as LATER is acceptable: `audit_log` already
  blocks tenant deletion at main.

## Each round-1 fix, verified (with R2-B1 and R2-B2 repaired in scratch)

| Item | Result | Evidence |
|---|---|---|
| B-1 consent after booking | **Fixed.** One private function (B:375-421) locks the visit first, checks booked and that no confirmation or move text exists, then finds consent and queues. The trigger (B:470) and `text_consent_record_service` (B:571-599, locks this call's visits before reading the ledger, L-017) both call it. A same-yes repeat returns before the loop. Under READ COMMITTED both orders of the race enqueue exactly once. | 008:415-425 all pass (1 queued, a repeat yes adds none, a later no adds none) |
| M-1 pending move | **Fixed.** `appointment_is_booked` also needs `pending_change` null (B:356-357). Main's revert (scheduling.sql:1478-1485) and reconciliation revert (1022-1048) restore the old start with pending cleared, so the trigger sees the last texted start and adds nothing. Apply and "keep" add one `caller_moved`. | 008:427-439 pass (pending 0, revert 0, apply 1 with the new start) |
| M-2 urgent with no verified phone | **Fixed.** A:410-413. | 007:535-539 pass |
| m-2 booking_waiting, S3 shape | **Fixed in code** (A:615-636: conversation lookup; no call row means the caller is waiting). It cannot be tested at main because the column is absent; it is the LATER row of Build note 2. | 007:266-274 pass for the main shape |
| m-3 sender required | **Fixed** (B:769-776: a null or unknown sid gives `unknown_sender`). B2 passes it (src/modules/texts/status.ts:34). It broke 007 (R2-M1b). | 008:392-399 pass |
| m-5 one default | **Fixed.** `private.notify_default_email` (A:318-325) is used by `private.notify` (A:406) and by `notification_prefs_effective` (A:861). | 007:486-490, 007:532-533 pass |
| m-6 verify code on unknown | **Fixed** (A:919, A:1024; the recorder at B:799). | 007:541-546 pass |
| m-7(a) | Intent fixed (a fresh row whose `call_id` is null), but the file does not parse (R2-B2). | |
| m-7(b) | Partial (see Minor). | |
| m-1, m-4 | LATER (see Minor for m-4). | |

## Checked and found correct
- **Fresh apply after main:** with R2-B1 repaired, both files apply with no error. Every referenced object exists at
  main: `pending_change` and `external_connection_id` are real columns (scheduling.sql:141). Every `to_jsonb` read of a
  column that is not on main (`source_conversation_id`, `sync_version`, `synced_version`, `calendar_connection_id`)
  yields null and is handled.
- **Plan counts:** 007 `plan(196)` gives 196 assertions, and 008 `plan(190)` gives 190 (counted from the runs).
- **Isolation:** each file is one transaction that rolls back. With the fixes above, 007 needs nothing from 008.
- **The three S3 seams match exactly and are service-role only:**
  - `text_consent_record_service(p_tenant_id uuid, p_provider_conversation_id text, p_phone_e164 text, p_granted boolean, p_language text, p_script_version text)`
  - `notify_urgent_call_service(p_tenant_id uuid, p_provider_conversation_id text, p_call_id uuid, p_reason text, p_callback_e164 text)`
  - `caller_text_promise_allowed(p_tenant_id uuid, p_phone_e164 text)`

  Grant tests 007:108-114 and 008:145-157 pass.
- **Tenancy and RLS:**
  - Everything that passed in round 1 still passes: own rows only, staff cannot read `caller_texts`, tenant B cannot
    read A's rows, column grants, STOP scoped per sender.
  - The new code filters every read by tenant: the lock query in the consent service (B:572-575), `caller_consent_for`
    and the mid-call call lookup (A:621-622).
  - `enqueue_caller_confirmation` is invoker-rights and is reached only from SECURITY DEFINER code. It is revoked from
    clients (B:1169).
  - No trigger failed in either run (007:549 and 008:545 pass).

## Judgement on the m-5 behaviour change
- **booking_not_confirmed no longer emails by default: right.** The brief's urgent kinds are "urgent call, failed
  booking the caller is waiting on" (S4-notifications.md:39). The waiting case is already delivered as its own
  `urgent_call` event with reason `booking_waiting` (A:635-637). That event emails owners and managers by default,
  texts owners, and falls back to email when a text does not reach them. So the waiting case still gets exactly one
  urgent email and text. Before this change the same failure produced two emails: the `booking_not_confirmed` email
  (sent because it was urgent) and the `urgent_call` email. A failed booking after the call has ended is not urgent in
  the brief, and stays in the app. One cost to accept: an owner who wants no email about a waiting caller must turn off
  the "urgent calls" switch, which also covers gas and carbon monoxide. The settings copy for `booking_not_confirmed`
  should say that the waiting case comes under urgent calls (a B3 line, not B1).
- **usage_100 and payment_failed emailing by default: not a change in what is sent.** Round 1 already emailed them,
  because `notify_service` marks them urgent. Only the settings screen now tells the truth. The brief does not list
  them as urgent. They were added as S5 seam kinds, and the S5 brief and money owner should decide their defaults. In
  particular, payment_failed goes to managers, who may have no billing access. The current default (owner and manager
  email on) is defensible for a service that is about to stop, but it is a choice beyond the brief. Record it in a
  Build note or leave it to S5. It does not block S4.

## Counts
Blockers 2 (R2-B1, R2-B2), major 2 (R2-M1, R2-M2), minor 2 (m-7(b) partial, m-4 not recorded). With the four smallest
fixes applied in scratch, the measured results are: 007 196/196, 008 190/190, and main 000 and 002 to 006 all green.
