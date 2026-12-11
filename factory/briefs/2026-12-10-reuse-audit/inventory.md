# Reuse audit inventory: what was built by hand (facts only)

Measured 2026-12-11 from `main` at 4d04470 (worktree `product-build`, branch feat/product-build, clean except task-board edits) and from the scheduling rework in worktree `.claude/worktrees/s2` (branch fix/s2, b835ef9 plus uncommitted files). No recommendations here.

## How the numbers were taken
- LOC: `git ls-files <paths> | xargs cat | wc -l` (raw lines, blanks and comments included). `src/lib/database.types.ts` is not tracked and is not counted. SQL = `supabase/migrations/*.sql`; "tests" = unit + integration + E2E + pgTAP + test support files. Shared SQL files are split by section line ranges (approximate, +-5 lines).
- Effort: three sources, kept separate because they use different units.
  1. `factory/metrics.jsonl` (13 rows; `tokens` is the figure the agent usage notification reported; only some tasks have a row).
  2. Subagent transcripts under `~/.claude/projects/C--ClaudeCode/634065c4.../subagents` (53 agents, 2026-12-09) and `~/.claude/projects/C--ClaudeCode-ai-voice-agents/02f2f94f.../subagents` (23 agents, 2026-12-10/11). I summed `usage` once per message id and priced it with the table in `~/.claude/skills/model-routing/references/MODEL-CARDS.md` (Opus 5.5 4/20 per M, Sonnet 5.5 2/10, cache read 0.20, 5-minute cache write 1.25x input, 1-hour 2x). Check: the 42 agents that started after 2026-12-09 16:28Z come to 178.15 USD, the same as P01's measured 103.44 + 74.71. These are subagent costs only; the lead session's own cost cannot be split by part.
  3. Ledger rows in `.claude/pipeline/cost-ledger.jsonl`: today-queue 23.80 USD (lead + agents, 37 min active); build-all 140.00 USD (lead 36.56 + 53 agents 103.44, window 2026-12-09 16:28Z to 24:00Z). P01 report: the 2026-12-10 UTC remainder is lead 57.26 + agents 74.71 = 131.97 USD and has no ledger row. Sum of those three figures: 295.77 USD, plus this audit's session.
- Not measured anywhere: the lead's 2026-12-09 morning session (08:45Z to 15:47Z; tasks A01 to A05, B01) and per-part lead cost.

## Packages in package.json (runtime)
`@googleapis/calendar` (types only), `@gsap/react`, `@supabase/ssr`, `@supabase/supabase-js`, `class-variance-authority`, `clsx`, `google-auth-library`, `gsap`, `libphonenumber-js`, `lucide-react`, `next`, `next-themes`, `phonic`, `radix-ui`, `react`, `react-dom`, `server-only`, `svix`, `tailwind-merge`, `temporal-polyfill`, `zod`. Dev: `@axe-core/playwright`, `@playwright/test`, `tailwindcss`, `tw-animate-css`, `vitest`, `eslint`, `supabase` CLI, `typescript`.
Declared but with no import under `src/`, `tests/` or `scripts/`: `phonic` 0.33.12, `next-themes` 0.4.6. Not installed: FullCalendar, Stripe, Twilio, Resend, any queue package (pgmq, pg_cron, pg-boss, graphile-worker), fast-check (only in the uncommitted s2 worktree).
An earlier per-slice package research exists at `factory/briefs/2026-12-09-build-all/reuse-audit.md` (151 lines, sections A calendar, B Google, C notifications and jobs, D billing, E UI and forms, with candidate verdicts); and the reuse register at `factory/reuse-register.csv` (16 rows).

## Parts built

LOC columns: src / sql / tests. Effort cells: M = metrics.jsonl, T = transcript-measured subagent cost, L = ledger.

