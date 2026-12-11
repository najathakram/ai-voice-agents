# Public reuse options (web research)

Read on 2026-12-10. Nothing was cloned, installed or run. GitHub figures (licence SPDX, stars, last push, latest release) come from `api.github.com/repos/<owner>/<repo>` read on 2026-12-10; npm figures from `registry.npmjs.org`. Pricing is from vendor pages read the same day and can change. "Verify" marks a figure the page did not state clearly or a claim from general knowledge that I did not re-read today.

Stack assumed: Next.js 16 App Router, TypeScript, Supabase Postgres/RLS/Auth, one deployable, serverless runtime, closed source.

Licence summary for the closed-product constraint: AGPL/GPL code (Twenty core, easy!appointments, pre-April-2026 Cal.com history, Linedesk-style GPL) cannot be linked or copied into the product. Everything marked MIT/Apache-2.0/BSD/ISC/PostgreSQL below is usable with attribution.

---

## 1. Durable background jobs on Postgres

| Candidate | Licence | Maintenance (read 2026-12-10) | Serverless Next.js fit | Replaces |
|---|---|---|---|---|
| Supabase Queues (pgmq) + Supabase Cron (pg_cron) | pgmq: PostgreSQL licence; pg_cron: PostgreSQL licence | pgmq 5,440 stars, last push 2026-11-18; pg_cron 3,933 stars, last push 2026-09-08. Supabase's own feature page still labelled Queues "Public Alpha" in search results; I found no GA notice (verify). | Best fit. Lives in the same Postgres. Cron can run SQL/functions or make an HTTP call (e.g. to an Edge Function or a Next.js route); can fire every second; Supabase advises at most 8 concurrent jobs, each under 10 minutes. pgmq gives send/read with visibility timeout, archive, delay. No built-in retry limit, backoff or dead-letter (third-party write-up, verify): we write those ourselves in SQL (`read_ct`, next-visible-at). | A hand-built `jobs` table with claim, retry and scheduled runs |
| pg-boss | MIT | 4,201 stars; latest release 12.41.0 (2026-12-04); last push 2026-12-09 | Needs Node 22.12+ and a polling worker (LISTEN/NOTIFY). README calls it "serverless function compatible" and offers SQL for non-Node, but the worker loop is the natural mode, so on Vercel it is awkward without a long-running process or a cron-triggered drain. Owns its own `pgboss` schema, uses claim with `SKIP LOCKED`, retry with backoff, scheduling, dedupe/singleton keys. | Claim/retry/backoff/schedule/dedupe logic, if we run any worker process |
| graphile-worker | MIT | 2,463 stars; latest release v0.18.1 (2026-12-01); last push 2026-12-02 | Node worker process (LISTEN/NOTIFY + polling), cron support. Same long-running-worker limitation as pg-boss. Pre-1.0 version number. | Same as pg-boss |
| Vercel Queues (Beta) + Vercel Cron/Schedules | Proprietary managed service; `@vercel/queue` SDK | Docs updated 2026-09-03, "Beta on all plans". Features: durable topics, retries, visibility timeouts, delay, idempotency keys, push consumers as Next.js route handlers. Cron Jobs are marked "legacy", moving to "Schedules"; Hobby plan: once per day only, Pro: once per minute, 100 jobs per project | Native to Vercel serverless, no worker. Vendor lock-in and Beta status. Jobs live outside Postgres, so transactional "write row + enqueue" needs an outbox. | Worker process, dispatcher |
| Vercel Workflows / Workflow SDK (`workflow` package) | SDK Apache-2.0 (vercel/workflow, 2,563 stars, last push 2026-12-11) | Managed service built on Queues; the same code runs elsewhere with a "Postgres World" adapter | Durable multi-step functions with sleep and retries; good for the booking saga (hold, calendar write, SMS). Newer, `5.0.0-beta` for multi-region. | Hand-written saga/state machine |
| Inngest | Server is not OSI open source (GitHub shows NOASSERTION; believed SSPL with delayed Apache, verify); `inngest` SDK 4.27.0 (2026-11-23) reads Apache-2.0 on npm (GitHub's detector says GPL-3.0 for inngest-js: licence file inconsistent, verify before use) | inngest server 6,118 stars, pushed 2026-12-11. Cloud: free 50,000 executions/month, 5 concurrent steps; Pro $99/month; Business $499/month | Works on serverless: Inngest calls a Next.js `/api/inngest` route. Retries, backoff, cron, step functions, debounce. Adds a third-party SaaS in the call path. | Everything in this need, as a service |
| Trigger.dev v4 | Apache-2.0 | 16,940 stars; latest release v4.9.6 (2026-12-10); last push 2026-12-11. Cloud: Free $0 ($5 credit, 20 concurrent, 10 schedules), Hobby $10/month, Pro $50/month | Runs tasks on its own compute (not inside our serverless function), so long jobs are fine. Extra runtime to operate or pay for. Overkill for short jobs. | Everything in this need, as a service |

Which work on serverless Next.js with no long-running worker: Supabase Cron + pgmq (a cron tick calls a route or an Edge Function that drains the queue), Vercel Queues, Vercel Workflows, Inngest, Trigger.dev. pg-boss and graphile-worker want a persistent process.

Take: "nothing good" does not apply; the closest fit to our constraints is Supabase Cron + pgmq with our own retry/backoff/dead-letter columns, or a plain `jobs` table claimed with `FOR UPDATE SKIP LOCKED` fired by Supabase Cron. Vercel Queues/Workflows is the strongest alternative if we accept Beta and lock-in.

Sources: https://github.com/timgit/pg-boss ; https://github.com/graphile/worker ; https://supabase.com/docs/guides/queues ; https://supabase.com/docs/guides/cron ; https://github.com/pgmq/pgmq ; https://github.com/citusdata/pg_cron ; https://vercel.com/docs/queues ; https://vercel.com/docs/workflows ; https://vercel.com/docs/cron-jobs/usage-and-pricing ; https://github.com/vercel/workflow ; https://www.inngest.com/pricing ; https://github.com/inngest/inngest ; https://github.com/inngest/inngest-js ; https://registry.npmjs.org/inngest/latest ; https://trigger.dev/pricing ; https://github.com/triggerdotdev/trigger.dev ; https://supabase.com/features/queues (via search).

---

## 2. Booking engine

| Candidate | Licence | Maintenance | Fit | What it would replace |
|---|---|---|---|---|
| Postgres exclusion constraint on `tstzrange` (`EXCLUDE USING GIST (resource WITH =, during WITH &&)`, needs `btree_gist`) | PostgreSQL (core feature) | Official Postgres docs section 8.17.10 | Perfect fit; Supabase supports `btree_gist`. Double-booking prevented in the DB, not the app. Holds that expire: add `status`, `expires_at` and make the constraint partial (`WHERE status IN ('held','confirmed')`) and have a job release expired holds (the exclusion constraint cannot express expiry itself). | Application-level double-booking checks |
| Google Calendar API: `freeBusy.query` + `events.insert` with client-supplied `id` | Google API terms | `freeBusy`: up to 50 calendars per request; busy ranges inclusive start, exclusive end. Event `id`: 5 to 1024 chars, base32hex (a-v, 0-9), unique per calendar; Google says it cannot guarantee ID collisions are detected at creation, so keep our own booking row as the source of truth and reconcile. Sync: `syncToken` incremental sync, 410 means full resync. Push watch channels are not auto-renewed, have no body, and a small share of notifications get dropped, so a periodic reconcile job is required. | Official SDK (`googleapis`). Fits serverless. | Custom two-way sync design (we still write the retry and reconcile job) |
| `@courierkit/availability` | MIT per npm (the GitHub repo jckw/courierkit shows no licence file, 0 stars: verify) | 0.1.0, 2026-02-03; one author | Stateless slot generation, interval subtraction. Tiny, young. Usable as a reference or vendored. | Slot generation from working hours minus busy |
| `scheduling-sdk` (recal-dev) | MIT | 0.7.2, modified 2026-09-25; 59 stars | TypeScript; open slots inside business hours excluding busy periods | Slot generation |
| `@kermank/slots` | MIT | 0.4.1, last modified 2025-01-30 (stale) | TS, timezone-aware, buffers | Slot generation (stale) |
| Cal.com / Cal.diy (`calcom/cal.com` on GitHub) | The public repo is now MIT (Cal.diy). Cal.com announced on 2026-04-15 that its production code moved to a private repo and that Cal.diy (the public MIT fork, enterprise code removed) is the open option. Earlier history of the repo was AGPL-3.0. | 50,740 stars, last push 2026-11-13 | Owner constraint says no production dependency on Cal.diy. Plainly: the MIT licence would allow reading or copying code from the current tree, but anything copied from commits before the April 2026 relicence is AGPL and must not enter the product. It is a Next.js/Prisma monolith with its own data model, not a library; slot logic is entangled with its schema. Use only as a reference for edge cases, with a licence check on each commit read. | Nothing directly |
| easy!appointments | GPL-3.0 | 4,539 stars, last push 2026-12-07 | PHP app, copyleft. Blocked: cannot be linked or copied. | Blocked |
| schedule-x | MIT | 2,622 stars, last push 2026-12-10 | It is a calendar UI, not an availability engine. We use FullCalendar Standard per the owner constraint (see need 9). | Not applicable |
| Nylas (paid API) | Proprietary | Free: $0 (5 accounts); Essentials $15/month; Pro $49/month ($43 annual). Extra accounts: $2.25 (Essentials) or $2.00 (Pro) per email+calendar account, calendar-only $1.70 / $1.50. Scheduler components included on every plan; white-label hosted Scheduler needs Pro Annual | Would replace Google sync, retries, reconciliation, with per-connected-account cost and a third party holding customer calendar tokens. | Two-way sync + reconciliation |
| Cronofy (paid API) | Proprietary | Pricing page read says API pricing "starting at $819/month" and "Start free" with no limits stated (verify with Cronofy sales; the figure looked high versus Nylas) | Same trade as Nylas, pricier. | Two-way sync |

Take: nothing replaces the booking core. The strongest reuse is the Postgres exclusion constraint plus the official Google API; a small MIT slot library (`scheduling-sdk` or vendoring `@courierkit/availability`) is optional. Nylas Pro at about $49/month plus $2 per calendar is the only paid shortcut worth pricing against the cost of writing sync and reconcile ourselves.

Sources: https://www.postgresql.org/docs/current/rangetypes.html ; https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query ; https://developers.google.com/workspace/calendar/api/v3/reference/events/insert ; https://developers.google.com/workspace/calendar/api/guides/sync ; https://developers.google.com/workspace/calendar/api/guides/push ; https://registry.npmjs.org/@courierkit/availability ; https://github.com/jckw/courierkit ; https://registry.npmjs.org/scheduling-sdk ; https://github.com/recal-dev/scheduling-sdk ; https://registry.npmjs.org/@kermank/slots ; https://cal.com/blog/cal-diy-open-source-to-closed-source ; https://itsfoss.com/news/cal-com-goes-proprietary/ ; https://github.com/calcom/cal.com ; https://raw.githubusercontent.com/calcom/cal.com/main/LICENSE ; https://github.com/alextselegidis/easyappointments ; https://github.com/schedule-x/schedule-x ; https://www.nylas.com/pricing/ ; https://www.cronofy.com/pricing

---

## 3. Webhook inbox (persist, ack, dedupe, replay)

| Candidate | Licence | Maintenance / price | Fit | Replaces |
|---|---|---|---|---|
| Hand-built `webhook_events` table + unique `(provider, event_id)` + background job | n/a | n/a | Recommended base: insert raw body and headers, return 2xx, process via the job queue from need 1. Stripe's own guidance: verify signature on the raw body, return 2xx first, process asynchronously, dedupe by event ID (and by `data.object` id + type for the rare double event), events can arrive out of order, auto-retry up to 3 days in live mode, manual resend up to 15 days (Dashboard) or 30 days (CLI). | The whole inbox |
| `svix` npm package (verification library) | MIT (svix-webhooks repo MIT, 3,530 stars, last push 2026-12-10; npm `svix` 2.11.2) | Active | Verifies Svix-style signatures (`svix-id`, `svix-timestamp`, `svix-signature`). Only useful if a provider signs this way; the main need is verifying Stripe/Twilio/Google, which have their own SDK verifiers (`stripe`, `twilio` `validateRequest`). Whether Phonic signs with Svix is not checked here: confirm in Phonic docs. | Signature verification for Svix-signed sources |
| Svix Ingest (hosted) | Service | Free 50,000 messages/month; Basic from $20/month; Professional from $490/month; Ingest included on every plan | Inbound webhook relay with retries and replay. Adds a hop and a third party before our database. | Persist/retry/replay |
| Hookdeck | Service (hookdeck-cli Apache-2.0, 373 stars, pushed 2026-12-10) | Developer free: 10,000 events/month, 3-day retention; Team from $39/month (7-day); Growth from $499/month. Inbound always accepted, excess queued. | Same trade as Svix Ingest. The pricing page read did not mention replay or dedupe, so confirm before relying. | Persist/retry/replay |
| Inngest webhooks | See need 1 | Cloud free tier 50,000 executions/month | Can receive webhooks and fan out to functions with retries; again a SaaS in the path. | Inbox + jobs |

Take: this is a small table plus the job queue. A hosted relay is optional insurance (it keeps accepting if our app is down) but adds a vendor and a place customer call data passes through. Stripe's webhook SDK handles verification; nothing else saves meaningful work.

Sources: https://docs.stripe.com/webhooks ; https://github.com/svix/svix-webhooks ; https://registry.npmjs.org/svix/latest ; https://www.svix.com/pricing/ ; https://hookdeck.com/pricing ; https://github.com/hookdeck/hookdeck-cli

---

## 4. SMS consent, STOP/HELP, quiet hours, US A2P 10DLC

What Twilio already does natively:

| Capability | What it does | Notes |
|---|---|---|
| Advanced Opt-Out (per Messaging Service, off by default) | Handles STOP-type keywords (stop, stopall, unsubscribe, cancel, end, quit), START/UNSTOP/YES, and HELP; sends the confirmation reply itself; blocks the number so later sends fail with error 21610; webhook includes `OptOutType` so the app must not send a second reply. Custom keywords per language (about 40) or country. | Cannot be disabled once on, except via support. Block list cannot be edited by API. Does not store consent records. Opt-outs do not cancel scheduled messages. |
| Messaging Service | Sender pool, sticky sender, smart encoding, message scheduling (15 minutes to 35 days ahead, `ScheduleType=fixed`, `SendAt`) | Scheduling needs a Messaging Service. |
| Compliance Toolkit (GA announced 2026-07-01, US SMS, English only) | Quiet hours (federal 9 pm to 8 am recipient local time plus state windows; non-essential messages rescheduled by default or blocked, error 30610), opt-out and Consent Management API checks, FCC Reassigned Numbers check every 30 days, known-litigator suppression (error 30640, needs enablement), AI essential vs non-essential classification with a `messageIntent` override, Contact API for ZIP code-based local time | Enabled in Console under Messaging > Settings > General. Pricing is on Twilio's SMS pricing page, no figure read. Not legal advice. |
| A2P 10DLC registration | Brand + Campaign; sole proprietor: 1 campaign, 1 number, about 1 message per second; Low-Volume Standard and Standard need a tax ID | Fees (Twilio help article via search, verify in Console): sole proprietor brand about $4.50 one time (older pages say $4), campaign vetting $15 one time, about $2 per month per campaign; Standard brand vetting $41.50 one time. |

| Library / sample | Licence | Maintenance | Note |
|---|---|---|---|
| `twilio` Node SDK | MIT | 1,545 stars, pushed 2026-12-08 | Official; use `validateRequest` for webhook signatures, `messages.create` with `messagingServiceSid`. |
| An npm package for TCPA consent plus quiet hours | n/a | Nothing good found | Search returned only vendor docs and a dependency-free tutorial using `Intl.DateTimeFormat`; no maintained package. |
| Official Twilio sample app for SMS opt-out in Next.js | n/a | Nothing good found in this pass | Not verified; Twilio docs pages above are the reference. |

Take: Twilio covers STOP/START/HELP replies and blocking natively; the Compliance Toolkit covers quiet hours and consent checks, if its price is acceptable. We still need our own consent ledger (who agreed, when, how, source call) because Advanced Opt-Out stores none, and our own pre-send check so the dashboard shows why a send was blocked. A2P registration is a manual process per customer brand, not code.

Sources: https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out ; https://www.twilio.com/docs/messaging/services ; https://www.twilio.com/docs/messaging/features/message-scheduling ; https://www.twilio.com/docs/messaging/features/compliance-toolkit ; https://www.twilio.com/en-us/blog/products/compliance-toolkit-generally-available ; https://www.twilio.com/docs/messaging/compliance/a2p-10dlc ; https://support.twilio.com/hc/en-us/articles/1260803965530 ; https://github.com/twilio/twilio-node

---

## 5. Stripe subscriptions: setup fee, refund rule, portal, webhooks into Supabase

| Candidate | Licence | Maintenance | Fit | Notes |
|---|---|---|---|---|
| `vercel/nextjs-subscription-payments` | MIT | 7,698 stars; archived by owner 2025-01-23; README says sunset and replaced by `nextjs/saas-starter` | It is the Supabase + Stripe pattern (Checkout, customer portal, webhooks syncing products, prices and subscriptions into Supabase tables). Old Next.js version, archived. Use as a pattern reference, not a base. | Replaces: product/price/subscription sync tables and webhook handler skeleton |
| `nextjs/saas-starter` | MIT | 16,298 stars; last push 2025-12-11 (a year old as of today) | Postgres with Drizzle, own JWT auth (not Supabase Auth), Stripe Checkout and portal, shadcn/ui. Auth model conflicts with ours. | Pattern reference for Checkout + portal + webhook |
| `stripe-samples/subscription-use-cases` | MIT | 910 stars; last push 2026-05-01 | Official Stripe sample: fixed price and usage-based subscriptions. | Pattern reference |
| Stripe docs patterns | n/a | Current | Checkout `mode=subscription` takes a recurring price plus a one-time price in `line_items` (setup fee); alternatives are `add_invoice_items` on subscription creation or a subscription schedule phase (I did not re-read the Checkout page today, verify field names). Customer portal: no-code or API sessions, update payment method, cancel, pause, invoices; limits: subscriptions with multiple products can be cancelled but not updated in the portal; portal sessions cannot be iframed. Refund rule: no native "refund within N days" automation; implement as our own rule calling the Refunds API (general knowledge, verify). | The core of the integration; `stripe` Node SDK is MIT (4,599 stars, pushed 2026-12-10). |
| Supabase "stripe-sync-engine" style packages | n/a | Not checked in this pass | The `supabase/supabase` examples folder has no Stripe example (checked 2026-12-10). | |

Take: no starter is a safe base (the Supabase one is archived, the current one uses different auth). The most reuse is the archived Vercel starter's schema and webhook mapping plus Stripe's documented webhook rules (raw body, 2xx quickly, dedupe by event ID, unordered events). Webhooks should go through the inbox in need 3.

Sources: https://github.com/vercel/nextjs-subscription-payments ; https://github.com/nextjs/saas-starter ; https://github.com/stripe-samples/subscription-use-cases ; https://docs.stripe.com/webhooks ; https://docs.stripe.com/customer-management ; https://docs.stripe.com/payments/checkout/build-subscriptions ; https://github.com/stripe/stripe-node ; https://api.github.com/repos/supabase/supabase/contents/examples

---

## 6. CRM contacts, duplicate merge, jobs pipeline

| Candidate | Licence | Maintenance | Fit | Replaces |
|---|---|---|---|---|
| Twenty | AGPLv3 for most code, separate commercial licence for files marked `@license Enterprise`; some packages MIT | 62,116 stars, pushed 2026-12-11 | An app, not a library. AGPL blocks linking or copying into our closed product. Could only run as a separate self-hosted product, which breaks one-deployable. Blocked. | Blocked |
| Atomic CRM (marmelab) | MIT | 1,484 stars, pushed 2026-12-10 | React + shadcn/ui + Supabase (Postgres/Auth). Contacts, tasks, notes, Kanban deal pipeline, import/export; components shipped as a shadcn registry so they can be copied in. Uses React-admin style SPA, not Next.js App Router; no duplicate merge. Good reference for the schema and the Kanban pipeline; copying components is permitted under MIT. | Contacts, notes, deals pipeline UI and schema ideas |
| Dedupe libraries (`have-we-met`, `entity-resolve`, `goldenmatch` TS port, `contact-deduplication-lib` v0.4.0) | MIT shown for `have-we-met` and `goldenmatch`; others unverified | Small projects, not checked for recency | General entity resolution; none documented phone or email normalisation. | Fuzzy dup detection |
| Postgres itself | PostgreSQL | n/a | Unique `(tenant_id, phone_e164)`; `pg_trgm` similarity for name matches; a merge function in SQL that repoints foreign keys inside a transaction. | Merge logic |
| SuiteCRM, EspoCRM, Frappe CRM | AGPL / GPL family (not re-read today) | n/a | Apps; copyleft. Blocked. | Blocked |

Take: no permissive library for contact merge exists that I would trust; "nothing good" for merge. Atomic CRM is the only permissive, Supabase-native reference worth reading for the contact/deal schema.

Sources: https://github.com/twentyhq/twenty ; https://raw.githubusercontent.com/twentyhq/twenty/main/LICENSE ; https://github.com/marmelab/atomic-crm ; https://www.pkgstats.com/pkg:have-we-met ; https://www.pkgstats.com/pkg:entity-resolve ; https://www.pkgstats.com/pkg:contact-deduplication-lib

---

## 7. Phone numbers and time zones

| Candidate | Licence | Maintenance | Fit | Replaces |
|---|---|---|---|---|
| `libphonenumber-js` | MIT | 3,008 stars; v1.13.18; last push 2026-11-10 | Pure JS, small, works server and edge. Parse, validate, format E.164. Use it to normalise caller ID before the CRM lookup. | Own phone parsing |
| Luxon | MIT | 16,460 stars; last push 2026-08-09 | Mature; IANA zones through `Intl`; DST-safe arithmetic. Good for working-hours-in-zone and recurrence. | Hand-rolled TZ math |
| `@date-fns/tz` (`TZDate`) | MIT | 269 stars; last push 2026-05-21 | Successor to `date-fns-tz` for date-fns v4. | Hand-rolled TZ math |
| `date-fns-tz` | MIT | 1,179 stars; last push 2024-12-31 | Old line; prefer `@date-fns/tz` or Luxon. | n/a |
| `@js-temporal/polyfill` | ISC | 801 stars; last push 2026-09-22 | Temporal is still "not Baseline" per MDN (limited availability), so polyfill needed. Heavier, API still settling in some engines. FullCalendar also publishes `temporal-polyfill`. | Date libraries |

Take: libphonenumber-js plus Luxon (or `@date-fns/tz`); skip Temporal until it is Baseline.

Sources: https://github.com/catamphetamine/libphonenumber-js ; https://registry.npmjs.org/libphonenumber-js/latest ; https://github.com/moment/luxon ; https://github.com/date-fns/tz ; https://github.com/marnusw/date-fns-tz ; https://github.com/js-temporal/temporal-polyfill ; https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Temporal

---

## 8. Open-source AI receptionist / voice-agent dashboards; Spanish

| Candidate | Licence | Maintenance | Fit |
|---|---|---|---|
| `opentoolsorg/voicedesk` and `princepal9120/agentdesk` | MIT | 16 stars each, identical last push 2026-10-30 (look like copies of one project) | Next.js dashboard for call logs, transcripts, leads; self-run voice stack on LiveKit + Deepgram + Twilio. Different voice architecture from ours (we use Phonic hosted). UI/schema inspiration only. |
| `7XLabs/Aiva` | MIT | 16 stars, pushed 2026-10-09 | Claude + Twilio + Next.js, claims 8+ languages; dashboard is a live-operations view; transcript storage not confirmed. |
| `linedesk/linedesk` | MIT (voice-preview audio files excluded) | 34 stars, pushed 2026-12-10 | AI receptionist with hand-off; small project. |
| `Qiao527/voicedesk-agent` | MIT | 0 stars, pushed 2026-11-30 | Vapi + Claude + Supabase: answers calls, books Google Calendar appointments, texts owner a summary. Closest to our feature list, but unproven. |
| `kirklandsig/AIReceptionist` | AGPL-3.0 | Not checked | Blocked by licence. |
| Pipecat | BSD-2-Clause | 17,716 stars, pushed 2026-12-10 | Framework, Python; would mean running our own speech stack, which the owner has ruled out. Reference only. |
| LiveKit Agents | Apache-2.0 | 15,552 stars, pushed 2026-12-10 | Same: self-hosted voice stack; out of scope. |

Spanish: I found no open-source Spanish-specific receptionist. Telnyx has an MIT hotel receptionist demo (`team-telnyx/telnyx-demo-hotel`) that switches between English, Spanish and other languages mid-call, but runs on Telnyx, not Phonic (not re-read; verify). Spanish capability for our product depends on Phonic's language support; confirm in Phonic docs rather than here.

Take: nothing good that is both permissive and production-grade. These are low-star demos useful for dashboard layout ideas only.

Sources: https://github.com/opentoolsorg/voicedesk ; https://github.com/princepal9120/agentdesk ; https://github.com/7XLabs/Aiva ; https://github.com/linedesk/linedesk ; https://github.com/Qiao527/voicedesk-agent ; https://github.com/kirklandsig/AIReceptionist ; https://github.com/pipecat-ai/pipecat ; https://github.com/livekit/agents ; https://lobbystack.com/blog/best-open-source-ai-phone-answering-services/

---

## 9. Dashboard UI and calendar UI

| Candidate | Licence | Maintenance | Fit |
|---|---|---|---|
| shadcn/ui + Blocks | MIT | 130,443 stars, pushed 2026-12-10 | Code-copy components; blocks include `dashboard-01` (sidebar, charts, data table), `sidebar-03/07`, `login-03/04`. No calendar block seen on the blocks page. Fits Next.js 16 and Tailwind. |
| Recharts (shadcn charts sit on it) | MIT | 27,911 stars, pushed 2026-12-10 | Charts for call volume. |
| Tremor | Apache-2.0 | 3,779 stars; last push 2025-10-10 (about two months stale) | Dashboard components; overlaps shadcn charts; lower activity. Optional. |
| FullCalendar Standard (`@fullcalendar/*`, `fullcalendar` bundle) | MIT | 20,833 stars, pushed 2026-11-12; `@fullcalendar/react` 7.1.5 supports React 17/18/19 | Standard covers the usual views (day, week, month grid and list; page did not enumerate, verify). Fits the owner's constraint. |
| FullCalendar Premium | Commercial; "starts at $480" for 1 to 10 developers (page does not say per year explicitly, renewals discounted) | n/a | Timeline and Vertical Resource views are Premium. Not needed for one business's calendar; a multi-technician resource view would need it. |
| schedule-x | MIT | 2,622 stars, pushed 2026-12-10 | Alternative calendar UI; owner has chosen FullCalendar. |

Sources: https://github.com/shadcn-ui/ui ; https://ui.shadcn.com/blocks ; https://github.com/recharts/recharts ; https://github.com/tremorlabs/tremor ; https://fullcalendar.io/license ; https://fullcalendar.io/pricing ; https://registry.npmjs.org/@fullcalendar/react/latest ; https://github.com/schedule-x/schedule-x

---

## 10. Testing

| Candidate | Licence | Maintenance | Fit |
|---|---|---|---|
| fast-check | MIT | 5,410 stars, pushed 2026-12-10 | Model-based testing: `fc.commands`, `ICommand` with `check(model)`, `run(model, real)`, `toString()`; runners `modelRun`, `asyncModelRun`, `scheduledModelRun` (the scheduler explores race interleavings, relevant to two bookings racing for one slot). The docs show counter/list examples only; I found no published booking or scheduling example, so we write the model (set of held/confirmed ranges; commands hold, confirm, expire, cancel). |
| MSW | MIT | 18,386 stars, pushed 2026-12-08 | Intercepts HTTP in Node tests; handwritten handlers for Google, Twilio, Stripe. Good for deterministic failure injection. |
| nock | MIT | 13,144 stars, pushed 2026-12-09 | Node HTTP mocking and recording (`nock.back`); depends on Node `http` internals, less reliable with `fetch`-based SDKs. |
| Polly.js | Apache-2.0 | 10,254 stars; last push 2025-05-31 (stale for 18 months) | Record/replay fixtures; maintenance weak. |
| `stripe-mock` | MIT | 1,669 stars, pushed 2026-12-07 | Official Stripe API mock server; use alongside MSW instead of recorded Stripe fixtures. |

Recorded fixtures need scrubbing of tokens, phone numbers and calendar content before committing (project security rules); recorded real-provider traffic must not hold customer data.

Take: fast-check + MSW + `stripe-mock`; skip Polly.

Sources: https://github.com/dubzzz/fast-check ; https://fast-check.dev/docs/advanced/model-based-testing/ ; https://github.com/mswjs/msw ; https://github.com/nock/nock ; https://github.com/Netflix/pollyjs ; https://github.com/stripe/stripe-mock

---

## Open items I could not settle

- Supabase Queues GA status and any retry/dead-letter helpers (search found nothing definitive).
- Cronofy price ($819/month read from the page; unverified).
- Inngest SDK licence mismatch (npm says Apache-2.0, GitHub detector says GPL-3.0).
- Twilio Compliance Toolkit price (not on the pages read).
- Phonic webhook signing scheme and Spanish support (Phonic docs not in scope here).
- Stripe Checkout setup-fee field names (page fetched did not show the content).
