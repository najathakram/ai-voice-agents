# Reuse audit per slice (research only, no product source edited)

Date: 2026-12-09. Base: worktree `product-build` at commit `3c7fc12f7b599d0938c6d7a21772f73269536e28` (package.json had uncommitted edits by other builders; not touched).
Method: npm registry (packument, weekly downloads API, `security/advisories/bulk` for the exact latest version, i.e. what `npm audit` would say), GitHub API (`gh api`: license, archived, pushed, stars, published security advisories, releases), LICENSE files read after shallow clone into `.scratch/reuse/` (git-ignored): `sync-engine 23db034`, `basejump 7a1f95c`, `supabase-test-helpers d90a51f`, `atomic-crm 95fe0e3`, `pgmq 51468f6`, `fullcalendar 4c1aa07`, `react-email aa76665`, `resend-node aa5cc27`, `phonic-examples cb39ecf`, `skills 942ad39`. Nothing installed, built or executed. One attempt to run a downloaded package to test behaviour was blocked by the permission system and was not retried (see Unverified).
Columns: DL = npm weekly downloads; Adv = open advisories against that exact version (npm bulk advisory API) or GitHub published advisories for repos; KB = unpacked size.
Rule from `RULES.md`: no dependency without a brief naming an exact version, so exact versions are given.

---------------------------------------------------------------------------------------------------

## A. Calendar UI and scheduling

| Candidate | Version / date | License | Adoption | Archived / activity | Adv | Peers (React 19 / Next 16) | Footprint | Verdict |
|---|---|---|---|---|---|---|---|---|
| `@fullcalendar/react` | 7.1.5, 2026-11-12 | MIT (LICENSE.md read; fullcalendar.io pricing: Standard "MIT, commercial use included", Premium = timeline/resource views) | 3.1M DL; repo 20.8k stars | active, pushed 2026-11-12 | 0 | react ^17 or ^18 or ^19; `temporal-polyfill ^1.0.7` (we have 1.0.9, OK). Changelog 7.1.5 fixes React 19.2 `<Activity>` (what Next uses) | 1.36 MB, 2 deps (`@fullcalendar/core` 7.1.5, `@full-ui/headless-calendar` 7.1.5, both MIT) | **INSTALL** (Appointments screen). See v7 note below. |
| `@fullcalendar/daygrid`, `timegrid`, `interaction` on npm | latest tag is still **6.1.22** (v7 exists only as rc/beta) | MIT | 3M DL | n/a | 0 | peer `@fullcalendar/core ~6.1.22` | | **DO NOT INSTALL with v7.** In v7 these are subpaths of the react package: `@fullcalendar/react/daygrid`, `/timegrid`, `/interaction`, `/list`, themes `@fullcalendar/react/themes/classic`, css `@fullcalendar/react/skeleton.css` (packages/react/README.md and package.json exports). `docs/00-decisions.md` says "install React/core/daygrid/timegrid packages": v6 wording that would install a mismatched v6 core. Fix the register row and the brief. |
| `@schedule-x/react` 4.1.0 + `@schedule-x/calendar` 4.9.2 | 2026-01 / 2026-11 | MIT | 0.3M DL; repo 2.6k stars | active | 0 | calendar pins `temporal-polyfill 0.3.2` (conflicts with our 1.0.9), needs preact + signals | 1 MB | **REJECT**: breaks "FullCalendar Standard only", adds a second Temporal version and a Preact runtime. |
| `calcom/cal.com` (redirects to `calcom/cal.diy`) | v6.2.0, 2026-03-01 | MIT (cal.diy) | 50.7k stars | active; 6 published advisories | 6 | n/a | monorepo | **REJECT** as dependency (rule). README: "strictly recommended for personal, non-production use"; commercial = hosted Cal.com via sales. Not worth reading: our slot engine exists with DST tests. |
| `alextselegidis/easyappointments` | 1.6.1, 2026-10-19 | **GPL-3.0** | 4.5k stars | active; 20 published advisories | 20 | PHP/MySQL | n/a | **REFERENCE only** (read availability and buffer logic if a bug appears; never copy). Low expected value. |
| `temporal-polyfill` | 1.0.9 (installed) | MIT | | | | | | keep (FullCalendar 7 peer). |

