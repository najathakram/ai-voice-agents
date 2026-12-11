# Whole-product and large-slice open-source options (research, 2026-12-11)

Read-only research. Nothing was cloned, installed or run. Every repo figure (licence, stars, last push, created date,
open issues) comes from `gh api repos/<owner>/<repo>` on 2026-12-11. Licences were checked against the repo's own
LICENSE file where the table says "file read"; otherwise the GitHub SPDX field. Test and CI claims come from the file
tree and workflow list, not from running anything. READMEs were summarised, not audited, so treat feature claims as the
authors' claims. This file does not repeat the single-component findings in `2026-12-10-reuse-audit/public-options.md`.

Our fixed stack: Next.js 16, Supabase (Auth, Postgres with RLS, private storage), Phonic voice, Twilio SIP and texts,
Google Calendar, Stripe, FullCalendar Standard. A project on another voice runtime helps only in its dashboard,
booking or tenancy parts.

## Short answer

No repo is a drop-in base. Nothing public combines Phonic, Supabase RLS, texting with consent and Stripe. The useful
finds are four, in this order:

1. Phonic's own MIT examples, SDK and skills. Plug in as the contract reference and test fixtures.
2. LobbyStack. MIT only since 2026-09-16 (AGPL before). The most complete receptionist product, on Postgres rather
   than Supabase. Borrow its SQL and test ideas for consent events, booking guard, outbox and usage caps.
3. Frontdesk.ai (Sainigurnoor511/frontdesk-ai). Apache-2.0, Next.js 16 plus Supabase RLS, 48 migrations. Closest
   stack match for the dashboard, availability and conversation inbox. Young, one author, no inbound phone.
4. Test and CI patterns: Basejump's pgTAP tenant tests, Hiberius's outbox and CI jobs, DeskcommCRM's cross-tenant CI
   test.

## Candidate table

Licence flags: OK means permissive and usable in a closed product with attribution. BLOCKED means AGPL, GPL, no
licence or similar.