### 1. Webhook inbox and durable job processing (main)
| Field | Value |
|---|---|
| Paths | `src/modules/calls/ingest.ts` (69), `src/modules/calls/process.ts` (135), `src/app/api/webhooks/phonic/route.ts` (28), `src/app/api/jobs/process-inbox/route.ts` (24), `src/app/api/jobs/maintenance/route.ts` (29), `src/server/bearer.ts` (13); SQL in `0200_calls_and_inbox.sql` (inbox table, `inbox_claim/complete/fail`) and `0300_security_hardening.sql` (`inbox_enqueue`, `inbox_fail`, `inbox_claim` rewrites) |
| LOC | src 298 / sql ~177 / tests 443 (`tests/integration/phonic-ingest.test.ts` 256, `tests/unit/webhook-precheck.test.ts` 15, `tests/support/phonic-fixtures.ts` 74, `supabase/tests/database/002_calls_inbox.test.sql` 98, which is shared with calls) |
| Does | Verify signature, persist event under unique `(provider, dedupe_key)` before ACK, claim batches with `FOR UPDATE SKIP LOCKED` and a lease, exponential backoff with jitter (`5 * 2^attempts` s, cap 3600 s, `max_attempts` 8), dead-letter, re-queue a dead row on re-delivery, scrub the payload when done, bearer-guarded runner (POST own scheduler, GET Vercel Cron), `after()` nudge. |
| Kind | generic (queue, inbox, retry, backoff, dedupe, runner auth); `applyEvent` in `process.ts` is domain |
| Packages used | `svix` (signature), `zod`, `@supabase/supabase-js` (RPC), `next` (`after`) |
| Reimplemented | durable job queue with claim, lease, retry, backoff, dead letter in SQL; webhook inbox table; runner authentication. `provider_sync_state` (reconciliation cursor table) exists in `0200` and has no reference in `src/`, `tests/` or `supabase/tests`. `webhook_inbox.provider` allows `stripe`, `twilio`, `google`; only `phonic` is wired. No pgmq/pg_cron use; `docs/00-decisions.md` lists "Queues" in the stack and P14 (ADR on Supabase Queues) is NOT_STARTED. |
| Effort | Task B01 (FIXTURE_VERIFIED_LIVE_BLOCKED; live call blocked on Phonic account, BLK-02). No metrics row and no measured agent cost (built in the unmeasured 2026-12-09 morning session). P19 (deadlock finding, 2026-12-10): T 2.07 USD, 1 Opus agent, 4 min. |

### 2. Phonic adapter (main)
| Field | Value |
|---|---|
| Paths | `src/integrations/phonic/webhook-schema.ts` (83), `normalize.ts` (97), `verify.ts` (41) |
| LOC | src 221 / sql 0 / tests: covered by items 1 and 6 |
| Does | Zod schemas for `conversation.ended` style payloads, normalisation to `NormalizedCallEvent`, Svix verification with both `svix-*` and `webhook-*` header sets. |
| Kind | domain (provider adapter) |
| Packages used | `zod`, `svix` |
| Reimplemented | payload types written by hand from docs/contracts (the `phonic` SDK is declared, not imported). Header names on Phonic's wire are recorded UNVERIFIED (contract register: Phonic 16 DOCS_VERIFIED, 2 UNVERIFIED). |
| Effort | A03 contract verification: agents in item 15 (T). |

### 3. Scheduling engine on main (4d04470; "merged but NOT accepted")
| Field | Value |
|---|---|
| Paths | `src/modules/scheduling/` 2447 lines: `book.ts` 941, `slots.ts` 315, `queries.ts` 276, `actions.ts` 230, `reconcile.ts` 203, `provider.ts` 147, `types.ts` 142, `resolver.ts` 102, `status.ts` 45, `hours.ts` 24, `result.ts` 22; `src/app/api/jobs/scheduling/route.ts` 29; `supabase/migrations/20261209000500_scheduling.sql` 2455 |
| LOC | src 2476 / sql 2455 / tests 3911 (pgTAP `005_scheduling.test.sql` 928; integration `scheduling.test.ts` 798, `scheduling-fixes.test.ts` 677, `scheduling-fixes2.test.ts` 878; unit slots 232, hours 32, status 29; `tests/support/fake-calendar.ts` 337) |
| SQL sections (lines) | tables 198, state machine 136, private helpers 221, hold 168, confirm 46, per-visit claim 34, outside-calendar transitions 365, move 244, cancel 59, finish 63, sweep 19, settings CRUD 379, calendar connections (service role) 337, function privileges 91 |

