# Red team: O1 (pricing panel 2026-12-11)

**F1. The D4 promise in the copy is stronger than what the code does.**
Scenario: the plumber pays 599 on day 0. His carrier's conditional forwarding fails (carrier unknown, BLK-04, `factory/BLOCKERS.md:7`). On day 15 he expects his money back, as the headline promised. Two things stand in the way. `first_real_call` returns `unknown` until S8 ships (`s5/decision.md:35,65`), and `unknown` never auto-approves (`:47`). Approval is a platform admin calling an RPC by hand, because the admin buttons are S6 LATER (`:57`). The refund only becomes `proposed` after window plus settle hours. "Live" also means forwarding verified (`:80`), so the fee is charged before anyone knows whether forwarding works on that carrier.
Who notices: the customer, on day 15 or later, and possibly through a chargeback.
Catch: a pre-sale copy check that the copy says "reviewed and refunded within N business days of day 14", with N agreed with the owner. A runbook dry-run of `billing_approve_refund` against stripe-mock. A pre-sale item: confirm the carrier supports busy/no-answer forwarding before Checkout.

**F2. The fee lever is a global plan-row edit and can wipe out margin.**
Scenario: the owner sets `setup_cents = 0` for the founding customer. Checkout pins to the single active row (`s5/decision.md:41`), so any second signup before the row is reverted also pays 0. At Pro the cost is about 284 to 285 against 299 in revenue (`docs/10-economics.md:2,8`; pack section 4). The 599 fee is the whole margin, and onboarding labor and transfer legs are not counted (`:4`).
Bridged transfer (`keep_listening` true) keeps Phonic on the call and adds an outbound PSTN leg, and the full call length counts against the allowance (`s5/decision.md:44,55`). A 20-minute transfer therefore costs us more and uses up 20 of the customer's minutes. If the waiver is done as a $0 Stripe setup Price instead of leaving the line out, the Architect's rule sends the D4 row to `held` and raises an admin alert.
Who notices: the owner at month end, or the admin who gets the false alert.
Catch: in `tests/integration/billing-refund.test.ts`:
- tenant A pays 599, then the row is edited to 0: A's D4 row stays `eligible` (keyed on the recorded line).
- with setup 0, Checkout sends lines `[monthly]`, not `[monthly, setup=0]`.
- tenant B signing while setup is 0 gets `not_offered`.

Also a pre-sale item: revert the plan row right after the founding Checkout. And a usage-page check that labels transferred minutes.

**F3. The public demo line takes concurrency from the paying line and collects real caller data.**
Scenario: the demo number gets posted to a forum. On Starter the account has 10 concurrent calls in total (`docs/10-economics.md:2`, BLK-05 `factory/BLOCKERS.md:8`). Demo calls fill those slots while the paying customer has a burst-pipe caller waiting, and that caller fails. Strangers' voices and transcripts are real caller data. Retention controls are Enterprise-only (BLK-05) and state consent is unresolved (BLK-04). A demo agent that sounds like a real plumber could also take a genuine emergency call or quote a made-up price.
Who notices: the paying customer's caller, then the owner.
Catch, before launch:
- the demo agent runs in a separate Phonic workspace, or has its own concurrency cap.
- a test that the demo tenant's compiled config has no transfer tool, says "this is a demo" in its greeting, and speaks no prices.
- the demo tenant has a short retention period and no billing rows.