| # | Repo | Licence (checked) | Stars | Last push | Stack | Covers of our features | Quality signals | Verdict |
|---|---|---|---|---|---|---|---|---|
| 1 | https://github.com/Phonic-Co/phonic-examples (plus https://github.com/Phonic-Co/phonic-node and https://github.com/Phonic-Co/skills) | MIT on all three. OK | 6 / 14 / 1 | 2026-11-04 / 2026-12-10 / 2026-12-11 | Node and Python examples, Hono webhook server, Twilio start test | Phonic only: agent creation, config webhook with Authorization header, custom webhook tools, event webhooks, websocket tools, prompt simulation, `twilio-start.test.mjs` | Vendor-owned. Examples repo created 2025-07-23. Skills repo is a Claude and Codex plugin for Phonic agents | PLUG IN. Use `02-conversation-webhook/node` and `04-conversation-websocket-tools` as the reference for our webhook inbox and tool endpoints, and `tests/twilio-start.test.mjs` as a fixture idea. Use `phonic-node` types instead of hand-typing payloads (settles the open "SDK declared, never imported" item). Install the skills for our agents. Saves guessing the provider contract. Does not cover booking, tenancy or billing. |
| 2 | https://github.com/lobbystack/lobbystack | MIT, file read (copyright "LobbyStack contributors"). AGPL-3.0-only until commit ac78fb4 on 2026-09-16. OK for the current tree only | 86 | 2026-12-11 | TypeScript monorepo: Next.js admin, worker, Postgres with Drizzle, Redis, OpenAI voice, Twilio or Telnyx, Stripe Connect and Polar | Booking (Google, Cal.com, Calendly), SMS confirmations and reminders, call history, 15 call languages and a Spanish dashboard, partner billing and usage caps, white-label multi-tenant | 700 test files, CI plus CodeQL, SECURITY.md, 244 SQL migrations, 0 published advisories, 9 open issues. Main author 1,483 commits, one other human 86 | BORROW PATTERN (high value). Read: `0029_sms_consent.sql` (append-only consent events, update and delete revoked, RLS), `0005_booking_concurrency.sql` (`btree_gist` exclusion on staff and `tstzrange` for confirmed, pending and syncing), `0007_outbox_dlq.sql`, `0030_billing_usage_caps.sql`, `packages/domain/src/availability.ts` and `calendarWriter.ts`, and the RLS and authz tests. Not a base: its RLS keys on `app.current_business_id()` session settings and custom Postgres roles, not Supabase `auth.uid()`; voice is OpenAI. Licence caution below. |
| 3 | https://github.com/Sainigurnoor511/frontdesk-ai (Frontdesk.ai) | Apache-2.0, file read. OK (keep NOTICE and attribution) | 3 | 2026-10-13 (created 2026-08-02) | Next.js 16, React 19, shadcn, Supabase (RLS, Storage, MFA), BullMQ on Redis, LiveKit or AssemblyAI voice | Dashboard, availability engine, public booking page, Google, Outlook, Cal.com and Calendly sync, conversation inbox with transcripts, recordings and summaries, notifications, lightweight CRM, Twilio number provisioning, org members with RLS. No SMS consent, no billing (roadmap), inbound phone not supported yet | 86 test files, Playwright e2e, migrations workflow, 0 advisories. One author (306 commits). README says v0.1, expect breaking changes. Needs long-running workers | BORROW PATTERN, with permission to copy screens. Same framework and database as us. Best source for the conversations inbox and detail page, availability settings screens, booking page editor and the Supabase migration shape (see `00000000000002_fix_members_rls_recursion.sql`, a real lesson on members policies). No exclusion constraint found in the availability migration, so do not copy its booking guard. Not a base: one author, voice and worker model differ. |
| 4 | https://github.com/Hiberius/whatsapp-receptionist | MIT (SPDX; README states MIT). OK | 39 | 2026-11-03 | Next.js 15.5, Supabase Postgres, Stripe, Upstash, Claude, 360dialog WhatsApp | Google Calendar booking with a GiST constraint, Stripe subscriptions and portal with raw-body signature checks, outbox with `FOR UPDATE SKIP LOCKED`, retry, backoff, dead letter, GDPR export and retention, PII redaction in logs. Italian UI only, WhatsApp not voice, no consent or STOP | 544 unit tests, 56 e2e, CI with gitleaks and dependency audit, 0 advisories. README is candid: server code uses the service role and hand-written `tenant_id` filters, RLS never exercised at runtime | BORROW PATTERN. Closest in shape to our backend (Next.js, Supabase, Stripe, calendar, outbox). Copy ideas for the outbox and DLQ, webhook handling, CI job list and the retention job. Do not copy its service-role tenancy; ours is RLS first. |
| 5 | https://github.com/usebasejump/basejump | MIT, file read (LICENSE.md, "Copyright 2024 usebasejump.com") | 938 | 2026-08-06 (README edit; last code 2024-04) | Supabase SQL: accounts, teams, roles, invitations, billing functions (Deno edge functions for Stripe) | Tenancy and team roles on Supabase RLS; Stripe billing sync | pgTAP tests (about 13 files: team accounts, invitations, role changes, removal, billing functions) and a test workflow. README says "unmaintained" and points to Supabase's own Stripe sync | BORROW PATTERN, tests only. Take the pgTAP structure and `supabase_test_helpers` approach for our tenant isolation suite. Skip as a base: unmaintained, its schema would fight our composite FK design. |
| 6 | https://github.com/melgarafael/DeskcommCRM | MIT, file read (copyright 2026 Rafael Melgaco) | 5,717 | 2026-12-11 | Next.js 16, Supabase (RLS, pgvector, Auth, Realtime), WAHA WhatsApp, Asterisk voice container, Vercel AI SDK | Multi-tenant CRM on RLS, admin tenant console, voice-agent Dockerfile, agenda sync callbacks. Portuguese. No appointment booking described, billing unclear | About 15,300 files, 884 SQL files, 9 CI workflows, README says CI includes a cross-tenant isolation test (README claim; I did not open the test). README is promotional | BORROW PATTERN, narrow. Only to read how it tests that one org cannot see another's rows and how it structures tenant admin. Too large and self-hosted VPS oriented to reuse more. |
| 7 | https://github.com/linedesk/linedesk | MIT, file read (copyright Sauerbier and Gutberlet GmbH and contributors). Trademark policy applies. Voice preview audio files excluded | 34 | 2026-12-10 (created 2026-11-11; MIT adopted 2026-11-12 with DCO) | Postgres plus Electric, LiveKit Agents, Telnyx or Twilio, native mobile apps | Call inbox with summary, transcript and recording, calendars (Google, Microsoft, CalDAV, Calendly, Cal.com), workspaces with agency partner teams, UI in six languages including Spanish, optional Stripe. No SMS consent in README | About 570 test files, 54 open issues, 0 advisories, security review process stated. Two authors using coding agents; history is two commits long | BORROW PATTERN for inbox UX and the agency workspace idea only. Not a base: LiveKit voice, Electric sync, young. |
| 8 | https://github.com/allgpt-co/QuickVoice | MIT, file read | 494 | 2026-11-02 | Express API, Next.js, Postgres with Prisma, Better Auth, LiveKit Agents, Twilio and Telnyx, Stripe wallet | Call logs, transcripts, recordings with retention controls, PII redaction on by default, zero-PII mode, inbound and outbound, prepaid billing. No booking or SMS described | 102 open issues, no stable release (draft v0.1.0), CI and security workflows, SECURITY.md. Repo carries `audit.md` and `fix_report.md` in root | BORROW PATTERN, narrow. Its call-log redaction and retention switches are a good checklist for our "no PII in logs" rule. Skip as a product. |
| 9 | https://github.com/point-source/supabase-tenant-rbac | BSD-2-Clause, file read ("LICENSE.md" present; SPDX BSD-2-Clause) | 473 | 2026-04-18 | PL/pgSQL extension for Supabase | Tenant and role claims in the JWT for RLS | Test workflow, changelog, versioned SQL upgrades | BORROW PATTERN, optional. Only if we later need role claims beyond membership rows. Our foundation already has tenancy glue, so skip for now. |
| 10 | https://github.com/KolbySisk/next-supabase-stripe-starter | MIT, file read (LICENSE present; SPDX MIT) | 822 | 2026-04-15 | Next.js, Supabase, Stripe, shadcn | Stripe product and price sync into Supabase, Checkout. No tenancy | 18 open issues, no CI workflow found. Next.js version not checked | SKIP. Earlier audit already settled Stripe patterns (archived Vercel starter, official samples). Nothing here we lack. |
| 11 | https://github.com/makerkit/nextjs-saas-starter-kit-lite | MIT | 468 | 2026-10-15 | Next.js, Supabase, Turborepo, shadcn | Lite has auth and settings only. README lists teams, billing and tests as paid-version features | Basic Playwright only, no CI mentioned | SKIP. The parts we want are in the paid kit. |
| 12 | https://github.com/boxyhq/saas-starter-kit | Apache-2.0 (SPDX) | 4,974 | 2026-07-20 | Next.js, Prisma, NextAuth, own Postgres | Teams, SSO, webhooks, audit logs | `__tests__` folder and one workflow | SKIP. Prisma and NextAuth conflict with Supabase Auth and RLS. |
| 13 | https://github.com/dograh-hq/dograh, https://github.com/PatterAI/Patter, https://github.com/livekit-examples/agent-starter-react | BSD-2-Clause, MIT, MIT (SPDX) | 6,384 / 1,098 / 977 | 2026-12-10 / 2026-11-04 / 2026-12-11 | Python and Pipecat platform; Python SDK with dashboard app; LiveKit React front end | Voice runtimes and builders, not a receptionist product | Dograh has API test CI and 141 open issues | SKIP. They are other voice stacks, which the ADR rules out. Pipecat and LiveKit Agents were covered in the 2026-12-10 audit. |
| 14 | https://github.com/alibhatti59/ai-receptionist-saas and https://github.com/siddiquezain/ai-receptionist-crm | MIT (SPDX) both | 1 / 1 | 2026-09-06 / 2026-09-27 | Next.js with Supabase, Retell, Stripe, Google; Next.js multi-tenant clinic CRM with n8n | Nearest match by description to a Supabase receptionist SaaS, but about ten routes each, one author, no CI | First has no tests; second has a handful of API tests | SKIP. Too thin to learn from beyond what rows 2 to 4 already show. |

