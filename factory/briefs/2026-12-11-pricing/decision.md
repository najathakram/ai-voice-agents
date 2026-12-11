# Launch pricing and pre-launch feature gaps: panel decision 2026-12-11 @ 6af5619 (tier: Full, type: Website, pricing, onboarding 10/15/25/40/10)

Item: pricing (follows S5 M1 and P29 market scan). Risk class: money. Run: run (first). Wall clock: about 35 min from pack to ruling (target 45 set by the lead, cap 240).
Inputs: `pack.md`, `seat-architect.json`, `seat-bug.json`, `seat-user.json`, `seat-business.json`, the Bug seat's cross answer (recorded under Dissent), `red-team.md`.

**THIS IS A RECOMMENDATION FOR THE OWNER. Prices, fees, trials and customer-facing promises are money and are the owner's decision (architect-panel section 6; `owner-money-answers.md:3`). Nothing below changes a price until the owner says yes.**

Verdict line: O1. Keep the accepted price (599 setup, 299 a month, 1,000 minutes, 0.25 a minute over, overage charging off). Sell the risk away instead of cutting the price: lead with the setup fee refund, add a demo line, and check the carrier before taking payment. The owner gets one config lever: lower the setup fee to 299 for the first customer only. Also: a small S5 addendum fixing three latent bugs, and live transfer to one approved number added to the 3-day scope with a loop guard and a follow-up on every transfer. Owner boxes: 5.

## Recommended pricing (for the owner)

| Item | Recommended | Why (competitors.md rows) |
|---|---|---|
| Setup fee (list) | **599 USD**, sold as done-for-you onboarding (forwarding, price list, calendar, Spanish review) | We are the only vendor with a published fee (`competitors.md:56`), but the only priced done-for-you offer starts at 1,500 (Dialzara, `:13`). At Phonic Pro one customer costs about 284 to 285 a month against 299 (`docs/10-economics.md:2,8`; pack section 4), so the fee carries the first customer's margin. |
| Founding-customer lever | **Optional, owner's call per deal: 299 setup for customer one only, plan row reverted right after that Checkout.** Not 0. | Matches the scan's "drop or credit for the first customers" advice (`:75`) and keeps the D4 refund meaningful. At 0, customer one runs at a loss on Pro (`economics:8`). |
| Monthly | **299 USD** | 0.30 per included minute against an AI-first median of about 0.45 (`:38,:52`). Cheaper than Dialzara Elite 349/1,000 (`:13,:39`) and Sameday 789/1,000 (`:16,:43`). We do not chase Rosie 149/1,000 (`:12,:35`) on price (`:74`). |
| Included minutes | **1,000** | Same volume as Rosie Scale, Dialzara Elite, Sameday Scale (`:12,:13,:16`). Usage is unmeasured (`economics:13`), so no change until real data arrives. |
| Overage | **0.25 USD a minute, charging OFF** until the owner turns it on (owner M3) | Lowest published except Frontdesk partner (`:55`). Variable cost about 0.073 a minute (pack section 4). |
| Free trial | **None.** A public demo line on a synthetic demo business instead | Most rivals give 7 to 14 days (`:12-15,:26`). Goodcall uses a free demo agent (`:11`). A trial spends our onboarding labor before any payment and needs about +600 to +900 lines on the money path (Bug and Architect seats). |
| Entry tier | **None** | 149/400 would still cost more than Rosie 49, Dialzara 29/99 and Frontdesk 99 (`:12-14`), and runs below cost on Pro (`economics:8`). Plan switching is LATER (`s5/decision.md:66`). |
| Guarantee | **"Live in 14 days or your setup fee back"**, worded to match D4 exactly (box P4) | D4 is already accepted (`owner-money-answers.md:14`). Smith.ai's 30-day money back is the closest rival promise (`:22`). |

Re-check every competitor figure before quoting it to a customer (`competitors.md:3,82-86`).

## Options and scores

