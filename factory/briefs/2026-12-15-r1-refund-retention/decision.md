# Q51 setup fee refund and Q58 call data retention: panel decision 2026-12-15T04:25Z @ 4ec34c4 (tier: Full, one run)

**Owner's answer, 2026-12-14:** yes to Q51 as ruled: a real call before payment means no refund (ruling 1.7), and a platform admin decides each case. "Owner boxes: 0" below is the panel's own count. Q58 deletion stays switched off until the owner says so.

Items: Q51 (risk: money, db), Q58 (risk: db, irreversible deletion). Run: run 1, one cross round. Chair: Opus. Nothing was run; every fact is read from code.
Agents: 6 (1 pack on Sonnet low, 5 seats on Opus medium, each used twice: blind, then cross round or red team attack). Wall clock: about 30 minutes of 60.
Evidence: `pack.md`, `options.md`, `seat-*.json`, `leading.md`, `cross-*.md`, `red-team.md`.

**Verdict line:** Q51 = A2b: the system lists the calls that may be real, a platform admin names the real one or approves the refund, nothing decides by itself. Q58 = B1: recordings 90 days, transcripts, summaries and caller numbers 365 days, the call row stays, no setting, deletion off until switched on per environment. Owner boxes: 0. Both PRs start after Q56 (`20261215070000_deleted_calls_stay_deleted.sql`) merges.

| Option | Arch | Bug | User | Business | Red | Weighted |
|---|---|---|---|---|---|---|
| A0 nothing | 0 | 1 | 0 | 0 | 0 | 0.40 |
| A1 buttons only | 2 | 3 | 2 | 2 | 3 | 2.55 |
| A2a automatic "live" | 1 | 0 | 1 | 1 | 0 | 0.45 VETO (all five seats) |
| **A2b a person names the call** | 4 | 4 | 4 | 4 | 4 | **4.00** |
| A3 new facts first, automatic | 2 | 2 | 2 | 2 | 1 | 1.85 VETO (Red) |
| B0 fix the sentence only | 1 | 2 | 1 | 1 | 1 | 1.35 |
| **B1 fixed periods** | 4 | 4 | 3 | 4 | 4 | **3.85** |
| B2 owner picks from a list | 2 | 2 | 4 | 2 | 2 | 2.30 |
| B3 remove rows, free numbers | 0 | 0 | 0 | 0 | 0 | 0 VETO (all) |

