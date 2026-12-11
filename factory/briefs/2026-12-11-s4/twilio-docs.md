# Twilio SMS compliance: docs findings (read 2026-12-10)
[read]=page fetched; [search]=search summary only, recheck. Help Center pages blocked my fetch.


## 1. A2P 10DLC
- Registration is required for any app-to-person SMS over a US 10DLC number, including individuals and hobbyists. [read] https://www.twilio.com/docs/messaging/compliance/a2p-10dlc (modified 2026-10-30)
- Brand types [read]: Sole Proprietor (1 campaign, 1,000 segments/day to T-Mobile); Low-Volume Standard (5 campaigns, 2,000/day); Standard (5 campaigns, 2,000 to unlimited by Trust Score). Standard and Low-Volume need a Tax ID; one Tax ID can register at most 5 brands.
- ISV flow [read] https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/onboarding-isv-api (modified 2026-10-30): the platform needs a Twilio Approved Primary Business Profile (type ISV Reseller or Partner), then creates a Secondary Customer Profile for EACH customer business, assigns it to the primary, runs an automated evaluation, then creates a BrandRegistration and an A2P campaign. So one brand per customer business, not one platform brand. (Partly read.)
- Campaign use cases [read] https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/collect-business-info (2026-10-30): MARKETING, CUSTOMER_CARE, 2FA, MIXED, LOW_VOLUME (Low-Volume Standard brands use LOW_VOLUME). Low-Volume Mixed: under 2,000 segments/day on T-Mobile, lower monthly fee [read, first URL]. Owner alerts plus booking confirmations fit CUSTOMER_CARE, or LOW_VOLUME per tenant at start.
- Fees [search, Twilio help article 1260803965530 and Vetting FAQ 11587910480155, "as of Aug 1 2025"; pages not readable by me]: brand $4.50 one time (Sole Prop and Low-Volume Standard); Standard brand $46 ($4.50 plus $41.50 secondary vetting); campaign vetting $15 one time, non-refundable; monthly campaign fee Sole Prop $2, Standard $10, Low-Volume Mixed $1.50. Pricing page lists no registration amounts; long code SMS is $0.0083 plus $0.0035 to $0.005 carrier fee per segment [read] https://www.twilio.com/en-us/sms/pricing/us (Nov 2026). Confirm amounts in Console before budgeting.
- Review time [search]: campaign up to 5 business days; an older quickstart said 10 to 15 days. https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/quickstart
- Unregistered traffic [read] https://www.twilio.com/docs/api/errors/30034 (modified 2026-04-21): messages from a 10DLC number not tied to an approved campaign are blocked with error 30034. Dates [search]: blocking began 2023-07-05, full block from 2023-08-31 or 09-01.

## 2. Toll-free verification (TFV)
- TFV review: three business days [read] https://www.twilio.com/docs/messaging/compliance/toll-free/api-onboarding (2026-12-01); older article says 3 to 5 [search].
- Unverified toll-free numbers are Restricted and "can't send SMS messages to the United States and Canada" until verified. [read] https://www.twilio.com/docs/messaging/compliance/toll-free/console-onboarding (modified 2026-12-01)
- TFV fee: not listed on either page.
- ISV [read, api-onboarding]: set up Primary Customer Profile as ISV Reseller or Partner; the primary must be approved before submitting for secondary customers; submissions carry opt-in image URL(s) (public), privacy policy URL, terms URL, opt-in keywords, confirmation message, help message sample. [search]: 5 numbers per entity max without justification; privacy and terms URL fields required since 2026-09-15 (error 30493).

## 3. Advanced Opt-Out
Source [read]: https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out (modified 2026-09-25)
- Default opt-out keywords on long code: STOP, UNSUBSCRIBE, END, QUIT, STOPALL, REVOKE, OPTOUT, CANCEL. Reserved: stop, start, unstop, help (not removable). Default confirmation and help reply text is not given on this page.
- After an opt-out, later sends to that number fail with 21610. https://www.twilio.com/docs/api/errors/21610 (modified 2026-03-11): the recipient opted out of your Twilio number, sender, or Messaging Service; resume only on START or another opt-in keyword.
- Scope: configured per Messaging Service; applies to all senders in that service's pool. Console and API cannot list blocked numbers.
- App learns of it: the inbound webhook to the Messaging Service carries `OptOutType` = START, STOP or HELP.
- Other languages: you can add language-specific keyword sets (41 languages listed, Spanish included). Twilio does not translate; you supply them.

