# Task board

Generated from `factory/TASKS.csv` by `pnpm tasks`. Edit the CSV, never this file.
Every job, review finding, half-done branch and idea is a row there before work starts (factory/PROCESS.md, section 1).

44 tasks: 4 in progress; 2 waiting on the owner; 25 queued; 6 waiting for the merge; 7 done.

ETA is a date, or `owner` when the task waits on the owner. Estimate is working time, not calendar time.

## In progress (4)

| # | ID | Task | What it does | Status | Needs first | Estimate | ETA | Where it stands |
|---|---|---|---|---|---|---|---|---|
| 1 | C01 | Product UI PWA and operational workflows | Umbrella for the whole product UI and its day to day workflows. Closes when slices S1 to S9 are merged. | IN_PROGRESS | B01 A05 | see the slices | 2026-12-31 | slices S1 to S8 on feat/product-build; S1 done (row C01-S1) |
| 2 | C01-S2-P1 | Scheduling engine (visits holds Google adapter on fixtures) | Scheduling engine: visits, holds and the Google Calendar adapter on fixtures. Failed review 4 (an event can be lost). Rework follows the spec and model tests from P11, then a fifth review. | IN_PROGRESS_REVIEW_FAILED | C01-S1 | 3h to 4h | 2026-12-15 | fix/s2 6821d51 + 39c5146 (WIP); review 4 FAIL factory/briefs/2026-12-09-build-all/S2-review-4.md; next: factory/briefs/2026-12-09-build-all/S2-fix-brief-4.md then a fifth review limited to F1 to F4 then one full integration run then merge |
| 3 | P09 | First CI run proves ci.yml; then shard the browser suite | Proves the CI workflow on real runs, then splits the browser suite across parallel runners so it finishes faster. | IN_PROGRESS | P08 | 1h | 2026-12-14 | run 48498033273 on f866467 GREEN: browser suite 189 passed 1 flaky in 4.4 min; the flaky one was a real player defect; fixed (L-032); open: a strict-mode double match on mobile seen only under 6x local repeat; then shard |
| 4 | P08 | Push; pull request flow with CI; merge the integration branch into main | Merge the build branch into main through pull request 1, then point factory/process.json at main so every checkout has the hooks. Needs CI green, P04 passed and the owner's word. | IN_PROGRESS | nothing | 15m | 2026-12-14 | owner approved push; PRs and CI on 2026-12-10; first PR is feat/product-build into main; merge only with CI green; PR https://github.com/najathakram/ai-voice-agents/pull/1 |

## Waiting on the owner (2)

| # | ID | Task | What it does | Status | Needs first | Estimate | ETA | Where it stands |
|---|---|---|---|---|---|---|---|---|
| 1 | B01 | Call to dashboard slice with verified integration | A phone call shows up on the dashboard. Works on fixtures; a real call needs a Phonic account, a test number and a spending cap from the owner. | FIXTURE_VERIFIED_LIVE_BLOCKED | A03 A04 | 1d once the account exists | owner | integration 12/12; E2E 7/7 on synthetic fixtures; live call BLOCKED (BLK-02) |
| 2 | H01 | Hosting setup: keys and live Google; Twilio; Phonic and Stripe connections | Hosting, keys and the live Google, Twilio, Phonic and Stripe connections, plus the five provider points A03 could not verify. Deferred by the owner until the project is hosted. | DEFERRED | nothing | 1d once keys exist | owner | after hosting on Railway or Vercel |

## Queue, in the order it will be done (25)