Weights: A = 20/40/15/10/15 (money). B = 25/35/15/10/15 (chair's choice: an irreversible deletion needs more weight on Bug than the default row). These are the blind scores; in the cross round the User seat moved to B1.

# Ruling 1: the setup fee refund (Q51)

1. **What a real call is.** A call that the data says could be real (a "candidate", table below) and that a platform admin has confirmed. The database cannot prove it alone: there is no forwarding check, no test call mark, no member phone number and nothing that ever marks spam.
2. **Nothing is decided before day 14.** At 14 x 24 hours after payment plus 2 hours, every open row goes to a person. The row is `proposed`, as today.
3. **The person has two choices.** "Approve refund" or "No refund: this was a real call". The second needs a picked call. A plain close ("Close without refund") exists only on a held row. If the person looked and still cannot tell, the customer gets the refund: D4 is our promise, so we carry the doubt.
4. **Who and where.** Only a platform admin with a fresh sign-in code (`private.is_platform_admin()`), on `/admin/tenants/[id]`, one confirm dialog per action. Owners, managers and staff never decide.
5. **The decision is made on today's facts.** The card reads the calls live, not the evidence saved at proposal time. Approve carries a key of what the screen showed; if a call arrived, changed or was deleted, or the amount changed, nothing is saved and the card reloads.
6. **A wrong "no refund" or a wrong close can be undone** with "Check again", until a refund is submitted. An approved refund cannot be undone once sent; the dialog says so.
7. **Calls before payment count.** A business that already took a real call is live, so no refund (D4 "no refund once live", M6). The page must say this before they pay. This is a reading of D4, not a change of it. A call at or after the window end never blocks a refund. A pause does not extend the window (M6).
8. **What the owner is told.** At day 14: no email, no bell, only a calm line on the Billing page. One email and bell on the result: refunded (exists today), or "no new refund" (one new kind), sent at least 1 hour after the decision so a slip can be undone first.
9. **What we are told.** An alert to the platform admin at `proposed`, and a line "{n} refunds need a decision" on `/admin`.
10. **Never automatic:** ending the promise, approving, choosing the real call, declining because forwarding was never set, retrying a failed refund, changing the amount. `refund_mode` stays `approve`.

## Truth table (SQL level)

W = `setup_fee_refunds.window_ends_at`. M = `billing_plans.min_real_call_seconds` (10). "Before W" uses `calls.sort_at < W` (start time, else created time), with no lower limit. Test the rows in this order.

| # | Call facts | Class |
|---|---|---|
| 1 | `sort_at >= W` (exactly W is outside) | ignored |
| 2 | `disposition = 'spam'` (no writer today) | ignored |
| 3 | `status = 'in_progress'` | undecided |
| 4 | `started_at` null or `duration_seconds` null, any status | undecided |
| 5 | `duration_seconds < M` (9 s), completed or failed | ignored |
| 6 | `status = 'failed'`, `duration_seconds >= M` | undecided |
| 7 | `status = 'completed'`, `duration_seconds >= M` (10 s counts) | **candidate** |
| 7a | row 7 and caller withheld, or `caller_e164` null | candidate, label "No caller ID" |
| 7b | row 7 and caller is the business's `public_number`, `forwarding_did`, a transfer number or `voicemail_number` | candidate, label "From the business's own number" (some carriers pass it on a forwarded call, so it is never excluded) |
| 7c | row 7 and started before `billing_payments.paid_at` | candidate, label "Before payment" |
| 7d | row 7 and blanked (`recording_state = 'deleted'` or `content_removed_at` set) | candidate, label "Details removed" |
| 7e | row 7 and `dialed_e164` null | candidate, label "No number dialled" |
| 8 | deleted with no `calls` row left (`deleted_conversations` row of this business with no matching `calls` row) | counted as deleted |

| Answer of `private.first_real_call(tenant)` | When |
|---|---|
| `live` | never returned. "Live" exists only as state `ended_live`, set by a person naming a candidate |
| `none` | zero candidates, zero undecided, zero deleted, and the record is complete |
| `unknown` | everything else, and any read that has no answer |

"Complete" = no `phonic` `webhook_inbox` row of this business that is not `processed` and was received since payment, and for every agent project of the business a `provider_sync_state` row (`conversations:<project>`) with `cursor_at >= W`. A missing row means not complete. A business with no agent is complete. Rows of no business are not counted here (Q56/Q59 already alerts them).
Return shape: `{result, candidates, undecided, deleted, complete, facts_key}`; `facts_key = md5(result, candidate ids in order, undecided ids in order, deleted count, amount_cents)`.

## Moves added

| Function | From | To | Guards |
|---|---|---|---|
| `billing_confirm_first_call(p_id, p_from, p_call_id)` | proposed, held | ended_live | admin; now >= W + settle; the call is a candidate of this business; stores `first_real_call_id`, decided_by, decided_at; audit |
| `billing_approve_refund(p_id, p_from, p_facts_key)` (old 2-argument version dropped) | proposed, failed | approved | as today, plus the key must match, else false |
| `billing_reopen_refund(p_id, p_from)` | ended_live, canceled | disputed payment: held `disputed`; already refunded amount above 0: held `already_refunded`; amount 0: held `manual`; else eligible | admin; clears first_real_call_id, stripe_refund_id, proposed_at, decided_by, decided_at, evidence; the job proposes again with a new key and alert |
| `billing_decline_refund`, `billing_release_hold` | unchanged | unchanged | the screen offers decline only for held |

None of the new moves goes into `refund_transition_allowed`: the job can never make them.

## Words
Customer, Billing page (a lawyer checks the promise wording):
- Before payment: "Setup fee refunded in full if we do not answer a real customer call for you within 14 days of payment. If we already answered one before you pay, the refund does not apply."
- eligible: "If we do not answer a real customer call for you by {date}, we refund your setup fee in full." Detail: "Test calls from you or your team do not count. A real customer call before you paid does count. A person checks before we decide." No dollar figure: the page shows the fee without tax, the refund includes it.
- proposed, approved, failed: "Your 14 days ended on {date}. A person is checking your setup fee refund. We will email you the result."
- ended_live: "We answered a real customer call for you on {date}, so the setup fee refund no longer applies." Detail: "Was it a test call? Contact us at {support} and we will check again."
- held: "Our team needs to check your setup fee refund. You do not need to do anything. We will email you the result."
- canceled: "We closed your setup fee refund and did not send a new refund." Detail: "Questions? Contact us at {support}."
- New email and bell `setup_fee_refund_closed`: subject "The result of your setup fee refund check"; line "We finished checking your setup fee refund. No new refund will be sent. See your Billing page for the reason. If you think this is wrong, contact us."
Admin card and both dialogs, stale message: exact text in `cross-user.md`, sections "Admin card". When the result is `none`: "No calls found in our records." When not complete, above the buttons and in the approve dialog: "Calls may be missing. Compare with the phone service's own call list before you decide."

# Ruling 2: retention (Q58)

1. **Two periods, the same for every business.** Nobody can change them in the app, not even an owner. The numbers are one pair of constants; the SQL refuses anything shorter. A business that needs other periods is a later change (option B2 fits on top without rework).
2. **The call row is never removed.** The call list, billing, customer history and refund evidence keep working.
3. **Expired is not "deleted on request".** Q56 hides every call with `recording_state = 'deleted'`, so the job uses a new value `expired`. Those calls stay in the list.
4. **The job only counts until it is switched on.** Switching it on in production is part of release sign-off.

| What | Default and floor | Ceiling | Who may change it | At the end of the period |
|---|---|---|---|---|
| Recording, ours and at Phonic (one Phonic delete removes audio AND transcript there) | 90 days | 180 days, only while held | nobody in the app | Phonic delete, file removed, state available, pending or failed becomes `expired`; none and withheld stay |
| Transcript, summary, caller number, transfer number, intents, tool calls, bell entries of the call | 365 days | 730 days, only while held | nobody in the app | turns, intents, tool_calls, notification_events deleted; call columns blanked; `content_removed_at` set; follow-up set to done |
| Phonic webhook payloads that never finished (pending, failed, dead) | 365 days | 365 days | nobody | payload scrubbed, the row stays |
| Call row: time, length, status, result, dialled number, customer link | no end while the business is with us | open point for a lawyer: how long after a business leaves | nobody | kept |
| Calls deleted on request (Delete records) | at once here; at Phonic on the next run once switched on | n/a | the business owner, as today | Phonic delete for each `deleted_conversations` row |
| Customers, jobs, visits, notes, texts | kept until the owner deletes them | n/a | the business owner | not touched by this job |

- **Clock:** `calls.created_at` (our clock, UTC), never a provider date.
- **Held back:** `follow_up_status = 'needs_action'`; an open job (stage not won or lost) or a live future visit from the call; a refund row not finished (eligible, proposed, approved, submitted, failed, held) for calls before its window end; a disputed payment of the business; no full transcript stored yet (first stage only). Every hold ends at twice the period, because jobs are often never closed and `disputed` is never reset. A hold that cannot be read means skip.
- **Must survive, untouched:** usage_entries, usage_periods, billing_*, setup_fee_refunds and the named call row, text_consents, text_suppressions, audit_log, deleted_conversations, leads, appointments, contacts, caller_texts. Blanking moves `updated_at`; usage booking reads the row again and finds no difference.
- **Coming back:** stage two locks the call row, inserts into `deleted_conversations` (with provider_deleted_at copied) and blanks, in one transaction. After that no replay, reconcile or tool call can refill it.

## Safeguards (all must be in the PR; Red vetoes a build without number 1)
1. **Switch tied to the environment.** `RETENTION_DELETE` must equal this deployment's own Supabase project ref. Unset, "on", a typo or a value copied from another environment = count only.
2. **Phonic key check at the start of each run:** read a known agent with the same key. Not found or refused = delete nothing, report failed. Only then does a 404 on a conversation count as done. Each environment needs its own project-limited Phonic key (release check).
3. **Order per call:** Phonic, write `provider_deleted_at` at once, storage, then the database mark. Any failure leaves the call due; the next run finishes it. Never shown as expired early.
4. **Limits:** read up to 200 due calls per stage, oldest first; stop at 50 done per stage or 40 seconds. SQL refuses periods under 90 and 365 days.
5. **Visible count** on `/admin` from the last run: mode (counting or deleting), due, held, done, failed, oldest due date, for each stage.
6. **First run:** staging first with synthetic data. In production at least 7 days of counting, a person compares the counts with the call list, a database backup exists, then the switch, as part of release sign-off. Removing the value stops all deletion at the next run.
7. **Words follow the switch:** the settings card appears only when deletion is on.

## Words
- `recording.ts:9` now: "This recording was deleted." `expired`: "This recording was deleted. We usually keep recordings for 90 days."
- Summary and transcript when `content_removed_at` is set: "The summary and transcript were deleted. We usually keep them for 365 days." Caller: "Caller number removed". With a linked customer add: "It is still saved with the customer."
- Business settings, read-only card for owner and manager, "How long we keep call records": "Recordings: 90 days. Summaries, transcripts and caller numbers on calls: 365 days. After that we delete them, and they cannot be brought back. The date, length and result of each call stay in your call list." / "If a call still needs follow up, has an open job or visit, or is part of a refund check or payment dispute, we keep its records longer, up to twice as long." / "If a caller is saved as a customer, their name and number stay in Customers until an owner deletes them."
- Never say "everywhere", "all data" or "compliant": Phonic deletes later and its backup window is unverified; our database backups also outlive the day.

# Rejected options
- **A0:** rows stay proposed for ever and every customer gets a worrying email. **A1:** every live customer ends as "not approved", on stale evidence, with no call named.
- **A2a:** the owner's own 10 second test call would end the promise for good. **A3:** the missing facts have no writer, and a 12 second robocall would still end the promise; it can replace the function body later.
- **B0:** callers' data stays for ever. **B2:** a wrong choice becomes a mass deletion, and no customer has asked. **B3:** billing rows point at the calls, and a typing slip wipes history.

# How the disputes were settled
- **Vetoes:** A2a (five seats), B3 (five seats), A3 (Red): all stand; none is chosen. Red's conditions on A and B (complete record, key instead of count, environment switch) are accepted and are in the ruling, so no veto is open.
- **Confirming before day 14:** Architect, Bug and finally Red allowed it, Business dropped it. Chair: not allowed. It saves nobody work and adds a way to end a promise early.
- **Reopen goes to** eligible, not held (Architect conceded), with the cleared fields both Architect and Bug asked for.
- **`none` needs the reconcile cursor:** Red and Bug yes, Architect feared noise from rows of no business. Chair: cursor yes, rows of no business no.
- **Periods:** Business conceded 180/730, Bug conceded 180 for transcripts.
- **Setting:** User conceded B2. BLK-04 "retention configurable" is our own default, not an owner ruling.
- **Shared blanking function, new marker column as the replay guard:** Architect conceded; Q56's table does it. One parity test replaces the shared function.
- **Dissent kept:** Business wants the owner to confirm ruling 1.7 (calls before payment) with one yes or no, and to hold such rows until then. Chair: D4 already says "no refund once live", so the panel's reading stands; it changes no owner ruling and is one condition to reverse.

# Design gate (short)
Build now: candidate list, three admin moves, two retention stages. Seam: `first_real_call` body (forwarding check, test numbers, spam mark can narrow it later); retention days are constants passed as arguments. Later, not in these PRs: automatic refunds (not before the candidate rule is proven on real businesses), owner-chosen periods, a keep-this-call button, deletion after a business leaves, a spam mark (if an owner can set it, it must not move a refund alone).

# Failing tests (write first; see each fail on today's code)
Refund, pgTAP (next free number) and `tests/integration/billing-refund.test.ts`, `tests/unit/billing-refund.test.ts`, `billing-copy.test.ts`:
1. Every row of the truth table through the real write path (`apply_call_snapshot`): today always `unknown` with no counts.
2. Zero calls, complete: want `none`. Same with cursor_at one hour before W, with no sync row, or with a dead inbox row of the business: want `unknown`.
3. A 60 second call from an unlisted number on day 1, ten job runs: the row stays eligible; with seam "live" stubbed, `stepEligible` ends it today.
4. Confirm: refuses a 9 s call, a call at exactly W, another business's call, a manager, an admin without a fresh code; today the function does not exist.
5. Approve with an old key after a late call, after one candidate is swapped for another, after a new undecided call, after a changed amount: want false; today true.
6. Reopen from ended_live and canceled: eligible with cleared fields, then proposed with a new alert key; disputed payment goes to held; submitted and succeeded refuse. Today canceled is final.
7. Confirm, reopen, approve, submit, then run again: exactly one Stripe refund.
8. At proposed: platform admin alert yes, owner email and bell no; today the owner is told.
9. Ended, then reopened within 1 hour: no owner message. Ended twice: two messages with two keys.
10. Copy: no "not approved", no dollar figure in eligible, pre-payment sentence present. Two admins at once: one wins, the other reads stale.
Retention, pgTAP (next free number), new `tests/integration/call-retention.test.ts`, unit tests beside the existing recording tests:
11. Switch unset, "on", or another project ref: zero deletes at Phonic, storage and database, counts reported.
12. 89 days: nothing. 91 days: Phonic and file gone, state `expired`, transcript readable, call still listed for a member. none and withheld unchanged.
13. 366 days: turns, intents, tool calls, bell entries gone and columns null; usage totals, text consent, refund link and counts unchanged.
14. Full webhook, reconcile row and tool call replayed after 13: nothing comes back.
15. Each hold keeps the call; at twice the period it goes. A failing hold read skips it.
16. Phonic works, storage fails: not expired; the next run gets 404 from Phonic and finishes. Key check fails: nothing deleted.
17. SQL called with 89 or 364 days: refused. 250 due calls: at most 50 done per run.
18. `recordingPanel("expired")` gives the sentence; today it returns undefined and the call page breaks.
19. Parity: one call with every personal column and child row filled, through Delete records and through stage two: the same list is empty (customer link aside).
20. A conversation deleted on request is deleted at Phonic once, not on every run. A dead payload of 366 days is scrubbed.

# Builder brief 1 (Q51), after Q56 merges, about 900 lines with tests
role: builder. Decision: this file, "Ruling 1". Make tests 1 to 10 pass. Use ponytail (smallest complete change). Do not change the design.
1. Migration `supabase/migrations/20261215080000_refund_decision.sql` (check the number is free):
   - `private.first_real_call_candidates(tenant)`: the one home of the truth table; `private.first_real_call(tenant)` on top, same signature, new body.
   - `billing_confirm_first_call`, `billing_reopen_refund`; drop and recreate `billing_approve_refund` with the key. Copy the shape of 20261212050000_billing.sql:1238 (admin check, `billing_lock`, row lock, audit with ids and enums only, grants).
   - `platform_refund_review(p_tenant_id)`: refund row, the answer above, 20 oldest candidates (id, start, length, result, labels), last phone service check, forwarding number set or not. No number, summary or transcript. Not admin: {error:'not_found'}.
   - `platform_billing_health`: add `refunds_waiting` (proposed, held, failed). Add notification kind `setup_fee_refund_closed` everywhere 20261213070000 lists the kinds.
2. `src/modules/billing/refund.ts`: remove the live branch of `stepEligible`; `stepAnnounce` adds ended_live and canceled (decided over 1 hour ago, key with decided_at). Correct the header comment.
3. `src/modules/billing/{types,notifier,copy,queries}.ts`: `refund_proposed` to the platform admin only (also OWNER_RETRY_KINDS), words above, the pre-payment sentence in `stateNone` when a setup fee applies. `src/modules/notifications/{templates,present}.ts`: the new kind.
4. `src/modules/platform/{actions,queries}.ts`: confirm, approve, close, release, check again, following `setTenantStatus`; false becomes stale and reloads.
5. New `src/components/admin/refund-card.tsx` on `src/app/admin/tenants/[id]/page.tsx`, between the facts and the tenant controls; reuse the confirm dialog of `tenant-controls.tsx`. Waiting line on `src/app/admin/page.tsx` through `billing-health.ts`.
6. Update the tests in pack A5 and `050_billing.test.sql` that use the old approve call or expect an owner notice. One e2e, desktop and phone width, with axe: pick a call, end, check again, approve.
7. Stripe stays in test mode. `refund_mode` stays `approve`. Update `.claude/code-map/billing.md`.

# Builder brief 2 (Q58), after Q56 and brief 1 merge, about 900 lines with tests
role: builder. Decision: this file, "Ruling 2". Make tests 11 to 20 pass. Use ponytail (smallest complete change). Do not change the design.
1. Migration `supabase/migrations/20261215090000_call_retention.sql` (check the number is free):
   - `calls`: add `provider_deleted_at`, `content_removed_at`; allow `expired` in the recording_state check; partial indexes on created_at for each stage. `deleted_conversations`: add `provider_deleted_at`.
   - Service-role functions: `call_retention_due_service(p_stage, p_days, p_limit)` (rows to do, plus counts due, held, oldest; refuses under 90 and 365); `call_provider_deleted_service(...)`; `call_recording_expired_service(...)`; `call_content_remove_service(p_call_id, p_days)` (re-checks age and holds under the row lock, marker, then blank, one transaction); `inbox_scrub_unfinished_service(p_days, p_limit)`. Audit per run: counts only.
   - Do not redefine Q56's functions. `platform_billing_health`: add the last retention result.
2. New `src/modules/calls/retention.ts`: the two constants, the switch check, the run (safeguards 2 to 4). `src/integrations/phonic/client.ts`: `deleteConversation` (200 and 404 done, 409 and the rest retry), contract section 1.11.
3. `src/app/api/jobs/maintenance/route.ts`: one more step with its own catch, counts only. The last result goes to `provider_sync_state` (provider `oiee`, scope `retention`). `src/server/env.ts`: optional `RETENTION_DELETE`; document it in the env example and docs/22-environments.md.
4. `src/modules/calls/{recording,queries}.ts`, `src/components/calls/{call-detail-view,call-actions}.tsx`: `expired`, removed summary, transcript and caller. Ship the `recording.ts:9` sentence in this PR.
5. Read-only card under the form on `src/app/(app)/settings/(sections)/business/page.tsx`, only when the switch is on. Retention line on `src/app/admin/page.tsx`.
6. Before writing the blanking, list every foreign key and every later writer again (L-084); tests use the real write path (L-038).
7. Update docs/07-security.md, docs/18-release.md (switch-on steps, project-limited key, 7 days of counts) and the code map. Never run it against a live Phonic account; fixtures only.

# Open risks
- **For a lawyer, nothing here is legal advice:** whether 90 and 365 days fit each state; recording notice and consent; any duty to keep records or to stop deleting in a legal dispute; how long call rows may stay after a business leaves; the refund promise and the service agreement wording; what may be said about backups and Phonic. Until then: the defaults above, deletion off in production.
- **For the Q56 builder now:** `apply_call_snapshot` reads the marker before it waits for the call row lock, so an event in flight can refill a kept blank call. Read it again after the lock; needs a forced overlap test. Found by reading, not proven.
- A late call that arrives between Approve and the Stripe step (up to 15 minutes) does not stop the refund. Accepted: at most one setup fee.
- A refund row of a business that returns under a new name is not caught. The admin who creates the business looks for it.
- 200 calls that fail for ever at the head of the list would block the rest; the failed count and oldest date on `/admin` show it.
- 50 calls per stage per hour is about 1,200 a day for all businesses together. Raise the constant when the due count grows.
- A warranty claim after 12 months loses the wording of the call, not the job or visit. Ask the first customer for their warranty length; nothing written expires before a year.
- Phonic's delete, its 404 behaviour and its backup window are read from documentation only.