v7 usage: `import FullCalendar from '@fullcalendar/react'; import dayGridPlugin from '@fullcalendar/react/daygrid'; import '@fullcalendar/react/skeleton.css'`. v7 has Tailwind/shadcn-oriented class hooks and a classic/breezy/forma/monarch/pulse theme set (CHANGELOG v7.0.0, rc.3 "For Shadcn/MUI toolbars"). Not rendered in Next 16 by me: build a one-page spike first (Unverified).

## B. Google Calendar and OAuth (we wrote plain fetch)

| Candidate | Version / date | License | Adoption | Archived / activity | Adv | Peers | Footprint | Verdict |
|---|---|---|---|---|---|---|---|---|
| `google-auth-library` | 11.4.0, 2026-12-08 | Apache-2.0 (record in third-party notices) | 160M DL | npm repo field is `googleapis/google-cloud-node` (active, pushed 2026-12-09). The old repo `googleapis/google-auth-library-nodejs` is **archived** (2025-11-20): do not file it as the source | 0 | node >=22 (we run 24) | 767 KB, 6 deps (gaxios 8, jws, gcp-metadata, google-logging-utils, ...) | **REPLACE `src/integrations/google/oauth.ts` (145 lines), optional, low priority.** `OAuth2Client` does auth URL, code exchange, refresh, revoke, accepts `code_challenge` (PKCE), verifies ID tokens. A thin wrapper is still needed to map errors to our `OAuthOutcome` union and keep injectable fetch for tests, so net saving is about 60 lines plus a rewrite of its tests. Google's web-server page does not document PKCE (searched the whole page), so our "no PKCE" note is consistent; adding S256 by hand is about 10 lines of `node:crypto`. Defer unless a second Google flow appears. |
| `@googleapis/calendar` | 20.2.0, 2026-11-12 | Apache-2.0 | 1.9M DL | active | 0 | node >=22 | 826 KB, 1 dep (`googleapis-common` -> gaxios, google-auth-library, qs) | **REFERENCE (types only)**. Our `calendar.ts` never retries an ambiguous write timeout and looks the event up by its client id first; gaxios default retries would blur that. Option: `import type { calendar_v3 }` for response types, no runtime cost. |
| `googleapis` | 191.0.0 | Apache-2.0 | 13.8M DL | active | 0 | node >=22 | **240 MB unpacked** | **REJECT** (all Google APIs bundled). |
| `src/server/crypto.ts` AES-256-GCM with AAD | n/a | | | | | | | **KEEP.** Plain `node:crypto`, key in env, AAD binds blob to row, DB holds only ciphertext. Alternative checked: Supabase Vault (libsodium AEAD, key managed by Supabase, `vault.decrypted_secrets` readable by anyone granted it, `pg_dump` into a new project cannot decrypt without the root key). Trades our key-outside-DB property for less code; **REFERENCE**, no change. |

## C. Notifications, email, jobs

