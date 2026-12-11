
## Cross answer: Business

I concede the objection in part. Two monthly human steps with no admin UI is the RouteFlow failure.

1. Overage: yes, take "off until the owner turns it on (config)", with meter and 80/100 alerts always on, and the Billing page showing the overage figure as "not charged". Cost: unbilled overage if nobody turns it on. At one customer on 1,000 minutes that is small and visible in the meter, and the figure is kept, so it can be billed later as billed_late. I withdraw "reviewed for 2 to 3 cycles".

2. Refund: yes to automatic proposal plus a day-14 alert to a platform admin. Auto-approve after N=3 days (day 17) only when our records show no completed call at all after paid_at from a non-member caller. If any such call exists, or the real-call test says unknown, it stays proposed and alerts daily; never an automatic refund. Cost: we may refund a $599 setup fee to a customer who was live but unverified. That is bounded to one payment, one refund per payment, and it keeps the trust promise. A forgotten approval is the worse loss.

## Cross answer: User

Objection accepted: "refund on its way" for `proposed` claims more than the code knows. The owner sees only what the row proves:
- eligible: "If no real customer call is answered for you by {window_end}, we refund your {setup_fee} setup fee." (OWNER)
- ended_live: "Your first real customer call came in on {date}, so the setup fee refund no longer applies."
- proposed and approved: "Your 14 days ended on {window_end}. We are reviewing your setup fee refund and will email you." No amount promised, no date.
- submitted: "We sent a {amount} refund on {date}. Your bank shows it when it clears." (Stripe has accepted the request.)
- succeeded: "We refunded your {amount} setup fee on {date}."
- failed: same text as proposed. We fix it and the owner is not asked to do anything. The platform admin is alerted.
- canceled (a person declined): "Your setup fee refund was not approved. Contact us at {support}." Never left blank.

Must have in S5: Billing is hidden from manager and staff. This is a check inside the Billing page plus an owner flag on the one NAV_ITEMS entry, not a role-aware nav framework. The payment-failed and grace message lives on the Billing page and in the S4 email.
LATER (S6 row): the shared banner slot in the app layout, built once for payment and D3 pause.

## Cross answer: Bug

A person approving sees the figure we computed. So any rule that computes that figure is a MUST. Ranked:

**MUST for S5**
1. Refund amount. stripe-facts.md says nothing on line discounts or net amounts, so that is UNVERIFIED. Taking the lesser of the setup line and (amount_captured minus amount_refunded) is not enough. Example: a 50% coupon on the setup line means 29950 + 29900 = 59850 captured, and the refund would be 59850. So for S5: Checkout takes no coupons or promotion codes (one guard plus a test). Then the lesser-of rule is the backstop, and any refund already on the PaymentIntent stops the job.
2. Look up existing refunds on the PaymentIntent before any create (L-027). Even in approve mode, the job does the retry.
3. The real-call predicate counts calls under any earlier subscription (the re-subscribe case).
4. One rounding function in integer cents, shared by the page and the charge. Skip calls with a null duration. An adjustment never edits a closed period.
5. The tenant comes only from billing_customers. stripe_customer_id is unique. Billing never writes tenants.status.
6. Catch a second checkout.session.completed for the same tenant.

**LATER rows**
- Fence token: hand it to P14. Every money effect is keyed and compare-and-set, so a second apply does nothing. The process.ts dispatch still lands in brief A.
- Lease sizing, keeping dedupe_key on scrub, the transferred-call wording (P15 fixture).

**Overage:** charging in arrears is safer. It means one pending invoice item, keyed `overage:<period_id>`, created at period close. It removes the draft versus billed_late fork, which was two create paths. It does not remove the risk after the 24 h key expires, so keep list-by-metadata before create. Invoice-item behaviour is UNVERIFIED (no register row). If the row is missing, ship display and alerts now and leave the charge off.

## Cross answer (Architect seat)

(1) Accepted. Bill overage in arrears as a pending invoice item (customer plus subscription, no invoice) created by the billing job at period close plus `settle_hours`. Key it `overage:<period_id>`, put the same id in metadata, and list before create (L-027). No draft race, no double bill; the cost is one period of lag. "Pending items attach to the next subscription invoice" still needs a register row. A final period after cancellation goes to the platform admin's approve path, never an automatic charge.

(2) Accepted. As built, brief C would be a plaster. S5 ships the eligibility row, `window_ends_at`, the settle window, dry_run and approve, and a seam: `private.first_real_call(p_tenant)` returns `unknown`. S8 fills in the body with `phone_numbers` and `forwarding_verified_at`, so the `0200_billing_go_live` migration moves to S8.

Bug seat items, all accepted:
- Refund the recorded setup line net of discounts, plus its tax.
- Block the refund if `amount_refunded > 0`.
- One eligibility row per tenant, ever (unique `tenant_id`), so re-subscribing after going live never reopens the window.
- List before create for refunds and overage items.
- Stripe rows claim in batches of 5 or fewer under the 60 s lease, sized to the slowest re-fetch chain.

Three 6 h briefs no longer fit; four:
- A: inbox dispatch, fence token, adapter, webhook, subscription (6 h)
- B: checkout, portal, Billing page (4 h)
- C: usage ledger, alerts, pending-item overage (5 h)
- D: D4 row, seam, approve path (3 h)

Total about 18 h.
