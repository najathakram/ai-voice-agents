# oiee website fact pack (2026-12-15)
Status: BUILT = code on branch feat/design-system; PLANNED = docs only; UNKNOWN = not in repo. Nothing here is decided or approved copy. Many billing lines are marked "OWNER" in code: wording awaits owner release.

## 1 What happens for the caller
- Calls reach oiee only when the business does not answer (busy or no answer forwarding); answered calls bypass the AI. PLANNED. docs/13-srs.md:5
- Receptionist says it is the virtual receptionist and never claims to be a person. BUILT. docs/12-agent.md:2; src/modules/receptionist/skills.ts:11
- Answers only approved business facts; if unknown, offers a callback. PLANNED/BUILT. docs/13-srs.md:7; docs/15-use-cases.md:8
- Captures project, location, scope, timing and contact as a lead. BUILT. docs/12-agent.md:6; docs/01-product.md:12
- Books a site visit: offers real open times, reads back day/time/name, books only after a clear yes, says "booked" only once the calendar write is confirmed. Prompt v2 owner-approved 2026-12-14 but release waits for staging keys, "Not live". PLANNED. docs/agent/receptionist-prompt.v2.draft.md:3,13-16
- If booking is unconfirmed it says the request is not confirmed yet and someone will call. PLANNED. docs/agent/receptionist-prompt.v2.draft.md:30
- Takes a message / callback request when a person is needed. BUILT. src/modules/receptionist/skills.ts:60
- Live transfer to one approved number only, never a number the caller supplies. BUILT (code); live use UNKNOWN. src/modules/receptionist/transfer.ts:2; docs/12-agent.md:8
- Emergency: follows an approved safety script, escalates, gives no repair advice, does not end the call while caller describes an emergency. BUILT. src/modules/receptionist/skills.ts:62,69
- Texting the caller back: built (consent, opt-out, quiet hours 9 pm to 8 am), but carrier registration pending and the receptionist must never promise a text. BUILT. docs/adr/ADR-007-notifications.md:13,23; docs/agent/receptionist-prompt.v2.draft.md:16
- Call does not end with dead air or talk over a caller reading a number (test criteria). PLANNED. docs/18-release.md:45

## 2 What the owner gets
- Dashboard screens: Today (queue of calls needing action), Calls and call detail, Customers, Appointments, Alerts, Billing, Settings (business, receptionist, scheduling, forwarding, pause, team, notifications). BUILT. src/app/(app)/ (page files)
- Call detail: transcript, summary, recording player when consented. BUILT. docs/06-ui.md:30; src/modules/calls/recording.ts:5-12
- Installable phone app (PWA, Add to Home Screen; not a native iOS/Android app); no personal data cached offline. BUILT. docs/adr/ADR-005-installable-app.md:13; docs/01-product.md:32
- Alerts: bell, email, and a text for urgent calls (owners and managers only). Email "Not connected yet" until set up. BUILT. docs/adr/ADR-007-notifications.md:12-13
- Calendar: Google Calendar first, Outlook later; or oiee's own calendar if none connected. BUILT/PLANNED. docs/05-booking.md:3; docs/agent/receptionist-prompt.v2.draft.md:39
- Team roles: owner, manager, staff (invite and revoke by owner). BUILT. src/modules/tenancy/model.ts:3; src/modules/team/actions.ts:42
- Owner can pause the receptionist (scheduled or now). BUILT. src/app/(app)/settings/(sections)/pause/page.tsx
- Export of call list. BUILT. src/app/api/exports/calls/route.ts:13

## 3 Rules for the receptionist
- Never says a price the pricing tool did not give; no guessing, matching, discounts or guaranteed final price; says an estimator will follow up. BUILT. src/modules/receptionist/skills.ts:18-19
- Never asks personal details as a condition for a price range. BUILT. skills.ts:17
- No technical or code advice; no claimed licence/insurance the business did not confirm. BUILT. skills.ts:25
- Never cancels or moves a visit (takes a callback); never two bookings per call. PLANNED. docs/agent/receptionist-prompt.v2.draft.md:16
- Existing-customer details only after identity verification, else callback. PLANNED. docs/01-product.md:29
- Business hours and service area are part of the approved facts; exact hours behaviour UNKNOWN. docs/13-srs.md:7

## 4 Who it is for
- Small construction/trade businesses: roofers, plumbers, electricians named. BUILT (brand). docs/27-brand.md:56
- Docs say "construction contractors", first customer a construction business. docs/01-product.md:3; docs/13-srs.md:2
- Business size limits: UNKNOWN.
- Countries: plans in USD only (DB rejects other currency); US numbers implied; other countries UNKNOWN. supabase/tests/database/050_billing.test.sql:85
- Languages: English live. Spanish built but OFF until a fluent reviewer signs; no review recorded. BUILT (off). src/modules/receptionist/fixed-lines.ts:7,129-133

