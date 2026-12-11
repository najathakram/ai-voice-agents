# Reuse audit (P25), lead verdict, 2026-12-11

Inputs: `inventory.md` (what we built, with lines and cost), `public-options.md` (packages, repos, licences, read
2026-12-10), `routeflow.md` (what ports from RouteFlow), and the earlier per-slice audit
`factory/briefs/2026-12-09-build-all/reuse-audit.md` with `factory/reuse-register.csv`.

## Short answer

Mostly no, with one large exception.

- The foundation, the interface parts and the provider plumbing were reused on purpose. We use the official Supabase
  starter, shadcn and Radix, svix, google-auth-library, libphonenumber-js, temporal-polyfill and zod. An earlier
  audit rejected the alternatives for written reasons, such as licence, security advisories or a second worker
  service.
- No public package replaces the booking core. Cal.com moved its production code private; its public fork is MIT but
  says it is not for production use, and the owner already ruled it out. easy!appointments is GPL and Twenty is AGPL.
  The paid shortcut is Nylas, about 49 USD a month plus about 2 USD per connected calendar.
- The exception is scheduling. We did not miss a package there; we chose the hardest correctness bar. The design
  proves that a calendar write can never cross another one, even when Google answers late. That bar produced
  2,500 lines of TypeScript, 2,500 lines of SQL and up to 7,700 lines of tests. Subagents alone cost 143 USD, and
  11 independent reviews failed. That is the overbuild.
- RouteFlow is on a different stack (NestJS, Prisma, Redis). It never built most of what we still need, so the
  pieces it offers are small.

## Part by part

| Part | Built here | Verdict | Why |
|---|---|---|---|
| Foundation, sign-in, tenancy, RLS | starter plus about 600 lines of glue | KEEP | Official starter; the glue is our rules. |
| Webhook inbox and job retry | about 300 lines plus 177 SQL | KEEP, decide P14 later | Small. pg-boss and graphile-worker own their own schema and want a worker; pg-boss had injection advisories in December 2026. Supabase Cron plus pgmq is the fit if it grows. |
| Phonic adapter | 221 lines, payload types by hand | CHECK | The `phonic` SDK is declared and never imported. Use its types if it exports webhook types, else remove it. |
| Calls, Today queue | 746 lines | KEEP | Product rules; no package covers them. |
| Customers (CRM) | 3,174 lines | KEEP | Twenty is AGPL with enterprise files; nothing permissive is a library. |
| Measurement | 515 lines | KEEP | Small. |
| Google OAuth and token encryption | 506 lines | KEEP | Uses google-auth-library; the encryption and refresh claim are ours by design (tokens never stored in plain text). |
| Slot maths, settings | about 800 lines | KEEP | MIT slot libraries exist but are young (one author, under 60 stars); ours is tested and handles summer time. |
| Booking guard (no double booking) | exclusion constraint | KEEP | This is the standard Postgres answer. |
| Calendar write protocol (event record, steps, settle windows, sweeps) | most of the remaining scheduling code | OWNER DECISION | See below. |
| Unused packages `phonic`, `next-themes` | declared, never imported | REMOVE or use | Dead weight. |

## The owner decision: how exact must the Google Calendar copy be?

Our database is always right about bookings; the exclusion constraint guarantees no double booking. The question is
only the copy in the owner's Google Calendar.

1. **Correct within minutes, always repaired (recommended).** One job per visit writes the visit's current state to
   Google with our own event id, and a reconcile pass lists our events and fixes any difference: a late create is
   deleted, a missing event is written, a moved one is moved. A stale calendar entry can exist for a few minutes.
   This is how most booking products work. It replaces the event record and step protocol with a much smaller job
   and keeps the database rules, slots, settings, OAuth and the guard. The model tests are kept as acceptance tests,
   with their timing checks restated as "repaired within N minutes". Next step: one architect-panel ruling, then a
   schema change you approve.
2. **Exact at every moment (current design).** Finish what we have: one more review of the tests, then the engine
   fixes and a fifth code review. It is the most proven on paper. It is also the most expensive, and every round so
   far found new edge cases.
3. **Pay Nylas for calendar sync.** About 49 USD a month plus about 2 USD per calendar. It removes our Google sync
   code, but adds a vendor between us and the customer's calendar and a cost per customer.

## What not to build (backlog)

| Backlog item | Use instead | Still ours |
|---|---|---|
| S4 texts | Twilio Messaging Service with Advanced Opt-Out (STOP, START and HELP handled by Twilio); Compliance Toolkit for quiet hours if its price is acceptable | a consent record (who agreed, when, from which call), a pre-send check the dashboard can explain, A2P brand registration per customer (a manual step) |
| S5 billing | official `stripe` SDK, Checkout with the setup fee as a one-time line item, Customer Portal, `stripe-mock` in tests | the refund rule (not live in 14 days), webhooks through our inbox, billing tables |
| Calendar screen | FullCalendar Standard (MIT) | the data |
| Toasts and notices | `sonner` through shadcn | wording |
| Contract fixtures (P15) | MSW handlers plus `stripe-mock`; no Polly.js (stale) | scrubbed sample payloads |
| PWA | RouteFlow's `sw.js` and manifest (Serwist needs webpack; we build with Turbopack) | the rule that no customer data is cached |
| Small helpers | RouteFlow `cents.ts`, `redact-addresses.ts`, `html-escape.ts`, `strict-fake.ts`, `test-tamper-check.mjs` | none |
| CI | RouteFlow's dependency audit gate (passes when the registry is down) and migration lint | none |

RouteFlow lessons that apply before we build: lock order (L-340, L-221, L-301) for scheduling, and consent, STOP and
pause switches (L-306) for texts and settings.

## What I would do differently

The reviews caught real defects every round, and that worked as intended. The miss was mine: after the second
failed review of the scheduling engine I should have questioned the correctness bar, not ordered another round on
the same design. Going forward, three failed reviews on one design trigger a design review, not a fourth fix round.
