# 29 | oiee marketing strategy and 90-day plan

Status: PROPOSED 2026-12-15. A plan only. Nothing is bought, sent or published. Money, website claims, legal text and customer emails wait for the owner (section 8).

The plan as a page (private to the owner): https://claude.ai/artifact/QhbGNWm4ZFWK8WddvbNuwi

Works with `docs/28-website-plan.md` and `factory/briefs/2026-12-15-website/` (both on branch `feat/design-system` at the time of writing; line numbers below refer to that branch). Brand and voice: `docs/27-brand.md` (same branch).

Rules kept from the owner: no fake social proof (no reviews, logos, customer counts or unsourced statistics). Proof is a demo line and the business's own numbers. Emotion is limited to relief and trust: no fear, countdowns or guilt. Any dollar figure comes from the owner's own average job value and is labelled an estimate. Booking is approved but not live, so no page, ad or email claims it.

## 0. Is there a marketing plan today?

No. `docs/`, `factory/briefs/` and every branch were searched: there is a website plan (`docs/28`), a fact pack and a market scan, but no plan for how people find the site. `docs/28` says so itself: "Ads and where the landing page is promoted" are out of its scope (docs/28-website-plan.md:271). This document fills that gap.

The `marketing-plan` skill was read. It builds a 12-month, 13-section plan through an interactive intake, about 10,000 words. That is too large for one paying customer and a solo founder. This plan borrows its funnel tags (find, try, buy, stay, refer) and its "problem size times frequency" check, and keeps to 90 days.

## 1. Strategy in one page

**Situation.** oiee answers the calls a small trade business cannot. One business pays for it today (owner fact). A website plan exists with draft copy and a chosen headline. There is no public page yet. The demo line is approved but not bought (docs/28-website-plan.md:278).

**Complication.** A website does not bring visitors by itself, and the plan for one leaves out how people will find it (docs/28-website-plan.md:271). We have not talked to trade owners yet: the buyer types and beliefs in the website plan are a reading of vendor pages, not research (docs/28-website-plan.md:60). And the most attractive promise, "it books the visit", is not live (docs/agent/receptionist-prompt.v2.draft.md:3), so the first customers must buy something simpler.

**Resolution.** Win the first 10 businesses by hand, in one trade and one region, with the founder selling and the demo line doing the convincing. The website's job is to back up a conversation, not to replace one. Learn from 15 owner conversations in the first three weeks and change course at week 8 if the numbers say so.

### Who buys, and the job they hire oiee for

| | Owner who does the work (primary) | Person who runs the office (second) |
| --- | --- | --- |
| Who | Owner of a roofing, plumbing or electrical shop with a small team. Answers their own phone. Often on a roof or under a sink. | Spouse, partner or office manager. At a desk part of the day. |
| The job | "When the phone rings and I can't stop, make sure the caller is looked after and I know what to do next, without me looking unprofessional." | "Show me the exact price, how we leave, and what is kept about our customers." |
| What they fear | It says something foolish in my name. It costs more than it saves. | Hidden fees. Contracts. Data. |
| What makes them say yes | Hearing it on the phone. Seeing what it will never do. | One clear price, the set-up fee promise, a plain way out. |

Problem size times frequency: when a missed call is new work, the cost is one job, which is large for a small shop. How often it happens is unknown. Many owners accept missed calls as normal (docs/28-website-plan.md:27). So this is a hypothesis to test (H1), not a fact. Published missed-call figures could not be traced to sound studies and are not used (factory/briefs/2026-12-15-website/market.md:75-79).

### Where we stand against the others

From the market scan (factory/briefs/2026-12-15-website/market.md:21-27). Prices there are fetch summaries, not re-checked; they are for our thinking only and never go on the site, which names no rivals (docs/28-website-plan.md:111).

| Group | Examples | Their offer | How oiee differs |
| --- | --- | --- | --- |
| Do-it-yourself software receptionists | Rosie, Goodcall, Quo (Sona) | From about $49 a month, free trial, set it up yourself, big customer counts | Costs more. We set it up and test it with you. It answers only the calls you miss. It says what it will never do. |
| Human answering services | Ruby, AnswerForce, Smith.ai | Real people, priced by the minute or the call (Ruby lists 50 minutes for $255) | One flat price for up to 1,000 minutes. Knows only your approved facts, so it never guesses. |
| Big-company front office | Avoca | Tied to ServiceTitan, no public price, demo calls | Made for a small shop, price on the page. |

