# Evidence pack: launch pricing and pre-launch feature gaps (2026-12-11, pinned 6af5619 on feat/product-build)

Tier: Full (risk class money; the lead asked for Full). Run: run (first; PANEL-LOG has no pricing line). Chair: Opus @high.
Every claim carries `path:line`. Seats verify a claim only by reading the cited line; nobody re-researches vendors.

## 1. The question (lead's words)

Keep the accepted pricing (O0) or change it: drop or lower the setup fee, add a free trial, an entry tier, different included minutes? Which feature gaps matter before the first paying customer? Business seat weighs sale speed and margin; Bug seat weighs S5 code cost (amounts are configuration, a trial or second plan is not); every price claim cites competitors.md rows. Prices are money: the panel recommends, the owner decides.

## 2. What the owner already accepted

- S5 M1: one plan, 599 USD setup, 299 USD a month with 1,000 minutes, 0.25 USD a minute over, test mode only, marked proposed (`factory/briefs/2026-12-11-owner-money-answers.md:12`).
- M2 to M4: completed calls, seconds summed per period, rounded up once; overage charging OFF until the owner turns it on; alerts 80/100; 7 grace days (`owner-money-answers.md:13`).
- M5 to M8 (D4): refund the setup fee plus its tax if not live in 14 x 24 h from payment; system proposes, a platform admin approves; one setup fee and one window per business, ever (`owner-money-answers.md:14`).
- Spanish included at no price change (`owner-money-answers.md:10`); texting registration absorbed by us for now (`owner-money-answers.md:8`).

## 3. What the S5 build makes configuration and what it does not

- Config (one `billing_plans` row): `monthly_cents`, `setup_cents`, `allowance_minutes`, `overage_cents_per_minute`, thresholds, grace, windows, modes, `second_setup_fee` (`factory/briefs/2026-12-11-s5/decision.md:28`). "No amount appears in TypeScript" (same line).
- Already tested: "a plan with setup 0 and overage_mode off yields no setup line and no overage item" (`s5/decision.md:97`).
- BUT: a first payment with no setup line creates the D4 row in state `held` with reason `setup_line_missing` and alerts a platform admin (`s5/decision.md:43`). State `not_offered` exists in the enum (`s5/decision.md:34`) but no rule routes a plan with `setup_cents = 0` to it. So setting the setup fee to 0 by config alone raises a false alert and a held refund row on every signup.
- Checkout: one choke point, `mode=subscription`, lines [monthly, setup], refuses unless the Price amount and currency equal "the active plan row"; NO discounts, `allow_promotion_codes=false` (`s5/decision.md:41`). One active plan is assumed; there is no per-tenant plan choice.
- `trialing` never counts as paying (`s5/decision.md:40`); no trial parameter is sent, and the D4 window opens from the recorded first payment (`s5/decision.md:43,47`).
- Second plan, plan switching, add-ons: SEAM NOW (`billing_plans.code`), LATER (`s5/decision.md:66`). Coupons: ruled out (`s5/decision.md:84`).
- S5 M1 alternative already noted: "waive or lower the setup fee for the first customer (easier close, $599 less, D4 then has nothing to refund)" (`s5/decision.md:75`).

## 4. Cost basis (`docs/10-economics.md`)

- Phonic Starter 0.07 USD/min, $30 monthly credits, "described for building/testing"; Pro 0.065 USD/min with a 200 USD monthly minimum (`docs/10-economics.md:2`). Twilio SIP 0.0034/min, DID 1.15/month; Supabase Pro 25, Vercel Pro 20+ (`:2`).
- Formula: voice + 0.0034*M + 1.15*clients + 60 shared + 10*clients + 3.5% payment fees + 0.30 per subscription (`:4`).
- One client, 600 min: 126 USD on Starter, 284 USD on Pro, revenue 299 (`:7-8`). Five clients: 380 cost on 1,495 revenue (`:9`).
- Chair arithmetic from `:4` (not in the doc): one client using all 1,000 minutes costs about 155 USD on Starter (70 + 3.40 + 1.15 + 60 + 10 + 10.47 + 0.30) and about 285 USD on Pro (200 minimum + the same fixed lines). Variable cost per minute about 0.073 (0.07 + 0.0034), so 0.25 overage keeps about 0.18 a minute.
- Excluded from the doc: transfer legs, taxes, development, support labor, onboarding labor (`:4`). Onboarding labor for a managed setup (forwarding, price list, calendar, Spanish review) is not measured anywhere.
- "Review actual utilization and support costs before final price" (`:13`).

