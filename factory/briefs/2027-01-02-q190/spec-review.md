VERDICT: FAIL

Independent review of the Q190 spec and draft, 2027-01-02. By reading only: no SQL was run. Two must fix findings, both a few lines. The rest of the design holds.

What this change does: a service role function counts, and on request empties, one suspended business. It keeps an anonymous shell, billing rows and audit rows. A script then makes its former members anonymous in Supabase Auth.

## Must fix

1. **A dispute on a renewal payment does not stop the deletion** (`supabase/migrations/20270102100000_q190_empty_closed_business.sql:133-136`)
   - Failure: the check reads `billing_payments.disputed` only. That table holds one row per subscription, the first payment (`20261212050000_billing.sql:134`, `unique (subscription_id)`). A dispute on a later monthly charge finds no row, `billing_hold_for_dispute` answers `unknown_payment` (line 812) and marks nothing. `src/modules/billing/events.ts:829-831` says so itself: a renewal charge has no payment row. A business that disputes month 3 and closes gets `refused: []`, and the calls, which are our evidence, are gone. Ruling rule 1 says it must refuse.
   - Fix: the only database trace is the alert row, written with the business id (`events.ts:837`, key from `notifier.ts:256`). Add to the same condition, under the same override:
     `or exists (select 1 from public.billing_alerts a where a.tenant_id = p_tenant_id and a.dedupe_key like 'alert:dispute_opened:%')`.
     Change the brief's table row, and add the case "dispute known only from the alert".

2. **Clearing `agents.provider_project_name` can break call reconciliation, and it protects nobody** (same file `:182` and `:226`, brief line "agents.provider_project_name ... cleared as well")
   - Failure: the value is our own Phonic project name, shared by every business of the environment (`src/modules/receptionist/connect-server.ts:11`, `connect.ts:50`). It is not personal. The agent stays `active` until the number comes off, so reconcile still reads it (`src/modules/calls/reconcile.ts:445-452`) and builds the project name from it (`:180`, `:322`). If no other active agent of that project has a name saved (one connected customer, or older rows with null), the list call sends the project id instead. `docs/contracts/provider-contracts.md:169` says that form is unverified and the provider page asks for a name. Result: a listing error or `listing_mismatch` on every run, for every business of that project.
   - Fix: delete the two mentions in the SQL and the one in the brief. Case 11 then says "project name unchanged".

## Should fix

3. **The brief's claim about the leftover race is not true** (brief, "Locks"; SQL `:96-113`)
   - It says only a write "for a conversation nobody knew yet that began before the run" can slip in. Two more can:
     a. A known call last touched more than a day ago is not locked. An event for it that is stored and claimed after the check on line 110 (a redelivery, the repair pass) runs `apply_call_snapshot`, sees no marker because ours is not committed, and waits on our row lock. After our commit its `on conflict do update` fills the blank call again (`coalesce(excluded.caller_e164, ...)`, summary) and writes the transcript.
     b. A tool call, intent or lead for a conversation known only from `tool_calls` or intents. The `before insert` marker check runs first and passes. The wait for the business row comes only with the foreign key check, so the row lands right after our commit.
   - The comment on line 108 is also only half right: updates of existing rows need no share of the business lock.
   - The second count does find both, and a second run removes them, so the design is usable.
   - Fix: correct the brief and the comment. In docs step 9 say to count again no sooner than 10 minutes after the run (the longest job lease is 330 seconds).

4. **Two jobs put rows back, so the count does not stay 0** (group table, SQL `:26`, `:33`). The brief solved this for `receptionist_routing` only.
   - `notification_events`: the refund step announces every refund row that moved in the last 7 days, on every billing run (`refund.ts:436-465`, `ANNOUNCE_DAYS`). It is quiet only because `private.notify` finds its old event (`20261215090000_refund_decision.sql:445`). We delete that event. Docs step 3 settles the refund just before, so the next run writes a new one, with no members to tell, and again after each new run, for up to 7 days.
   - `ops_status`: if the business has a dead event row from the last 24 hours, the ops job writes its row again every minute (`20261222020000_nothing_fails_silently.sql:132`).
   - Neither row holds personal data, but step 9 tells staff to "run step 7 again" and they would go round in circles.
   - Fix: move `ops_status` to `untouched` (codes and numbers only; the job removes the row itself). In step 9 say that one leftover `notification_events` row within 7 days of a settled refund is expected: run again after that.

5. **Calls that arrive after the run** (docs step 4 and 9)
   - The number may stay on the agent for 14 days or more. If the switch to the holding line fails, or a call was answered with another greeting, the event is stored in full on the shell: `held.ts:74` returns false for any other greeting, and the agent still maps to the business. Nothing in the database stops new rows on an emptied business, and the last count was already done.
   - Fix: one sentence in docs: count again, and run again if needed, on the day the number comes off the agent. Keep the business id for that.

