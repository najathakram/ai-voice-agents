# Core areas (detail moved out of INDEX.md on 2026-12-09 so its rows stay under 200 bytes)
Entries describe the tree at ed81f47 unless a newer area file says otherwise (scheduling.md, measurement.md, google.md). Trust the code.

| Area | Path | Purpose |
|---|---|---|
| Routes (app) | src/app/(app)/ | Shell layout (requireMembership), Today queue `/` (`?tab=needs|handled|all&q=&call=`), Calls `/calls` (`?needs=1`), detail `/calls/[id]`, Customers `/customers` (`?f=needs|all&q=&c=`), `error.tsx` boundary |
| Routes (auth) | src/app/auth/ | login, forgot/update password, confirm (safeRedirectPath), error (fixed copy) |
| API | src/app/api/ | health; webhooks/phonic (verify, inbox, after()); jobs/process-inbox (bearer) |
| Calls module | src/modules/calls/ | types, ingest (precheck, known types, inbox_enqueue), process (claim/apply/fail), triage (`needReason`, `isHandled`, `needsOwnerFilter(now?)`, `HANDLED_FILTER`: the one rule for who needs the owner; a call in_progress for over 2 hours is `unsorted`), queries (RLS reads, cursor, `getToday`/`queryToday`), actions (`setFollowUp` via audited RPC) |
| Customers module | src/modules/customers/ | types, triage (`customerNeedsYou`, `currentLead`), queries (`listCustomers` via view `customer_list`, `getCustomer`, `listMembers` via `tenant_member_names`), actions (one per audited RPC, plus owner-only `deleteCustomerRecords`; codes `invalid|phone_in_use|forbidden|not_found|merge_order|failed`), result (RPC error mapping), present |
| Tenancy | src/modules/tenancy/ | model (chooseActiveMembership, roleAllows), context (requireMembership: no business sends a platform admin to /admin, else no-membership notice; requireRole) |
| Phonic adapter | src/integrations/phonic/ | webhook-schema (Zod), normalize, verify (svix) |
| Server-only | src/server/ | env (Zod, sk_live_ guard), supabase-admin (service role), bearer |
| Lib | src/lib/ | env.public, supabase clients + proxy, route-access, safe-redirect, format |
| UI | src/components/ | app-shell (sidebar, mobile nav), today (`today-queue` client queue with optimistic Done/Undo (records the pane in the URL with history.replaceState, never a router navigation: P30), `queue-card`, `queue-toast`, `count-headline`, `motion.ts` = only GSAP import, `href.ts`), calls (badges incl. `NeedBadge`, `call-detail-view`, `call-actions`), customers (`customers-screen`, `customer-detail`, `job-card`, `history`, edit and merge dialogs, `messages.ts`, `focus.ts`), ui (shadcn + `dialog`, `textarea`) |
| DB | supabase/migrations/ | 0100 tenancy/RLS/storage/audit; 0200 agents/calls/turns/inbox + inbox_* and apply_call_snapshot; 0300 hardening: set_follow_up_status RPC (audited), inbox_enqueue (requeue dead), dead-letter scrub, SELECT-only clients; 0400 customers: contacts, leads, contact_events, `calls.contact_id`, view `customer_list`, contact_* and lead_* RPCs, merge/unmerge (reverse order only), `link_call_contact` (service), `private.lock_lead` |
| Tests | tests/ | unit, integration (local Supabase), e2e (Playwright + axe + screenshots), supabase/tests (pgTAP) |
| Scripts | scripts/ | check-env-exposure, db-reset-local, seed-local-users, write-local-env (env:local), preflight, release-check (`pnpm release:check`: billing_plan, undelivered_alerts, billing_jobs; read-only; exit 0/1/2; L-073) |
| CI | .github/workflows/ci.yml | verify: lint/type/unit, Supabase, build+env exposure, pgTAP, integration; e2e: one runner per Playwright project |
| E2E helpers | tests/e2e/helpers.ts | `waitForSettledTitle(page, timeout)` (title non-empty and stable 250 ms; fails if none), `expectNoSeriousA11yViolations(page, {titleTimeout})` (axe, all rules on); helpers-title.spec.ts proves a title-less page fails |
| E2E worker data | tests/e2e/fixtures.ts | `test` (Playwright) with worker-scoped `mine`: slot, phone(n), call(over), customer(name, phone), group(); rows removed at worker end (a failed delete throws `cleanup failed, rows left behind`, never silent; PR 70/Q41: lead source_call_id uses the worker's own call); used by shell-bugs1.spec.ts (others still on world.ts project keys) |

## Added 2026-12-09 (audit bug batch 1; see git log for detail)
| Area | Path | What |
|---|---|---|
| Calls grouping | src/modules/calls/group.ts | `groupByCaller` (normalised number; withheld never grouped), `paneReason` (most urgent reason and its call) |
| Calls search | src/modules/calls/search.ts | name (via linked customer, `.ilike` value only) or digits; under 3 characters returns nothing |
| Recording | src/modules/calls/recording.ts, recording-actions.ts | honest state (none / unavailable / ready); `renewRecordingLink` server action, tenant and role scoped, 300 s links |
| Follow-up many | src/modules/calls/actions.ts | `setFollowUpMany`, `undoFollowUpMany` over RPC `set_follow_up_status_many` (migration 0300; all-or-nothing, returns changed ids) |
| Refresh | src/components/refresh/screen-refresh.tsx | refresh on tab visible and every 60 s while visible; "Updated <time>" |
| Session | src/lib/session.ts | `sessionEnded()` (true only when auth says no session) |
| Redirect | src/lib/safe-redirect.ts | `safeRedirectPath` (no //, backslash, encoded slash, dot segments, /auth targets, > 512 chars), `signInPathFor` |
| Pages | src/app/{error,not-found}.tsx, src/app/auth/error | root error and not-found; no-access page with Sign out |
| Docs gate | scripts/validate-{code-map,lessons}.mjs, .claude/hooks/docs-sync.mjs, scripts/lib/unmeasured-merges.mjs | `pnpm check:docs`; Stop hook blocks when committed source is ahead of map, lessons or status; unmeasuredMerges(root, file): merges after the last metrics change that added no row (one git log, numstat); every git child runs without GIT_* |
| Customers versions | src/components/customers/loaded-version.ts, saved-now.tsx | `startState` (a draft keeps the version it was loaded at), `reconcile` (adopt own save, unchanged-field refresh, or own-version steps only), conflict panel "Saved now" |
| Customers search | src/modules/customers/search.ts | keeps apostrophes; header echoes the query |
| Consent label | src/components/calls/consent.ts | "Not recorded" until a real yes or no |
| Customers DB | migration 0400 | per-row `version` (stale save 55006), `contact_save_versioned`, merged numbers in `customer_list.other_phones` (partial index), open-jobs-only tiers |
| Delete on request | supabase/migrations/20261215010000_contact_delete_records.sql, src/modules/customers/actions.ts, src/components/customers/delete-dialog.tsx | `contact_delete_records(tenant, contact)` (definer, owner only, else null): the customer and those merged into them, their calls (blank entry kept when usage, setup-fee refund or text consent points at it), turns, texts, feedback, call-time records, bell events, notes, jobs, visits; audit `contact.records_deleted` counts only; returns counts + `recording_keys`. `deleteCustomerRecords` (owner) removes the files via `supabaseCopyStore` (service client), returns `calendarEventsLeft` (Google events stay) and `recordingsNotRemoved`. `DetailVM.canDelete` = owner. Tests: pgTAP 036, integration customers-delete, e2e customers-delete |
| Process gate | scripts/{resume,check-tasks,record-run}.mjs, scripts/lib/tasks.mjs, .githooks/, factory/PROCESS.md | resume scan (SessionStart; STALE line when behind origin, L-080), ledger check, metrics rows, commit and push hooks; pre-push and test-process-gate.sh clear GIT_* first (L-037) |
| Task board | scripts/tasks-board.mjs, factory/TASKS.md | Board generated from TASKS.csv (does, estimate, eta); `--check` in pre-commit and check:docs |
| Task triggers | .claude/hooks/tasks-trigger.mjs, .github/workflows/tasks.yml | Roots at the edited file's repo, then cwd. PostToolUse: check list, rewrite board; UserPromptSubmit: status line + STALE if behind origin; daily overdue watch |
| Owner-rule hooks | .claude/hooks/lead-rules.mjs, scripts/lib/lead-rules.mjs | PreToolUse: agent needs model + ponytail line; gh pr merge needs head sha + green CI. UserPromptSubmit: handoff warning at 88% |
| Contract fixtures | tests/fixtures/contracts/{google,phonic,resend,stripe,twilio}/*.json, tests/support/contract-fixture.ts | P15: 35 official published examples, each `{_source:{urls,version},payload}`; `contractFixture(provider,name)` refuses one with no url and version; one tests/unit/contract-<provider>.test.ts per adapter; fake-email.ts returns an id. Found Q42 (Phonic webhooks carry no agent id) and Q43 (Google email_verified string); fixed Twilio 21401 (sender fault) and Resend refusals |
| Mutation pilot | stryker.config.mjs, vitest.stryker.config.ts, package.json `mutate:scheduling` | P12 manual StrykerJS over pure scheduling files; see scheduling.md |
| Lead hook (P42) | scripts/lib/lead-rules.mjs | `mergeTarget` accepts NAME=value prefixes and any flag order at a command start; unmeasured-merges test own fixture once (P34); CI pulls Supabase images from ghcr.io (P35, internal CLI var SUPABASE_INTERNAL_IMAGE_REGISTRY, recheck on CLI upgrade) |
| Unattended runs | factory/AUTOPILOT.md, scripts/next-task.mjs, scripts/autopilot.mjs | nextTask(tasks) in lib/tasks.mjs picks; `autopilot start/end` holds a 6 hour lock in .scratch/ |
| Money helpers | src/lib/money.ts | `toCents` (refuses NaN, empty, negative), `fromCents` (whole cents only), `roundMoney` (half away from zero). Copied from RouteFlow; not wired yet |
| Provider text safety | src/lib/redact-addresses.ts, src/lib/html-escape.ts | `redactAddresses` (emails masked, IPs hidden, bounded regexes); `escapeHtml`, `safeLinkHref` (http and https only, null otherwise). Not wired yet |
| Strict fake | tests/support/strict-fake.ts | `strictFake(target, name, misses)` records members a fake lacks; assert `misses` is empty. Not wired yet |
| CI guards | scripts/{audit-gate,check-migrations-immutable,test-tamper-check}.mjs, scripts/lib/scrubbed-git-env.mjs | `pnpm audit:gate` (high and above, prod; unreadable answer warns), `check:migrations` (no edits to migrations on base), `check:tamper` (report only); CI job `guards`; tests/unit/ci-guards.test.ts, test-tamper-check.test.ts |
