# 00 | Executive decision and repository reuse
## Recommended architecture
One Next.js TypeScript application, modular server-side domain modules, Supabase Auth/Postgres/RLS/Storage, durable jobs (a Postgres table claimed with SKIP LOCKED, fired by pg_cron; ADR-005), hosted Phonic per-tenant agents, Twilio-owned DIDs, Stripe Checkout/Portal/Billing and FullCalendar Standard. Deployment: Vercel, separate staging and production. Google Calendar first; Outlook later. A PWA serves desktop and mobile. No separate speech stack or GPU. Do not create empty monorepo packages before needed.

## Reuse decision register
| Component | Source | Action | Why / gate |
|---|---|---|---|
| App and auth | Supabase with-supabase official template | Default scaffold | Native SSR cookie auth; add membership/RLS |
| SaaS alternative | JimmyBlanquet/saas-starter | Audit first, only replace default if passes | Claims Supabase Auth, RLS, Stripe; verify license, migrations, tests |
| Billing/team patterns | nextjs/saas-starter | Reference, selectively reuse licensed code | Avoid importing its second auth system |
| Receptionist UI | Sainigurnoor511/frontdesk-ai | Reference or cherry-pick compatible modules | Do not inherit voice worker; test licensing and actual APIs |
| Voice SaaS | charannyk06/voice-agent-oss | Reference usage/call UI | Avoid Clerk, alternate voice stack and duplicated DB |
| UI primitives | shadcn/ui | Install individual blocks | Data tables, forms, sidebar, dialogs, sheets |
| Calendar | FullCalendar Standard | Install official React/core/daygrid/timegrid packages | MIT standard; no premium resource timeline |
| Scheduling service | Easy!Appointments | Optional alternative, not MVP | GPL-3.0; separate PHP/MySQL, assess isolation and license |
| Scheduling service | Cal.diy | Reference only | MIT but maintainers caution against production use |
| Scheduling service | Cal.com hosted API | Optional paid fallback | Verify pricing, white-label, booking semantics |
| Voice | Phonic SDK/API and Skills | Direct integration | Hosted voice; no LiveKit, Pipecat or Dograh needed |
| Telephony | Twilio SIP / SDK | Integrate | Own forwarding number; tested routing |
| Payments | Stripe SDK + Checkout/Portal | Integrate | No custom card collection |
| Validation/testing | Zod, Vitest, Playwright, pgTAP | Install | Contracts, unit/E2E, RLS tests |
| Development guidance | Phonic-Co/skills, RobStrayer/voice-agent-skills, Cekura skills | Audit and pin selected skills | Guidance only; no runtime installation implied |

## Audit procedure (time-box 1 working day)
Clone candidates to disposable folders, not into product repo. Record commit SHA, license and third-party notices, release/activity, dependencies and vulnerabilities, build/test logs, actual tenant checks, stripe/webhook handling, calendar behavior and time to remove competing auth/voice dependencies. Score: 30% security/tenancy, 25% working functionality, 20% adaptation effort, 15% maintainability, 10% license/operational risk; license or critical security failure is disqualifying. Choose ONE foundation. Default if no clear winner: official Supabase starter. Keep a third-party notice register and exact pinned versions. Do not copy unknown-license code.

## Sources reviewed (public documentation, 9 Dec 2026)
- https://supabase.com/docs/guides/getting-started/quickstarts/nextjs
- https://github.com/nextjs/saas-starter ; https://github.com/JimmyBlanquet/saas-starter
- https://github.com/Sainigurnoor511/frontdesk-ai ; https://github.com/charannyk06/voice-agent-oss
- https://github.com/vercel/nextjs-subscription-payments (archived; do not fork)
- https://fullcalendar.io/license ; https://github.com/alextselegidis/easyappointments ; https://github.com/calcom/cal.diy
- https://docs.phonic.ai/docs/build/with-webhooks/via-webhooks ; https://docs.phonic.ai/docs/build/tools/webhook_tools
- https://docs.phonic.ai/docs/phone-numbers/using_custom_phone_numbers ; https://docs.phonic.ai/api-reference/webhooks/create
- https://github.com/Phonic-Co/skills ; https://github.com/RobStrayer/voice-agent-skills ; https://github.com/cekura-ai/cekura-skills
- https://docs.stripe.com/billing ; https://supabase.com/docs/guides/database/postgres/row-level-security

No repository has been cloned, built, security-audited or benchmarked in this review. All selection claims are documentation-based. The customer trade, phone carrier, booking policies, call volume, privacy rules, and commercial provider terms remain unresolved.
