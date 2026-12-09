# 15 | Use case catalog and specifications
Actor names: Caller (C), Owner (O), Manager (M), Staff (S), Admin (A), AI/service (V), external provider (P). Diagram source: `diagrams/use-cases.dot`.

| UC | Actor | Use case | Precondition | Successful outcome / alternative |
|---|---|---|---|---|
| UC01 | C | Reach business | Published number active | Human answers or forwarded AI; fallback if unavailable |
| UC02 | C/V | Ask business FAQ | Approved facts published | Accurate answer or callback for unknown |
| UC03 | C/V | Qualify new project | Caller willing to share details | Lead created with source; incomplete marked incomplete |
| UC04 | C/V | Ask price / price match | Approved pricing rules optional | Approved range and assumptions or estimator review |
| UC05 | C/V | Book site visit | Eligible project, calendar active | Confirmed appointment and notification or pending/callback |
| UC06 | C/V | Reschedule/cancel | Identity verified | Change reconciled; failure preserves known state |
| UC07 | C/V | Transfer or callback | Approved direct contact | Transfer success or recorded callback |
| UC08 | C/V | Existing project inquiry | Identity verified where needed | Approved status or human referral |
| UC09 | C/V | Complaint or urgent request | Policy configured | Safe escalation, no unsupported promises |
| UC10 | O/M | Review call | Membership and recording consent | Authorized transcript, summary, audio |
| UC11 | O/M/S | Manage lead | Role and assignment | Status/notes updated, audit |
| UC12 | O/M/S | Review/manage booking | Role and calendar connection | Calendar and portal consistent |
| UC13 | O | Pay/manage subscription | Owner and Stripe mapping | Hosted checkout/portal, invoice state reconciled |
| UC14 | O/M | Manage knowledge | Edit permission | Draft submitted; approved release published |
| UC15 | O | Manage users and settings | Owner role | Invitation/revocation and audit |
| UC16 | A | Provision tenant and agent | Service contract and approvals | Scoped project, DID and test account created |
| UC17 | A | Publish/rollback agent | Tested release | Version recorded, previous release restorable |
| UC18 | A | Incident recovery | Alert or failed job | Fallback or replay/reconcile; incident documented |
| UC19 | V/P | Process conversation event | Verified event | Durable call/usage record, deduplicated |
| UC20 | O/M | Export/delete records | Authorized request/retention policy | Scoped export or deletion evidence |
| UC21 | V/P | Export lead to ERP | Approved integration | Idempotent upsert and status, manual retry |
| UC22 | O | Configure forwarding modes | Carrier support and admin approval | Tested mode, status and rollback instructions |

## Detailed scenarios
**UC04 price shopper.** Caller asks for price. Agent acknowledges, asks what work and relevant dimensions are involved, verifies service area, queries approved rules, explains assumptions, invites appropriate next step. If caller refuses details, explain why pricing varies without forcing intake. If discount or competitor match requested, do not commit without explicit rule. Capture quote comparison as caller statement, not fact. Postcondition: lead and approved range reference or no-price outcome.

**UC05 booking.** Caller requests inspection. Agent checks service eligibility, obtains address/timezone and contact, offers valid slots; caller selects and confirms date/time. API creates hold and external event. Only on confirmed state may agent say booked. On timeout, pending with callback, never promise. Concurrent same slot: second caller receives alternatives. Send confirmation through approved channel and record delivery.

**UC10 call review.** Authorized member opens filtered call list, selects call, sees processing state, summary, speaker turns and lead/booking links. Audio is available only when consent and retention allow. Unauthorized user receives 404/403 without metadata. Deleted or delayed audio gets explicit state. Audit recording access as required.

**UC13 billing.** Owner chooses allowlisted plan, server creates hosted checkout with tenant mapping, Stripe webhook establishes verified status; customer portal manages payment method and invoices. Failed payment enters grace/fallback process, not abrupt disconnection. Duplicate webhook cannot duplicate subscription or usage. No card data stored by us.

**UC18 outage.** Alert detects Phonic/SIP/backend failure. Operator applies tested fallback, informs owner, preserves routing evidence, reconciles calls/jobs, and verifies recovery with test DID before reactivation. No claimed automatic fallback unless tested on carrier.