## Licence-blocked or unusable

| Repo | Why blocked | What it would have given |
|---|---|---|
| https://github.com/kirklandsig/AIReceptionist (188 stars, pushed 2026-10-08) | AGPL-3.0, file read | Self-hosted phone receptionist on OpenAI Realtime. Python. Not useful anyway. |
| https://github.com/codewithmuh/hearthline (10 stars, pushed 2026-10-26) | AGPL-3.0, file read | Home-service front desk: inbound calls, SMS, photo quotes. Closest domain match, so the one to avoid reading for ideas if a clean-room rule is wanted. |
| https://github.com/PrabhatMattoo/DeskRoute (11 stars, pushed 2026-09-18) | AGPL-3.0, file read | Multi-tenant receptionist with admin dashboard (LiveKit). |
| LobbyStack history before 2026-09-16 (commits 27b3d11, ae161b2, 139ef14) | AGPL-3.0-only. The MIT file arrived in ac78fb4 "Ship the Next.js/PostgreSQL platform" | Nothing from those commits or older forks may be used. |
| https://github.com/twentyhq/twenty (62,128 stars) | GitHub reports NOASSERTION: AGPL for most code plus enterprise files | CRM. Already blocked in the earlier audit. |
| https://github.com/sonnysangha/AI-Receptionist-Live-YouTube-Demo (11 stars) and https://github.com/PtSik/marisol-voice-api (0 stars) | No licence at all, so all rights reserved | Multi-tenant receptionist SaaS with Next.js 16 (Convex plus Clerk) and a Supabase one with Twilio and Google Calendar. Cannot be copied or adapted. |

