# Q173: how a closed business is deleted (ruling, 2026-12-26)

Made by an unattended run from reading the schema at 59308f59. Nothing was run and no data was deleted. The steps for staff are in `docs/09-operations.md`, "Deleting a closed business". This file is the spec for Q190, the function that does the database part.

## Facts
- `audit_log.tenant_id` cascades and `audit_log.actor_user_id` is set to null when the parent goes. Both change an audit row, and the trigger `audit_log_no_update` refuses that. So a business or a person with audit rows cannot be deleted.
- Audit rows hold ids, codes, counts and field names. All keys written by the migrations were listed: no personal text, phone number or address. (`email` in the notification rows is the on/off switch, not an address.)
- `contact_delete_records` already removes one customer completely and leaves blank calls where billing needs them, but only the business owner can run it, and calls with no customer are not reached.
- Q58 (delete by age) is not built, and it would not cover a closed business within 30 days.
- Our code asks Phonic to delete only refused and holding-line calls. Everything else stays there until someone deletes it (Q136).

## Options
| Option | Ruling |
|---|---|
| Let the audit log go with the business (cascade allowed) | No. The log stops being append-only exactly when a dispute is likely, and one wrong id removes a business with its proof. |
| Delete, and copy the audit rows elsewhere first | No. A second log with its own rules, for rows that hold nothing personal. |
| **Empty the business, keep an anonymous shell** | **Yes.** The audit log is untouched, billing keeps its references, and the promise (calls, transcripts, recordings) is met. |

## What Q190 builds
One function for the service role only, one business per call, in one transaction, with a count-only mode that is the default. Every table with a `tenant_id` is in exactly one group, and a database test fails when a new table is in none.

| Group | Tables |
|---|---|
| Untouched | audit_log, billing_customers, billing_subscriptions, billing_payments, billing_alerts, usage_periods, usage_entries, setup_fee_refunds, deleted_conversations, service_held_calls |
| Blanked | tenants (name and slug neutral, `voicemail_number` null, status stays suspended); agents (name neutral: kept calls point at the row, and without it a late event stops at `unmapped_agent` before the deleted marker is read, and its payload stays); calls that usage or a refund points at (as `contact_delete_records` does, and `dialed_e164` too); webhook_inbox payloads of the business, also rows with no `tenant_id` that carry its agent or conversation ids |
| Waits for the lawyer | text_consents, text_suppressions: a phone number and the proof of a yes or a stop. Texting is off today. Until there is an answer the function refuses a business that has such rows, or whose members' numbers, in any state, have platform rows (those have no `tenant_id`). |
| Removed | every other table with a `tenant_id` |

Rules:
1. It refuses, and changes nothing, unless the business is suspended, has no live subscription, and has no open refund or dispute. `billing_payments.disputed` is never set back, so a closed dispute needs its own answer from Stripe or a named override.
2. Every conversation id goes into `deleted_conversations` before its call is blanked or removed, so no replay, reconcile or tool call can refill it. Lock order as in `contact_delete_records`: conversation, then rows.
3. Running it twice gives the same result. It writes one audit row with counts only.
4. A test business next to it with the same phone numbers is unchanged, row for row.
5. People: a separate step through the Supabase Auth admin API (new neutral address, name and metadata cleared, sessions ended, sign-in blocked), only for someone with no other membership who is not a platform admin. The function returns the user ids it is about to lose, because it removes the memberships. To check on staging first: what stays in `auth.identities` and in Supabase's own auth log, above all for Google sign-in.

The spec is reviewed before the build (PROCESS.md section 3), because the deletion cannot be undone. It is a migration, so the owner merges it.

## Q101
Nothing here deletes a person or a business, so `tenants.signed_up_by` never turns null and the Q101 ruling (PR 219) stands with nothing to carry out. Q190 must not clear `signed_up_by`.

## For the lawyer (with Q136)
1. How long proof of a text consent or a stop must be kept after a business leaves.
2. How long billing records are kept, and whether the privacy page should say that billing records and an anonymous activity log stay.
3. Whether we must ask Twilio, Resend and Stripe to delete anything.
4. What goes first when a refund or a dispute is still open on day 30: the evidence or the deletion.

## Review
The first independent review (Opus, by reading) failed this ruling with six findings: the agent row, the missing closing note, the start of the 30 days, the voicemail number, calls we never stored, and what a blank call keeps. All are in the text above. The second found that the 14 day wait before the number comes off could hold up the deletion without end; steps 5 to 9 no longer wait for it.