**Positioning.** For owner-run trade shops that miss calls while they work, oiee is a virtual receptionist we set up for you. It answers only the calls you can't, says only what you approved, and tells you what to do next. Unlike do-it-yourself tools, we set it up and test it with you. Unlike answering services, one flat monthly price covers 1,000 minutes.

What almost nobody else does, and we can prove: a demo line made for trades, a written list of what it will never do, and a plain set-up-fee promise (factory/briefs/2026-12-15-website/market.md:50).

### The wedge: one trade, one region, by hand

- **Trade:** roofers first. The demo company is a roofing company (docs/28-website-plan.md:303) and the website story is a roofer, so every asset already fits. Plumbers second, from week 9, only if roofers convert. If the first customer is in another trade, start with that trade instead (owner fact).
- **Region:** where the founder can visit supply houses in person (owner fact).
- **Offer:** what is live today: every missed call answered in your business's name, the caller's need written down, a note to you with what to do next, emergency steps you approved. Not booking.
- **Proof:** the demo line (or a recorded demo call until it exists), the "never" list, and the owner's own numbers in their first 14 days.
- **Risk reversal:** test on a private number before switching on, and the set-up fee back if oiee has not answered a real customer call within 14 days of payment (src/modules/billing/copy.ts:10-12; lawyer check pending).

Why a wedge: managed set-up takes the founder's time per customer, so 10 businesses close together, sharing a trade and a supply house, teach more and cost less than 10 scattered ones.

### Channels, ranked for a solo founder

| Rank | Channel | Cost | Speed | Why this rank |
| --- | --- | --- | --- | --- |
| 1 | Ask the first customer what made them buy, and for two introductions | Time | Days | Warmest path; also our only real voice of the customer |
| 2 | Founder outreach to local roofers: phone, email, a visit | Time | Days | Each call is also an interview. Uses the demo line as the pitch. |
| 3 | Supply-house counters and trade association meetings, with a flyer and QR code to the landing page | Print (owner sets) | 1-2 weeks | Where owners already stand in line in the morning |
| 4 | Google Business Profile and clean page titles | Free | Slow | Makes the name findable; costs one afternoon |
| 5 | Helpful answers in trade groups (Facebook groups, forums) where the rules allow | Time | Weeks | Builds trust; low volume; never spam |
| 6 | Small paid search test to the landing page | Owner sets a cap | Fast | Only once the demo line and form work, so money buys learning |
| Later | Job-software marketplaces, Meta ads, content | | | No integration yet (docs/01-product.md:21); no budget; no reader yet |

### Hypotheses and how we will know

The numbers are first guesses to beat, not benchmarks (the website ones come from docs/28-website-plan.md:269).

| | We believe | We test by | Success | Change course if |
| --- | --- | --- | --- | --- |
| H1 | Roofers lose new work to missed calls often enough to pay $299 a month | 15 owner conversations, weeks 1-3 | 8 of 15 say they miss new-work calls most weeks and can name an average job value | Fewer than 5: try after-hours callers or the office manager instead |
| H2 | Hearing the demo line moves an owner to ask for set-up | Count demo calls and set-up requests | 1 in 3 demo callers asks for a call back | Under 1 in 10: change the demo script before more outreach |
| H3 | Managed set-up and the set-up-fee promise justify $299 plus $599 against $49 tools | Note every price objection on sales calls | 1 in 4 owners who hear the price agree to set up | Price is the top reason for no in 3 of 5 lost calls: take it to the owner |
| H4 | One region of roofers can be reached by hand | Outreach log | 50 contacts give 15 conversations and 3 set-ups in 4 weeks | Under 1 set-up: switch region or trade at week 8 |
| H5 | Owners stay once they see their calls handled | Calls answered and logins in the first 30 days | 4 of 5 live businesses still paying at day 60 | Any loss: call them the same week and find out why |

**North star:** businesses live, with oiee answering their real calls. Target 10 by day 90. That is a guess, reset at week 8.

### Will do, will not do

Will do:
- Sell by hand, one trade and one region first.
- Let owners hear it before anything else.
- Show the full price, set-up fee included, everywhere the price appears.
- Use only claims from the fact pack; mark anything not live and hold it back.
- Ask the first customer for their words and numbers, with written consent.
- Measure every step in one simple outreach sheet, weekly.