Also blocked per the earlier audit: easy!appointments (GPL), Cal.com history before 2026-04-15 (AGPL).

## Cautions for the two MIT or Apache finds that matter

- LobbyStack relicensed itself from AGPL to MIT in one commit. The current tree is MIT, and the repo has two human
  contributors beyond the owner account (one with 86 commits), so I cannot confirm every contributor agreed to the
  change. If we copy more than ideas, record the commit SHA we read, copy only from HEAD files that also exist in the
  MIT commit, and ask the owner to decide whether that risk is acceptable. Reading it for patterns and writing our own
  SQL carries no such risk. Its `THIRD_PARTY_NOTICES.md` shows `apps/admin` is adapted from satnaing/shadcn-admin
  (MIT), which is fine.
- Frontdesk.ai is one author, v0.1, three stars. Apache-2.0 requires keeping the licence text and a NOTICE if we copy
  files. Treat every file as unreviewed code and run it through our security review before use.

## What each would save us

| Source | Saves | Does not save |
|---|---|---|
| Phonic examples, SDK, skills | Guessing webhook, tool and config contracts; hand-typed payload types | Anything outside Phonic |
| LobbyStack | Design time on consent ledger, booking guard, outbox and DLQ, usage caps, calendar writer, test coverage list | A base to run; Supabase RLS rewrite still ours |
| Frontdesk.ai | Dashboard screens for inbox, availability and booking page; migration shape on Supabase | Inbound phone, texting, billing, double-booking guard |
| Basejump tests | A ready pattern for pgTAP tenant isolation tests | A schema |
| Hiberius | CI job list, outbox and retention patterns, Stripe webhook handling | Tenant isolation (it relies on code filters) |

## Gaps found

- No open-source project handles SMS consent with STOP the way our rule needs (consent record, who agreed, from which
  call, pre-send check). LobbyStack's `sms_consent_events` is the only append-only ledger found, and it has no STOP
  keyword handling in the migration read (Twilio Advanced Opt-Out still carries that).
- No project found that pairs Phonic with Supabase.
- No Spanish-first receptionist found. LobbyStack lists 15 call languages and a Spanish dashboard; that is language
  coverage claimed by the authors, not tested here.