Weights: Website, pricing, onboarding row (Architect 10, Bug 15, User 25, Business 40, Red 10). The lead asked the Bug seat to weigh S5 code cost; that cost is inside its scores. The red team does not score, so the chair scored it from `red-team.md`: O1 holds if its F1 to F3 catches land (3); O0 keeps the F1 copy gap and the setup-0 trap (1); O2 and O3 add new money-path code before customer one (1).

| Option | Architect | Bug | User | Business | Red | Weighted (0.10A+0.15B+0.25U+0.40Bz+0.10R) |
|---|---|---|---|---|---|---|
| O0 keep everything | 2 | 2 | 2 | 1 | 1 | 0.20+0.30+0.50+0.40+0.10 = 1.50 |
| O1 keep price, remove the risk | 4 | 3 | 4 | 4 | 3 | 0.40+0.45+1.00+1.60+0.30 = **3.75** |
| O2 no fee, 14-day trial | 1 | 1 | 1 | 1 | 1 | 1.00 |
| O3 entry tier plus current plan | 1 | 1 | 1 | 1 | 1 | 1.00 |

Vetoes: none raised. All four seats picked O1.

## Decision

**Chosen: O1, amended by the cross round and the red team.**

1. **Prices: no change.** The `billing_plans` row keeps the accepted values (`s5/decision.md:28`). The founding lever is a config change plus a new test-mode Stripe Price for 299. Checkout refuses a Price that does not match the row (`:41`), so both change together. It is a pre-sale runbook step: change the row, run the founding Checkout, revert the row the same day (red F2).
2. **Sell the risk away (no code).**
   - **Carrier check before payment (red F1).** Confirm before Checkout that the business's carrier supports conditional busy/no-answer forwarding (BLK-04, `factory/BLOCKERS.md:7`). Ideally run one forwarded test call to a staging DID. The fee is never taken from a business that cannot go live.
   - **Guarantee copy (box P4).** Name the human review and a time ("reviewed and refunded within N business days after day 14"). Never say "automatic": `unknown` never auto-approves until S8 (`s5/decision.md:47`), and approval is a manual RPC call until S6 (`:57`).
   - **A demo line (box P3).** Its own Phonic workspace or account, not the paying workspace: Starter allows 10 concurrent calls (BLK-05, `factory/BLOCKERS.md:8`), and a per-agent cap is not in the verified contract (red F3). The greeting says it is a demo for a made-up business. No prices are spoken, no transfer tool, short retention, no billing rows. Blocked on BLK-02. About 20 lines of seed and config plus a runbook.
3. **S5 addendum (brief below).**
   - D4 routing keys on the setup line that Checkout actually sent, recorded on our row, never on the plan row active now.
   - Plus two latent bugs the Bug seat found that hit every option: a returning tenant's first payment collides with `setup_fee_refunds.tenant_id unique` and dead-letters, and nothing enforces a single active plan.
   - Same files as S5-A (migration, RPC, pgTAP, checkout). About +60 lines plus tests.
4. **Feature gap promoted into the 3-day scope: live transfer to ONE approved number** (UC07 `docs/15-use-cases.md:12`, SRS-08 P0 `docs/13-srs.md:13`, FR10 handoff `docs/01-product.md:18`). Reason: transfer is already P0, not a new feature. A trades caller with an emergency needs a person, and the loop guard must exist from the start. The Architect's shape plus the Bug seat's cross conditions:
   - **Destination:** a fixed E.164 number only, never `phone_number: null`, because the agent would pick one at runtime and CLAUDE.md forbids transfer to an arbitrary number.
   - **Call settings:** bridged (`keep_listening: true`, `use_agent_phone_number: true`; no REFER, no Twilio beta, `provider-contracts.md:231-234`), `detect_voicemail: true`, no answer -> `return_to_assistant`. Never `keep_retrying`.
   - **One validator** in `src/modules/receptionist/transfer.ts`, called when the destination is saved AND at publish compile. It rejects any number in `phone_numbers` (all oiee DIDs, all tenants) and the tenant's forwarded business line (`docs/01-product.md:24`).
   - **A follow-up on every transfer.** Any call with a transfer attempt or a `conversation.transferred` event gets `follow_up_status = needs_action`, with need `transfer_check`, until a person closes it. S4 already alerts on `transfer_check` (`s4/decision.md:36`). This is the backend form of the Bug seat's "callback on every attempt". Phonic's built-in transfer is sync and runs no code of ours before it fires, so a pre-transfer write would depend on the prompt alone.
   - **Loop alert at ingest:** a call whose caller number is any oiee DID alerts a platform admin (with `use_agent_phone_number: true`, a looped leg shows our DID).
   - **Wording:** the agent and every website line say "transfer" or "live transfer", never "warm" (no spoken introduction is verified) and never "connected" until outcomes are verified.
   - **Gate:** the validator, the follow-up rule and the loop alert are built now on fixtures. The tool entry in the compiled config ships with S3 L4 (BLK-02). Live use only after a real test call covering busy, no answer, voicemail and reject.
   - About +200 lines with tests.