| Candidate | Version / date | License | Adoption | Archived / activity | Adv | Peers | Footprint | Verdict |
|---|---|---|---|---|---|---|---|---|
| `resend` | 6.43.1, 2026-12-09 | MIT | 18.2M DL; repo 995 stars | active | 0 | optional peer `@react-email/render`; node >=20 | 391 KB, 2 deps (`postal-mime`, `standardwebhooks`) | **INSTALL** (email delivery adapter). Verified in source: `Idempotency-Key` header via `idempotencyKey` option (use the outbox row id so a worker retry cannot double send); batch send; `resend.webhooks.verify()` (Standard Webhooks headers `webhook-id/timestamp/signature`) for bounce/complaint webhooks. Pass `html`+`text` from our own `render()` instead of the `react:` prop so templates test without the SDK. |
| `react-email` | 6.11.19, 2026-12-04 | MIT | 8.6M DL; repo 20k stars | active | 0 | react ^18 or ^19; node >=20.19 | 2.26 MB, **19 deps** (esbuild, babel, socket.io, tailwindcss, chokidar: it bundles the preview CLI) | **INSTALL** for templates (components + `render`). Since 6.0.0 everything is exported from `react-email` (CHANGELOG 6.0.0, line 387). **`@react-email/components` 1.0.12 and the single-component packages are deprecated on npm ("no longer supported")**: do not install them. `@react-email/render` 2.3.1 stays supported if you want only the small renderer (4 deps) and hand-written table markup. Cost: heavy transitive tree (esbuild is already in `onlyBuiltDependencies`). Tree-shaken (`sideEffects:false`). |
| Supabase Queues / `pgmq` | pgmq v1.13.2, 2026-11-18 | PostgreSQL License (LICENSE read) | 5.4k stars | active | **GHSA-mwqf-p4r3-798v high, unpinned search_path privilege escalation, fixed in 1.13.1** (hosted version unknown) | n/a (extension) | none in app | **REFERENCE.** Our `webhook_inbox` already has leased claim, jittered backoff, dead letter, tests. An outbox needs per-tenant rows visible to the UI (in-app inbox, preferences, delivery status, audit), so a plain table with the same claim/complete/fail functions fits better than an opaque queue. Reuse the `inbox_claim` shape. Revisit pgmq only if volume demands. |
| `graphile-worker` | 0.18.1, 2026-12-02 | MIT | 1.5M DL; 2.5k stars | active | 0 | node >=22.18 | 641 KB, 8 deps | **REJECT.** README says serverless-compatible, but it creates and migrates its own `graphile_worker` schema outside `supabase/migrations`, outside our RLS/audit rules, and needs a direct Postgres connection. A second job system beside `inbox_claim`. |
| `pg-boss` | 12.41.0, 2026-12-04 | MIT | 6.1M DL; 4.2k stars | active | **3 repo advisories Dec 2026 (2 high SQL injection in `createQueue`/job paths, 1 medium)** | node >=22.12 | 1.4 MB | **REJECT** (same schema-ownership problem, plus recent injection advisories). |
| `inngest` | 4.27.0, 2026-11-23 | npm package Apache-2.0 (packages/inngest/LICENSE.md read). GitHub shows GPL-3.0 on the SDK repo root; the **server** repo `inngest/inngest` is SSPL with an Apache "future license" | 3.4M DL | active; SDK advisory GHSA-2jf5-6wwv-vhxx high (env var exposure, 2026-04, fixed) | 0 on latest | many framework peers | 9 MB, 23 deps | **REJECT**: needs Inngest cloud or an SSPL server, not "Supabase durable jobs, one deployable". |
| `@trigger.dev/sdk` | 4.9.5, 2026-12-09 | MIT SDK; platform Apache-2.0 | 1.7M DL; 16.9k stars | active; 30 repo advisories | 0 on SDK | | 8.4 MB | **REJECT**: separate platform/worker deployment. |
| `web-push` | 4.0.0, 2026-11-06 | **MPL-2.0** (weak file-level copyleft; not on the approved list) | 15M DL | active | 0 | node >=16 | 47 KB | **INSTALL later, only if browser push is added**, after the owner approves MPL-2.0 for an unmodified dependency. Not needed for the in-app inbox. The Next.js PWA guide shows the pattern. |

Cron: the repo already uses Vercel Cron with `CRON_SECRET` (`src/app/api/jobs/*`). Supabase `pg_cron` + `pg_net` is the official alternative; no package needed.

## D. Billing

