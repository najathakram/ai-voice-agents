# Amendment Q77 to Q51 Ruling 1 (run 1 + amendment 1, the cap)

Item: Q51 (risk: money, db). Chair: Opus. Nothing was run by the chair; facts read from code at main 70b3d42 and from hunter B round 2, F1 (proved in SQL, rolled back).

**Verdict line:** Option 1, widened by one bound: every unprocessed Phonic inbox row that may carry a call of this business (its own, or one with no business yet) received since the business was created makes the record not complete. `recording.copy` jobs are left out. No cursor change, no facts_key change. Owner boxes: 0.

## The rule as amended
Replaces the "Complete" inbox clause of Ruling 1 (decision.md line 64, "Rows of no business are not counted here") and migration 20261215090000 lines 91-92:

```sql
not exists (select 1 from public.webhook_inbox w
            where w.provider = 'phonic'
              and w.state <> 'processed'
              and w.event_type <> 'recording.copy'
              and (w.tenant_id = p_tenant_id or w.tenant_id is null)
              and w.received_at >= (select t.created_at from public.tenants t where t.id = p_tenant_id))
```
The reconcile cursor clause stays as it is. `v_paid` is no longer used in `first_real_call`; remove it.

## Why
- `inbox_enqueue` / `inbox_enqueue_if_absent` never set `tenant_id`; `inbox_complete` / `inbox_fail` set it only after `resolveAgent` (process.ts:114-117). So the rows the check exists for (never claimed, `agent_lookup_failed`, `unmapped_agent`, `payload_schema_mismatch`, `lease_expired_max_attempts`, `call_not_yet_known` dead after the cap) all have `tenant_id` null.
- Option 2 (resolve the business from the payload) fails on the case that matters most: a dead row's payload is scrubbed to `{event_type, dedupe_key, scrubbed}` (inbox_lanes.sql:117-118 and inbox_claim:40-41), so the agent is gone. Analysis and transfer events name no agent at all. Option 2 would still count every dead orphan against every refund. It adds a second copy of the TypeScript agent lookup in SQL and only makes the pending and failed cases more precise. Rejected.
- The cost of Option 1 is a warning, not a decision. `unknown` only shows "Calls may be missing" to a platform admin who decides anyway, and doubt still goes to the customer (Ruling 1.3). At today's volume a pending row lives at most one minute (`oiee-process-inbox` runs every minute). Dead orphans already raise the `billing_attention` alert (20261215100000:80).
- `recording.copy` is left out: it is queued only after a call row exists (process.ts:204), so it hides no call. Without that line, every call any business takes would flag every open refund until its copy finished. `reconcile.recheck` stays counted, because it is a conversation the reconcile parked before it wrote any call row.
- Lower bound: the business's creation, not payment. Ruling 1.7 counts calls before payment, so a stuck event before payment can block a refund just as much (F1, "Also"). Rows from before the business existed cannot be its calls.
- Reconcile cursor: no change. The cursor moves on enqueue, and every enqueued row now counts until it is processed, so "enqueued but not processed" is covered by the inbox clause.
- facts_key: no change, and no count. When the inbox clause flips completeness while there are no calls to review, `result` flips between `none` and `unknown`, and `result` is already in the key, so the old key fails. Orphan rows are shared by every business, so putting a count in the key would make every open card go stale with traffic from every other business. Known limit: if the card already reads `unknown` because of candidates, a new orphan does not change the key. The admin is already reviewing that case by hand.

## Failing tests (pgTAP `supabase/tests/database/044_q77_refund_orphan_rows.test.sql`; write first and see them fail on 70b3d42)
Setup as hunter B p1.sql: business A has a proposed refund, the window has ended, the cursor is past W, and it has no calls. Baseline: `none`, complete true.
1. `q77_pending_orphan_unknown`: phonic `conversation.ended`, tenant_id null, state pending, received inside the window -> `unknown`, complete false.
2. `q77_failed_orphan_unknown`: same, state failed, last_error `agent_lookup_failed` -> `unknown`.
3. `q77_dead_orphan_unknown`: same, state dead, scrubbed payload, `lease_expired_max_attempts` -> `unknown`.
4. `q77_orphan_before_payment_unknown`: a dead orphan received after A was created but before payment -> `unknown`.
5. `q77_processed_no_effect`: processed rows, both null tenant and tenant A -> `none`.
6. `q77_before_business_no_effect`: an unprocessed orphan received before A's `created_at` -> `none`.
7. `q77_other_business_no_effect`: an unprocessed row with tenant_id = business B -> `none`.
8. `q77_recording_copy_no_effect`: a pending or dead `recording.copy` job with tenant null -> `none`.
9. `q77_stale_key`: take the `none` key, add the orphan from test 3; `billing_approve_refund(R,'proposed',key)` -> false, and the row stays proposed.

## Builder brief (role: builder; ponytail)
1. New migration `supabase/migrations/20261215110000_refund_orphan_rows.sql` (check that the number is free): `create or replace function private.first_real_call(uuid)`, the body of 20261215090000:62-103 with the clause above replacing lines 91-92. Remove `v_paid`. Keep the signature, `security definer`, `search_path ''`, and the grants.
2. Correct the header comment of that function ("no unprocessed Phonic inbox row of this business or of no business, since the business was created; copy jobs excluded").
3. Add the pgTAP file above. Tests 1-4 and 9 must fail on 70b3d42, and 5-8 must pass on both.
4. Update decision.md line 64 to point to this amendment (one line). Do not change any other file and any customer text.
5. Run the database test suite and record the command, exit code and commit.

## Owner test (panel skill, section 6)
Money: this changes no price, refund amount, window or automatic outcome. It only makes the admin card say `unknown` more often, and the admin still decides, with doubt going to the customer. Customer text: none changed. This is a stricter reading of a rule the owner already approved (Ruling 1, "Complete"), not a new rule. **The owner does not need to decide.**