5. **Not promoted:**
   - Free trial: see the pricing table.
   - Zapier, API, CRM: FR13 is P1 (`docs/01-product.md:21`), and the S6 B5 calls CSV export answers the objection for customer one (`s6/decision.md:65`).
   - Jobber or ServiceTitan booking: in no doc or slice, a per-vendor adapter, and our pitch is "no software switch" (`competitors.md:76`).
   - More languages: Spanish is included (`owner-money-answers.md:10`), and each new language needs a fluent reviewer.
   - Native owner app: the S8 installable app is specced. The responsive portal is P0.
   - Outbound and web chat: out of scope.

**Rejected:**
- O0: leaves the setup-0 trap (`s5/decision.md:43`) and puts no refund promise in front of the buyer.
- O2: makes the D4 machinery dead code, needs trial-end routing gating that S5 does not have (`:40,:57`), would bill trial usage through arrears overage (`:46`), and spends onboarding labor before payment. About +600 to +900 lines on the money path.
- O3: Checkout's lookup of "the active plan row" becomes ambiguous (`:41`). There is no plan switching (`:42,:66`). The tier is below cost on Pro and still not the cheapest.

**Bundled (same files only):** the two latent S5 bugs above (returning-tenant unique collision; single active plan). Both are in S5-A's migration and RPC.

**Accepted risks:**
- Some trades owners will choose a 7-day-free rival. The demo line and the refund reduce this but do not remove it.
- A bridged transfer meters the human conversation against the customer's minutes and our Phonic cost. Transfer legs are outside the cost model (`economics:4`, `s5/decision.md:44`). See box P5.
- A forwarded mobile that loops back through the business line cannot be caught statically. Covered by an onboarding checklist line plus the DID-caller alert.
- Every claim waits for proof: the guarantee copy ships with S5, and transfer and demo copy ship after a real call (BLK-02).

**LATER:**
- Per-tenant founding price through the `billing_plans.code` seam, and a second plan with switching (`s5/decision.md:66`).
- A trial revisited after 3 months of real utilization (`economics:13`).
- Webhook or Zapier export behind the existing outbox.
- Warm transfer with a spoken introduction, if Phonic documents it.
- Re-run this panel's pricing check once five customers have a month of usage.

## Design Gate

| Variation | Ruling | Where |
|---|---|---|
| Setup fee amount, including a founding price | BUILD NOW as config (exists) | `billing_plans` row plus the test-mode Stripe Price |
| No setup fee | BUILD NOW (addendum): `not_offered` keyed on the recorded Checkout lines | S5-A RPC `billing_record_first_payment` |
| Per-tenant price, second plan, plan switching | SEAM NOW (`code`), LATER | `billing_plans.code` |
| Free trial | LATER (`trialing` already never counts as paying) | none |
| Transfer destination | BUILD NOW: one fixed number, validated at save and at compile | `src/modules/receptionist/transfer.ts` + S3 `transfer_destinations` |
| Warm transfer (spoken introduction) | LATER (not in the verified contract) | none |

Pass: no amount in code; no table replaced by a planned version; one home per rule.

## Owner boxes (money or customer-facing; recommendation first)