| Candidate | Version / date | License | Adoption | Archived / activity | Adv | Peers | Footprint | Verdict |
|---|---|---|---|---|---|---|---|---|
| `stripe` | 23.3.0, 2026-12-08 | MIT | 36.5M DL; 4.6k stars | active | 0 | `@types/node >=20` | 18 MB unpacked (types), 0 deps | **INSTALL.** Checkout Session, Billing Portal, `webhooks.constructEvent`, subscriptions, Billing Meters. Verified in Stripe docs: meter events accept an `identifier` (idempotency), timestamps within the past 35 days and at most 5 minutes ahead, 1000 calls/s live, one concurrent call per customer per meter, errors arrive as thin events `v1.billing.meter.error_report_triggered`. Design consequence: our usage ledger stays the source of truth; a worker pushes rows with `identifier = ledger row id` and reconciles error events. Webhook handler persists into the existing inbox before ack (the audited starters did not dedupe). |
| `@stripe/stripe-js` | 10.5.0, 2026-12-01 | MIT | 21.8M DL | active | 0 | | 1 MB | **SKIP for now.** Checkout and Portal are redirects; no card fields in our UI. |
| `stripe/sync-engine` (formerly `supabase/stripe-sync-engine`; npm `@supabase/stripe-sync-engine` 0.48.5, 2026-03-26) | v0.48.5, 2026-03-26; repo pushed 2026-12-08 | Apache-2.0 (LICENSE.md read; npm metadata has no license field) | 1.1k stars; 55k DL | not archived, but the default-branch README warns: "Use at your own risk. This service lacks tight access controls and should only be deployed internally"; development moved to a fork | 0 | `stripe > 18` | | **REJECT.** Mirrors Stripe objects into a `stripe` schema with no `tenant_id`, no RLS, no audit: a second source of truth for subscription state. REFERENCE only for webhook-to-table mapping. |
| `usebasejump/basejump` billing | v2.0.3 release 2024-01-14; pushed 2026-08-06 | MIT (LICENSE.md read) | 938 stars | not archived; no release in 2 years | 0 | n/a | SQL only | **REFERENCE.** Billing tables are thin. See section F for invitations. |
| `vercel/nextjs-subscription-payments` | no releases; pushed 2025-01-23 | MIT | 7.7k stars | **ARCHIVED** (confirmed) | 0 | | | **REJECT** (archived). |
| stripe-samples `checkout-single-subscription`, `subscription-use-cases` | pushed 2026-05-01 | MIT | ~900 stars each | slow | 0 | | | **REFERENCE** for Checkout/Portal request shapes; SDK types are enough. |
| `nextjs/saas-starter` | already in register | MIT | | | | | | stays REFERENCE (second auth system). |

## E. UI, forms, tables, CSV, diff

