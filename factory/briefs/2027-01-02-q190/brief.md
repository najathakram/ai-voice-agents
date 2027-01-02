# Brief: Q190 empty a closed business

PHASE: Build · LABEL: q190 · HIGH risk: cannot be undone, database, tenant isolation. The owner merges it.
Worktree: `.claude/worktrees/t-q190`, branch `task/q190`. No local database (Docker does not start on this machine): the proof is the CI run.

1. Goal: staff can carry out steps 7 and 8 of "Deleting a closed business" in `docs/09-operations.md`, so the 30 day promise of the
   privacy page can be kept. The ruling is `factory/briefs/2026-12-26-q173/decision.md`; this brief adds the details.
2. Reuse: `contact_delete_records` (which calls stay blank, what blank means), `deleted_conversations` and its triggers,
   `private.billing_lock`, `private.write_audit`, and the soft delete of Supabase Auth. Nothing new is installed.

## The function
`public.tenant_empty_service(p_tenant_id uuid, p_run boolean default false, p_disputes_closed boolean default false) returns jsonb`,
service role only. Without `p_run => true` it only counts. It answers
`{ran, refused: [codes], total, tables: {name: rows}, calls_deleted, calls_blanked, inbox_cleared, user_ids}`.
- `total` is the number of rows still to remove or blank. After a run a new count must say 0: that is the check of step 9.
- With any refusal code nothing changes, whatever `p_run` says. An unknown business raises `not_found`.
- `private.tenant_table_groups()` lists every public table with a `tenant_id` once, with its group and delete order.

| Code | When |
|---|---|
| not_suspended | `tenants.status` is not suspended |
| subscription_live | a subscription in any status but canceled and incomplete_expired |
| refund_open | a setup fee refund in eligible, proposed, approved, submitted, held or failed |
| dispute | a payment marked disputed, or an alert `alert:dispute_opened:` of the business (a dispute on a later monthly charge leaves no other trace), and `p_disputes_closed` is not true (the mark is never cleared, so staff say that Stripe closed it) |
| text_proof | a text consent or suppression row of the business, or an unfinished Twilio queue row of its Messaging Service (it may be a stop) |
| member_text_proof | a platform consent or suppression row for the phone number or the user id of a member |

## Changes to the Q173 table, with the reason
- `receptionist_routing` is blanked (`observed_forward_to`), not removed: the routing job writes the row again for every suspended
  business, so the count could never be 0.
- `webhook_inbox`: the queue empties a payload itself when a row is done or dead, so only unfinished rows hold content. Those of
  this business (Phonic rows, by `tenant_id`, `payload.tenant_id`, its agent id or its conversations) are emptied and
  closed. Two kinds stay: Stripe rows (ids only, billing needs them) and `forget` jobs (ids only, they delete a refused call at Phonic).
- `ops_status` is untouched: codes and numbers only, and the ops job writes and removes the row itself.
- `agents.publishing_release_id` is cleared as well. The agent id stays (late events are matched by it), and so does the project
  name: it is our own Phonic project, shared by every business, and the reconcile job reads it.
- A blank call also loses `dialed_e164`, `caller_withheld` and `urgency`.

## Locks
Conversation, then billing customer, then tenant, then rows. The locked conversations are those of an unfinished inbox row and of
calls touched in the last day: a lock for every call of a busy year would fill the lock table of Postgres. The tenant row is locked for update, so a new row of the business waits until the end. A conversation that
appears in between: `40001`, run again. A write that passed its marker check before our commit can still land after it: for a
conversation nobody knew, one known only from a tool call or intent, or an old call whose event is delivered again in those
seconds. The count afterwards (not before 10 minutes, the longest job lease is 330 seconds) finds it and a second run removes it.

## People
`scripts/close-people.mjs <business id> <user id>...`, run by staff with the service key of the environment. Without `--run` it only
says what it would do. It refuses a person with any membership row (also an inactive one), a platform admin, an unknown id, and a
person with no trace in that business (no audit row there as actor or resource, and not its `signed_up_by`); a failed read refuses too. It
calls the soft delete of Supabase Auth: the row stays, email and phone become a hash, name and metadata are cleared, sessions and
factors are removed, identities are cleared. The `auth.users` row stays, so audit rows and `tenants.signed_up_by` are untouched.

## Case list (every one is tested)
| # | Case | Expected |
|---|---|---|
| 1 | Every public table with a `tenant_id` | in `private.tenant_table_groups()` exactly once; no name there that is not such a table |
| 2 | anon and authenticated | cannot execute the function; service_role can |
| 3 | Count only, on a business with a row in every table | `ran` false, `total` above 0, every row of every table unchanged, no audit row |
| 4 | Each refusal code, alone, with `p_run => true` | that code, nothing changed |
| 5 | Disputed payment with `p_disputes_closed => true` | runs; the audit row says so |
| 6 | Run | every table of group removed has no row of the business; untouched tables are row for row the same (deleted_conversations only grows) |
| 7 | A call with a usage entry, a call a refund points at, a finished call not booked yet | stay as blank rows with times, length, status, result, language |
| 8 | Every other call, its transcript and recording outcome | gone |
| 9 | Conversation ids of calls, tool calls, intents, jobs, visits, alerts and unfinished inbox rows | all in `deleted_conversations`; a late `apply_call_snapshot` answers null |
| 10 | Unfinished inbox rows: found by tenant, by agent id with no tenant, by payload tenant, by conversation | emptied and closed; Stripe and forget rows unchanged |
| 11 | tenants, agents, receptionist_routing | neutral name and slug, no voicemail number, status still suspended, `signed_up_by` kept; neutral agent name, same agent id and project name; no forward number |
| 12 | A neighbour business with the same caller and member phone numbers, a row in every table | unchanged row for row, inbox rows too |
| 13 | Second run, and a count after it | `total` 0, nothing changed, no second audit row |
| 14 | Audit | one row `tenant.emptied`, counts only; older audit rows unchanged |
| 15 | `user_ids` | every member, active or not, in the count and in the run |
| 16 | A call refused by the caller that usage points at | blank, still refused, one forget job at most |
| 17 | People script: a former member with no membership | email, name, sessions and identities gone, sign-in fails, the user row and the audit rows stay, a second run is harmless |
| 18 | People script: a member of another business, a platform admin, an unknown id, a person with no trace in the business, a failed read, no run | refused or only reported, nothing changed |
| 19 | A dispute known only from the alert | dispute; with `p_disputes_closed => true` it runs |
| 20 | Each of the ten refund states | six refuse, four pass |
| 21 | An open Twilio queue row of the business's Messaging Service | text_proof, row unchanged |
| 22 | `usage_book_calls` after the run | a finished call not booked yet is booked once with its own seconds; booked calls get no new entry |
| 23 | One person is a member of both businesses, and both use the same Phonic project | their rows in the neighbour are unchanged |
| 24 | `p_run => null` | only counts |
| 25 | A snapshot that waited for the run; an event of an unknown conversation that arrives while the run waits | nothing comes back; `40001` and nothing changed |

## Not in this change
No screen and no job runs it: staff run it by hand. Deleting at Phonic (step 5) and the recordings folder (step 6) stay manual. The
lawyer questions stay open; until they are answered a business with text proof is refused. The soft delete of Supabase
Auth writes the old email and phone into its own log (`auth.audit_log_entries`; read in its public source, the hosted version is not
checked): the runbook has a step for it, to be settled on staging before the first real use.