1. **P1 Launch price.** Recommended: keep 599 / 299 / 1,000 / 0.25 (overage off). Alternatives: drop the setup fee for everyone (faster sale per `competitors.md:56`; at Pro customer one then runs at a loss, `economics:8`); add a 14-day trial (market parity, `:12-15`; about +600 to +900 lines and unpaid onboarding labor).
2. **P2 Founding-customer lever.** Recommended: allowed for customer one only, at 299 setup (300 less, D4 still meaningful), plan row reverted the same day. Alternatives: 0 (needs the addendum; no refund promise to sell); no lever (simplest; may lose the first sale).
3. **P3 Demo line spend.** Recommended: yes, after BLK-02. It needs its own Phonic workspace or account, one DID (about 1.15 a month) and Phonic minutes (about 0.07 each, `economics:2`), with a monthly spending cap you set. Alternative: no demo; sell with a recorded sample call (zero spend, weaker proof).
4. **P4 Guarantee wording.** Recommended: "Live in 14 days or your setup fee back. If you are not taking calls through oiee 14 days after you pay, we review and refund your setup fee within N business days." N is yours; 5 is suggested. Alternative: "within 30 days" (safer before S6 ships the admin button; weaker). Never "automatic".
5. **P5 Transferred minutes.** Recommended: the whole call counts toward the 1,000 minutes, as M2 already rules (`owner-money-answers.md:13`), and the usage page labels transferred minutes. Alternative: exclude the transferred part (friendlier; we pay the leg; the split is not in the webhook today, so it needs code).

Non-money questions the chair decided:
- The O1 shape and the transfer settings and validator.
- The follow-up rule on transfers and the DID-caller alert.
- The demo isolation rules.
- The carrier check before Checkout.
- The S5 addendum and its bundled fixes.
- No "warm" wording.
- The LATER rows.

## Dissent

- **Bug (cross round, accepted with conditions):** wanted callback-only until outcomes were verified. It accepted transfer with the follow-up-on-every-transfer and DID-caller-alert conditions, both adopted. It still asks that the owner be told transfers meter human talk time (box P5).
- **Business:** would credit the fee against month 3 as an alternative lever. Chair: a credit is a Stripe balance or coupon, which S5 rules out (`s5/decision.md:84`); lowering to 299 is config only.
- **User:** the buyer still sees 599 at checkout next to "7 days free, no card"; prefers that the refund lands without waiting on a person. Chair: correct, and that wait is accepted until S8. The copy names the review and its time limit.
- **Architect:** the setup-0 lever is global, not per tenant. Accepted for customer one; per tenant is LATER through `code`.
- **Red team:** a per-agent concurrency cap on Phonic is unverified. Chair: require a separate workspace or account for the demo.

## Failing tests (file, name, today's wrong value -> right value)

S5 addendum (each is red against the S5-A design as written):
- `tests/unit/billing-refund.test.ts` :: "no setup line and Checkout recorded setup 0 -> not_offered, no alert" :: held, 1 alert -> not_offered, 0 alerts.
- `tests/unit/billing-refund.test.ts` :: "plan set to setup 0 after the session; invoice has a 59900 setup line -> eligible" :: not_offered -> eligible.
- `tests/unit/billing-refund.test.ts` :: "Checkout recorded setup > 0 but the invoice has no setup line -> held" :: (keeps red F1 of S5) -> held, 1 alert.
- `tests/unit/billing-checkout.test.ts` :: "setup_cents 0 sends lines [monthly] and retrieves no setup Price" :: [monthly, setup] -> [monthly].
- `tests/unit/billing-checkout.test.ts` :: "founding Price 29900 matches a row with setup_cents 29900; a stale 59900 Price is refused" :: n/a -> refused.
- `supabase/tests/database/050_billing.test.sql` :: "returning tenant first payment books; D4 rows stay 1" :: unique violation -> payment recorded, 1 D4 row.
- `supabase/tests/database/050_billing.test.sql` :: "a second active billing_plans row is rejected" :: inserted -> unique violation.
- `tests/integration/billing-refund.test.ts` :: "tenant A paid 599, row then edited to 0: A stays eligible; tenant B signing while 0 gets not_offered" :: A not_offered -> A eligible, B not_offered.