Sub-parts:
| Sub-part | Paths | Does | Kind | Packages | Reimplemented |
|---|---|---|---|---|---|
| Slot maths | `slots.ts` 315, `hours.ts` 24, `status.ts` 45, `types.ts` 142 | free slots per staff from hours, buffers, closed days, busy blocks; DST-safe; "why is it taken" explanation | domain | `temporal-polyfill`, `zod` | own interval/slot generation |
| Holds and booking state machine | `book.ts`, `actions.ts`, `queries.ts`; SQL state machine, hold, confirm, move, cancel, finish; GiST exclusion `exclude using gist (tenant_id =, staff_id =, tstzrange(block_start, block_end) &&)` (`btree_gist`); per-visit claim (one writer, 60 s); idempotency unique index | hold -> confirm -> external settle, no-overlap enforced in the database, move with `pending_change`, finish with 24 h undo | domain pattern (generic booking-engine shape) | Postgres `btree_gist` | the whole state machine and claim/lease scheme |
| Google Calendar adapter | `src/integrations/google/calendar.ts` 262, `provider.ts` 147 (port, `withCallBudget`), `resolver.ts` 102 | Google Calendar v3 free/busy and events over `fetch`; lookup-by-id before any write retry; never retries an ambiguous write; 8 s call budget | generic (calendar sync) | `@googleapis/calendar` (types only), `google-auth-library` via oauth.ts | HTTP client, retry rules, error mapping. Tests: `tests/unit/google-calendar.test.ts` 291, `tests/support/fake-calendar.ts` 337 |
| Reconciliation and sweeps | `reconcile.ts` 203, job route 29; SQL `job_leases`, `expire_stale_holds`, `calendar_*_service` RPCs | lease-guarded job pass: expire holds, settle new bookings, finish moves, recheck unclear visits, re-attach after reconnect; per-pass fair share, time budget | generic (job lease, sweep) | none | own lease table and runner |
| Settings CRUD | `actions.ts` settings half; SQL settings section 379 | staff, visit types, hours, closed dates, with audit | domain | `zod` | none |

Effort for the engine on main: M rows `C01-S2-P1`: 340,804 tokens / 204 min / 4 review rounds (result failed, sha 39c5146) plus 224,158 tokens / 6 min (fourth review). T for rounds 1 to 3 (12 agents, 2026-12-09 18:04Z to 2026-12-10 05:29Z): 77.70 USD, 1.41 M output tokens. Four independent reviews failed (lost-event path on the fourth). Task P19 (race test answered busy once in CI) IN_PROGRESS.

### 4. Scheduling engine rework on fix/s2 (append-only event record; not merged)
| Field | Value |
|---|---|
| Paths | `src/modules/scheduling/` 1960 lines (`book.ts` 420, `slots.ts` 315, `queries.ts` 318, `actions.ts` 239, `reconcile.ts` 167, `provider.ts` 149, `types.ts` 148, `resolver.ts` 113, `status.ts` 45, `hours.ts` 24, `result.ts` 22); migration 0500 rewritten to 2675 lines (adds `calendar_events` ledger, `calendar_event_begin_service`, `calendar_event_record_service`, `calendar_events_due_service`, `step_op`/`step_until`/`check_after` columns); spec `factory/briefs/2026-12-09-build-all/S2-spec.md` (320 lines) |
| LOC (working tree) | src 1960 / sql 2675 / tests 7742: pgTAP 1319, integration 3810 (`scheduling-ledger.test.ts` 974, `scheduling-model.test.ts` 1036, `scheduling-ledger.property.test.ts` 446, `scheduling-concurrency.test.ts` 452, `scheduling.test.ts` 467, fixes 252 + 183), unit 760, support 1853 (`fake-calendar.ts` 570, `model-invariants.ts` 476, `model-real.ts` 411, `scheduling-world.ts` 276, `owner-sql.ts`). Uncommitted: the model tests (2842 lines across 6 files), fake-calendar and owner-sql changes, `fast-check` 4.11.0 (+ `pure-rand` 8.4.2) in package.json. |
| Does | Same as item 3, with an append-only record of calendar events and a step protocol (begin / one provider action / record), settle windows, 30-minute flags, released rows. |
| Kind | generic (event ledger, step protocol, claim, settle windows) on domain (visits) |
| Packages used | as item 3, plus `fast-check` (uncommitted) |
| Reimplemented | idempotent external-write protocol, ledger, claim, sweeps (instead of an off-the-shelf outbox or workflow engine) |
| Effort (total for scheduling) | Subagents, measured from transcripts: rounds 1 to 3 (12 agents) 77.70 USD; spec P11 step A (1 Opus writer 83 min + 3 Opus reviewer agents; five review files S2-spec-review-1 to -5, every verdict FAIL; 1.08 M output tokens) 26.78 USD; model tests P11 step B (1 Sonnet builder, wall 3 h 39 min, + 1 Opus reviewer; two review files S2-stepB-review-1 and -2, both FAIL; 0.91 M output tokens) 36.72 USD; P19 finding 2.07 USD. **Total 143.27 USD over 19 agents, 2.35 M output tokens, 11 failed review verdicts (4 + 5 + 2).** Spec plus model tests alone: 63.50 USD. Lead session cost not included. M rows give 565 K tokens and 210 min for the first build; no M row exists for the spec or the model tests. TASKS.csv: C01-S2-P1 `IN_PROGRESS_REVIEW_FAILED`, P11 and P19 `IN_PROGRESS`. |