## 5 Plans and prices (one plan "standard", seeded in DB)
- Monthly price 299 USD. BUILT. supabase/migrations/20261212050000_billing.sql:332 (29900 cents)
- One-time setup fee 599 USD. BUILT. billing.sql:332 (59900); docs/10-economics.md:45
- Includes 1,000 receptionist minutes a month. BUILT. billing.sql:333
- Extra minute 0.25 USD defined (25 cents) but overage switch is OFF; nothing billed. Owner answer 2026-12-11 "overage off". BUILT. billing.sql:333,334; memory owner-answers-2026-12-11
- Usage alerts at 80% and 100% of minutes; receptionist keeps answering after. BUILT. billing.sql:333; src/modules/billing/copy.ts:71
- Minute = time on a completed call from answer to hang up, incl. after transfer. BUILT. copy.ts:51
- Rounding: add up the month's seconds, round total up to next minute. BUILT. billing.sql:333 (period_ceil); copy.ts:58
- Setup fee refunded in full if oiee does not answer a real customer call within 14 days of payment (reviewed by a person; refund window 336 h). Marked for lawyer check. BUILT. copy.ts:140; billing.sql:334
- Grace period on failed payment: 7 days, no abrupt disconnection. BUILT. billing.sql:333; docs/15-use-cases.md:36
- Payment provider: Stripe Checkout and customer portal; no card data stored by oiee. BUILT/PLANNED. docs/15-use-cases.md:36
- Free trial: UNKNOWN (none in repo). Contract term/cancellation notice: UNKNOWN (docs mention a managed-service agreement). docs/09-operations.md:5
- Prices are "proposed", to be reviewed against real usage. PLANNED. docs/10-economics.md:45

## 6 Getting started
- Managed onboarding by oiee staff, not self-service. PLANNED. docs/13-srs.md:2; docs/01-product.md:3
- Steps: sign agreement and recording/retention policy; collect trade, services, service area, approved pricing, staff calendars; oiee creates account, invites owner, provisions the receptionist and a dedicated number; connect calendar; test on direct number first; set carrier forwarding; acceptance test, owner approval, switch on in an agreed window; watch first real calls. PLANNED. docs/09-operations.md:5-9
- Business keeps its public number; forwards on busy/no-answer (target 15-20 s ring); rollback tested. PLANNED. docs/09-operations.md:8; docs/13-srs.md:5
- Carrier support for conditional forwarding must be confirmed per carrier. PLANNED. docs/09-operations.md:8
- Time to get live: UNKNOWN.

## 7 Integrations
- Phone: Twilio numbers (SIP); voice by Phonic. PLANNED/BUILT. docs/00-decisions.md:2
- Calendar: Google (OAuth), Outlook later. docs/05-booking.md:3
- Payments: Stripe. docs/00-decisions.md:2
- Email alerts: Resend. memory owner-answers-2026-12-11; docs/09-operations.md:83
- SMS: built, awaiting carrier approval ("usually up to 5 business days"). docs/adr/ADR-007-notifications.md:13
- Not supported at MVP: outbound cold calling, taking card payments by voice, formal estimates, native iOS/Android apps, live call takeover, CRM/ERP export (P1 later). docs/01-product.md:21,32

## 8 Trust
- Tenant data isolated by database rules; MFA required for platform admins; audit logs. BUILT/PLANNED. docs/07-security.md:2
- Recording only with consent; if caller declines, call not recorded. Recordings are private, played through short-lived (5 minute) links. BUILT. src/modules/calls/recording.ts:3,10; docs/07-security.md:5
- Retention: set by policy agreed with each client; period UNKNOWN. recording.ts:8; docs/18-release.md:41
- Deletion/export: workflow planned; offboarding deletes data in provider and app. PLANNED. docs/18-release.md:49
- Data location: Supabase and Vercel, region UNKNOWN. docs/00-decisions.md:2
- Events saved before acknowledging, retried, reconciled; no lost calls. BUILT. docs/adr/ADR-005-durable-jobs.md:6
- Failure fallback: operator switches to tested carrier fallback or voicemail; automatic fallback NOT claimed unless tested. PLANNED. docs/15-use-cases.md:38
- No uptime SLA: "no SLA implied". docs/13-srs.md:28. Speed goal median reply under 900 ms (target, not guaranteed). docs/13-srs.md:27
- Recorded-call disclosure wording: "I'm the virtual receptionist". docs/12-agent.md:2

## 9 Support
- How a customer reaches a human, hours, severity and response times: UNKNOWN (to be agreed). docs/18-release.md:49
- Alerts mention "contact us" but no channel is named. docs/adr/ADR-007-notifications.md:13

## 10 Company
- Legal name, location, contact email, phone, address: UNKNOWN.
- Name: oiee (lower case), "On It, Every Inquiry"; domain oiee.io; promise "every caller is answered, and you know what to do next". docs/27-brand.md:55-57
- Brand: patina green #0F665B, copper dot, Atkinson Hyperlegible Next for the website. docs/27-brand.md:124
- Voice rules: no exclamation marks; avoid lead, ticket, AI, agent, tenant; no jokes about missed calls. docs/27-brand.md:65-69
- Product not yet live: "Proposed, not deployed"; no customer yet. README.md:8

## 11 Open questions a visitor will ask
1. Is there a free trial or demo number? 2. Contract length and how to cancel? 3. Which countries and carriers work? 4. How long to go live? 5. Where is data stored and for how long? 6. Is a call recorded and what is said to the caller? 7. Can it text me and the caller? (carrier approval pending) 8. Spanish? 9. What happens in an outage? 10. How do I reach support and when? 11. Company name, address, email. 12. Customers, reviews, case studies (none). 13. Is online booking live yet? (not until staging release) 14. What counts as overage and will it ever bill? 15. Which business sizes and trades beyond construction?
