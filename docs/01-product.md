# Product requirements (PRD) and use cases
## Goal
Recover missed calls and convert qualified inquiries into appointments while preserving human control. Audience: oiee is for contractors: plumbers, roofers, builders, electricians and HVAC companies. It also fits any business that takes calls from customers, such as clinics, salons, cleaners, law and accounting offices, property managers and repair shops. First release is a managed service, not a self-service voice builder.
## Actors
Owner (billing/settings/all tenant data), manager (leads, bookings, calls, approved knowledge), staff (assigned bookings/leads), viewer (read-only), platform admin (tenant provisioning and support), service agent (narrow tool scopes), caller (no portal access).
## Functional requirements
| ID | Requirement | Priority / acceptance |
|---|---|---|
| FR01 | Conditional busy/no-answer forwarding | P0: normal answered calls bypass AI; forwarding and rollback tested |
| FR02 | Agent greeting and business FAQs | P0: disclose virtual receptionist, retrieve approved facts, abstain if missing |
| FR03 | Lead qualification and price shoppers | P0: capture project, location, scope, timeline; use only approved range; no discounts without policy |
| FR04 | Book site visit/consultation | P0: verified availability, caller confirmation, exactly one event |
| FR05 | Call history and detail | P0: filters, duration, disposition, transcript, summary, audio when authorized |
| FR06 | Lead records | P0: linked call, customer details, assignment and follow-up status |
| FR07 | Calendar portal | P0: upcoming, cancel/reschedule, manual bookings, business hours |
| FR08 | Owner notifications | P0: new lead/booking/callback email, delivery status |
| FR09 | Billing | P0: plan, invoice history, payment method via Stripe portal, usage and overages |
| FR10 | Agent configuration | P0: greeting, hours, services, prices, handoff, version/publish approval |
| FR11 | Admin provisioning | P0: tenant, number, agent mapping, activation and routing checklist |
| FR12 | Mobile web app | P0: responsive portal; P1: installable PWA; no sensitive offline cache |
| FR13 | SMS and CRM integration | P1: registered consent-aware messaging and optional external CRM |
| FR14 | Live listen/takeover | P2: only if vendor capabilities and consent verified; not MVP |
## Illustrative product flows (canonical UC IDs in 15-use-cases)
Inbound call: caller dials public DID → rings client → carrier forwards on busy/no-answer → dedicated DID → Phonic → published agent → conversation → post-call sync. Exception: provider unavailable → carrier-approved backup or voicemail; never loop.
Price shopper: acknowledge → gather minimum project scope → service/price lookup → explain assumptions and exclusions → offer visit or callback. No invented rate or guarantees.
Booking: query eligible staff and available slots → caller chooses → confirm details → hold/write event → report success only after committed result → notify. Conflict: offer fresh alternatives.
Owner reviews call: authenticated tenant member filters calls → opens transcript, summary, authorized recording → edits lead status or feedback (original record immutable).
Owner pays: choose plan → Stripe Checkout → verified webhook activates account → customer portal manages card/invoices. Payment failure enters grace state and agreed routing fallback, never silent disconnection.
Existing customer: verify identity before revealing project/booking details; otherwise request callback.
Settings change: draft approved facts → preview/test → publish version → subsequent call receives that version. Rollback available.
## Out of scope MVP
Outbound cold calling, payment card collection by voice, autonomous formal estimates, native iOS/Android, live call takeover, visual workflow builder, full dispatch/route optimization, multi-provider failover media engine.