| # | ID | Task | What it does | Status | Needs first | Estimate | ETA | Where it stands |
|---|---|---|---|---|---|---|---|---|
| 1 | P17 | Confirm the session hooks and the plugin switch-off in a fresh session | Open a fresh session in this worktree and confirm all four hooks fire (session start scan, the line with each request, the board rewrite after a list edit, the stop hook) and the seven switched-off plugins stay off. None of this has been seen in a real session yet. | NOT_STARTED | nothing | 15m | 2026-12-14 | hook commands tested by hand in bash; cmd and PowerShell only |
| 2 | P01 | Cost record and run log entry for the 2026-12-09 build-all run | Write the true cost of the 2026-12-09 run into the ledger and the run log, so later choices rest on numbers. | NOT_STARTED | nothing | 15m | 2026-12-14 | session 634065c4; closeout.mjs |
| 3 | P11 | Scheduling spec first: states and safety rules; then fast-check model tests with the faults review 4 named; before F1 to F3 | One page that states the scheduling states and safety rules, then model tests that inject the faults review 4 named. The tests must fail on today's code before any fix is written. | NOT_STARTED | nothing | 3h | 2026-12-15 | metrics rows 39c5146 |
| 4 | P19 | Scheduling race test answered busy once in CI | Find out whether that answer was a real deadlock between writers on one visit or an allowed try-again. Fix the lock order, or write busy into the spec from P11 as an allowed answer and into the test. Until then CI can fail at random on this test. | NOT_STARTED | nothing | 1h to 2h | 2026-12-15 | CI run 48510530378 on e02788a (a commit with no product change): mixed writers on one visit round 5 got busy; book.ts:89 maps Postgres 40P01 deadlock and 40001 to busy; passed on the runs before and after |
| 5 | P10 | E2E test data per worker (Playwright worker fixtures) and one local database stack | Each browser-test worker gets its own data, and the two local databases become one. Ends tests breaking each other. | NOT_STARTED | nothing | 2h | 2026-12-15 | metrics row 79bad28 |
| 6 | P16 | Mobile double text match in the recording test under repeat | Find why one line of text matched twice on mobile when the recording test ran six times over locally, then fix the page or the test. Not seen in CI. | NOT_STARTED | nothing | 1h | 2026-12-15 | 1 in 12 local repeats on 2026-12-10; cause unknown |
| 7 | P04 | Independent re-review of the customers version rule (fa6562e) | A second reviewer reads the customers overwrite fix (fa6562e). Read only. Pull request 1 should not merge before it passes. | NOT_STARTED | C01-BUGS1 | 30m | 2026-12-14 | lead found and closed one more path; nobody else has checked it |
| 8 | C01-UXWALK | Live persona walk (apple-ux): write the .claude/apple-ux.md adapter then walk the app | Persona agents use the live app the way real people would and report where they get stuck. Needs a short adapter file first. | NOT_STARTED | C01-BUGS1 | 2h | 2026-12-16 | code audit done; live walk never run |
| 9 | C01-S2-P2 | Calendar screen for visits | The calendar screen where visits are seen and moved. | NOT_STARTED | C01-S2-P1 | 4h | 2026-12-16 | no screen uses the scheduling engine yet |
| 10 | C01-S2-P3 | Settings; Google Calendar connect; pause switch and scheduled pauses (D3) | Settings: connect Google Calendar, a pause switch, and scheduled pauses (owner decision D3). | NOT_STARTED | C01-S2-P1 | 4h | 2026-12-17 | not started |
| 11 | S3 | Receptionist; answers in Spanish too with a fixed reviewed safety line (D2) | Set up what the receptionist knows and says, with answers in Spanish and a fixed, reviewed safety line (owner decision D2). | NOT_STARTED | nothing | 4h | 2026-12-22 | not started |
| 12 | S4 | Texts to owner and caller; consent; STOP; no prices; sender registration noted (D1) | Texts to the owner and the caller, with consent, STOP handling and no prices (owner decision D1). | NOT_STARTED | nothing | 4h | 2026-12-23 | not started |
| 13 | S5 | Billing with setup fee refund if not live in 14 days (D4); architect panel first | Billing in Stripe test mode, with the setup fee refunded if not live in 14 days (owner decision D4). An architect panel rules on the design first. | NOT_STARTED | nothing | 6h | 2026-12-24 | not started |
| 14 | S6-9 | Remaining slices S6 to S9 of the build plan | The last four slices of the build plan. Their briefs are not written yet, so the estimate is the weakest on this list. | NOT_STARTED | S5 | 16h, rough | 2026-12-31 | briefs not written yet |
| 15 | P03 | Code map: scheduling area after the engine merges | Add the scheduling area to the code map once the engine merges. | NOT_STARTED | C01-S2-P1 | 20m | 2026-12-15 | not started |
| 16 | P05 | Bring the 90 s test timeouts back down on a quiet machine or in CI | Bring the 90 second test timeouts back down now that CI gives clean timings. | NOT_STARTED | nothing | 30m | 2026-12-15 | not started |
| 17 | P06 | Fix the lint warning in queue-toast (pause dependency) | Fix the one lint warning, in the Today toast. | NOT_STARTED | nothing | 10m | 2026-12-14 | not started |
| 18 | P12 | Mutation testing pilot (Stryker) on src/modules/scheduling | Try mutation testing on the scheduling code: a tool breaks the code on purpose to check the tests notice. | NOT_STARTED | C01-S2-P1 | 2h | 2026-12-22 | replaces removing guards by hand |
| 19 | P13 | Saved swarm workflow for one slice (build; review; fix) with explicit model and effort | Save the build, review, fix loop for one slice as a reusable workflow with a named model and effort for each step, and prove it on a small task. | NOT_STARTED | nothing | 2h | 2026-12-21 | write and prove on one small task |
| 20 | P14 | ADR: Supabase Queues (pgmq and pg_cron) against the hand built claim and retry job | A written decision: keep our hand-built retry job or move to the queues Supabase already provides. | NOT_STARTED | C01-S2-P1 | 1h | 2026-12-22 | not started |
| 21 | P15 | Recorded contract fixtures for the Google; Twilio and Stripe adapters | Record real response shapes for the Google, Twilio and Stripe adapters so the tests check against the providers' actual contracts. | NOT_STARTED | nothing | 3h | 2026-12-24 | not started |
| 22 | C02 | Booking billing notifications and admin | Umbrella for booking, billing, notifications and admin. Delivered by the scheduling tasks, S4 and S5. | NOT_STARTED | A03 A04 | see those tasks | 2026-12-24 | not started |
| 23 | C03 | Voice tools construction knowledge and evaluations | Umbrella for voice tools, trade knowledge and evaluations. Delivered by S3 and the later slices. | NOT_STARTED | A03 A04 | see those tasks | 2026-12-31 | not started |
| 24 | D01 | Integrate and independently verify release gates | Put everything together and have the release gates checked independently. | NOT_STARTED | C01 C02 C03 B01 | 1d | 2027-01-05 | not started |
| 25 | E01 | Customer acceptance and authorization gate | The owner tries the product, accepts it and gives the go-ahead. Includes the human look at the UI that A05 left open. | NOT_STARTED | D01 | owner's time | owner | not started |

