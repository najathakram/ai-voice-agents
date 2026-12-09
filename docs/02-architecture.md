# System architecture and decisions
```mermaid
flowchart TD
 A[Existing business number] --> B{Answered by human?}
 B -->|Yes| C[Normal call]
 B -->|Busy / no answer| D[Dedicated DID]
 D --> E[Phonic hosted voice]
 E <-->|HTTPS tools| F[Next.js server APIs]
 E -->|Post-call event| G[Durable webhook inbox]
 G --> H[Worker / scheduled retries]
 H --> I[(Supabase Postgres)]
 F --> I
 F --> J[Calendar provider]
 F --> K[Stripe]
 H --> L[Email / SMS]
 M[Client PWA] --> F
 N[Platform admin] --> F
 I --> O[Private recording storage or authorized provider access]
```
## Components
One Next.js TypeScript app, server route handlers for webhooks/tools, service modules for domain logic, Supabase Auth/Postgres/RLS/storage, Stripe Checkout/Portal/usage, FullCalendar Standard, Zod, Playwright/Vitest. Durable inbox/outbox in Postgres and bounded scheduled worker; no fire-and-forget serverless tasks. Managed Vercel deployment initially. Add dedicated worker only for workload/timeout needs.
## Candidate foundations
- https://github.com/nextjs/saas-starter (MIT SaaS base; audit auth adaptation)
- https://github.com/Sainigurnoor511/frontdesk-ai (receptionist UI/booking reference; audit license and incomplete inbound/billing)
- https://github.com/charannyk06/voice-agent-oss (voice/billing reference; audit actual license, tenant boundaries and provider coupling)
- https://github.com/opentoolsorg/voicedesk (voice-specific reference)
- https://github.com/alextselegidis/easyappointments (GPL-3.0 scheduling candidate; separate PHP/MySQL service)
- https://github.com/calcom/cal.diy (MIT, maintainers' non-production caveat)
- https://github.com/fullcalendar/fullcalendar (Standard MIT; premium modules separate)
## Audit gate
For each candidate record commit hash, license and notices, actual build, tests, migrations, auth and RLS, billing, Phonic coupling, outstanding CVEs, maintenance and complexity. Choose based on working features and replacement effort, not stars. No mass merging repos. Default official Supabase scaffold with one auth system; native TypeScript scheduler + FullCalendar; managed Cal.com API only if faster and commercial terms acceptable. Use adapter interfaces for portability.
## Provider boundaries
VoiceProvider: provision/update agent, fetch conversation, fetch authorized audio, verify event, reconcile usage. CalendarProvider: availability, create/update/cancel, reconcile. BillingProvider: customer, checkout, portal, report overage, reconcile. PhoneProvider: provision DID, configure routing, inspect status, release after rollback. Implement only selected providers first.