### 5. Google OAuth and token encryption (main)
| Field | Value |
|---|---|
| Paths | `src/integrations/google/oauth.ts` 166, `tokens.ts` 272, `src/server/crypto.ts` 68; SQL `calendar_connections`, `calendar_tokens` tables (~48) and connection/token RPCs (`calendar_connection_save`, `calendar_token_rotate`, refresh claim) inside the 337-line "calendar connections" section of 0500 |
| LOC | src 506 / sql ~385 / tests 217 (`google-oauth.test.ts` 160, `scheduling-crypto.test.ts` 57; DB behaviour in pgTAP 005) |
| Does | Build consent URL, exchange code, refresh, revoke, scope check; AES-256-GCM envelope with row-bound AAD so the DB holds only ciphertext; token source that refreshes under a database claim and rotates. |
| Kind | generic (auth glue) |
| Packages used | `google-auth-library` (`OAuth2Client`), `node:crypto` |
| Reimplemented | token encryption envelope; refresh-claim/rotate in SQL; own revoke POST and own retry switch-off on top of the library; error-to-outcome mapping. The OAuth start and callback routes, signed `state`, and the Settings screen are not built (C01-S2-P3). |
| Effort | Inside the scheduling rounds (item 3/4). Reuse register rows: google-auth-library 11.4.0 INSTALL, `@googleapis/calendar` types only. |

### 6. Calls module: ingest result, triage, queries (main)
| Field | Value |
|---|---|
| Paths | `src/modules/calls/` minus ingest/process/feedback: `queries.ts` 293, `actions.ts` 110, `triage.ts` 77, `group.ts` 67, `types.ts` 54, `outcome-filter.ts` 48, `recording.ts` 37, `recording-actions.ts` 35, `search.ts` 25 (746); SQL `0200` calls, transcript turns, `apply_call_snapshot` (~198) and `0300` `set_follow_up_status(_many)` (~112) |
| LOC | src 746 / sql ~310 / tests ~420 (unit triage 63, calls-search 31, today-group 64, recording 27, consent-label 8; integration `today-queue.test.ts` 237) |
| Does | Call list and detail reads under RLS, "who needs the owner" rule (`needReason`, `isHandled`), grouping by caller, search, honest recording state with 300 s renewed links, audited follow-up status (single and many). |
| Kind | domain |
| Packages used | `zod`, `@supabase/supabase-js`, `next/cache` |
| Reimplemented | cursor pagination and filters by hand; no package covers the rules |
| Effort | B02 Today queue: L 23.80 USD for the whole run (lead + 3 Sonnet builders + 1 Opus review + 1 fix round, 12 review fixes). T for Today agents (10 agents incl. UX-audit batch fixes and the pane-race fix) 21.93 USD. Review rounds: 1 (B02), 1 FAIL fixed in b04e9bd (bugs1 Today). |

### 7. Customers module: contacts, jobs, next steps, notes, merge (main)
| Field | Value |
|---|---|
| Paths | `src/modules/customers/` 960 (`actions.ts` 315, `queries.ts` 276, `types.ts` 132, `present.ts` 113, `triage.ts` 59, `result.ts` 41, `search.ts` 24); UI `src/components/customers/` 2086 (`job-card.tsx` 452, `customers-screen.tsx` 356, `history.tsx` 244, `edit-details-dialog.tsx` 185, `build.ts` 162, `customer-detail.tsx` 155, `merge-dialog.tsx` 145 and others); `src/app/(app)/customers/page.tsx` 128; SQL `20261209000400_customers.sql` 1213 |
| LOC | src 3174 / sql 1213 / tests 3450 (pgTAP 004, 004b, 004c: 657; integration 673; unit 551 in 8 files; E2E `customers.spec.ts` 1215 + `customers-bugs1.spec.ts` 354) |
| Does | Contacts with live-phone uniqueness, leads/jobs with stages, next step and assignment, notes with edit/delete/restore, merge and unmerge, automatic call-to-customer linking, per-row `version` with stale-save refusal (SQLSTATE 55006), audit and history events, `customer_list` view. |
| Kind | domain (CRM); the versioned-save and audit-write helpers are generic patterns |
| Packages used | `zod`, `@supabase/supabase-js`, `radix-ui` dialogs through `src/components/ui`, `lucide-react` |
| Reimplemented | optimistic-concurrency versions, audit event writer, merge/unmerge engine, search |
| Effort | C01-S1: T 28.84 USD (7 agents; independent backend review 8 findings + 1 UI ruling; round 2 fix 2 h wall). C01-BUGS1 and P04 (version rule): T 24.64 USD. M: C01-BUGS1 262,072 tokens / 77 min / 2 review rounds, plus 157,127 tokens / 48 min for post-merge E2E repair; P04 661,548 tokens / 22 min / 2 rounds (first re-review failed on two silent overwrites). Total customers agents 53.48 USD. |

