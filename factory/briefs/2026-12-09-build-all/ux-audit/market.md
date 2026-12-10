# market: what buyers of comparable products already expect

Seat: market. Lens: table stakes in AI receptionists and answering services for home-service trades and small businesses.
Method: generic public web research on 2026-12-09 (vendor feature pages, help centers, Trustpilot pages, trade-blog roundups) set against `docs/01-product.md`, `docs/10-economics.md`, `docs/12-agent.md`, `docs/13-srs.md`, `docs/15-use-cases.md`, and slices S2, S3, S4, M. No search or URL used any detail from this repository.

Source quality note: most feature claims come from the vendors' own pages (reliable for "the product offers X", not for "buyers rank X"). Most complaint evidence comes from Trustpilot pages with small samples, and from competitor blogs that sell flat-rate alternatives. Where I could not reach a primary source, the claim is marked UNVERIFIED.

## 1. Capabilities buyers treat as expected

"Seen at" lists vendors whose own page or help center I read. A row is in the table only if three or more established products show it, or if one vendor page plus two third-party roundups agree (noted).

| Capability | Seen at (source) | This product | Where |
|---|---|---|---|
| Instant text or email summary after each call | Rosie (heyrosie.com/pricing, and its help center lists "email and text notifications"), Smith.ai (smithaivoiceassistant.freshdesk.com/support/solutions/articles/151000231231), Joist (joist.com/features/ai-receptionist/), Jobber (getjobber.com/ai-receptionist/, text alert on transfer) | PARTIAL. Email only, no caller number or reason in the email, SMS and push not built | S4 Decisions ("Two channels now", "Email content carries no caller details beyond a first name"); docs/01 FR13 SMS is P1, unscheduled. See market-01 |
| Transcript and recording per call | Rosie, Jobber (getjobber.com/ai-receptionist/), Smith.ai (Trustpilot and docs), Joist page does not say | YES | docs/13 SRS-09, docs/15 UC10, docs/06 Call detail |
| Spam call filtering | Rosie (heyrosie.com/pricing: "Automatic" on every plan; help article "How to block spam calls to your Rosie number" at heyrosie.com/support/en/collections/19718184-handling-calls); Ruby users complain when absent (trustpilot.com/review/ruby.com). Only Rosie confirmed from a primary page, so treat as "common", not "universal" | MISSING. A `spam` disposition value exists but no plan sets it | src/modules/calls/triage.ts:39, status-badges.tsx:26; S3 disposition precedence omits spam. See market-03 |
| Calendar booking during the call | Rosie (Scale plan, Google Calendar and Calendly), Jobber (books into its own schedule), Housecall Pro (CSR AI "help book jobs", beta per its own page) | YES, planned | S2, S3 `book`, UC05 |
| Call transfer with rules (keywords, warm transfer, several numbers) | Jobber (keywords like "burst pipe" route or alert, getjobber.com/ai-receptionist/), Rosie (cold, warm, waterfall; plan-gated) | PARTIAL. Transfer to approved numbers, one emergency script and `escalateTo`; no keyword or time-of-day rules | S3 `transfer_destinations`, knowledge `emergency { script, escalateTo }`; UC07, UC09 |
| After-hours or overflow-only mode | Rosie (conditional forwarding), Joist ("missed calls only or all"), Jobber (after hours or after N rings) | YES, by carrier forwarding, set up by platform staff | docs/13 SRS-01, UC22, docs/09 step 4 |
| Custom greeting and business FAQs | Rosie, Jobber, Smith.ai | YES | S3 knowledge editor, docs/12 |
| Field-service or CRM sync | Jobber (native), Rosie (via Zapier to Housecall Pro, Jobber, ServiceTitan), Housecall Pro (native), Hearth (own app); CloudTalk roundup lists "structured data to your CRM or field software" as a buying criterion | MISSING for now. Export to CRM is P1, no slice | docs/13 SRS-19, docs/15 UC21, docs/01 FR13. See market-06 |
| Missed-call or hang-up text back | Jobber (texts callers who hang up during the greeting; help.getjobber.com/en/articles/receptionistpowered-by-jobber-ai/), Vendasta explainer. Only Jobber confirmed from a primary page | MISSING | no plan mentions texting the caller. See market-05 |
| Owner can switch the receptionist on and off | Jobber (on or off separately for calls and texts, getjobber.com/ai-receptionist/) | MISSING for the owner; platform admin only | UC16, UC17, UC22 are admin actions; docs/06 Agent screen has no pause. See market-02 |
| Spanish calls | Rosie (English and Spanish on all plans, heyrosie.com/pricing), ServiceTitan (Voice Agent Spanish, help.servicetitan.com release note, 2026-07-11). Housecall Pro: not confirmed (only its app has Spanish) | MISSING from specs and plans | `grep` of docs and slices finds language only in provider contract field lists (docs/contracts/provider-contracts.md:122, 150). See market-04 |
| Mobile app with push alerts | Rosie (native iOS and Android, push alerts, per App Store listing apps.apple.com/us/app/id6757593086) | PARTIAL. Installable web app planned, push deferred | docs/06 UI acceptance ("push deferred"), docs/13 SRS-20, S8 unbriefed, M-measurement.md line 99 (`web-push` an owner decision) |
| Number porting or forwarding setup help | Rosie ("keep your number and set up call forwarding"), Joist ("works with your existing number") | YES, done by platform staff and shown in settings | docs/09, docs/18 Gate C, docs/06 Settings "telephone forwarding instructions", UC22 |
| Multi-user team access | common | YES, planned | S6, SRS-11 |
| Free trial or no-card trial | Rosie 7 days, Joist 14 days, Jobber free trial | Not applicable: managed service with $599 setup (docs/10). Commercial question, not a UX finding | docs/10 |