| Candidate | Version / date | License | Adoption | Archived / activity | Adv | Peers | Footprint | Verdict |
|---|---|---|---|---|---|---|---|---|
| `sonner` | 2.0.8, 2026-08-09 | MIT | 62M DL; 13.5k stars | pushed 2026-08-10 (quiet but stable) | 0 | react ^18 or ^19 | 170 KB, 0 deps | **INSTALL via `npx shadcn add sonner`** for every new slice (publish confirmations, save errors, billing results). Undo actions, hover pause, swipe dismiss, live region, stacking. **REPLACE `src/components/today/queue-toast.tsx` (142 lines) is possible but optional**: ADR-003 chose a GSAP progress-bar toast whose tween is the timer and records "one live region" for the Today queue. Two toast systems is a second way of doing one thing; either supersede ADR-003 for the toast or scope the queue toast to Today. Recommendation: keep it until Today is revisited, use sonner elsewhere, record the split in the register. |
| `@tanstack/react-table` | 9.3.1, 2026-10-12 (v8 last release 2025-04-14) | MIT | 40M DL; 28.8k stars | active | 0 | react >=18 | 120 KB, 2 deps | **INSTALL** for leads, team, audit, usage, invoice tables. shadcn's data-table guide on `main` targets **TanStack Table v9** ("This guide uses TanStack Table v9"; shadcn apps/v4 depends on `^9.0.0`). v9 changed the API (features registry): do not copy v8 snippets from older articles. Reuse our `src/components/ui/table.tsx`. |
| `react-hook-form` + `@hookform/resolvers` | 7.93.0 / 7.0.12, 2026-12 | MIT | 70M / 57M DL | active | 0 | react ^16.8..^19; resolvers accept zod ^3.25 or ^4 | 1.8 MB / 1.2 MB | **INSTALL on demand only** (e.g. pricing rules editor with `useFieldArray`). Default: shadcn `Field` + Next `useActionState` + zod in the server action (shadcn docs `forms/next.mdx`; fits our server actions and zod 4). The old shadcn `form` component page no longer exists on shadcn `main` (replaced by `field`): do not add the old `form`. |
| `react-day-picker` (shadcn `calendar`) | 10.0.2, 2026-09-30 (v9.x on npm) | MIT | 55.9M DL; 6.9k stars | active | 0 | react >=16.8 | 969 KB; deps date-fns, @date-fns/tz | **INSTALL on demand** via `shadcn add calendar` for date filters and business exception dates. shadcn pins `react-day-picker ^9.7.0` and `date-fns ^4.1.0`; its wrapper against v10 is unverified, so pin `^9`. FullCalendar handles the appointments grid. |
| `diff` (jsdiff) | 9.0.0, 2026-04-13 | BSD-3-Clause | 214M DL; 9.2k stars | active | 0 on 9.0.0 (GHSA-73rr-hh4g-fpgx low DoS in parsePatch/applyPatch fixed in 8.0.3) | none | 601 KB, 0 deps, ships types | **INSTALL** for the knowledge editor diff: `diffWords` / `diffLines` rendered by a small component (~60 lines) with Tailwind. We diff only our own stored text and never `parsePatch` user input. |
| `react-diff-viewer-continued` | 4.4.0, 2026-07-14 | MIT | 1.5M DL | active | 0 | react to 19 | 1.1 MB, 7 deps incl. `@emotion/react`, `@emotion/css`, `diff`, `refractor` | **REJECT**: runtime CSS-in-JS beside Tailwind, extra weight, code-oriented. |
| `papaparse` | 5.7.1, 2026-11-11 | MIT | 28.7M DL; 13.6k stars | active (release 5.7.0 2026-08-24) | 0 | none | 267 KB, 0 deps; `@types/papaparse` 5.5.2 MIT | **INSTALL** for the leads CSV export: `Papa.unparse(rows, { escapeFormulae: true })` (option confirmed in its docs) neutralises CSV/formula injection from caller-supplied names. Use `unparse` only. |
| `csv-stringify` | 6.9.0 | MIT | 13.8M DL | active; 1 repo advisory | 0 | | 941 KB | Not chosen; papaparse's documented `escapeFormulae` decides it. |
| `libphonenumber-js` | 1.13.18, 2026-12-03 | MIT (metadata derived from Google libphonenumber; `LICENSE.Apache` ships in the package) | 49M DL; 3k stars | active | 0 | none | 10 MB unpacked, 0 deps; `/min` metadata json 84 KB | **REPLACE `normalizePhone` in `src/lib/format.ts` (12 lines; used by `edit-details-dialog.tsx` and `customers/actions.ts`)** with `parsePhoneNumberFromString(input, 'US')` then `.number` when `.isValid()`. Removes hand-rolled US/E.164 rules, adds real per-country validation, extension parsing and `formatNational` for `formatPhone`. Our test rejects "ext 4"; the library parses extensions, so keep an explicit extension rejection to preserve behaviour. Cost: about 100 KB metadata in any client bundle importing it (the dialog check at `edit-details-dialog.tsx:26` is client-side: import from `/min` or move the check into the server action). Re-run `tests/unit/format.test.ts`; behaviour on 555-01xx synthetic numbers is not verified (see Unverified). `google-libphonenumber` 3.2.49 (MIT AND Apache-2.0, 600 KB) is the alternative; not preferred. |
| `nuqs` | 2.10.3, 2026-11-10 | MIT | 8.6M DL | active | 0 | next >=14.2, react >=18.2 | 469 KB | Optional later for URL filter state; **SKIP** now. |
| `fflate` | 0.8.4, 2026-12-07 | MIT | 178M DL | active | 0 | none | 816 KB, 0 deps | **INSTALL later only if** the tenant data export is a single ZIP of CSV/JSON. |

## F. Tenancy, auth, CRM, tests