### 8. Measurement (main)
| Field | Value |
|---|---|
| Paths | `src/modules/measurement/` 58 (`actions.ts`, `maintenance.ts`, `signals.ts`), `src/lib/signals.ts` 14, `src/modules/calls/feedback*.ts` 137, `src/components/calls/call-feedback.tsx` 158, `notice-host.tsx` 84, `outcome-chips.tsx` 65, `outcome-filter.ts` 48 (counted in item 6); SQL `20261209000600_measurement.sql` 262; purge route (item 1) |
| LOC | src 515 / sql 262 / tests 764 (pgTAP 006 214; integration 251; unit measurement 81 + maintenance-route 36; E2E `measurement.spec.ts` 182) |
| Does | Per-call feedback (set, withdraw, mine), usage signals (undo used/refused, save failed) with 180-day purge, outcome filter chips. |
| Kind | domain; usage-signal table plus purge is generic telemetry plumbing |
| Packages used | `zod`, `@supabase/supabase-js` |
| Reimplemented | own signal table and recorder instead of an analytics package |
| Effort | C01-M: T 11.63 USD (3 agents, 1 Opus DB review). No M row. |

### 9. Tenancy, RLS and auth glue (main)
| Field | Value |
|---|---|
| Paths | `src/modules/tenancy/` 128 (`model.ts` 49, `context.ts` 79); `src/lib/supabase/{client,server,proxy}.ts` 88, `src/proxy.ts` 20, `route-access.ts` 16, `safe-redirect.ts` 41, `session.ts` 15; `src/server/{env,supabase-admin}.ts` 70; `src/app/auth/*` 127; forms `login-form` 113, `forgot-password-form` 106, `update-password-form` 79, `auth-sign-out` 27, `signed-out-notice` 25, `user-menu` 25; SQL `20261209000100_tenancy.sql` 222 plus `0300` least-privilege and truncate guards (~26) |
| LOC | src ~880 / sql ~248 / tests ~512 (pgTAP 000 23 + 001 125 + 003 166; unit tenancy-model 33, route-access 13, safe-redirect 88, server-env 28; E2E auth 36) |
| Does | Tenants, memberships, roles, platform admins, `private.is_member/has_role` helpers used by every policy, append-only audit log, recordings bucket policy, membership-scoped server context, safe redirect, session-ended detection. |
| Kind | mixed: Supabase Auth glue and RLS helpers are generic; tenant/role model is product-specific |
| Packages used | `@supabase/ssr`, `@supabase/supabase-js`, `next`, `zod` |
| Reimplemented | multi-tenant membership model and RLS helper functions (ADR-001 records that none of the five audited starters met the bar: A04 "we write tenancy ourselves"); `safeRedirectPath`; one pgTAP assertion vendored from `supabase-test-helpers` 0.0.6 (MIT) in `000_rls_all_tables.test.sql` |
| Effort | A04 DONE (commit 4f93d5d, pgTAP 55/55 at the time). Security review agents A04/A05 in item 15 (T). Lead share not measured. |

### 10. UI: design system pieces, shell, screens (main)
| Field | Value |
|---|---|
| Paths | `src/components/ui/` 1826 across 16 files (`sidebar.tsx` 729, `dropdown-menu.tsx` 256, `sheet.tsx` 142, `table.tsx` 115, `avatar.tsx` 108, `card.tsx` 95, `dialog.tsx` 82 ...), `src/app/globals.css` 142 (semantic tokens); `app-shell/` 156; `today/` 928 (`today-queue.tsx` 521, `queue-toast.tsx` 152, `queue-card.tsx` 122, `motion.ts` 14); `calls/` 756; `refresh/` 67; `src/app/(app)/*` pages 1076 |
| LOC | src ~5.1 K (ui 1826 + shell 156 + today 928 + calls 756 + refresh 67 + pages/css ~1076 + customers UI counted in item 7) / sql 0 / tests: E2E specs in item 12 |
| Does | shadcn-generated primitives, token layer, app shell with sidebar and mobile nav, Today queue with optimistic Done/Undo and toast, call detail with recording player, refresh-on-visible every 60 s. |
| Kind | `ui/` generic (generated); tokens generic design-system; queue, toast, cards domain |
| Packages used | `radix-ui`, `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`, `tailwindcss`, `tw-animate-css`, `gsap` + `@gsap/react` (only through `src/components/today/motion.ts`), `next/link`, `next/navigation` |
| Reimplemented | queue-toast (own single toast system; `sonner` not installed), optimistic undo state, refresh component, data tables by hand; `next-themes` declared and unused |
| Effort | A05 design system and prototype screens DONE (ADR-002); UX audit batch 1 fixes (12 fixes): shell/polish T 11.18 USD, Today part in item 6; independent UI review rounds in M row C01-BUGS1. UX audit itself (6 agents) 9.62 USD. Docs: `docs/24-dashboard-design-system.md`, ADR-002, ADR-003. |

