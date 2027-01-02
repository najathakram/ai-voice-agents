VERDICT: PASS

Independent code review of Q190 at 3af4f46e, 2027-01-02. Read only: the source was read and the finished CI run was looked up, nothing was executed here. CI run 53264639202 is on this exact commit and green: pgTAP file 061 ok, close-people.test.ts 11 tests passed.

What this change does: a service role function counts, and on request empties, one suspended business and keeps an anonymous shell. A script then makes its former members anonymous in Supabase Auth. The runbook gets the steps.

No must fix. Findings 1 to 3 are text or order in the runbook, 4 and 5 are missing tests. Findings 1 and 2 should be in before the first real use.

## Should fix

1. **The refusal check comes after the evidence is destroyed** (`docs/09-operations.md`, steps 5 to 7)
   - Failure: step 5 deletes every conversation at Phonic and step 6 the recordings. Both cannot be undone. The first time staff run the count, which answers `refund_open` or `dispute`, is step 7. Step 3 asks staff to look by hand, and the function exists because a hand check can miss something (a dispute on a later charge shows only in its alert). Then the function refuses correctly, but the recordings that prove our side are already gone.
   - Fix: one sentence at the start of step 5: "First run the count of step 7. Go on only when `refused` has no `not_suspended`, `subscription_live`, `refund_open` or `dispute`."

2. **The check of `user_ids` is written after the command it guards** (`docs/09-operations.md`, step 7)
   - Failure: the text is: count, then run, then "Check that `user_ids` are all in the closing note before you run it". Who follows it word for word runs first. This check is the only guard against a wrong business id: a business that staff paused, with no live subscription, passes every refusal.
   - Fix: move that sentence in front of "Then, and this cannot be undone", and add "if one is missing, stop: it may be the wrong business".

3. **Step 9 has a sentence that cannot be followed** (`docs/09-operations.md`, step 9)
   - Failure: "Count again, and run again if it is not 0, on the day the number comes off the agent, because a call can still arrive until then, the bucket folder is empty, and at Phonic every conversation ...". The new text was put into the middle of the old list of checks. "The bucket folder is empty" now reads as a reason and not as a check, so it can be skipped. It is the check that catches a recording copy that was running during step 6.
   - Fix: three checks first (the count is 0, the folder is empty, Phonic answers), then the two exceptions (refund row for 7 days, the day the number comes off) as their own sentences.

4. **No test fails when the locks are removed** (`20270102100000_q190_empty_closed_business.sql:88-109`)
   - Failure: delete lines 89 to 108 and by reading, all 61 assertions still pass, because pgTAP runs in one session. Without the conversation lock a snapshot that is running sees no marker yet, waits on our row, and writes caller number, summary and transcript back after our commit. The later count finds it, so this is not a must fix.
   - Fix: one integration test on the pattern that is already there, `whileDeleteHolds` in `tests/integration/deleted-calls.test.ts:289`: hold the run open in one session, start `apply_call_snapshot` for a call of today, commit, expect null and no transcript. The `40001` branch has no test either.

5. **No test proves that the script does not say `closed` after a failed delete** (`scripts/close-people.mjs:26-27`)
   - Failure: change line 27 to `return "closed"` and every test passes. `auth_failed` appears in no test. The code is right today. The word `closed` is the only proof staff have that the person is anonymous.
   - Fix: let the fake `deleteUser` answer an error once and expect `auth_failed`. About three lines.

## Notes

6. **`inbox_cleared` can be lower than what the run empties** (migration `:178` against `:198-212`). `tenant_open_inbox` looks for a conversation in calls, tool calls and deleted conversations. The run first adds the open rows' own conversations to `deleted_conversations`, and the update then asks again. Example: `conversation.ended:X` and `conversation.analysis:X` both wait and X has no call yet. The analysis row names no agent, so the count says 1 and the run empties 2. The same holds for a conversation known only from an intent, job, visit or alert. Nothing wrong is emptied and nothing is missed: only the answer and the audit number are too low. Smallest fix if wanted: take the number from the update (`get diagnostics`).
7. **Only one of six live subscription states is tested** (`061:443`, `incomplete`). Adding `past_due` or `unpaid` to the allowed list at migration `:121` would pass. The refund states have a loop (case 20), the same loop would do here.
8. **`ran` is true on a second run that did nothing** (`:191` with `:193`). Harmless, staff read `total`.
9. **The last line of the code map changelog was removed** (`.claude/code-map/CHANGELOG.md`, "Older entries: git log"). It went together with the oldest entry. Put it back.
10. **Factors are not checked in case 17**, and the script comment says they go. Sessions, identities, email, name and sign-in are checked.
11. **`not_found` is also the answer when Auth is down** (`close-people.mjs:24`). It refuses, so it is safe, but the word points staff to a wrong id.