Will not do:
- No reviews, logos, customer counts or missed-call statistics.
- No fear, countdowns, "only 3 spots left" or guilt. No "we called you and you missed it" tricks in outreach.
- No booking claim anywhere until booking is live.
- No naming rivals on the site, and no comparison pages.
- No blog, trade-by-trade pages or social media calendar in these 90 days.
- No paid ads before the demo line and the form work.
- No cold calls to the public with the product itself (it does not make outbound calls; docs/28-website-plan.md:151).

## 2. The 90-day plan

Funnel tags: Find (people learn we exist), Try (they hear it), Buy (they sign up), Stay, Refer. Week 1 starts when the owner approves this plan.

| Week | Main actions | Tag | Done when |
| --- | --- | --- | --- |
| 1 | Talk to the first customer: why they bought, which calls oiee took, the words they use. Ask permission to use their numbers later. Pick trade and region. Start the outreach sheet. | Stay, Refer | Notes written; trade and region chosen |
| 2 | 5 owner conversations (H1). Owner answers the facts the site needs: legal name, how to cancel, call-back time, set-up time. Record one demo call on staging with its transcript. | Find | 5 calls logged; recorded demo ready |
| 3 | 10 more conversations. Approve the website copy (section 3). Privacy policy and terms go to a lawyer. | Find | 15 conversations; H1 read |
| 4 | Build Home, Pricing, Get set up and the landing page with the recorded demo. Google Business Profile. Simple visit counting. | Find, Try | Site live; first baseline numbers |
| 5 | Outreach batch 1: 25 roofers in the region. Every call ends with "call our demo line". | Find, Try | 25 contacts, 5 conversations |
| 6 | Supply-house visits with the flyer (if approved). Ask the first customer for two introductions. | Find, Refer | Flyers placed; 2 intros asked |
| 7 | Demo line live once the panel and owner approvals are done; swap it in for the recording. Outreach batch 2: 25 more. | Try | Demo calls counted |
| 8 | Checkpoint. Read H1-H4. Keep, or switch trade or region. Aim: 3 businesses set up. | Buy | Written go or change |
| 9 | Set up new businesses. Track days from payment to the first real call answered (the promise clock). Start plumbers if roofers converted. | Buy, Stay | Every new business answering within 14 days |
| 10 | Paid search test, if approved: one ad group, daily cap, to the landing page, with a stop rule. | Find | Cost per set-up request known |
| 11 | One helpful post a week in trade groups. Day-30 call with each customer: what worked, would they introduce a friend. | Stay, Refer | Every customer called |
| 12 | Count everything. Day-60 check on the first customer (H5). | Stay | Numbers in one table |
| 13 | Review the quarter. Pick the next quarter's channels on the numbers. Write a short lessons entry. | All | Next plan agreed |

### Budget lines (the owner sets every amount)

| Line | When | Note |
| --- | --- | --- |
| Demo line: number and its minutes | Week 7 | Cost guards in docs/28-website-plan.md:311-315; owner confirms number and monthly cost at purchase |
| Lawyer: privacy policy, terms, set-up-fee promise | Week 3 | Needed before the form goes live (docs/28-website-plan.md:256) |
| Flyers for supply houses | Week 6 | Decision D3 |
| Paid search test | Week 10 | Decision D1 |
| Referral thank-you | Week 6 | Decision D2 |
| Visit counting tool | Week 4 | A free or privacy-friendly option first |

## 3. Website copy: the vital few changes

Reviewed against the brand voice (docs/27-brand.md:14-20), the fact pack and a grade-8 reading level. The headline the owner chose stays. Five changes do most of the work.

**1. Take every booking claim out until booking is live.** Booking is "Not live" (docs/agent/receptionist-prompt.v2.draft.md:3). Seven places say or show it today: the hero line, the story ("offers the first open visit ... and books it"), step 4 of "What happens on a call", the "never" list, two FAQ answers, and the hero motion's "Visit booked" card. Keep the booking wording in a drawer, ready for the day it goes live.

- Before (hero, docs/28-website-plan.md:119): "oiee picks up the calls you can't. It finds out what the caller needs, books the visit [LIVE?], and tells you what to do next."
- After: "When you can't pick up, oiee answers in your business's name. It finds out what the caller needs and sends you a short note: who called, what they want, and what to do next."
- After, motion card: "Leak through a ceiling. Call back today." in place of "Visit booked". Story: "It takes the caller's name, address and what is wrong. Sam comes down the ladder to one note: who called, what they need, and that they are waiting for a call back."