### 11. Phone parsing (main)
| Field | Value |
|---|---|
| Paths | `src/lib/format.ts` 87 |
| LOC | src 87 / sql 0 / tests 84 (`tests/unit/format.test.ts`) |
| Does | `normalizePhone` and display formatting, default country US. |
| Kind | generic |
| Packages used | `libphonenumber-js/min` 1.13.18 (replaced hand-written rules, per reuse register) |
| Reimplemented | thin wrapper only |
| Effort | inside C01-M (item 8). |

### 12. Test harness: unit, integration, pgTAP, E2E
| Field | Value |
|---|---|
| Paths | `tests/e2e/` 3734 lines in 17 files (setup/support: `global-setup.ts` 208, `world.ts` 178, `helpers.ts` 118, `auth.setup.ts` 24; specs 3206); `tests/integration/` 3770 in 8 files; `tests/unit/` 2075 in 28 files; `tests/support/` 489 (`fake-calendar.ts` 337, `local-db.ts` 55, `phonic-fixtures.ts` 74, `owner-sql.ts` 15, `load-env.ts` 7); `supabase/tests/database/` 2211 in 9 files; `playwright.config.ts` 41, `vitest.config.ts` 35; dev scripts `check-env-exposure.mjs` 54, `db-reset-local.mjs` 12, `seed-local-users.mjs` 44, `write-local-env.mjs` 37, `preflight.sh` 28 |
| LOC | src 0 / sql 0 / tests 12,279 + 175 dev scripts (pgTAP 2211, integration 3770, unit 2075, E2E 3734, support 489) |
| Does | Local Supabase stack integration tests against real RLS, pgTAP policy tests including "RLS on every table", Playwright desktop (1440x900) and mobile (Pixel 7) projects with a shared sign-in setup, axe checks, screenshots at six widths into `factory/evidence/screenshots/` (146 images), a fake Google Calendar, signed Phonic fixtures. |
| Kind | generic (test harness) with product seed data in `world.ts` |
| Packages used | `vitest`, `@playwright/test`, `@axe-core/playwright`, `supabase` CLI, `svix` (to sign fixtures), `node:*`; `fast-check` only in fix/s2 |
| Reimplemented | per-run test world and tenant seeding, psql wrapper for owner sessions, fake Google Calendar (337 lines main, 570 in s2), screenshot-at-widths specs, pgTAP RLS assertion (vendored). E2E specs shared seeded data until P10 (NOT_STARTED, per-worker data). |
| Effort | M: C01-BUGS1 E2E repair 157,127 tokens / 48 min; P09 CI + sharding 269,183 tokens / 24 min / 1 review round (builder lost 22,067 tokens to a private worktree); T for E2E/CI group 4.78 USD; P05 timeouts DONE; P10, P16, P22 NOT_STARTED. Per-suite E2E builders sit inside the customers and Today figures (e.g. `build:S1-P3-customers-e2e` agent). |

### 13. Factory process tooling (main)
| Field | Value |
|---|---|
| Paths | `scripts/`: `validate-lessons.mjs` 450 (header: GENERIC COPY shipped by the `lessons-learned` skill), `validate-code-map.mjs` 264 (GENERIC COPY from the `code-map` skill), `resume.mjs` 97, `test-process-gate.sh` 83, `lib/tasks.mjs` 68, `tasks-board.mjs` 64, `autopilot.mjs` 40, `lib/unmeasured-merges.mjs` 40 (+ `.d.mts` 3), `check-tasks.mjs` 35, `record-run.mjs` 21, `next-task.mjs` 16 = 1181; `.claude/hooks/docs-sync.mjs` 144, `tasks-trigger.mjs` 50; `.githooks/pre-commit` 9, `pre-push` 7; `.claude/settings.json` 58 (4 hooks); `.github/workflows/tasks.yml` 26; records: `factory/TASKS.csv` (51 rows), `TASKS.md` (generated), `PROCESS.md` 64, `AUTOPILOT.md` 67, `metrics.jsonl`, `.claude/lessons/LESSONS.md` 203 (37 entries), `.claude/code-map/` 6 files, `.claude/handoffs/` |
| LOC | src 0 (JS tooling) / sql 0 / scripts+hooks 1,391 (1181 + 194 + 16), one process unit test `tests/unit/unmeasured-merges.test.ts` 152; `package.json` script `check:docs` chains the validators |
| Does | Task list as CSV with generated board, ledger check, resume scan at session start, stop hook that blocks when committed source is ahead of code map/lessons/status, measured-row check for merges, commit and push hooks, unattended-run picker and 6-hour lock, lessons register validator, code-map validator. |
| Kind | generic (process tooling) |
| Packages used | none (Node built-ins `fs`, `child_process`, `path`, `url`, `crypto`) |
| Reimplemented | task tracker, board generator, docs-sync gate, run lock, lessons/code-map validators (two are copies of skill-supplied generic scripts) |
| Effort | M: P24 803,641 tokens / 95 min / 4 review rounds (reviews 1 and 2 FAIL, 3 PASS, then real-repo damage under pre-push, 4 PASS); P08 12 min; P01 154,629 tokens / 7 min; retro row. T for process group (P24 builder + reviewer, records reviews, P01, map refresh) 10.72 USD. P18 and P20 (task list, hooks, triggers, unattended runs) have no M row and ran in the lead session. P17 (confirm hooks in a fresh session) NOT_STARTED. |