## 5. Market facts (`factory/briefs/2026-12-11-market/competitors.md`, read 2026-12-11)

Rows (line = table row):
- Setup fee: we are the only vendor with a published one; "single biggest friction point against the 7 day free trials" (`competitors.md:56`). Rows stating none: Goodcall `:11`, Dialzara `:13`, Jobber `:19`, Smith.ai `:22`, Ruby `:23` ("no setup or activation fees"), Abby `:25`, Posh `:26`, Allo `:27`.
- Done-for-you comparator: Dialzara "Done for You from 1,500 quote" (`:13`).
- Free trials: Rosie 7 days `:12`, Dialzara 7 `:13`, Frontdesk 7 `:14`, Upfirst 14 days or 100 calls `:15`, Posh 7 days or 250 min no card `:26`, Allo 3 days `:27`, Abby yes `:25`, Smith.ai 30-day money back instead `:22`, Goodcall free demo agent `:11`. None stated: Sameday `:16`, ServiceTitan `:18`, Podium `:21`.
- Per included minute: Rosie 0.15 to 0.20 `:35-37`; oiee 0.30 (0.35 with setup spread over 12 months) `:38`; Dialzara 0.35 to 0.45 `:39-42`; Frontdesk 0.40 to 0.50 `:41`; Sameday 0.79 to 0.90 `:43-44`; human services 1.38 to 3.50 `:45-47`. AI-first median about 0.45 `:52`.
- Our 0.25 overage is the lowest published except Frontdesk partner `:55`.
- Entry tiers exist at: Rosie 49/250 min `:12`, Dialzara 29/60 and 99/220 `:13`, Frontdesk 99/200 `:14`, Goodcall 79 `:11`, Upfirst 24.95 `:15`. Trades-focused AI vendors price higher: Sameday from 449/500 min `:16`; Jobber 99 add-on on top of a paid Jobber plan `:19`; Avoca, ServiceTitan, Podium, Housecall AI not public `:17,18,20,21`.
- Gaps the scan lists (`:62-68`): 1 free trial or demo agent; 2 warm transfer; 3 Zapier/API/CRM; 4 field software booking (ServiceTitan, Jobber, Housecall, Avoca, Sameday); 5 more languages; 6 owner mobile app; 7 outbound and web chat.
- Positioning advice (`:74-78`): do not compete with Rosie and Goodcall on price; show 599 as done-for-you onboarding; consider dropping or crediting the fee for first customers or a free test week with a demo number; lead with "works with your own number and Google Calendar, no software switch"; headline the controls; plan for warm transfer and a Zapier or webhook export.
- Caveats: prices change often; re-check before quoting (`:3`); several rows UNCONFIRMED (`:82-86`).

## 6. Where each gap stands in our own scope