**2. Say who it is for and what it is, above the headline.** The headline "Stay on the job. We'll answer the phone." is decided. But "we" can sound like people, and the plan wants to say once, plainly, that it is software (docs/28-website-plan.md:281).

- Before: no line above the headline.
- After (small line above it): "A virtual receptionist for roofers, plumbers and electricians."

**3. Show the whole price, set-up fee included, every time.** The top line leaves out the $599 set-up fee. Hiding extras is what we said the others do (docs/28-website-plan.md:82). The set-up-fee promise also reads differently on the landing page ("a real call") and the pricing page ("a real customer call"); it must be the same words everywhere (docs/28-website-plan.md:250).

- Before: "$299 a month. One plan. We set it up for you."
- After: "$299 a month, plus $599 once to set it up. We do the set-up with you."
- Promise, one wording everywhere: "If oiee hasn't answered a real customer call within 14 days of payment, we refund the set-up fee. A person checks each case." (Lawyer checks first.)

**4. Buttons that say what happens.** "Hear it answer" does not say you will make a phone call. "Get set up" sounds like paying now; the form only asks for a call back.

- Before: "Hear it answer" and "Get set up".
- After: "Call the demo line" and "Get a call back", with "No payment now." under the second. Until the demo number exists: "Hear a demo call".

**5. Write the "never" list as full sentences.** Fragments under a heading read like a spec. Full sentences are easier to read aloud and to trust.

| Before | After |
| --- | --- |
| Make up a price. It says only prices you approved. | It never makes up a price. It only says prices you gave us. |
| Pretend to be a person. | It never says it is a person. |
| Give repair advice. | It never tells a caller how to fix something. It gets them to you. |
| Transfer a caller to a number you did not approve. | It never sends a caller to a number you didn't approve. |
| Record a caller who says no. | It never records a caller who says no. |
| Say "booked" before your calendar confirms it. [LIVE?] | Held back until booking is live. |

### Pricing section

Keep the card, the minute rule and the seven-day grace period; they are all in the product. Two edits:
- The overage line still needs the owner (docs/28-website-plan.md:282). Recommended: "We don't charge for extra minutes today. If that changes, we tell you first."
- "No free trial is planned. The demo line and the set-up fee promise do that job." is an internal note; do not publish it. On the page: "No free trial. Call the demo line instead, and test it on a private number before your customers ever reach it."

### FAQ: four answers to fix

| Question | Before | After |
| --- | --- | --- |
| What does it cost? | "What does it really cost in a month? $299. No per-call fees." | "What does it cost? $299 a month for up to 1,000 minutes of calls, plus $599 once for set-up. No per-call fees." ("Really" hints that others lie.) |
| Does it book in my calendar? | "Yes with Google Calendar, or oiee's own calendar." | "Not yet. Today it takes the details, and you or your team call back. We will tell you when it can book." |
| Will my customers mind? | "...gets them a visit or a call back." | "It says it is a virtual receptionist, keeps it short, and gets their details to you. Call the demo line and judge for yourself." |
| How do I try it first? | "...The set-up fee promise covers the first 14 days." | "Call the demo line. Then we test it on a private number with you before it answers your customers." (The promise is a refund rule, not a trial.) |

## 4. Website direction

The owner was offered "dark hero, calm everything else" and has not chosen. If chosen, it uses the brand's own night colours (ink `#101614`, patina light, copper lit for the dot; docs/27-brand.md:66) and follows the brand rules: no glow, no neon, no gradients (docs/27-brand.md:65), and the word "AI" stays off the page (docs/27-brand.md:16). GSAP motion keeps the three moments and the build rules in docs/28-website-plan.md:197-217. Decision D4.

## 5. Owner decisions

Money, website claims, legal text and customer emails. Recommendation first.