## Built and tested on fixtures, waiting for the merge (6)

| # | ID | Task | What it does | Status | Needs first | Estimate | ETA | Where it stands |
|---|---|---|---|---|---|---|---|---|
| 1 | B02 | Today queue: Home becomes the list of calls that need the owner | Home becomes the list of calls that need the owner. Lands on main with pull request 1. | FIXTURE_VERIFIED_NOT_MERGED | B01 | none | 2026-12-14 | commit 7220ee0 on feat/today-queue (local only); logs/7220ee0-verify.txt all exit 0; unit 70/70; integration 24/24; E2E 25 passed 1 skipped; pgTAP 77; screenshots/B02 at 6 widths; independent review 1 round 12 fixes; synthetic data only |
| 2 | C01-S1 | Customers: contacts jobs stages next steps notes merge and automatic call links | Customers: contacts, jobs, stages, next steps, notes, merging duplicates, automatic links to calls. Lands on main with pull request 1. | FIXTURE_VERIFIED_NOT_MERGED | B02 | none | 2026-12-14 | commit ed81f47 on feat/product-build (local only); logs/ed81f47-verify.txt all exit 0: unit 135; integration 38; E2E 76 passed 2 skipped; pgTAP 215; screenshots/C01-customers 48 images at 6 widths; independent backend review 8 findings + 1 UI ruling all fix... |
| 3 | C01-S1b | Customers review round 2 and UI polish | Second review round on Customers plus UI polish. Lands on main with pull request 1. | FIXTURE_VERIFIED_NOT_MERGED | C01-S1 | none | 2026-12-14 | commits 2413bb7 and 253d5c8 (merged in 0370eb7); logs/38f6202-verify.txt |
| 4 | C01-M | Measurement: call feedback usage signals outcome filter phone parsing | Measurement: feedback on calls, usage signals, outcome filter, phone number parsing. Lands on main with pull request 1. | FIXTURE_VERIFIED_NOT_MERGED | B02 | none | 2026-12-14 | commit 567d7a3 (merged in fdb698f); independent review applied; logs/38f6202-verify.txt |
| 5 | B02-F1 | Today pane never shows another call than the selected one; E2E signs in once per role | The Today side pane never shows a different call from the selected one. Lands on main with pull request 1. | FIXTURE_VERIFIED_NOT_MERGED | B02 | none | 2026-12-14 | commit a4df917; tests/e2e/today-race.spec.ts failed before the fix; logs/38f6202-verify.txt |
| 6 | C01-BUGS1 | UX audit bug batch 1 (A1 to A12) | Twelve fixes from the UX audit across Today, the shell and Customers. Lands on main with pull request 1; the customers version rule still needs P04. | FIXTURE_VERIFIED_NOT_MERGED | C01-S1b C01-M | none | 2026-12-14 | Today 31e0dc4+b04e9bd; shell 9b59f5a+963d994; customers 1b287c9+fa6562e; all merged on feat/product-build; full suite green; logs/6703cf3-verify.txt |