## 2. Top complaints in this category, and whether the plan guards against each

| Complaint (source) | Guarded here? | Where |
|---|---|---|
| Hard to cancel, money kept after cancelling (Smith.ai Trustpilot, 378 reviews, trustpilot.com/review/smith.ai: months of prepaid terms kept, "more than a week" to cancel; Frontdesk AI, trustpilot.com/review/myaifrontdesk.com: charge after cancel, refund denied after trial; Goodcall, trustpilot.com/review/goodcall.com, only 5 reviews) | YES for the mechanism. Cancellation only through the Stripe portal, no retention flow. Refund policy for the $599 setup fee is not stated anywhere | docs/26-measurement.md line 48 and 78; docs/06 Billing; M-measurement.md S5 note. Commercial gap noted below |
| Surprise or runaway bills (Goodcall: price rose without notice; one ConsumerAffairs review "bill went from $660 to $5,100" is UNVERIFIED, quoted in a competitor blog; per-minute traps discussed by cloudtalk.io/blog/best-ai-answering-service-for-contractors/) | MOSTLY. Usage meter, alerts at 80 and 100 percent, never suspend silently. But the alert has no channel in S4's list of kinds | M-measurement.md S5 note (line 77), docs/10 "grace/spend cap". See market-03 |
| Spam and robocalls eat paid minutes (Ruby, trustpilot.com/review/ruby.com: two of the 1-star reviews) | NO | market-03 |
| Wrong information, scripts that do not fit the trade (Smith.ai Trustpilot: AI "made frequent mistakes", read a whole county list; AnswerConnect G2 "Some don't follow the script" via cloudtalk.io roundup) | YES. Approved facts only, no invented prices, `neverSay`, feedback button, "Questions it could not answer" loop | S3 Decisions and Measurement, docs/12, docs/13 SRS-03, SRS-05 |
| Bookings that did not happen or said booked when not (no strong public primary source found; closest is a vendor incident note, vibegraveyard.ai/story/simcoai-ai-receptionist-wrong-service-appointment-times/, offered times from the wrong service) | YES, strongly. "Booked" only after calendar write, pending state, reconciliation | S2, S3 `book`, docs/13 SRS-06 |
| Robotic voice, dead air, interrupting callers, not ending the call (Ruby Trustpilot: "noise and then dead silence"; RingCentral community thread, community.ringcentral.com/ai-receptionist-air-41/ai-receptionist-cutting-callers-off-and-not-ending-calls-11694, single poster) | PARTLY. Latency target and test calls are specified; interruption and call-ending are not named as test cases. S9 (voice evaluation) is unbriefed, so not a gap yet | docs/13 Nonfunctional, docs/18 Gate C. Add to S9 brief, see note at the end |
| Weak emergency handling (Hearth blog, vendor marketing, gethearth.com/?p=11973, UNVERIFIED as a buyer complaint) | PARTLY. Emergency script and escalate exist; the alert to the owner is email only, after the call | UC09, S3 emergency, S4. Folded into market-01 |
| Alerts or data not syncing, re-entry by hand (Hearth blog, vendor claim, UNVERIFIED) | NO | market-06 |
| Support does not answer (Frontdesk AI, Smith.ai Trustpilot) | Not a product spec matter; managed service has staff | docs/09 |