| Candidate | Version / date | License | Adoption | Archived / activity | Adv | Verdict |
|---|---|---|---|---|---|---|
| `usebasejump/basejump` (accounts, roles, invitations) | v2.0.3; pushed 2026-08-06; migrations dated 2024-04 | MIT | 938 stars | active-ish | 0 | **REFERENCE.** Invitations migration read: tokens are 30-char random strings stored in plaintext (`basejump.generate_token(30)`), no expiry column, no email binding, `accept_invitation(lookup_invitation_token text)` grants membership to whoever presents the token. Ours must hash the token, bind it to an email, expire it, and cap the granted role at the inviter's (compare Twenty advisory GHSA-8w82-h3w4-62r5, privilege escalation via invitation roleId). Use Basejump only for the shape of create/accept/revoke RPCs. Do not install it (second tenancy model in schema `basejump`). |
| `usebasejump/supabase-test-helpers` (dbdev package `basejump-supabase_test_helpers`) | extension v0.0.6; last commit 2024-04-13 | MIT (LICENSE.md read; keep notice if vendored) | 133 stars | **stale (2.5 years)**, small self-contained SQL | 0 | **INSTALL (test-only).** `tests.create_supabase_user`, `tests.authenticate_as`, `tests.clear_authentication`, `tests.rls_enabled('public')`. Our five pgTAP files hand-set `request.jwt.claims`, seed `auth.users` by hand, and assert RLS table by table (4 to 6 tables). The all-tables `rls_enabled` check is the real gain: a future table without RLS fails CI. Vendor the pinned SQL into `supabase/tests/` rather than depend on dbdev network access. Unverified against Supabase CLI 3.5.0. |
| `supabase/supa_audit` | pushed 2024-01-03 | Apache-2.0 | 670 stars | **ARCHIVED** | 0 | **REJECT**: our audit rows are written inside each SECURITY DEFINER function. |
| `marmelab/atomic-crm` | v2.0.0, 2026-11-18 | MIT (LICENSE.md read) | 1.5k stars | active; **2 published advisories (critical: sign-up stays open after the first user, giving all CRM data; high: SQL checker bypass in MCP tools)** | 2 | **REFERENCE** (UI ideas, CSV import flow, contact merge). Vite SPA on react-admin (`ra-core`) + `@base-ui/react`, single-tenant (policies `using (true)` in `20240730075029_init_db.sql`). Not adoptable: wrong framework, no tenancy. Our customers screens are built; nothing to replace. |
| `twentyhq/twenty` | v2.70.0, 2026-12-07 | **AGPL-3.0 plus commercial `/* @license Enterprise */` files** (LICENSE read); MIT only for SDK/UI toolkit packages | 62k stars | active; 15 published advisories incl. cross-workspace IDOR, SQL injection | 15 | **REJECT.** Read-only reference for CRM object model; no copying. Low value now. |
| Supabase Auth TOTP MFA | built in | n/a | n/a | n/a | n/a | **INSTALL (platform feature, no package) for admin MFA.** `supabase.auth.mfa.enroll/challenge/verify/getAuthenticatorAssuranceLevel/listFactors` (docs). Enforce with a restrictive policy `using ((select auth.jwt()->>'aal') = 'aal2')` (exact SQL from the Supabase MFA guide) on platform-admin tables, plus an aal check in admin SECURITY DEFINER functions. No prebuilt UI: write the enrol (QR) and challenge forms. Saves a custom 2FA system. |
| Supabase `auth.admin.inviteUserByEmail` | built in | | | | | **REFERENCE** for onboarding; our own `invitations` table is still needed for tenant role binding. |
| `@upstash/ratelimit` 2.2.4 (+ `@upstash/redis` 1.41.1) | 2026-11-30 | MIT | 3.4M DL | active | 0 | **REJECT**: new Redis vendor, a second place for state. |
| `rate-limiter-flexible` 11.7.1 | 2026-12-05 | ISC | 5.6M DL; 3.6k stars | active | 0 | **REFERENCE** (fixed-window algorithm). Its Postgres store needs a direct `pg` connection. Use a small `rate_limit_hit(key, window, max)` SECURITY DEFINER upsert function, plus Supabase Auth's built-in rate limits (config) for login/OTP. |

## G. PWA