6. **The soft delete writes the address into another table** (`scripts/close-people.mjs:20`, brief "People", case 17)
   - Read in the public Supabase Auth source (`internal/api/admin.go`, `internal/models/user.go`, master): before it clears anything it adds an audit entry with the user id, email and phone in clear text. Sessions, factors and one time tokens are deleted, metadata is emptied, identities are hashed and emptied, `deleted_at` is set. So the script prints `closed` while the address is still in Supabase's own auth log, for every person and not only for Google sign-in.
   - Not verified: which version the hosted project runs, and whether it stores that log in the database.
   - Fix: say this in the brief as a fact, and make it a named step: after `--run`, look in `auth.audit_log_entries` for these user ids and clear what is there, or switch the database copy of that log off first. Decide on staging before the first real use.

7. **The script accepts any user id that has no membership** (`scripts/close-people.mjs:12-22`)
   - A person who just signed up and has no business yet, or who is invited to another business, has no membership row. A wrong id from the clipboard makes them anonymous for good. `would_close` is also printed for an id that does not exist.
   - Fix: before `would_close`, read the user with `auth.admin.getUserById` and refuse when it is missing. Take the closed business id as the first argument and require one trace of this person there: an `audit_log` row of that business with them as actor or as `resource_id`, or `tenants.signed_up_by`.

8. **An unread STOP can be thrown away** (SQL `:64-66`)
   - The function refuses when a stop is on record, but it empties a Twilio row that still waits to be recorded. A STOP that arrived seconds before is then never kept, which is what the ruling leaves to the lawyer. Texting is off today, so this cannot happen now.
   - Fix: refuse with `text_proof` when such a row is open, and drop the Twilio branch from `tenant_open_inbox`. That is also less code.

## Missing cases (should fix, add to the list)

- Money: run `usage_book_calls` after the emptying. A finished call not booked yet is booked once with its own seconds, and every booked call gets no new entry. Case 7 checks only that the row stays.
- The dispute of finding 1, and case 4 with each of the six open refund states and the four that pass.
- The neighbour shares the same Phonic project, and one person is a member of both businesses: their membership, switches, phone and push rows there are unchanged.
- A late event that carries the agent id, for a removed call and for a blank one: both answer null and leave nothing.
- `p_run => null` only counts.
- People script: a failed read answers `read_failed` and changes nothing. The brief promises it, no case tests it.
- Both orders with Q189: `tenants.suspended_during` is unchanged by the run.

## Notes

- A deadlock with `inbox_complete` is possible: it holds its queue row and waits for the business row, we hold the business row and want the queue row. Postgres ends one. Docs step 7 covers it ("or a deadlock ... run it again").
- All kept calls get the same `updated_at`, so the booking job reads them again in id order, 200 at a time, and a call that fits no period stops its cursor (`20261226000000_q138_lapsed_minutes.sql`). Booked calls give a difference of 0, so no charge changes. Only a business with more than 200 kept calls that the job had not booked yet could lose bookings. After a normal closing nothing is unbooked.
- An open usage period or an overage waiting for approval is not a refusal. That is fine: the seconds are in `usage_entries`, and a closed subscription is never charged without a person.
- Emptied queue rows get `processed_at = now()` with an old `received_at`. Together with few other events this can raise the "calls arrive late" sign for all businesses for up to 30 minutes.
- `suspended` is not the same as closed: a business paused by staff with no subscription passes every refusal. The check of `user_ids` against the closing note is the guard. Keep that sentence.
- A platform admin can still set the shell back to active (`platform_tenant_set_status`). Nothing personal comes back.

## Checked and found right

- SQL against the schema of all migrations: every column name, type, enum value and check constraint it writes (the slug is 39 characters, the limit is 48), `search_path = ''`, operators, volatility, grants. I saw no parse error, but only the CI run proves it.
- Groups: 53 live tables with a `tenant_id`, 53 names, each once, none extra (compared by a script; the tables of the first scheduling version and `calendar_events` are dropped). Of the seven tables without `tenant_id`, only `tenants` holds data of the business, and it is blanked.
- Delete order against every foreign key, including the keys that set null and the ones that point at their own table. No delete trigger refuses. The update of a kept refused call queues at most one `forget` job, and the function leaves those alone.
- Audit metadata of every writer in the migrations: ids, codes, counts, dates and field names, no address or number.
- Refund states: the six refused ones are right, the other four are final for the jobs. Subscription states are right.
- Another business: conversation ids, agent ids and messaging services are unique across businesses, so no queue row of a neighbour can match.
- Blank calls after the run: the summary fill and the recording jobs skip `recording_state = 'deleted'`, and the repair pass skips a full snapshot.
- Q189: its trigger fires on `status` only, which this function does not write. Its column holds times only, and its file sorts first.

## Not verified

- Nothing was executed: no parse, no test, no timing on a large business, no real concurrent run.
- Whether Phonic accepts a project id in the list call (finding 2).
- The Auth version and log setting of the hosted project (finding 6).
- `supabase/tests/database/061_q190_empty_closed_business.test.sql` appeared during this review and was not read.

Lean: about 3 lines less with findings 2 and 8. Nothing else to cut.