Transfer (S3 row L7):
- `tests/unit/transfer-destination.test.ts` :: "a destination equal to any oiee DID (any tenant) or the tenant's forwarded business number is rejected at save and at compile" :: accepted -> rejected.
- `tests/unit/transfer-destination.test.ts` :: "compiled transfer tool has a fixed E.164, keep_listening true, use_agent_phone_number true, detect_voicemail true, no keep_retrying" :: n/a -> exact params.
- `tests/unit/calls-transfer-followup.test.ts` :: "a call with a transfer attempt or conversation.transferred and no outcome gets needs_action transfer_check" :: 0 open follow-ups -> 1.
- `tests/integration/calls-loop-alert.test.ts` :: "an inbound call whose caller number is an oiee DID raises one platform alert" :: 0 alerts -> 1.
- `tests/unit/demo-tenant.test.ts` (with the demo seed) :: "demo config greets as a demo, has no transfer tool, no pricing rules, no billing rows" :: n/a -> true.

## Builder briefs

### Brief S5-A addendum: setup fee routing and two latent fixes (about 1.5 h, inside S5-A)
role: builder
Item S5-A addendum, decision `factory/briefs/2026-12-11-pricing/decision.md` (with `factory/briefs/2026-12-11-s5/decision.md`).
- Files: `supabase/migrations/20261212000100_billing.sql`, `supabase/tests/database/050_billing.test.sql`, `src/modules/billing/checkout.ts`, `tests/unit/billing-checkout.test.ts`, `tests/unit/billing-refund.test.ts`, `tests/integration/billing-refund.test.ts`.
- **Checkout:** when the plan row's `setup_cents = 0`, send only the monthly line and retrieve no setup Price. Record on the Checkout or subscription row the setup cents that Checkout sent (`checkout_setup_cents`).
- **`billing_record_first_payment` cases:**
  - Recorded setup 0 and no setup line -> D4 row `not_offered`, no alert.
  - Recorded setup > 0 and no setup line -> `held` with `setup_line_missing` (unchanged).
  - Recorded setup 0 but a setup line is present -> `held` with `setup_mismatch`.
  - A tenant that already has a D4 row -> record the payment and leave the existing D4 row untouched (no insert, no error).
- **Plans:** partial unique index so at most one `billing_plans` row has `active = true`.
- No amount in TypeScript. Expected diff about +60 plus tests. Do not change the design; a blocker goes to the lead.

### Brief S3-L7: live transfer to one approved number (about 4 h; validator, follow-up and alert now on fixtures; the tool entry ships with L4)
role: builder
Item S3-L7, decision `factory/briefs/2026-12-11-pricing/decision.md` (with `factory/briefs/2026-12-11-s3/decision.md`).
- Files: `src/modules/receptionist/transfer.ts` (the validator: fixed E.164; not in `phone_numbers` for any tenant; not the tenant's forwarded business number), its call sites at destination save and in the compile step, `src/modules/calls/process.ts` or the ingest normalizer (transfer attempt or `conversation.transferred` -> `follow_up_status = needs_action`, need `transfer_check`; caller number in `phone_numbers` -> platform alert), and the tests listed above.
- Record `built_in_transfer_to_phone_number` and its fields in `factory/contract-register.csv` with `provider-contracts.md:231-235` before coding.
- The agent's fixed lines say "transfer you" and never "connected".
- Live use waits for a real test call covering busy, no answer, voicemail and reject (BLK-02); results go to EVIDENCE as live only from that call.
- Expected diff about +200. Do not change the design; a blocker goes to the lead.

### Ops (no code, after BLK-02 and the owner's P3 yes): demo line runbook
- Separate Phonic workspace or account, a synthetic demo tenant seeded through the normal S3 path, demo greeting, no prices, no transfer tool, short retention, a spending cap.
- One test call recorded before the number is published.