| Candidate | Version / date | License | Adoption | Activity | Adv | Footprint | Verdict |
|---|---|---|---|---|---|---|---|
| Next.js built-in `app/manifest.ts` | with `next` 16.5.1 | MIT | n/a | docs updated 2026-11-23 | n/a | 0 | **INSTALL (nothing to install)**: manifest + icons. The Next PWA guide also gives a minimal hand-written `public/sw.js` with headers (`Cache-Control: no-cache` on sw.js, `script-src 'self'`). A static-only worker with an offline shell and no data caching is about 40 lines. |
| `@serwist/next` | 9.6.0, 2026-11-25 | MIT | 0.6M DL | active | 0 | 143 KB, 10 deps; peers next >=14, typescript | **REJECT for now.** Adds precache generation but is the webpack-plugin variant; the app builds with Turbopack (no webpack config in `next.config.ts`; Next docs link separate Turbopack and webpack examples). If precaching `_next/static` becomes a requirement, use `serwist` 9.6.0 + `@serwist/turbopack` 9.6.0 (MIT, peers esbuild and typescript) after a spike. |
| `next-pwa` 5.6.0 | 2022-08-23 | MIT | 0.3M DL | **abandoned** | 0 | | **REJECT.** |

## H. Voice agent, tool endpoints, evaluation

| Candidate | Version / date | License | Adoption | Activity | Verdict |
|---|---|---|---|---|---|
| `phonic` SDK (installed 0.33.12 = latest) | 0.33.12 | MIT | | repo pushed 2026-12-09 | **Already contains what an eval harness needs**: `client.responses.create`, `client.conversationItems.replay`, `client.conversations.evaluate / listEvaluations / getAnalysis / extractData` (node_modules/phonic/reference.md lines 3418, 3955, 4018, 5049). Write the eval runner as a thin script on these. No new package. |
| `Phonic-Co/phonic-examples` | cb39ecf, 2026-11-04 | MIT | 6 stars | | **REFERENCE (copy allowed with notice).** `02-conversation-webhook/node/index.ts` shows `svix` `Webhook.verify` with `svix-id/timestamp/signature` (what we already do). `04-conversation-websocket-tools` for the tool contract. `07-prompt-simulation/simulate.py` (Python stdlib, `--dry-run`) is the template for deterministic eval cases (Responses and replay). |
| `Phonic-Co/skills` (incl. `phonic-improvement-loop`, `phonic-tools`) | 942ad39, 2026-12-04 | MIT | 1 star | | **REFERENCE** for the eval procedure: fixed case set, train/validation/test split, inspect tool names and arguments not only text, report failed requests, never commit raw outputs; text simulation does not measure audio or latency. Dev guidance only, pinned. |
| `Phonic-Co/tau2-bench-phonic` | 2026-11-23 | MIT | | | **REJECT** for now: Python 3.12+ benchmark on airline/retail/telecom domains. Overkill. |
| `promptfoo` 0.127.0 | 2026-12-02 | MIT | 1.3M DL | active | **REJECT**: 34 MB, 74 deps, node ^22.22 or ^24.15; our assertions are on tool names and arguments from Phonic Responses, which Vitest can do. |
| Cekura | hosted service | commercial | | | Not code; paid, outside scope; record only. |
| Tool endpoints | n/a | n/a | | | Verify with `svix` (installed) per the Phonic examples; Zod 4 request schemas (installed). Nothing to add. |

## I. Not found or not searched deeply

- Health/status page and reconciliation jobs: no package adopted. `/api/health` exists; reconciliation is domain logic (`src/modules/scheduling/reconcile.ts`). An external uptime monitor is a hosting-time purchase.
- Data export and deletion: no tenancy-aware OSS found worth adopting; compose from SECURITY DEFINER functions, `papaparse`, optional `fflate`.
- `next-safe-action` and similar server-action wrappers were not evaluated (our modules already return typed result unions).
- Built, no better package: webhook inbox (pgmq/graphile/pg-boss fit worse), `calendar.ts` ambiguity-aware retries, scheduling engine, dialogs and textarea (already shadcn CLI output per the register).

---------------------------------------------------------------------------------------------------

## Ranked top ten moves