- Transfer: UC07 "Transfer or callback ... Approved direct contact" (`docs/15-use-cases.md:12`); SRS-08 P0 "Transfer only to approved destinations or create callback; no forwarding loops; failed transfer handled" (`docs/13-srs.md:13`); FR10 "handoff" P0 (`docs/01-product.md:18`). S3 Brief A creates `transfer_destinations` (`factory/briefs/2026-12-11-s3/decision.md:67`); the Phonic publish adapter is wave-2 L4, blocked on BLK-02 (`s3/decision.md:82`).
- Phonic contract: `built_in_transfer_to_phone_number`, fixed E.164 or SIP, sync, no params; `keep_listening` true = bridged with Phonic on the call, false = SIP REFER hand-off; no answer -> `return_to_assistant` or `keep_retrying`; voicemail detection returns the caller to the agent; busy/reject outcomes UNVERIFIED (`docs/contracts/provider-contracts.md:231-233`). Twilio trunk needs SIP REFER and PSTN transfers enabled; showing the caller's number needs a Twilio beta (`:234`). `conversation.transferred` carries `transferred_to`; success or failure of the leg is UNVERIFIED (`:235`). A spoken introduction to the person answering ("warm" whisper) is not in the verified contract.
- Product flow: carrier forwards the business line on busy/no-answer to our DID; "never loop" (`docs/01-product.md:24`). A transfer back to the forwarded business line would loop.
- CRM: FR13 "SMS and CRM integration" is P1, optional external CRM (`docs/01-product.md:21`). S6 B5 ships a calls CSV export (`factory/briefs/2026-12-11-s6/decision.md:65`).
- Mobile: S8 installable app spec in progress (`factory/briefs/2026-12-11-specs/S8-installable-app.md`).
- Field-software booking (Jobber, ServiceTitan): not in any doc or slice.
- Blockers: BLK-02 no Phonic account or test DID; BLK-03 no Stripe test keys; BLK-04 customer facts (trade, carrier, pricing rules) open (`factory/BLOCKERS.md:5-7`). The first customer's trade and call volume are unknown.

## 7. Constraints

- CLAUDE.md: "Never charge real cards, provision paid resources or alter live routing without approval"; "AI may never invent prices ... or transfer to arbitrary number"; no customer-facing claim the code does not prove (panel veto list).
- Owner ruling 2026-12-10: the panel decides non-money questions; money goes to the owner (`owner-money-answers.md:3`). Prices, plans, trials are always the owner's (architect-panel SKILL section 6).
- S5 builders have briefs S5-A/B/C (`s5/decision.md:114-124`); any S5 change is a short addendum, not a redesign.

## 8. Options (Architect seat drafted; chair kept the shape)

- **O0 Keep everything.** 599 setup, 299/1,000 min, 0.25 over, D4 refund. No S5 change. No gap promoted. Diff 0.
- **O1 Keep the price, remove the risk from the sale (smallest change).** Prices unchanged (config). Sales and site copy lead with D4 ("Live in 14 days or your setup fee back") and controls. Add a public demo line: our own synthetic demo business on one oiee number anyone can call (S3 agent, synthetic facts; no billing code; spend: one DID about 1.15/month plus Phonic minutes, owner box). Small S5 addendum so `setup_cents = 0` routes D4 to `not_offered` with no alert, giving the owner a safe config lever to waive or lower the fee for a founding customer. Promote live transfer to ONE approved number (UC07/SRS-08 already P0) into S3 L4 with a loop guard. Diff: S5 about +40 lines with tests; S3 L4 about +150 (one tool in the compiled config, destination validation, loop guard, tests).
- **O2 No setup fee, 14-day free trial (match the market).** setup 0, Stripe trial 14 days with card up front, first charge at trial end; D4 retired (nothing to refund). Code: Checkout trial params and pin test, `trialing` as a served-but-not-paying state with a usage cap and a trial-end path, trial abuse guard (one trial per business/number), D4 tables and copy unused, billing page states, owner alerts at trial end. Our onboarding labor (forwarding, price list, calendar, Spanish review) is spent before any payment. Diff about +600 to +900 in S5-B/C plus Stripe contract rows.
- **O3 Two plans: an entry tier plus the current plan.** e.g. Starter 149/mo with 400 min and 0.30 over, setup 299; Pro as today. Code: plan choice at Checkout (per-tenant plan code), billing page copy per plan, usage and alerts per plan (already per period snapshot), plan switching LATER (Portal off). Diff about +300 to +450 in S5-A/C. At Pro provider pricing (200 minimum) one entry customer runs below cost (`docs/10-economics.md:8`).