## Mutations (judged by reading, none was run)

| One line changed | Caught by |
|---|---|
| delete without the tenant filter (`:215`, `:224`) | case 12 |
| one source removed from the remembered conversations (`:200-206`) | case 9, each source has its own id |
| agent id, payload tenant, deleted or provider condition removed in the queue search | cases 3 and 10 |
| `forget` condition removed (`:50`) | cases 3 and 10 |
| usage or refund condition removed from the kept calls | the run itself fails on a foreign key |
| unbooked condition, or its start date, status or length test removed | cases 7 and 22 |
| the refusal test removed from the early return (`:193`) | cases 4, 19, 21 |
| `p_run is not true` changed to `not p_run` | case 24 alone would miss it (the answer is the same), the snapshot of case 3 right after it catches it |
| alert part of the dispute check removed | case 19 |
| status, `signed_up_by` or agent id cleared | case 11 |
| one table forgotten in the list | case 1 |
| hard delete in place of soft delete | the last test of close-people.test.ts |
| member, admin, trace or failed read check removed from the script | cases 17 and 18 |
| locks or the `40001` check removed | **nothing** (finding 4) |
| error of `deleteUser` ignored | **nothing** (finding 5) |

The 24 cases each have an assertion that can fail. The preconditions at `061:229-244` stop the main wrong reasons for a pass: every table has a row, no conversation is remembered yet, a late snapshot would have made a call, and the kept calls hold every field that must go blank. Case 9 sends no agent id, which changes nothing: the marker is read before the agent is used.

## Checked and found right

- Delete order against the foreign keys, including the ones that point at their own table. No delete trigger refuses. Alerts written by the update of the kept calls would be removed afterwards, because `notification_events` goes later.
- Kept calls are a superset of what `usage_book_calls` can book (Q138 version), and disposition, start, length and status stay, so the amounts do not change.
- The key of the dispute alert (`alert:dispute_opened:`, written with the business id) matches `notifier.ts` and `events.ts`.
- Dead and finished queue rows hold no payload (`inbox_complete`, `inbox_fail`, `inbox_claim`).
- The holding line keeps working on the emptied shell: it needs the agent row, the status and the Phonic agent id only.
- Every way to become a member (invitation, sign-up) writes an audit row with that person as actor, so `not_of_business` does not block a real member.
- Argument names in the runbook match the function and the script. `membership.removed` carries the user id, as step 1 says. The refund notice runs for 7 days (`refund.ts:92`).
- Lean: nothing to cut. No unused option.

## The spec review, point by point

I opened `spec-review.md` in the same batch as my last source reads, after reading the migration, script, tests and runbook but before I had written my findings down. Findings 1 to 5 are not in it.

| Point | State |
|---|---|
| 1 dispute on a renewal | fixed, cases 19 and 5 |
| 2 project name | fixed, case 11 |
| 3 leftover race | brief, comment and the 10 minutes are in |
| 4 rows that come back | `ops_status` untouched, the refund row is in step 9 |
| 5 calls after the run | in step 9, but in the sentence of finding 3 |
| 6 address in the Auth log | in the brief and step 8. Still open: how to clear it is not decided |
| 7 any user id | fixed, trace and `getUserById`, case 18 |
| 8 unread STOP | fixed, case 21 |
| Missing cases | all added, except "both orders with Q189". By reading: the Q189 trigger fires on `status` only, which this function does not write, and its file sorts before this one. Merge Q189 first, or its migration is older than one already applied |

## Could not verify

- Timing on a large business, and any real concurrent run.
- What the hosted Supabase Auth version writes into its own log, and whether a Google identity is cleared. Case 17 uses a password user on the local version. This has to be settled on staging before the first real use.
- Whether the log query of step 8 can ever answer 0 for a person who has signed in: sign-ins are logged there too, as far as I know. If not, step 8 always stops at the lead.
- Whether Phonic keeps anything under the agent's own name.