## Done (7)

| # | ID | Task | What it does | Status | Needs first | Estimate | ETA | Where it stands |
|---|---|---|---|---|---|---|---|---|
| 1 | A01 | Inspect environment and index package | Checked the machine and tools and indexed the starting package. | DONE | nothing | none | none | preflight exit 0; EVIDENCE A01 |
| 2 | A02 | Audit reuse candidates and select one base | Compared ready-made starting points and chose one base to build on. | DONE | A01 | none | none | ADR-001; reuse-register |
| 3 | A03 | Verify provider contracts and commercial constraints | Checked each provider's contract and costs from its documentation. Five points stay unverified until live accounts exist (see H01). | DONE_DOCS_ONLY | A01 | none | none | 26 DOCS_VERIFIED / 5 UNVERIFIED; BLK-06 |
| 4 | A04 | Foundation auth and tenant isolation | Sign-in, and the rule that one business can never see another's data. | DONE | A02 | none | none | pgTAP 55/55; integration isolation tests; commit 4f93d5d |
| 5 | A05 | Dashboard design system and synthetic screen prototypes | The dashboard's look and its parts, with prototype screens. A person still has to look it over at E01. | DONE | A02 | none | none | ADR-002; independent UI review fixed in 32dbea4; human review pending at gate E |
| 6 | P07 | Remove merged worktrees and their database stacks (m; polish; today-queue; agent-ab6d) | Removed four merged worktrees and their database stacks. | DONE | nothing | none | none | owner go-ahead 2026-12-10; worktrees m; polish; today-queue; agent-ab6d removed; database volumes for m and polish deleted; branches kept |
| 7 | P18 | Task list with details; automatic hooks and triggers | Every task carries what it does, an estimate and a date. Hooks keep the board in step, show the list with every request, refuse work without a row, and a daily GitHub check flags passed dates. | DONE | nothing | none | none | commit e02788a (does; estimate; eta; board) and the triggers commit; pnpm test:gate all cases pass |