| # | Move | Verdict | Saves | Costs |
|---|---|---|---|---|
| 1 | `@fullcalendar/react@7.1.5` (subpath plugins, no v6 packages) | INSTALL | The whole Appointments grid, drag and drop, DST-aware views, MIT, React 19.2 `<Activity>` fixed in 7.1.5 | One spike for Next 16 + Tailwind 4 theming; correct `docs/00-decisions.md` and the register row (v6 wording) |
| 2 | `stripe@23.3.0` with our inbox + usage ledger + meter events (`identifier`) | INSTALL (REJECT sync-engine and the archived starter) | Checkout, Portal, signature verification, typed events, idempotent usage reporting | Zero deps; billing tables and webhook handler are ours |
| 3 | `resend@6.43.1` + `react-email@6.11.19` | INSTALL | Delivery with idempotency key, webhook verify, batch; template components and `render` | `react-email` pulls 19 deps (preview CLI); do not use deprecated `@react-email/components` |
| 4 | Supabase Auth TOTP MFA with restrictive `aal2` policy | INSTALL (platform feature) | Admin MFA with no new system | Two small forms to write |
| 5 | `@tanstack/react-table@9.3.1` via shadcn data-table guide | INSTALL | Sort/filter/pagination for leads, team, audit, usage tables | v9 API differs from v8 examples online |
| 6 | `libphonenumber-js@1.13.18` | REPLACE `normalizePhone` (`src/lib/format.ts`) | Own phone rules; adds country validation and formatting | ~100 KB metadata if imported client-side; keep the "no extension" rejection; re-run `format.test.ts` |
| 7 | Phonic SDK `responses` / `conversationItems.replay` / `conversations.evaluate` + `phonic-examples/07` pattern | INSTALL (already installed) / REFERENCE | Voice evaluation harness without new tools; reject promptfoo and tau2 | Responses may need workspace enablement (per the Phonic example README) |
| 8 | `diff@9.0.0` | INSTALL | Knowledge editor diff view | ~60 lines of rendering; never `parsePatch` user input |
| 9 | `supabase-test-helpers` 0.0.6 (vendored SQL, MIT notice) | INSTALL (test-only) | `rls_enabled('public')` all-table guard, auth helpers for pgTAP | Stale since 2024-04; must pass on CLI 3.5.0 |
| 10 | `papaparse@5.7.1` (`unparse` with `escapeFormulae`) | INSTALL | Correct CSV export and formula-injection defence | Needs `@types/papaparse@5.5.2` |

Next in line: `sonner@2.0.8` via shadcn (INSTALL, optionally REPLACE `queue-toast.tsx` after superseding ADR-003), `react-day-picker@9` via shadcn calendar (on demand), `react-hook-form@7.93.0` (only for the pricing rules array editor).

## Things we built that an official or standard package does better

- `normalizePhone` (libphonenumber-js): clearly better coverage and validation.
- `queue-toast.tsx` (sonner): sonner is more complete (swipe, stacking, live region); ours is a deliberate GSAP design, so a policy decision, not a defect.
- `oauth.ts` (google-auth-library): the official client has PKCE and ID token handling; ours is fine for the one flow in use.
- pgTAP setup (supabase-test-helpers): the all-tables RLS guard we do not have.
- No better option exists for: webhook inbox, AES-GCM tokens (`node:crypto`), `calendar.ts` ambiguity-aware retries, scheduling engine.

## Unverified

- No package was installed or executed. Behaviour claims (libphonenumber validity of 555-01xx numbers, FullCalendar 7 under Next 16 + Tailwind 4 + Turbopack, sonner on React 19.3, TanStack v9 with our `table.tsx`, test-helpers on Supabase CLI 3.5.0) come from docs, source and changelogs only. A run of the downloaded libphonenumber package was denied by the permission system and not retried.
- Hosted Supabase's pgmq version (advisory fixed in 1.13.1); the Supabase Queues docs page did not state retries or the consumer model.
- PKCE for Google's web-server flow: not on the documented page; the library's `code_challenge` support is from its API surface, not exercised.
- `@serwist/next` being webpack-only is inferred from Next's docs naming separate Turbopack and webpack examples.
- shadcn calendar wrapper vs react-day-picker 10 not tested (shadcn pins ^9.7.0).
- `web-push` MPL-2.0 acceptability needs an owner decision (not on the approved list).
- Weekly downloads and stars are a snapshot of 2026-12-09; GitHub advisory counts are published repo advisories and do not all apply to the version we would install (the npm bulk advisory check on exact latest versions returned 0 for every npm package listed).