### 14. CI
| Field | Value |
|---|---|
| Paths | `.github/workflows/ci.yml` 98 |
| LOC | 98 yaml lines |
| Does | verify job (lint, types, unit, Supabase, build, env-exposure check, pgTAP, integration); E2E one runner per Playwright project; Chromium cache. |
| Kind | generic |
| Effort | P09, P23 (see item 12). CI 5.6 min against 14 min locally on the first run; workflow 8 min 21 s after the split. |

### 15. Foundation, contracts and design review agents (gate A; not a code part)
T: 5 to 6 agents (A02 reuse audit, A03 provider contract research, A03 research 2, A05 visual and security reviews, A05 UI fix batch) 7.99 USD. Docs: ADR-001 (foundation chosen from the official Supabase Next.js example), `factory/reuse-register.csv`, `factory/contract-register.csv` (63 rows: Phonic 16 DOCS_VERIFIED / 2 UNVERIFIED, Stripe 9/2, Google Calendar 9/3, Google OAuth 5/2, Resend 4/1, Twilio 2/1, FullCalendar 3/1, Supabase 2/0).

### Size summary (main, tracked)
src 13,331 lines (all of `src/`, includes CSS); SQL 4,665 (migrations) + 2,211 (pgTAP); tests 12,279 (incl. pgTAP); process tooling 1,391; docs/contracts/prompts/templates/wireframes/diagrams/evaluations 7,533; factory briefs (main) 3,975.