| | Decision | A (recommended) | B | C | Cost |
| --- | --- | --- | --- | --- | --- |
| D1 | Paid search | Small capped test in week 10, after the demo line and form work, with a stop rule | No paid ads in these 90 days | Start in week 4 with the recorded demo | Owner sets the daily cap |
| D2 | Referral thank-you | Ask for introductions with no reward for the first 30 days, then decide on numbers | One month free ($299) for each referred business that goes live | Waive the referred business's set-up fee ($599) | $0 / $299 / $599 each |
| D3 | Supply-house flyers | Yes: one flyer, QR to the landing page, 3-5 supply houses | No print; digital only | Wait until the demo line is live | Owner sets print budget |
| D4 | Website look | Dark hero, calm everything else, in brand night colours | All light, calm throughout | Dark throughout | Same build time |
| D5 | Copy changes in section 3 | Take all five | Take all except the "never" list rewrite | Keep the draft | None |
| D6 | How to leave | Month to month, cancel any time, ends at the end of the paid month | 3-month minimum | 12-month agreement | Lawyer writes it |
| D7 | First-customer proof | Owner asks in person; written consent; we show only their numbers, no quote yet | Wait until three customers | Don't ask | None |

Still open from the website plan: show the price (decision 3), what we call it (4), overage wording (5), the cost counter (6) in docs/28-website-plan.md:280-283.

## 6. Claims check

Every claim the strategy page makes, with its source. Paths without a branch note are on `main`.

| Claim | Status | Source |
| --- | --- | --- |
| $299 a month | Proved | supabase/migrations/20261212050000_billing.sql:332 |
| $599 one-time set-up | Proved | supabase/migrations/20261212050000_billing.sql:332 |
| 1,000 minutes a month included | Proved | supabase/migrations/20261212050000_billing.sql:333 |
| No charge for extra minutes today | Proved (wording is the owner's) | supabase/migrations/20261212050000_billing.sql:334 |
| Seven days to fix a failed payment | Proved | supabase/migrations/20261212050000_billing.sql:333 |
| Set-up fee refunded if no real customer call is answered within 14 days; a person reviews | Proved in code; legal wording needs a lawyer | src/modules/billing/copy.ts:10-12; billing.sql:334 |
| Says it is a virtual receptionist, never claims to be a person | Proved | docs/12-agent.md:2 |
| Never says a price the pricing tool did not give | Proved | src/modules/receptionist/skills.ts:18 |
| No repair advice for a hazard | Proved | src/modules/receptionist/skills.ts:62 |
| Transfers only to one approved number | Proved (code) | src/modules/receptionist/transfer.ts:2 |
| Not recorded if the caller says no | Proved | src/modules/calls/recording.ts:10,25 |
| Answers only calls you don't pick up; you keep your number | Proved as the set-up method; carriers confirmed per customer | docs/09-operations.md:8 |
| Booking is not live | Proved; every booking claim removed from copy | docs/agent/receptionist-prompt.v2.draft.md:3 |
| No job-software link yet | Proved | docs/01-product.md:21 |
| The product makes no outbound sales calls | Proved | docs/28-website-plan.md:151 (feat/design-system) |
| One paying customer | Owner fact | Repo README still says no customer; docs/28-website-plan.md:84 says one |
| Demo line approved, not bought | Proved | docs/28-website-plan.md:278 (feat/design-system) |
| Headline B chosen | Proved | docs/28-website-plan.md:119 (feat/design-system) |
| The website plan leaves out promotion | Proved | docs/28-website-plan.md:271 (feat/design-system) |
| No owner interviews yet | Proved | docs/28-website-plan.md:60 (feat/design-system) |
| Competitor prices and offers | Secondhand: fetch summaries, not re-checked; internal only | factory/briefs/2026-12-15-website/market.md:21-27 (feat/design-system) |
| Almost no rival offers a trade demo line, a "never" list or a plain guarantee | Secondhand, same scan | factory/briefs/2026-12-15-website/market.md:50 (feat/design-system) |
| Missed-call statistics | Removed | factory/briefs/2026-12-15-website/market.md:75-79 (unverified) |
| 1 in 10 landing visitors call the demo; 1 in 30 send the form | Labelled guess | docs/28-website-plan.md:269 (feat/design-system) |
| 10 businesses live by day 90; H1-H5 thresholds | Labelled guess (this plan) | This document |
| Call-back time, set-up time, how to cancel, region, legal name | Owner fact | docs/28-website-plan.md:285-293 (feat/design-system) |

## 7. What this plan did not do

- No new web research. Competitor facts come from the 2026-12-15 market scan, which itself notes that pages were summarised by a fetch tool, Jobber forum threads returned 403, Reddit did not surface, and Avoca's pricing page did not load (factory/briefs/2026-12-15-website/market.md:3,22,54).
- No owner interviews; H1 exists to run them.
- No build. The website plan's build notes stand (docs/28-website-plan.md:273).