## 4. Campaign content
Source [read]: https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/collect-business-info (2026-10-30)
- Description 40 to 4096 chars. Opt-in description (message_flow) 40 to 2048 chars: list EVERY opt-in method.
- Sample messages: 2 to 5, 20 to 1024 chars, name the brand, [brackets] for variables.
- Privacy policy and terms URLs: public, no login. Privacy policy must say mobile numbers are not shared, state message frequency, and include "Message and data rates may apply".
- Verbal opt-in [read] https://www.twilio.com/docs/api/errors/30909 (modified 2026-12-08): message flow must describe every sign-up path; link to instructions or a hosted screenshot anyone can open. That page defers verbal script rules to error 30979, which I did not read.
- Verbal opt-in [search, help article 11847054539547 and error 30909]: verbal consent is accepted for transactional messages with the FULL script in the flow description (not a one-line summary), plus a public link. Script covers: messages, frequency, "Msg & data rates may apply", HELP and STOP, terms and privacy links, explicit yes or no. Verbal alone is not enough for marketing. Verify at error 30979.

## 5. Status callbacks and signatures
- Statuses: queued, sent, delivered, undelivered, failed. POST to StatusCallback on each change with `MessageStatus`; `ErrorCode` present on failed or undelivered; delivered and undelivered SMS also carry `RawDlrDoneDate`. Parameters may change without notice. [read] https://www.twilio.com/docs/messaging/api/message-resource (modified 2026-03-09)
- Validation [read] https://www.twilio.com/docs/usage/webhooks/webhooks-security (2026-11-18): `X-Twilio-Signature` header; signs full URL plus sorted form params; exact URL; default HMAC-SHA1 with auth token; shared keys (HMAC_SHA256) preferred in production; if `X-Twilio-Webhooks-Signature-Settings` is present it names the key and algorithm.

## 6. Compliance Toolkit
- AI safeguards checked before send: quiet hours (federal default 9 PM to 8 AM local, plus state windows), consent and opt-out checks. Non-essential messages are rescheduled by default, or blocked with error 30610 in block mode. English-language US SMS only. [read] https://www.twilio.com/docs/messaging/features/compliance-toolkit (2026-12-01). That page states no GA status and no price.
- Price [search]: $0.015 per outbound SMS, unconfirmed (page I read shows none).

## 7. Content rules
- Public URL shorteners are filtered; use a branded domain you own. [search] https://help.twilio.com/articles/1260804572090
- SHAFT: firearms and vape not allowed; tobacco not allowed on long code or toll-free. [search] https://help.twilio.com/articles/360045004974

## 8. Spanish
- Advanced Opt-Out lets you add Spanish keyword sets (e.g. PARAR, DETENER) and replies. Twilio does not auto-translate. [read] advanced-opt-out page above. I found no rule that Spanish keywords are mandatory; English STOP and HELP must keep working.

## Outside steps for the owner (in order)
1. Create the Primary Business Profile in Trust Hub as ISV Reseller or Partner; wait for Twilio Approved. Fee: none found. Wait: not stated.
2. Register the platform's own brand (Standard or Low-Volume Standard) and a campaign for owner alerts, so you can test live. Brand $4.50 (Low-Volume) or $46 (Standard) [search]; campaign vetting $15; monthly $1.50 to $10. Wait: up to 5 business days, possibly 10 to 15.
3. Publish privacy policy and terms pages (required sentences) and a public page with the verbal consent script.
4. Buy US 10DLC numbers (monthly number price not read) and put them in a Messaging Service with Advanced Opt-Out on, linked to the approved campaign.
5. Per tenant at onboarding: Secondary Customer Profile, brand, campaign link. Same fees each time.
6. Alternative: toll-free verification, 3 business days, fee not found.

## Code must respect
- Send nothing until the sender is in a Messaging Service tied to an approved campaign (else 30034). Gate on a per-tenant "sms_ready" flag.
- Record consent per recipient: owner opt-in at setup; caller verbal consent with timestamp, call id, script version. No consent, no send.
- No marketing. No prices, public shortened URLs or SHAFT content.
- Each message names the business, and the first message to a caller includes "Msg & data rates may apply. Reply STOP to opt out, HELP for help" (matching the script the campaign filed).
- Verify X-Twilio-Signature with the SDK on the exact URL; persist before ACK; dedupe on MessageSid plus MessageStatus; accept unknown params; store ErrorCode.
- Do not reply to STOP/START/HELP from the app. Enforce local quiet hours in code for caller texts.
- Treat 21610 as a permanent suppression for that recipient and sender; do not retry. Store suppression on inbound `OptOutType` STOP, clear on START.

## Addendum (chair, 2026-12-10): verbal opt-in, error 30979 [read]
- https://www.twilio.com/docs/api/errors/30979 (modified 2026-12-08): the campaign message flow must hold the exact words used to ask for consent, word for word or a public link; covers phone calls and automated phone menus; say who asks, the question, the person's yes, and how it is recorded. A one-line summary is rejected. The script need not mention the privacy policy or terms.
- Fee help articles 1260803965530 and 11847054539547 render only with JavaScript; fees above stay [search]. Confirm in the Twilio Console before any money is committed.
