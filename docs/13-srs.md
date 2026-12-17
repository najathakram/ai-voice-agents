# 13 | Software Requirements Specification (SRS)
Scope: managed overflow receptionist for first paying customer. oiee is for contractors: plumbers, roofers, builders, electricians and HVAC companies. It also fits any business that takes calls from customers, such as clinics, salons, cleaners, law and accounting offices, property managers and repair shops. The product is multi-tenant from day one, but a business owner can sign up and set up their own business (setup first, pay at Go live); platform staff connect its number and phone agent after its first payment. Roles: caller, owner, manager, estimator/staff, platform admin and service identity.

| ID | Shall requirement | Priority | Acceptance |
|---|---|---|---|
| SRS-01 | Preserve existing public number and conditional forwarding | P0 | Normal calls bypass AI; busy/no-answer tested and reversible |
| SRS-02 | Use approved greeting, identify virtual receptionist, apply consent | P0 | Approved recordings demonstrate behavior |
| SRS-03 | Answer service, area, hours and policy questions from approved facts | P0 | No unsupported commitments in test suite |
| SRS-04 | Qualify leads and handle competitor/price questions | P0 | Capture caller-provided scope, contact, timing, and price objections |
| SRS-05 | Return only approved pricing or explain inability to quote | P0 | Backend rejects unauthorized range/discount |
| SRS-06 | Book appointments after explicit confirmation | P0 | Calendar write verified, concurrency tested |
| SRS-07 | Cancel/reschedule authorized appointments | P0 | Verified caller or authorized portal user, old/new state reconciled |
| SRS-08 | Transfer only to approved destinations or create callback | P0 | No forwarding loops; failed transfer handled |
| SRS-09 | Display call history, speaker transcript, summary and permitted audio | P0 | Real test call visible, filterable and tenant-scoped |
| SRS-10 | Track contacts, leads, follow-up, bookings and notes | P0 | Owner can review and update; source call retained |
| SRS-11 | Manage tenant membership and roles | P0 | Invited users and revocation work; negative tests pass |
| SRS-12 | Take subscription payment, show invoices, meter usage | P0 | Stripe test-mode checkout/portal and duplicate webhook tests |
| SRS-13 | Provide responsive mobile and desktop portal | P0 | 360px viewport and desktop workflows; no PII offline |
| SRS-14 | Admin can provision, suspend, publish and roll back | P0 | Audited, explicit approval, fallback retained |
| SRS-15 | Notify owner on qualified lead, booking or failed action | P0 | Durable outbox and delivery status |
| SRS-16 | Enforce tenant isolation and recording privacy | P0 | RLS, signed audio links, scoped tools and deletion tests |
| SRS-17 | Recover missing provider events and reconcile payments/booking | P0 | Simulated dropped event recovered without duplicates |
| SRS-18 | Manage services and approved knowledge | P1 | Draft/approval/publish; no unapproved facts |
| SRS-19 | Export authorized leads to CRM/ERP | P1 | Stable external ID, retries and audit |
| SRS-20 | Install mobile PWA | P1 | Manifest/icons; no sensitive offline cache |
| SRS-21 | Provide admin usage, cost and alerting | P0 | Tenant and aggregate usage reconcile to vendor data |
| SRS-22 | Show degraded status and route to fallback | P0 | Approved outage test and rollback exercise |

## Nonfunctional acceptance
Security: zero known critical/high exploitable issues at launch, zero cross-tenant access, server-side secrets. Reliability: no lost acknowledged webhook in fault-injection test; exact-once business effects under at-least-once delivery. Performance targets (not guaranteed): ordinary turn median <900ms on test phone calls, dashboard P95 <2s on agreed pilot load, tool read P95 <800ms excluding third-party writes. Booking: zero internal overlap and no confirmed result without external confirmation. Accessibility: keyboard navigation, labeled forms, readable contrast, 44px mobile tap targets as design goal. Data retention: agree policy with client and verify deletion in all providers. Availability and support hours must be agreed; no SLA implied. P0 gates are mandatory, P1 may follow after controlled launch.