## Effort by part, one place
| Part | Subagent cost (T) | Other measured |
|---|---|---|
| Scheduling (items 3 to 5, all rounds, spec, model tests, P19) | 143.27 USD, 19 agents, 11 failed reviews | M: 564,962 tokens / 210 min for first build |
| Customers (7) | 53.48 USD | M: 262,072 + 157,127 + 661,548 tokens |
| Today and calls (6) | 21.93 USD | L: 23.80 USD (B02 run, whole run) |
| Measurement (8) | 11.63 USD | none |
| Shell, polish (10) | 11.18 USD | none |
| Process tooling (13) | 10.72 USD | M: 803,641 + 154,629 tokens |
| UX audit | 9.62 USD | none |
| Reuse research | 8.68 USD (4 agents: 12-09 per-slice audit and this audit's 3 agents) | none |
| Foundation, contracts (15) | 7.99 USD | none |
| E2E repair, CI (12, 14) | 4.78 USD | M: 269,183 tokens P09 |
| Whole-run lead sessions | not split by part | L: build-all 140.00 USD (lead 36.56); P01: 12-10 UTC lead 57.26 |

## Backlog parts not built (TASKS.csv rows NOT_STARTED; what the docs say they need)
Task rows NOT_STARTED: P17, P10, P16, P22, C01-UXWALK, C01-S2-P2, C01-S2-P3, S3, S4, S5, S6-9, P03, P21, P12, P13, P14, P15, C02, C03, D01, E01. Product parts only below; H01 (hosting and live keys) is DEFERRED by the owner; B01 and E01 need the owner.

| Part (row, estimate) | What the docs need |
|---|---|
| Calendar screen (C01-S2-P2, 4h, depends on C01-S2-P1) | `factory/briefs/2026-12-09-build-all/S2-appointments.md` P2: `/appointments` with Day/Week/Month/List views, people filter chips, open-items panel, new-visit form with validation messages and next-three-free-times, visit drawer with status actions, undo toast 8 s, drag-drop only at `lg+`, mobile agenda list and sheet, nav item. Package set named in the brief: `@fullcalendar/react` 7.1.5 (Standard, MIT) with `temporal-polyfill` 1.0.9; not installed. Tests: `appointments.spec.ts`, screenshots at six widths. |
| Settings and Google connect (C01-S2-P3, 4h) | S2-appointments.md P3 and OWNER-DECISIONS D3: `/settings/scheduling` (staff, visit types, hours, closed days), Google Calendar status/connect/disconnect/check-now, routes `src/app/api/integrations/google/{start,callback}/route.ts` with signed single-use `state` (PKCE not recorded as verified), owner pause switch plus scheduled pauses (paused calls go to the owner's voicemail, Today banner, history), mobile "More" sheet. |
| Receptionist, Spanish (S3, 4h) | `S3-receptionist.md`: migration `..0600_receptionist.sql` (knowledge_versions, pricing_rules, phone_numbers, transfer_destinations, tool_credentials with SHA-256 hashed per-agent secret, tool_calls idempotency, slot_offers short codes, conversation_intents, agent_releases); modules `receptionist/`, `pricing/`; tool endpoints returning HTTP 200 `{status, say, data}`; runtime compiler to Phonic agent config and `integrations/phonic/admin.ts`; screens `/receptionist`; tool-level evaluations; D2: Spanish answers, fixed reviewed Spanish safety line, caller consent captured on call, both-language evaluations. Packages the brief names: `diff` 9.0.0, `@tanstack/react-table` 9.3.1, the installed `phonic` SDK. Live voice behaviour needs a Phonic account (BLK-02). Migration number 0600 is already taken by measurement on main. |
| Texts and notifications with consent and STOP (S4, 4h) | `S4-notifications.md` plus D1: `notification_events`, `notifications`, `notification_deliveries`, `notification_prefs`, `private.notify(...)`, claim/finish RPCs, worker route; retry schedule 1 min, 5 min, 30 min, 2 h then failed; idempotency key per delivery; email adapter (brief names `resend` 6.43.1); D1 adds SMS to the owner on urgent calls and to the caller as booking confirmation: needs carrier registration (10DLC) outside the build, consent captured on the call, opt-out wording on every text, STOP honoured and recorded, no invented prices, no recordings or transcript text in texts. Contract register: Twilio 2 DOCS_VERIFIED / 1 UNVERIFIED, Resend 4/1. Nothing is sent until the owner approves live setup. |
| Billing with Stripe and setup-fee refund (S5, 6h; architect panel first; no brief written) | `docs/04-integrations.md` (`/api/webhooks/stripe`: verify against raw body, dedupe, reconcile; `/api/billing/checkout` and `/portal` owner only, allowlisted plan IDs), `docs/13-srs.md` SRS-12 (payment, invoices, metered usage; test-mode and duplicate-webhook tests), `docs/14-sds.md` (`createCheckout, createPortal, ingestStripe, reportOverage`; idempotent events and ledger; no card data), `docs/10-economics.md` ($599 setup + $299/month with 1,000 AI minutes + $0.25/min overage, billable duration to be defined), D4 (full refund if no real call within 14 days of payment; none once live; "first real call" event), Stripe test mode only. Contract register: 9 DOCS_VERIFIED / 2 UNVERIFIED Stripe rows (webhooks, checkout, portal, billing meters, metered price wiring, invoices). `webhook_inbox.provider` already allows `stripe`. |
| Remaining slices S6 to S9 (S6-9, ~16h rough, briefs not written) | From `factory/CURRENT.md`: S6 team, settings and platform admin (SRS-14 provision/suspend/publish/roll back, SRS-21 admin usage, cost and alerting); S7 recordings, reconciliation and status (provider reconciliation: `provider_sync_state` table exists, no code); S8 installable app (PWA; rule: no PII cached); S9 integration and release checks. |
| Umbrellas C02, C03 | C02 booking, billing, notifications, admin (delivered by scheduling tasks, S4, S5); C03 voice tools, trade knowledge, evaluations (S3 and later); `evaluations/starter-cases.json` exists as the only evaluation asset. |
| Contract fixtures (P15, 3h) | Recorded real response shapes for Google, Twilio and Stripe adapters; today adapters are tested against hand-written fakes (`tests/support/fake-calendar.ts`) and Phonic against signed hand-made payloads (`tests/support/phonic-fixtures.ts`). Contract register has 63 rows with sources, 12 UNVERIFIED. |
| Process backlog touching parts | P14 ADR Supabase Queues vs hand-built claim/retry (1h); P12 mutation testing on scheduling (2h); P13 saved swarm workflow (2h); P10 per-worker E2E data (2h); C01-UXWALK live persona walk (2h; needs a running app and an adapter file); P03 code-map scheduling area after merge (20m); D01 independent release-gate verification (1d); E01 owner acceptance. |