Findings follow, ranked by what would cost the FIRST paying customer.

### market-01 The alert a contractor on a roof actually needs does not exist yet
Type: MISSING-USE-CASE
Who it hurts: the owner on a job site, and any caller with an emergency (burst pipe, roof leak).
Scenario: "I'm on a ladder. My phone buzzes. I want to read who called, their number and what they need, and tap to call them back. I do not want to log in to a website first."
Evidence: S4 Decisions: "Two channels now: in the app, and email"; "SMS and push are not built"; "Email content carries no caller details beyond a first name and the kind of alert ... No phone numbers, addresses, transcripts". Non-urgent kinds default to email off. docs/06 UI acceptance: "push deferred". docs/01 FR13 SMS is P1 with no slice. Market: Rosie sends a text summary with caller details (heyrosie.com/blog/how-an-ai-answering-service-can-transform-your-home-services-business and heyrosie.com/pricing "email and text notifications"), Smith.ai sends SMS or email summaries by condition (smithaivoiceassistant.freshdesk.com/support/solutions/articles/151000231231), Joist "you get a summary" (joist.com/features/ai-receptionist/), Jobber texts on transfer (getjobber.com/ai-receptionist/).
Severity: 3 (a lead or an emergency sits unseen until the owner opens the app; the owner's first reaction is "my old voicemail was faster")
How often: daily
Smallest fix: keep the privacy rule for third parties, but the alert goes to the owner's own verified address and phone. Put the caller's number (as a tap-to-call link), first name and a one-line reason in the email for urgent kinds, and let the owner switch that on in `/settings/notifications`. In parallel, decide SMS or installed-app push before the first customer goes live: SMS needs sender registration with lead time (UNVERIFIED here, check Twilio's current rules, FR13 already says "registered consent-aware messaging"); iOS web push generally needs the installed app (from general knowledge, UNVERIFIED in this session).
Effort: S for the email change; M for SMS or push
Planned already? Partly: S4 (email only) and S8 (installable app, unbriefed). The content limit is a deliberate S4 decision and is the gap.
Confidence: medium-high. Would change my mind: if the first customer says they will sit at a desk, or accepts "open the app" as the habit.

### market-02 The owner cannot pause the receptionist by themselves
Type: MISSING-USE-CASE
Who it hurts: the owner, the first time the receptionist says something wrong, or on a day they want to take every call themselves.
Scenario: "It told a customer something odd. I want it off now, not after I call you."
Evidence: Pause, publish, rollback and routing are platform-admin actions: docs/15 UC16, UC17, UC22 ("admin approval"); docs/09 step 4 (carrier forwarding); docs/06 Agent screen lists draft, publish and rollback with no switch. S3 releases are "pushed to Phonic only by a platform admin". Market: Jobber lets the owner turn the service on or off separately for calls and texts (getjobber.com/ai-receptionist/).
Severity: 3 (trust: the owner feels no control over something speaking in their name)
How often: rare, but decisive when it happens
Smallest fix: an owner switch "Receptionist: On / Message only / Off". "Message only" makes the agent take name, number and reason and promise a callback, with no price, no booking (this can be a published config variant). "Off" tells the owner how to turn off carrier forwarding (instructions already in Settings per docs/06). State plainly on the screen what each mode does and that a change takes up to a minute or two (unverified; depends on the Phonic release step).
Effort: M
Planned already? no
Confidence: medium. Would change my mind: if the customer contract has platform staff on call with a short response time that the customer accepts.

### market-03 Spam and hang-up calls will use up the included minutes, and nothing says they will not be billed
Type: MISSING-USE-CASE
Who it hurts: the owner paying $299 with 1,000 included minutes and $0.25 a minute after.
Scenario: "My phone gets robocalls all day. I don't pick up, they go to your receptionist. Am I paying for those?"
Evidence: docs/10 offer: "1,000 AI-handled minutes, $0.25/min overage", billable duration "actual AI session seconds". Overflow design sends every unanswered call to the AI (docs/01 Inbound call). The `spam` disposition exists (src/modules/calls/triage.ts:39, status-badges.tsx:26, M-measurement.md M4 chip "Spam") but no plan decides how a call becomes spam: S3's disposition precedence ends at `info_only` and never assigns `spam`. S5 is unbriefed; M-measurement.md line 77 only says the meter shows minutes "from our own call records". Market: Rosie sells spam filtering on every plan (heyrosie.com/pricing) and documents blocking spam "using up your minutes" (heyrosie.com/support/en/collections/19718184-handling-calls); a Ruby reviewer blamed a surge of spam and hang-ups for lost billable minutes (trustpilot.com/review/ruby.com).
Severity: 3 (money and trust; it is the "surprise bill" complaint in a milder form)
How often: weekly
Smallest fix: in the S5 brief, define billable minutes to exclude sessions shorter than a stated number of seconds or with no caller speech, show them on the usage page as "Not billed: very short or empty calls", and give call detail a "This was spam" action that sets the disposition. Do not promise automatic spam blocking unless Phonic or Twilio documents a verified filter (UNVERIFIED).
Effort: M
Planned already? no (S5 not briefed)
Confidence: medium. Would change my mind: a real call log from the first customer showing a tiny share of spam.

### market-04 The "you are running out of minutes" alert has no delivery path
Type: MISSING-USE-CASE (small, cheap, easy to forget)
Who it hurts: the owner; also the first customer's trust in the invoice.
Scenario: "Nobody told me I used 1,000 minutes in three weeks."
Evidence: M-measurement.md line 77: S5 "alerts at 80% and 100% to the owner". S4's list of kinds is closed: `call_needs_you`, `new_job`, `visit_booked`, `visit_changed`, `visit_cancelled`, `booking_not_confirmed`, `calendar_disconnected`, `ingest_delayed`, with a check constraint. No usage kind and no payment-failed kind (docs/15 UC13 requires a grace state and a notice). Market: surprise bills and missing limit alerts are the most repeated billing complaint (ConsumerAffairs quote "no alert ... $660 to $5,100" is UNVERIFIED, relayed by a competitor blog; Goodcall price rise, trustpilot.com/review/goodcall.com).
Severity: 3 if it slips, 0 if added now
How often: monthly
Smallest fix: add `usage_80`, `usage_100` and `payment_failed` to the S4 kinds now, as urgent, email on by default, so S5 only calls `private.notify`.
Effort: S
Planned already? Alert is planned in S5 notes; the channel is not.
Confidence: high that the gap exists in the text; low that it will be missed in practice once S5 is briefed.

### market-05 The caller gets no confirmation, and a hang-up is a lost lead
Type: MISSING-USE-CASE
Who it hurts: the caller who was booked, and the owner who gets a no-show or a "did you get my booking?" call; also the caller who hangs up during the greeting.
Scenario: "She said I'm booked for Thursday at 9:30. I have nothing in my phone. Is it real?"
Evidence: docs/15 UC05 says "Send confirmation through approved channel and record delivery". S2 and S3 contain no caller confirmation, reminder, calendar invite to the caller, or text (searched for confirmation, reminder, invite, attendee, caller text). S4 notifies the owner only. Market: Jobber texts callers who hang up early and offers automated visit reminders, though I found no Receptionist-specific confirmation setting (help.getjobber.com/en/articles/receptionistpowered-by-jobber-ai/, getjobber.com/features/two-way-text-messaging/; confirmation text itself UNVERIFIED). Rosie texts links to callers during calls on its Scale plan (heyrosie.com/pricing).
Severity: 2 (no-shows and doubt; the "booked only when confirmed" honesty is already the strength)
How often: weekly
Smallest fix: lowest-cost version is for the agent to read back the confirmed date, time and address aloud before ending (check S3 skill text), and to add the caller as a calendar attendee only when they volunteer an email. A text needs the same registered-messaging work as market-01, so decide both together.
Effort: S (read-back, attendee) to M (text)
Planned already? no (UC05 promise has no slice)
Confidence: medium. Would change my mind: the customer's callers are mostly repeat clients who do not need it.

### market-06 Spanish-speaking callers are unplanned
Type: MISSING-USE-CASE
Who it hurts: Spanish-speaking callers, and an owner whose trade serves them (roofing, plumbing and electrical in many US regions).
Scenario: "A caller starts in Spanish. The agent answers in English or gets lost, and the caller hangs up."
Evidence: No language or Spanish requirement in docs 00 to 26 or in S2, S3, S4, M; only provider contract field lists mention `default_language`. Market: Rosie includes English and Spanish on all plans (heyrosie.com/pricing); ServiceTitan shipped Spanish voice agent on 2026-07-11 saying Spanish callers were previously escalated "which often meant missed calls after hours" (help.servicetitan.com/release-hub/docs/en/handle-calls-from-spanish-speaking-customers-with-voice-agent-spanish-language-s); CloudTalk lists language coverage as a buying criterion (cloudtalk.io/blog/best-ai-answering-service-for-contractors/).
Severity: 2 (zero for some customers, high for others; depends on the first customer's market)
How often: weekly if the market has Spanish speakers, otherwise never
Smallest fix: ask the first customer at onboarding. If needed, add to S3: the agent takes a name, number and "needs Spanish" and the call shows that as the reason. Full Spanish conversation is a separate decision that needs a Phonic language check (UNVERIFIED which languages the hosted voice supports).
Effort: S (decision plus callback tag), L (full support)
Planned already? no
Confidence: low-medium. Would change my mind: the customer says no Spanish callers.

### market-07 Job details will be typed again into the owner's field-service software
Type: MISSING-USE-CASE
Who it hurts: the owner or office staff who already use a field-service tool.
Scenario: "I get a good summary, then I retype name, address and scope into the system I run my jobs in."
Evidence: docs/13 SRS-19 and docs/15 UC21 are P1 with no slice; S6 covers export and deletion only. Market: Jobber integrates natively, Housecall Pro native, Rosie via Zapier to Housecall Pro, Jobber and ServiceTitan (heyrosie.com/blog/how-an-ai-answering-service-can-transform-your-home-services-business); CloudTalk roundup puts structured data to field software as a buying criterion.
Severity: 1 to 2 (daily annoyance, not a loss; many very small contractors run on a phone and a notebook)
How often: daily for those who have the software
Smallest fix: ask the first customer what they use. Until a connector exists, a "Copy job details" button on a job (name, number, address, scope as plain text) removes most of the retyping.
Effort: S (copy button), L (a real connector)
Planned already? no (UC21 P1 unscheduled)
Confidence: medium. Would change my mind: the first customer uses no such software.

## Keep
1. "Booked" only after the calendar write, with a visible "not confirmed yet" state. This is the opposite of the booking and wrong-information complaints above; do not trade it for speed.
2. Cancellation only through the Stripe portal with no save offers (docs/26-measurement.md lines 48 and 78). Cancellation friction is the single most repeated complaint on Trustpilot for Smith.ai, Frontdesk AI and Goodcall.
3. Approved facts only, no invented prices, plus the "Questions it could not answer" loop in S3. It turns the receptionist's misses into a to-do list for the owner, which no competitor page I read offers.

## Notes for the lead
- Add to the S9 voice evaluation brief when written: the agent must not talk over a caller reading out a phone number or email, must end the call after a completed booking, and must not leave dead air. Sources: Ruby Trustpilot and the RingCentral community thread above (single posters each, so low weight).
- Commercial, not UX: the $599 setup fee has no stated refund rule, and refund disputes after short trials are the loudest Trustpilot theme for Frontdesk AI. Worth a one-line policy before the first invoice.
- Could not check: Housecall Pro's own AI Team page (search results only), Smith.ai's G2 page (403), Jobber's feature table for Spanish (not stated), real Reddit threads (search returned none), anything behind a login.

## Sources
- https://www.getjobber.com/ai-receptionist/
- https://help.getjobber.com/en/articles/receptionistpowered-by-jobber-ai/ (seen in search results, not fetched)
- https://www.getjobber.com/features/two-way-text-messaging/ (seen in search results, not fetched)
- https://www.joist.com/features/ai-receptionist/
- https://heyrosie.com/pricing
- https://heyrosie.com/support/en/collections/19718184-handling-calls
- https://heyrosie.com/blog/how-an-ai-answering-service-can-transform-your-home-services-business
- https://apps.apple.com/us/app/id6757593086
- https://smithaivoiceassistant.freshdesk.com/support/solutions/articles/151000231231-conditional-instant-sms-and-email-summaries-for-ai-receptionist
- https://help.servicetitan.com/release-hub/docs/en/handle-calls-from-spanish-speaking-customers-with-voice-agent-spanish-language-s
- https://www.cloudtalk.io/blog/best-ai-answering-service-for-contractors/
- https://www.trustpilot.com/review/smith.ai
- https://www.trustpilot.com/review/goodcall.com
- https://www.trustpilot.com/review/ruby.com
- https://www.trustpilot.com/review/myaifrontdesk.com
- https://community.ringcentral.com/ai-receptionist-air-41/ai-receptionist-cutting-callers-off-and-not-ending-calls-11694
- https://gethearth.com/?p=11973 (vendor marketing)
- https://vibegraveyard.ai/story/simcoai-ai-receptionist-wrong-service-appointment-times/ (seen in search results, not fetched)
