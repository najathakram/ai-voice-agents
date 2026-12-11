# Re-check of the S5 fix round (independent Opus, read only; saved by the lead from the reviewer's hand-back)

**Verdict: PASS WITH FIXES** (0 blockers, 2 majors, 5 minors). Static evidence only; no tests run by the reviewer.
No path refunds or charges a wrong amount or twice; no cross-tenant access.

## Prior items (review-full.md)
- Major 1 fixed: `$$` quoting, `used_seconds = 60001` (1,001 minutes, 1 over, 25 cents), plan count matches assertions.
- Major 2 fixed: approve from failed clears `stripe_refund_id`; a failed or canceled refund is never adopted while the
  stored id is null; a different refund id never moves the row; TS adopts only live refunds, key `d4:<id>:<dead count>`.
- Major 3 partial: SQL `billing_release_hold` correct with pgTAP, but the TS submit step re-holds a released row (N1).
- Major 4 fixed (table, RPC, notifier records non-sent results, both jobs report `undelivered_alerts`), undermined by N2 and n2.
- Major 5 accepted seam (S4 role filter); `audienceFor` ready to pass.
- Major 6, m1, m2, m4, m5, m6, m7, m8, m9 fixed. m3 partial: grace-end alert built; day 3 and day 6 reminders not built.

## New findings
- N1 (major): `stepSubmit` re-holds a row released by an admin (`setup_line_cents` null or not equal to the admin amount).
  Fix: mark admin-released amounts and submit them, keeping the live charge checks. Unit test.
- N2 (major): alert dedupe keys are per subject, not per episode (`billing_job_stale`, `refund_failed:<row>`,
  `refund_held:<row>`, `lapsed:<sub>`), so a second occurrence is dropped silently. Fix: key names the episode. Tests.
- n1 (minor): crash after create plus a fast refund failure gives an automatic second refund (one live at a time; money safe).
  Fix: an `attempt` number on the row.
- n2 (minor): `billing_alerts.delivered_at` never set; RPC error ignored in `recordUndelivered`.
- n3 (minor): `billing_release_hold` keeps a stale `stripe_refund_id` (latent).
- n4 (minor): no pgTAP close with `p_next_state` null (the production path).
- n5 (minor): `realCallDefinition` states S8 rules; "will email you" has no sender until S4.

## Lead disposition
N1, N2, n2, n3, n4, n5 fixed in the last fix round (lead SQL: `amount_source`, release clears the refund id,
`billing_alert_mark_delivered`, pgTAP 125; builders: TS). n1 and the m3 reminders are LATER rows in decision.md.

## Final confirm (same reviewer, after the last fix round)
**PASS WITH FIXES, no blocker or major open.** N1, N2, n2, n3, n4, n5 confirmed fixed. Remaining minors, LATER:
- One refund failure or one lapse can alert twice (webhook key and job key differ); `cycle_<period start>` re-alerts each renewal while unpaid.
- Tenantless alerts (`billing_job_stale`, `stripe_inbox_dead`) cannot be marked delivered; no admin acknowledge RPC yet (S6 admin UI).
- `billing_release_hold` caps at the charge, not the setup fee (box M5 says setup fee only); a person states the amount. Candidate: cap at `checkout_setup_cents` plus its tax.
