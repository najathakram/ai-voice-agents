# Lessons archive

Entries moved out of LESSONS.md whole and verbatim when the register hits its cap. Archived 2026-12-11: L-002 (0 citations outside the register, guarded by tests/unit/route-access.test.ts); L-024 (0 citations, guarded by tests/e2e/refresh.spec.ts); L-030 (0 citations, guarded by scripts/test-process-gate.sh); L-004 (1 citation, guarded by tests/e2e/screenshots.spec.ts) and L-009 (1 citation, guarded by tests/unit/safe-redirect.test.ts), for S5's L-046 and L-047 (L-044 and L-045 are S4's); L-029 (guarded by the .npmrc comment and PROCESS.md section 5), for P26's L-048; L-035 (0 citations, guarded by pgTAP 004c and tests/e2e/customers-bugs1.spec.ts) and L-031 (1 citation, guarded by playwright.config.ts and tests/e2e/helpers.ts), for S4's L-044 and L-045; L-023 (0 citations, guarded by the SWARM.md gates), for S4's L-049; L-011 (0 citations, guarded by git status before every commit) and L-007 (1 citation, guarded by the scoped pgTAP counts in 001/002), for S3's L-051 and L-052; L-001 (2 citations, guarded by typecheck and the package.json diff), for P2's L-057. L-045 (1 citation, guarded by randomUUID ids in tests/support/fake-email.ts and fake-sms.ts), for P32's L-058. L-022 (2 citations, guarded by tests/e2e/today-race.spec.ts), for S7's L-053. Archived 2026-12-12: L-028 (0 citations, guarded by the repo's Node-only helpers), L-054 (1 citation, guarded by tests/integration/measurement.test.ts), L-039 (3 citations, guarded by `heldInSlice` and `slice_matched` tests) and L-043 (3 citations, guarded by tests/e2e/helpers-title.spec.ts), for the launch rounds' L-068 to L-071. Archived 2026-12-18: L-086 (2 citations, guarded by tests/e2e/appointments.spec.ts) and L-073 (2 citations, guarded by tests/unit/release-check.test.ts), both suggested by PRs 147 and 148, L-087 and L-088 and L-089 and L-091 (0 citations each, guarded by their named tests), for PR 145 to 149's L-094 to L-099. Archived 2026-12-21: L-067 (2 citations, guarded by supabase/tests/database/026_launch_c_claim_skips.test.sql), for PR 151's L-102. L-074 (3 citations, guarded by tests/integration/calls-export.test.ts), for PR 157's L-103. Archived 2026-12-22: L-084 (3 citations, guarded by supabase/tests/database/036_p55_contact_delete_records.test.sql and tests/integration/customers-delete.test.ts) and L-075 (4 citations, guarded by pgTAP 032), for PR 152's L-104 and L-105. L-069 (5 citations, guarded by tests/integration/scheduling-contact-locks.test.ts), for PR 168's L-106. Archived 2026-12-27: L-115 (0 citations, guarded by its test), for L-119.

## L-002 security: route prefixes must end at a path boundary
- Symptom: public `/api/health` also matched `/api/healthz-admin`.
- Root cause: `startsWith("/api/health")` without a boundary.
- Lesson: public paths are exact matches or slash-terminated prefixes, never bare prefixes.
- Guard: tests/unit/route-access.test.ts boundary cases.

## L-024 ui: pin an implicit selection before anything refreshes the page
- Symptom: Today showed the top card in the pane when no call was chosen; an automatic refresh after a new call arrived moved the pane to the new call, closed an open form, and Done then marked the wrong call.
- Lesson: whenever a screen refreshes itself, every selection it shows must be named in the URL (replace, no history entry); a refresh only re-renders what the URL names. Test with "new data arrives during an open form".
- Guard: tests/e2e/refresh.spec.ts (pane on A, form open, B arrives, refresh: still A).

## L-030 tooling: a hook finds its own repository and is proven in a clone
- Symptom: the new hooks depended on a shell variable and on being run from the repository root; from a subfolder or another shell they did nothing, silently. The work branch that most needed the commit guard had no hooks at all.
- Lesson: a hook or process script resolves its root itself (project folder, else git top level), is written so no shell has to expand anything, and fails loudly or not at all by design. Prove every change to the gate in a throwaway clone, and sync the gate into every long-lived branch the day it lands.
- Guard: scripts/test-process-gate.sh (pnpm test:gate); repoRoot() in scripts/lib/tasks.mjs.

## L-004 ui: flex children need min-w-0 next to a fixed sidebar
- Symptom: 240 px horizontal overflow at 768 px (the sidebar width).
- Root cause: SidebarInset is a flex item with min-width:auto, so it never shrinks below its content.
- Lesson: any flex/grid child that holds tables or nowrap text gets `min-w-0`.
- Guard: tests/e2e/screenshots.spec.ts asserts zero overflow at 360-1440.

## L-009 security: validate a redirect target AFTER URL normalization
- Symptom: `/.//evil.com` (and `..`, `%2e` variants) passed safeRedirectPath and became `Location: //evil.com`.
- Root cause: checks ran on the raw string; WHATWG URL normalization then produced a protocol-relative path.
- Lesson: re-check the normalized output (must start with one "/", never "//" or "/\"), and reject dot segments outright.
- Guard: tests/unit/safe-redirect.test.ts normalization cases.

## L-029 tooling: pnpm's global virtual store breaks this stack
- Symptom: with enable-global-virtual-store, packages are symlinked from outside the project; the Next build failed ("Could not find the Next.js package", files outside the workspace root are not compiled) and vitest could not resolve a dependency.
- Lesson: keep pnpm's default layout. Worktrees already share packages through the machine's one store (hard links, offline install). Measure an install-speed idea on build and unit tests before keeping it.
- Guard: comment in .npmrc; PROCESS.md section 5.

## L-035 domain: a one-click action that destroys a value says what it saw
- Symptom: Done on a next step cleared a step a colleague had just saved; the screen was up to 60 s old and Done sent nothing to compare. A second path: a form coming back from a picker saved old text at a newer version.
- Root cause: only forms carried a version. A button with no form sent no evidence of what the person was looking at, and a draft was re-created from fresh props.
- Lesson: every write that replaces or clears a value sends what the screen showed (the value or the version), the database compares after locking the parent, and a draft keeps the version it was loaded at for its whole life.
- Guard: `lead_complete_next_step` expected text and due; pgTAP 004c; tests/unit/customers-loaded-version.test.ts; tests/e2e/customers-bugs1.spec.ts.

## L-031 testing: the suite is green only in the browser CI uses
- Symptom: the browser suite passed locally in Edge and the first CI run failed 4 tests in the pinned Chromium: a scripted play() was blocked without a click, a contrast check caught a message mid-fade, and a list test lost its row to other specs.
- Lesson: local green in another browser is not evidence. CI is the judge of the full suite; tests must not depend on a browser's autoplay policy, must check contrast on the settled screen, and must find their own rows by a value they own.
- Guard: playwright.config.ts launch flag; animation wait in tests/e2e/helpers.ts; .github/workflows/ci.yml on every pull request.

## L-023 process: parallel builders verify only their own tests; the full suite runs once on the merged tree
- Symptom: four builders each running the full browser suite saturated the machine, produced timeouts unrelated to their changes, and one builder raised timeouts to cope; a merge then broke nine tests no builder could have seen.
- Lesson: a builder that changes the schema gets its own database; others share. Each runs its own specs; the lead runs every gate once after merging, on a quiet machine, and fixes merge-only breaks there.
- Guard: SWARM.md gates; verification record in commit 38f6202.

## L-011 tooling: never use sed with a delimiter that appears in the replacement
- Symptom: a README line lost its comment and a stray file named "rites .env.local ..." appeared in the repo root.
- Root cause: `s#...#... # writes ...#`: the "#" in the text ended the command early and sed read "w" as its write-to-file flag.
- Lesson: for prose and docs edits use the Edit tool, not sed; if sed is unavoidable, pick a delimiter absent from both sides.
- Guard: `git status` before every commit; unexpected untracked files are investigated, never ignored.

## L-007 tooling: Windows host quirks
- Lesson: Windows quirks (Docker stale sockets, fileURLToPath, PW_CHANNEL=msedge, no runtime export)
- Docker Desktop crash loop on undeletable stale AF_UNIX socket reparse points: stop Docker, rename the folder aside (run, docker-secrets-engine), restart; never factory-reset.
- Vitest aliases on Windows need fileURLToPath, not URL.pathname ("/C:/...").
- Playwright pinned Chromium may be missing or blocked from launching; PW_CHANNEL=msedge uses the installed browser locally. CI uses the pinned build.
- Next 16 with cacheComponents rejects `export const runtime`; Node is already the default.

## L-001 tooling: shadcn CLI can rewrite imports to a bogus package
- Symptom: generated components imported `cn` from "cn" and package.json gained an unrelated `cn` npm package; globals.css gained a .dark block.
- Root cause: shadcn@4.24.1 resolved the utils alias wrongly for this layout.
- Lesson: after every `shadcn add`, diff package.json, globals.css and the import lines before accepting.
- Guard: typecheck fails on the missing export; review the package.json diff.

## L-045 testing: a fake provider's ids are unique across instances when the real column is unique
- Symptom: CI integration on 4cce1bc: an email delivery stayed `sending` after a fake provider accepted it; every unit test and the pgTAP files were green.
- Root cause: each FakeEmail and FakeSms instance counted its ids from 1 (`em_1`, `SM000...1`), and `provider_message_id` has a unique index. Another test file in the same database already held `em_1`, so the finish call hit a unique violation and the worker left the row as it was.
- Lesson: a fake that stands in for an outside system mints ids the way the system does (random, unique across instances and test files), never from a per-instance counter, whenever our column for that id is unique.
- Guard: randomUUID ids in tests/support/fake-email.ts and tests/support/fake-sms.ts; tests/integration/notifications-deliver.test.ts.

Archived 2026-12-11 (S6 merge): L-005 (guarded by tests/e2e/calls.spec.ts), L-033 (guarded by the CI build step) and L-040 (guarded by the .gitignore negation), among the least cited outside the register.

## L-005 testing: streamed pages cannot return 404 after the shell flushes
- Symptom: `notFound()` for a cross-tenant call returned HTTP 200.
- Root cause: with Cache Components/PPR the 200 status is committed before the Suspense boundary resolves.
- Lesson: assert on rendered content (no foreign data, non-disclosing not-found copy, noindex), not on status, for streamed routes.
- Guard: tests/e2e/calls.spec.ts cross-tenant test.

## L-033 testing: the browser suite runs the last build, not the working tree
- Symptom: a product fix looked ineffective for a whole run: Playwright starts `next start`, which serves the previous build.
- Lesson: after changing product code, run `pnpm build` before a local browser run. Repeating a test (`--repeat-each`) finds a flake that one green run hides.
- Guard: CI builds before the browser suite; this entry.

## L-040 tooling: a data-folder ignore rule without a leading slash also hides source folders of the same name
- Symptom (S7, before commit): the new route src/app/api/jobs/recordings/route.ts was missing from `git status`; every gate passed because they read the disk, not the index.
- Root cause: `.gitignore` had `recordings/` (meant for local audio), which matches any folder named recordings at any depth.
- Lesson: before committing new files, run `git status --porcelain --ignored` and check that no new source path shows as `!!`; exempt a source folder with a narrow negation, never by weakening the data rule.
- Guard: `!src/app/api/jobs/recordings/` in .gitignore, right after the `recordings/` rule.

## L-022 ui: an optimistic selection must not sit next to stale server content with live buttons
- Symptom: on Today the clicked card highlighted at once while the pane still showed the previous call until navigation committed; its buttons acted on the wrong call.
- Lesson: when a selection is optimistic, whatever is rendered for the old selection is hidden behind a loading state until its id matches; assert "pane id equals selected id" after every navigation.
- Guard: tests/e2e/today-race.spec.ts (delays page data and actions; failed before the fix).

Archived 2026-12-11 (db follow-ups, forward migration 20261212070000): L-052 (0 citations outside the register, guarded by the CI frozen-lockfile install and the reuse-register row for phonic), moved whole.

## L-052 tooling: after a merge that changes the lockfile, prove the build from a clean install and a cold typecheck
- Symptom: PR 13 was green locally (tsc 0) and red in every CI job with "Cannot find module 'phonic'". main had removed the package as unused while the branch added a type-only import of it.
- Root cause: the merge kept main's package.json and lockfile, so the install pruned the package, but tsconfig has incremental: true and the stale tsconfig.tsbuildinfo let tsc pass.
- Lesson: after any merge or rebase that touches package.json or pnpm-lock.yaml, run `corepack pnpm install --frozen-lockfile`, delete tsconfig.tsbuildinfo and typecheck cold; a merge that keeps "both sides" in code must also keep every dependency that code imports.
- Guard: CI installs from the lockfile with no build cache (the job that caught it); the S3 reuse register row names phonic as an exact dependency.

Archived 2026-12-11 (B8 merge, lead check): L-047 (1 citation, guarded by the per-key unit tests in tests/unit/billing-refund.test.ts, billing-job.test.ts and billing-events.test.ts), for B8's L-060. L-053 stays active: its guard covers only pgTAP 023, not new tests.

## L-047 integrations: an alert dedupe key names the episode, not only the subject
- Symptom: billing alerts were keyed `billing_job_stale:job=...`, `refund_failed:<row>`, `lapsed:<sub>`; the alert store and S4 dedupe forever, so a second stall, a retried refund's failure or a second lapse would be dropped with no record.
- Root cause: the key was chosen to stop a retried delivery of the SAME event from alerting twice, and silently also merged later, separate occurrences of the same problem.
- Lesson: a dedupe key carries what makes the occurrence distinct (the provider object id, the day, the state's start time); a redelivery of one event gives the same key, a new occurrence a new one. Test both.
- Guard: unit tests per key in tests/unit/billing-{refund,job,events}.test.ts (two episodes, two keys; one episode replayed, one key).

Archived 2026-12-11 (PR 22 CI fix): L-046 (1 citation, guarded by tests/unit/billing-refund.test.ts (a failed refund is never adopted; the retry uses a new key) and pgTAP 050 (an event for the forgotten refund does not move the row)), for L-065.

## L-046 integrations: a retry of a failed money call never adopts the failed object
- Symptom: re-approving a failed D4 refund listed Stripe refunds, found the failed one by our metadata, adopted it and told the owner "we sent a refund"; no money moved, and reconcile flipped the row back to failed in a loop.
- Root cause: "list before create" matched on our metadata only, the Idempotency-Key never changed between attempts (Stripe replays the failed response for 24 h), and the row kept the failed object's id.
- Lesson: list-before-create adopts only objects in a live state (pending, requires_action, succeeded); every retry after a failure clears the stored provider id and uses a new idempotency key (attempt number in the key); an event for an object other than the stored one never moves the row.
- Guard: tests/unit/billing-refund.test.ts (failed R1 then re-approve gives one create with a new key); pgTAP 050 (an event for R1 after approve-from-failed does not move the row).

Archived 2026-12-12 (launch blockers): L-053 (1 citation, guarded, see its Guard line), for L-066.

## L-053 testing: a volatile call in a WHERE clause cannot see the row it inserts
- Symptom (S7 schedules review, before CI): `select url from net.http_request_queue where id = public.job_invoke(...)` returned NULL, so four pgTAP checks would have failed.
- Root cause: the scan's snapshot is taken before the volatile function runs as a filter; the row the function inserts belongs to a later command and is invisible to that same statement (a CTE shares the snapshot too).
- Lesson: when a function both writes a row and returns its id, capture the id in one statement (temp table or variable) and read the row in the next.
- Guard: temp tables `req`, `r_sched`, `r_long`, `r_short`, `r_trim`, `r_local` in supabase/tests/database/023_s7_job_schedules.test.sql.

Archived 2026-12-12 (launch blockers): L-058 (1 citation, guarded, see its Guard line), for L-067.

## L-058 testing: a test that needs a scheduled run inside N simulated minutes pins when that run is due
- Symptom: tests/integration/scheduling-ledger.test.ts T2 ("the old event goes after the new one is recorded") failed in CI on three branches and passed on others: the old generation's Google event was left next to the new one after three simulated minutes. Locally 3 of 6 repeats failed. A stray event looked like an engine bug.
- Root cause: not the engine. `calendar_connection_save_service` first lists a new calendar 0 to 4 minutes after it is saved (`hashtext(connection id) % 5`, so calendars do not all fall due together). The old generation is removed by the listing of the OLD calendar, once the new copy is synced. When the random id gave 4 minutes, the first listing came after the test's third minute. The engine removed the event at minute 4, within five minutes of the new copy syncing.
- Lesson: when production spreads first runs by a hash or jitter, a test whose assertion needs that first run inside its few simulated minutes pins the moment (`w.listIn`), and a second test covers the worst jitter with the bound the design gives (five minutes after the new copy syncs). Before calling an intermittent "left behind" result an engine bug or a timing bug, print the due times of the clocks involved for a failing repeat; both answers then come from evidence.
- Guard: `w.listIn` in tests/support/scheduling-world.ts; T2 (pinned) and T2b (worst jitter, event gone within five minutes of the new copy syncing) in tests/integration/scheduling-ledger.test.ts.

## L-028 tooling: Python on this Windows machine needs UTF-8 mode
- Symptom: a Python helper failed on non-ASCII characters with a cp1252 encoding error.
- Lesson: run Python with PYTHONUTF8=1 (or write helpers in Node, which the repo already requires).
- Guard: none; helpers in this repo are Node.

## L-054 testing: a PostgREST bulk insert sends null for a column one row omits and another names
- Symptom: CI on 1b7dbec: the Last 7 days strip integration test failed with a not-null error on leads.created_at, a column with a default.
- Root cause: inserting an array of rows sends the union of their keys; a row without created_at sent an explicit null, so the column default never applied.
- Lesson: in a multi-row insert, every row names the same columns; give each row the defaulted value explicitly, or insert the odd row on its own.
- Guard: tests/integration/measurement.test.ts seeds every lead and visit with created_at.

## L-039 domain: an empty answer from a provider list never moves a cursor on its own
- Symptom (review, before release): reconcile sent our project id where the contract documents a project name; an empty or wrong page closed each slice, the cursor advanced every run and nothing was reconciled while staff metrics looked healthy.
- Root cause: "no items" was read as "nothing happened", and the filter parameter's meaning was UNVERIFIED.
- Lesson: before a poller advances past a window, cross-check it against what we already hold for that window; if we hold data the provider did not list, stop and report (fail closed), and treat a check that errors as a mismatch.
- Guard: `heldInSlice` and `slice_matched` in src/modules/calls/reconcile.ts; tests/unit/reconcile.test.ts "a listing that ignores the project parameter does not move the cursor".

## L-043 testing: axe reads document.title once, and the title is briefly absent while a screen refreshes
- Symptom: CI on 6eac152: axe reported `document-title` on /customers right after `toHaveTitle` had passed.
- Root cause: measured with a MutationObserver on a 4x CPU-throttled browser: after `router.refresh()` (the screen's own refresh) or a soft URL change, React deletes the old `<title>` and adds the new one in a later commit; `document.title` is empty for 1 to 120 ms. Static metadata, `htmlLimitedBots: /.*/` (blocking metadata) made no difference. Not caused by a streamed title being moved: the title is in `<head>` from the first byte.
- Lesson: a one-shot read of the title (axe's rule) races a refresh. The helper waits until the title is non-empty and unchanged for 250 ms (failing if none ever appears), then runs the full scan with document-title still on. Never drop or replace an axe rule.
- Guard: waitForSettledTitle in tests/e2e/helpers.ts; tests/e2e/helpers-title.spec.ts proves a page with no title still fails. The page itself still has the one-commit gap (framework behaviour, open).

## L-003 domain: svix@2.11 Webhook.verify returns undefined
- Symptom: every verified webhook was rejected as `invalid_envelope`.
- Root cause: verify() only returns the parsed body when asked to parse; the code trusted its return value.
- Lesson: verify the signature, then JSON.parse the same raw string yourself; test with a real signed round trip, never a mocked verifier.
- Guard: tests/integration/phonic-ingest.test.ts signs with svix and asserts the inbox row.

## L-016 domain: an undoable bulk move records what it moved, and undo runs in reverse order only
- Symptom: review found that merging A into B, then B into C, then undoing out of order put A's calls and jobs on B; history written between merge and undo stayed on the wrong customer.
- Root cause: undo replayed the recorded ids wherever those rows were now, with no check that they still sat on the merge target, and rows created after the merge were not in the record.
- Lesson: an undo for a move (merge, reassign, reschedule) refuses unless the target is still in the state the move left it, moves only rows still on that target, and carries along rows that hang off a moved parent. Test the stacked case and the "something happened in between" case, not only the round trip.
- Guard: supabase/tests/database/004_customers.test.sql (stacked merge, later history, `merge_order`).

## L-006 testing: parallel Playwright projects must not share mutable rows
- Symptom: desktop follow-up click timed out after the mobile project toggled the same call.
- Lesson: give each project its own seeded record for any test that writes.
- Guard: global-setup writes aCallIds per project.

## L-013 tooling: run the pinned pnpm through corepack
- Symptom: `pnpm install` failed with "install the required pnpm version" (host has 9.x, the repo pins 10.34.9).
- Lesson: every command in briefs, docs and gates is `corepack pnpm ...`; a bare `pnpm` in a brief is a defect.
- Guard: brief template line; CI uses the packageManager pin.

## L-014 testing: an overflow check is not a layout check; open the screenshots
- Symptom: at 768 px the Today tabs wrapped onto two lines and the Search button sat on top of the input, while the "no horizontal overflow" test passed at all six widths.
- Root cause: `sm:` and `md:` breakpoints follow the viewport, but the sidebar takes 240 px of it, so the content column at 768 px is narrower than a phone in landscape.
- Lesson: choose breakpoints from the content width that is left after the shell; the lead opens the evidence screenshots at every width before sign-off; any layout defect found by eye gets its own geometric assertion.
- Guard: tests/e2e/screenshots.spec.ts asserts tab height and input/button edges at 768 px.

## L-057 testing: a toast outside an open Radix modal is hidden from assistive tech and unreachable
- Symptom (P2 review 1): after "Move here" the drawer (Radix Sheet, modal) stayed open; the toast host had role=status but no aria-live, so Radix hideOthers set aria-hidden on it and the focus trap kept Tab from its Undo button. The E2E getByRole("button", {name: "Undo"}) could never resolve.
- Root cause: Radix modal content marks every element outside it aria-hidden, sparing only [aria-live] and [data-radix-aria-hidden-exclude], and traps focus inside; feedback rendered in a page-level host while a modal is open is invisible to screen readers and out of keyboard reach.
- Lesson: feedback that follows an action taken inside a modal either closes the modal first (then focuses the feedback control) or renders inside it; a page-level toast host carries aria-live so it is never hidden. Test the keyboard path to the toast control, not only its text.
- Guard: aria-live on src/components/appointments/toast-host.tsx; keyboard Undo test in tests/e2e/appointments.spec.ts.


## L-041 testing: a feature that adds a page-wide element or a service worker changes every browser test, not only its own
- Symptom (S8 CI): 83 E2E failures in customers and Today specs that S8 never touched: `getByRole('status')` matched two elements, and skeleton tests that delay responses with `context.route` saw no delay.
- Root cause: the offline bar mounted an empty `role="status"` region on every app page, and the registered service worker (fetch handler) hid requests from Playwright routing.
- Lesson: anything mounted in a shared layout must not reuse a role that existing specs query by role (use `aria-live` without the role); a service worker is blocked for all specs (`serviceWorkers: "block"`) and allowed only in the spec that tests it.
- Guard: playwright.config.ts `serviceWorkers: "block"`; tests/e2e/pwa.spec.ts `test.use({ serviceWorkers: "allow" })`; src/components/pwa/offline-bar.tsx has no role.

## L-071 tooling: CI service ports must sit outside the outgoing-connection range
- Symptom: PR 36's first desktop run failed in "Start local Supabase": port 54324 was already in use, before any test ran.
- Root cause: Linux gives outgoing connections ports 32768 to 60999 by default, and the Supabase stack listens on 54320 to 54329, inside that range.
- Lesson: give services on a CI runner listening ports below 32768. Reserving the ports (net.ipv4.ip_local_reserved_ports) is not enough: it does not release a port already held, and the runner's own agent connects before the first step (Q187, Q188).
- Guard: the "Start local Supabase" step in .github/workflows/ci.yml moves the stack to 243xx.

## L-070 domain: a key built from a period's start needs that start kept for the whole period
- Symptom: an owner could get "Your plan is not active" several times in one unpaid spell: the job, the unpaid webhook, each new cycle and the cancel each built a different dedupe key.
- Root cause: billing_apply_subscription cleared past_due_since as soon as the status left past_due, so later paths had nothing shared to key on.
- Lesson: when several paths must announce the same episode once, store the episode's start until the episode really ends, and build every path's key from that stored value; check every reader before keeping a field longer.
- Guard: supabase/tests/database/030_launch_j_past_due_spell.test.sql; tests/unit/billing-alert-flow.test.ts spell scenarios.

## L-072 domain: a lock-order fix for many rows in one transaction is its own deadlock risk
- Symptom: Q33 (PR 41): pre-locking each waiting visit through the per-visit ordered lock deadlocked with a hold (writer held staff P, waited for the next customer); the first fix that merged two updates into one dropped the old WHERE and wrote a row twice again.
- Root cause: the house order (customer, job, staff, visit) holds within one visit; applied visit after visit in one transaction it interleaves parents of different visits. Merging two statements silently widened which rows were written.
- Lesson: prefer removing the second write (one UPDATE per row) over adding locks; never loop a per-row ordered lock over several rows in one transaction; when merging statements keep every old filter, and test with two rows sharing a parent, not one.
- Guard: tests/integration/scheduling-concurrency.test.ts (viii) one visit, (ix) two visits for one person, (x) an edited-in-Google visit on a dead connection.

## L-060 security: a CSP form-action also covers the redirect after a form post
- Symptom: B8 review round 2 (before CI): the Connect button is a plain form post whose answer is a 303 to accounts.google.com, and the page's CSP said `form-action 'self'`. Chrome and Edge refuse the hop and nothing happens on screen; Firefox lets it through, so a Firefox smoke test would have passed.
- Root cause: Chromium checks `form-action` against every redirect of a form submission, not only the first target; the start route had been judged by its own address ('self') and never by where it sends the browser.
- Lesson: a CSP form-action also applies to the redirect after a form post in Chromium; an OAuth start route that answers a form with a redirect needs the provider origin in form-action (exactly that origin, nothing broader). Check every directive against every hop of a new flow.
- Guard: tests/unit/pwa-headers.test.ts asserts form-action is exactly 'self' and https://accounts.google.com; the e2e "Connect goes to Google" (tests/e2e/settings-google.spec.ts) only sees the request to accounts.google.com if the browser really navigates there.

## L-077 integrations: a revoke that kills a whole provider grant must re-check for a newer connection afterwards
- Symptom: a reconnect and a disconnect at the same moment left the new connection holding tokens Google had already killed; it showed connected and failed on first use (PR 63).
- Root cause: revoking a refresh token at Google ends the whole grant, including tokens a concurrent reconnect had just received; the database state said live.
- Lesson: take the connection out in the database first, revoke at the provider only if that succeeded, then re-read for a newer connected row and test it once (invalid_grant means mark it revoked now; a transient failure leaves it connected). Test both orders with a fake that ends every token issued before the revoke.
- Guard: tests/integration/connect-disconnect-race.test.ts; google.md (disconnectConnection).

## L-076 testing: a reader of another process's stream must not assume one write arrives as one chunk
- Symptom: PR 58 CI: the Q33 deadlock test (viii) failed with error 'ERR \n1\n\n' although the lock was taken and the row returned (no 40P01, no timeout).
- Root cause: tests/support/owner-sql.ts prefixed every stderr chunk with 'ERR '; psql's \warn writes the text and its newline separately, and under CPU load docker delivered the newline as its own chunk, which the next send read as an error.
- Lesson: when parsing a child process's output, frame on content (markers), never on chunk boundaries; send each marker in one write (\warn -n), and reproduce stream bugs under CPU load, because idle runs hide them.
- Guard: owner-sql send() writes `\warn -n`; investigator probe under load: 205 of 2000 false errors before, 0 of 2000 after.

## L-037 testing: a test that runs git must strip the GIT_* environment
- Symptom: the pre-push hook ran the unit tests, and their throwaway-repository commits, branches and core.bare landed in the real repository.
- Root cause: git sets GIT_DIR (and GIT_WORK_TREE, GIT_INDEX_FILE and others) when it runs a hook. Child git processes inherit them, and `-C <dir>` does not override GIT_DIR, so every "temp repo" command hit the real one.
- Lesson: any test, script or hook that runs git against another repository passes an environment with every GIT_* variable removed, built once and used for every child process.
- Guard: tests/unit/unmeasured-merges.test.ts "ignores a GIT_DIR inherited from a git hook" (decoy repository left unchanged); cleanEnv in scripts/lib/unmeasured-merges.mjs and the hook.

## L-078 integrations: check each adapter against the provider's published examples before live keys exist
- Symptom: with no live keys, mocks written from memory passed while the adapters would have failed at go-live: Phonic webhooks with no agent id were dead-lettered, a Google email_verified string was refused, Twilio 21401 was read as a bad number, Resend refusals were mishandled (PR 68).
- Root cause: the fakes encoded our assumptions, so they could never disagree with them.
- Lesson: keep the provider's official examples as fixtures (each with its source url and version), run every adapter and parser against them, and record each mismatch as a board row before go-live.
- Guard: tests/support/contract-fixture.ts (refuses a fixture with no source); tests/unit/contract-<provider>.test.ts.

## L-079 integrations: a follow-up event that carries only the conversation id gets its tenant from our own stored row
- Symptom: Phonic analysis and transferred webhooks carry no agent id, so the processor dead-lettered them as event_without_agent (PR 75).
- Root cause: the tenant was read from the event, and the official examples show it is not always there.
- Lesson: resolve the tenant from your own row keyed by a globally unique provider id (provider plus conversation id); when that row is not there yet, treat it as transient and retry, never guess a tenant or dead-letter.
- Guard: tests/integration/phonic-contract-process.test.ts (red 3/3 on the old code, green after).

## L-082 process: a runbook step and a landing page are checked against the hosted target and every role that signs in
- Symptom: first staging setup: the ops doc said the dashboard SQL editor may call platform_admin_grant_service, but hosted Supabase refused it (permission denied); the granted admin then landed on "You no longer have access" after every sign-in.
- Root cause: the runbook was written from the local stack, where the editor role differs; requireMembership knew only members, so a platform admin with no business hit the no-membership notice.
- Lesson: verify each operator step on the hosted provider before it goes in a runbook, and give a shared landing guard a destination for every kind of account that can sign in, not only the common one.
- Guard: tests/integration/admin-landing.test.ts; docs/09-operations.md "Making the first platform admin" (linked CLI route).

## L-083 domain: replacing the live record and retiring the old one is one database transaction, proven through its reader
- Symptom: PR 92 review: approving an edited price left the old price approved too, so evaluatePrice found two rules and the receptionist stopped quoting; changing the transfer number took three separate calls, so a failure in the middle left no active number.
- Root cause: the screen was built over functions that only add or approve; nothing retired the record being replaced, and the tests checked the new row, not what the reader returns.
- Lesson: when a screen offers "change" on a record that only one may be live, the database function retires the old and activates the new in one transaction, and the test asserts the reader's answer (the quoted price, the one active number), not only the new row.
- Guard: tests/integration/agent-screen.test.ts; supabase/tests/database/010_transfer.test.sql; migration 20261215020000_agent_screen_atomic.sql.

Archived 2026-12-17 (Q95/Q96 PR): L-049 (guarded by the networkidle wait in tests/e2e/pwa.spec.ts) and L-036 (guarded by its test), the least cited outside the register.

## L-049 testing: a browser test goes offline only when the page is quiet
- Symptom: CI e2e desktop pwa.spec.ts "shows the offline bar" failed its first attempt on the S4 branch (the page was the /offline page) and passed on retry; main passed first time.
- Root cause: just after load, Today records its pane in the URL with router.replace (a server fetch) and the S4 bell asks for its count. When the test cut the connection while the router's fetch was in flight, Next fell back to a full page load and the service worker answered with /offline. More requests at load (the bell) widened the window. A first diagnostic guess (the bell's server action) was only part of it; logging main-frame navigations and console errors in CI named the replace.
- Lesson: before a test cuts the connection, wait until the page has no request in flight (networkidle); and when a browser test fails only on its first attempt, log navigations and console errors for that test in CI before changing product code.
- Guard: networkidle wait in tests/e2e/pwa.spec.ts before setOffline; the bell polls a GET route with fetch, never a server action (tests/unit/notifications-bell-route.test.ts).

## L-036 tooling: a check for "a record newer than the event" can never pass when the record travels with the event
- Symptom: the stop hook reported "merge(s) without a measured row" after every merge, including the merge of the pull request that carried the row (seen for c2aa477, then 95d9651).
- Root cause: the check listed merge commits newer than the last commit touching factory/metrics.jsonl. A pull request's row is committed before its own merge commit, so the merge is always newer than the row.
- Lesson: when the record is written on the branch that the event merges, compare what the event brought in (first parent against the merge, lines added greater than removed), not whether the event comes after the record in history; a deletion or rewrite is not a new record.
- Guard: scripts/lib/unmeasured-merges.mjs; tests/unit/unmeasured-merges.test.ts builds throwaway repositories for each case.

## L-068 security: a role check must ignore sessions issued before the role was granted
- Symptom: PR 37's lost-phone steps deleted the admin row, removed the factor and later granted the role again; a token the lost device refreshed in between became admin again (shown on a local stack).
- Root cause: deleting a role row or a factor ends no session that already exists; only a password change through Auth signs sessions out, and a refreshed token carries a fresh aal2 and totp entry.
- Lesson: a role check compares the token's issue time (iat) with the grant time and refuses older tokens; recovery steps end sessions through the provider's own API, never a direct table update, and grant last.
- Guard: supabase/tests/database/031_launch_i_token_after_grant.test.sql (migration 20261213110000); docs/09-operations.md Lost phone steps.

## L-032 domain: setting state to the value it already holds does nothing
- Symptom: the recording player sometimes kept a dead link. A renewed link signed in the same second is the same text, so the state did not change, the effect did not run, and the player sat failed with no retry and no message.
- Lesson: work that must happen after a result arrives cannot hang only on a state change. Handle "the same value came back" where the result arrives.
- Guard: src/components/calls/recording-player.tsx same-link branch; tests/e2e/shell-bugs1.spec.ts A8.

## L-086 testing: a test that says "nothing happened" must first prove the action was tried
- Symptom: PR 103's test "a second drag moves nothing" passed twice on broken code: the drag never started, because the page was not ready and the pointer missed the tile.
- Root cause: the only assertion was that the row did not change, which is also true when the test does nothing at all.
- Lesson: a test for a refusal or a no-op runs the same action once where it must succeed (the first drag moves the visit) and waits for that proof before the action that must be refused; then run it against the old code and see it fail.
- Guard: tests/e2e/appointments.spec.ts "a second drag moves nothing" (first drag checked in the database).

## L-073 domain: a gate that counts bad rows must also count the rows it reads
- Symptom: PR 43 review: with a contract register cut to its header, release-check counted 0 UNVERIFIED billing rows and let refund_mode auto pass (exit 0).
- Root cause: "no bad rows" and "no rows at all" both gave 0, so an emptied or renamed input read as all clear.
- Lesson: a pass-on-zero gate first checks the input it counted is present and non-empty (and fails closed when it is not); test the empty input, not only the bad one.
- Guard: tests/unit/release-check.test.ts "treats a register with no billing rows as unverified"; billingRows in scripts/release-check.mjs.

## L-087 domain: a deletion marker is read after the lock every late writer also takes
- Symptom: PR 106: a call update that was in flight during a customer's deletion wrote the person's name and words back after the delete had finished; a call not yet linked to the customer survived it.
- Root cause: writers checked "was this deleted?" before waiting on any lock, so the answer was out of date when they wrote; and the delete looked only at rows already linked to the person.
- Lesson: the delete and every later writer take one lock on the same key first and read the marker after it. Collect what to delete by identity (the number) as well as by link. Prove it with two connections overlapping, and keep safety alerts working for a deleted person, without their data.
- Guard: tests/integration/deleted-calls.test.ts (overlap tests); supabase/tests/database/040; migration 20261215070000.

## L-088 domain: a normalised key finds candidates, it never decides which one
- Symptom: PR 105 failed review three times on one cause: services were matched by a shortened key, so two names that differ only in marks ("Drain" and "Drain+") shared a key and a caller could hear the wrong price.
- Root cause: the key drops what makes two names different. Each fix kept more characters in the key instead of asking what the owner had approved.
- Lesson: where a wrong match costs money or safety, the key only narrows the list; the stored label decides. One exact label wins, several or none give the caller the choice, never a guess. Test pairs that differ in one mark, one letter case and one extra word.
- Guard: the pricing cases in tests (exact label, several labels, symbol-only difference); src/app/api/tools/pricing/route.ts.

## L-089 tenancy: a write must carry the business the page was rendered for
- Symptom: a page left open after switching business in another tab saved a price, a week of hours and a manager invitation into the other business (Q76, PR 122).
- Root cause: every server action read the active business from one shared cookie, and the switcher only moved the tab that switched.
- Lesson: a write carries the business the page was rendered for and the server refuses a mismatch; the stamp comes from the same render as the data it guards (per page, not a layout, because layouts outlive soft navigation).
- Guard: requireRole(allowed, stamp) refuses a missing or mismatched stamp as stale_tenant; tests/integration/tenancy-stale-tab.test.ts, tests/e2e/stale-tab.spec.ts, and the ci-guards allow-list of requireRoleNoPageCheck files.

## L-091 domain: whatever a layout shows about the business is checked against the page under it
- Symptom: Q95 B1: a tab left open after switching business in another tab kept the old business's name in the header, then showed the other business's page under it on the next click.
- Root cause: a layout stays mounted while pages change, so its header was rendered for the business of the first request and the page for the business of the latest cookie.
- Lesson: pass the layout's business id down and have every page wrapper (`TenantStamp`) compare it with the id its own data carries; on a mismatch show only a refresh note and refresh once. Writes were already refused by the server; this closes the read side.
- Guard: tests/unit/tenancy-model.test.ts (`shellIsStale`); tests/e2e/stale-tab.spec.ts (the soft-navigation cases).

## L-090 domain: a page that must answer "not found" decides before anything streams
- Symptom: Q95 B4: staff opening /billing and /admin got HTTP 200 and the title of the page they were refused, with the not-found words arriving later.
- Root cause: the shell and the page sit inside Suspense, so the status and the head are sent before the page's own `notFound()` runs. L-005 only taught the tests to read the body, it never made the answer true.
- Lesson: where "not found" is the product's answer, decide in the proxy, which runs first, and rewrite to a path no route serves; the page keeps its own check as the defence. Unreadable gate data falls through to that page check, so a failed read never blocks a page everyone needs.
- Guard: tests/unit/route-access.test.ts (`gateFor`); the 404 status and the neutral title are asserted in tests/e2e/{billing,admin,admin-keys,admin-pilot}.spec.ts.

## L-085 testing: a fake provider must refuse what the real one refuses
- Symptom: PR 99 failed review twice and PR 102 once on one cause: the code sent a tool secret through a template variable the provider drops, looked tools up without the project name and sent a field the update call does not take. Every test was green.
- Root cause: our fake accepted any request and returned it unchanged, so the tests proved our own assumption. Nobody had read what the provider keeps, drops and echoes back for each field.
- Lesson: before building a call to an outside service, list each field sent with what the provider's docs say it keeps, ignores, refuses and returns later in events. Build those refusals into the fake (404 for the wrong project, 409 for a taken name), and look hardest at any field that carries a secret.
- Guard: the fakes in tests/integration/publish-release.test.ts and publish-actions.test.ts (404 for a wrong project, no `type` on a tool update); a first call on a test account before go-live.

## L-067 domain: before changing a row's status in SQL, list the triggers that status fires
- Symptom: PR 26 skipped queued texts to removed team members, and the same claim then emailed them.
- Root cause: a trigger on the table turns a skipped urgent text into a new waiting email; the skip rule ran once, before the pick, and the new row was never checked.
- Lesson: before a function sets a status, read every trigger on that table and follow the rows it creates; run the steps that create rows first, and repeat the rule in the final pick, so a row that slipped in is still refused.
- Again (PR 109, 2026-12-15): a new "No show" button was the first to write a status that an older function did not count, so a booked call went back to "Needs you". Before a button writes a status, search every list of statuses in the SQL and the code.
- Guard: supabase/tests/database/026_launch_c_claim_skips.test.sql (removed person and two-week-old text, both with a fallback email).

## L-074 domain: a lookup added to a shared reader runs at every caller's page size
- Symptom: PR 45 review: adding customer names to the shared calls page reader broke CSV export; its 500-row pages sent up to 500 ids in one PostgREST `in()` and got 414 URI too long from 250 ids.
- Root cause: the list (25 rows) and the export (500 rows) share fetchCallsPage; the new lookup was sized for the list only.
- Lesson: before adding a join or lookup to a shared reader, list every caller and its page size; keep the extra read with the caller that shows it, or batch an `in()` list to 200 ids or fewer; test the largest caller.
- Guard: tests/integration/calls-export.test.ts "520 calls linked to 520 different customers"; queryCallsPage vs fetchCallsPage(withNames=false) in src/modules/calls/queries.ts.

## L-075 domain: a time shown as when something happened must be written by the thing that happened
- Symptom: PR 51 review: /admin showed "Paused, since Nov 13" for a sender the breaker paused that day; the page showed `text_senders.updated_at`.
- Root cause: `private.text_breaker_check` sets state and reason but not updated_at, and no trigger maintains it; the column meant "last configured", not "paused at".
- Lesson: before showing a timestamp as the time of an event, find every writer of that event and confirm each one sets that column (or a trigger does); otherwise show no time. Test it through the real writer, not a direct UPDATE.
- Guard: pgTAP 032 asserts the exact four-key set of platform_paused_senders (no time); the reviewer repro ran the real breaker.

## L-084 domain: a delete by owner checks the owner at both ends of every link, listed from the database
- Symptom: PR 96 failed review twice: deleting one customer removed another customer's visit, then (after the fix) another customer's call records and safety alerts, and one shape could never be deleted because a surviving note pointed at a deleted job.
- Root cause: rows were collected by following links (call, job, conversation id, phone number) without asking whose row was at the other end; merge followed by unmerge leaves such mixed links. Each fix closed the case that was found, not the class.
- Lesson: before writing or fixing a delete, list every foreign key into each deleted table from pg_constraint, plus every match on something other than the owner id, and give each a verdict: taken by owner, link cleared, parent kept blank, or cascade. Test merge, act, unmerge, delete in both directions.
- Guard: supabase/tests/database/036_p55_contact_delete_records.test.sql; tests/integration/customers-delete.test.ts; the per-key list in the PR 96 description.

## L-069 domain: a transaction that updates a row twice locks that row's parents first
- Symptom: PR 36 review: two Google sync writers deadlocked with confirm, move and hold on the same customer (40P01), in forced-overlap runs on a scratch stack.
- Root cause: the second update of a visit in one transaction re-checks its foreign keys and takes KEY SHARE on the customer after the visit, the reverse of the house order (L-017).
- Lesson: count the implicit foreign-key locks too: a function that touches a row twice, or inserts a child, locks the parents first through the shared ordered lock, and a forced-overlap test with a session holding each row proves the order.
- Guard: tests/integration/scheduling-contact-locks.test.ts (confirm against hold and merge); the two sync writers are task Q33.

## L-065 tooling: a GET route whose catch answers everything must go dynamic before its try
- Symptom (PR 22 CI e2e): the Google callback answered 500 "Internal Server Error" to every request; the build listed it as `○` (static) and the server logged "couldn't be rendered statically because it used IO that was not cached".
- Root cause: with cacheComponents, Next runs a GET route at build time and marks it dynamic by throwing from the first dynamic call (cookies(), connection(), a request read). The handler wrapped everything in `try { ... } catch { return done(...) }`, so the catch swallowed that signal and the build saved a static answer that then failed at runtime. Unit and integration tests call the handler directly and never see the build.
- Lesson: in a GET route handler, `await connection()` (or read the request) BEFORE any try whose catch answers every error; check `next build`'s route list shows `ƒ` for every route that reads cookies or a session.
- Guard: tests/unit/dynamic-get-routes.test.ts (every GET route with a `catch {` touches connection() or the request before that try; red on the B8 callback before the fix).

Archived 2026-12-23 (records through PR 199): L-093, L-095, L-096, L-098, L-100, L-102, L-105, each with 0 citations outside the register and guarded by the test its Guard line names, for L-108 to L-114.

## L-093 domain: a serial batch on one lease checks the lease before each row
- Symptom: the inbox worker claimed 25 rows on a 60 s lease and ran them one after another; with slow Stripe calls, late rows outlived the lease, were reclaimed by the next tick and ran twice (a lost dispute could not be healed by the hourly reconcile). A failed fail-mark was also counted as a harmless fence.
- Root cause: the lease was sized for one row, the batch for twenty-five, and nothing connected the two. The settle call's own error was never read.
- Lesson: when rows share one lease, start no row without time left on it (leave the rest to be reclaimed), size the route's lease to the function's lifetime, and read the error of every settle call; a failed settle is its own count, never a fence.
- Guard: tests/unit/process-dispatch.test.ts (lease and settle failures); tests/unit/process-inbox-route.test.ts.

## L-095 security: a member-callable write to a globally unique key lets one business squat on another's
- Symptom: Q80: any owner or manager could save another business's public number first, and the real business was then told "taken".
- Root cause: a member RPC for a value the business never types (no screen called it) wrote into a table with a global unique index.
- Lesson: if no screen needs a member to write a globally unique identifier, remove the member function and give staff a service-only one; a "taken" answer to a member is itself a lookup on other businesses.
- Guard: supabase/tests/database/053_q80_public_number.test.sql (migration 20261218100000).

## L-096 security: a switch that only guards a page or a route is not a gate
- Symptom: audit F3: sign-up was "closed" by SITE_SIGNUP_OPEN, but that flag only hid the screens; anyone hosted Auth let sign up could call `signup_create_business()` through the Data API (or open /welcome) and get a business.
- Root cause: the rule lived in the page layer while the database function it protects is callable by every signed-in client.
- Lesson: put the refusal in the SECURITY DEFINER function, fed by something only the server can write (a service-only ticket row the route writes while the switch is on); answer the unaffected paths before the new check; call the function as the client with the switch off and watch that fail on the old code. A choice that can arrive before its row exists is a marker keyed on the conversation, enforced by triggers on every later write.
- Guard: supabase/tests/database/051_self_signup.test.sql (no ticket, old ticket, grants); tests/integration/signup.test.ts "sign-up closed"; tests/unit/welcome-signup-gate.test.ts. The unaffected paths were invited, owner and replay.
- Again (PR 158): a refusal can be saved before the call row exists. Guard: supabase/tests/database, pgTAP 056.

## L-098 integrations: list a provider flow's status values before wiring its event
- Symptom: a Stripe trial Checkout completes with `payment_status: no_payment_required`, not `paid`; a handler that accepted only `paid` silently ignored every trial.
- Root cause: the handler was written for the paid flow and never checked what the new flow reports.
- Lesson: before wiring a provider event for a new flow, list the status values that flow can carry and prove the handler with each, including the one that looks like "nothing happened".
- Guard: tests/unit/billing-events.test.ts "Q99 trial".

## L-100 domain: a cancel path's cleanup lists every state the object can reach
- Symptom: a cancel deleted only the pending setup item; once Stripe attached it to a draft or open trial-end invoice, the customer was still billed the setup fee.
- Root cause: the cleanup covered only the pending state of the object.
- Lesson: for every object a cancel path cleans, list the states it can reach and give each a verdict, then test each. A delete carries forward any fact a later step needs from the rows it removes.
- Guard: tests/unit/billing-events.test.ts "voids the open trial-end invoice". The states were pending, attached to draft, attached to open and paid.
- Again (PR 178): a customer's delete removed the records a later step would have read to see a refusal. Guard: tests/unit/unkept-call-delete.test.ts.

## L-102 domain: a status word on a screen comes from the fact that makes it true, and one word means one thing there
- Symptom: Today said all caught up for a business that was not live, and "Published" meant saved as the next version on one card and heard by callers on another (PR 151).
- Root cause: the status was read from an empty list and not from the business being live; one word named two different steps.
- Lesson: derive each status word from the fact that makes it true, never from an empty list or a step order, and use one word for one thing on a screen. A setup text that repeats a name the code reads gets a test that takes the name from the code.
- Guard: a unit test per state in tests/unit/count-headline.test.ts and tests/unit/setup-steps.test.ts.
- Again (PR 176): a setup step and a doc named a Vault secret the scheduled jobs do not read, so following them gave jobs that did nothing. Guard: tests/unit/platform-keys.test.ts reads the names from the latest job_invoke migration.

## L-105 domain: a new default that must spare existing rows differs from its backfill
- Symptom: PR 152 had to turn alerts on for new businesses without changing any existing one.
- Root cause: a shared default function answers for old and new rows alike, so changing it changes existing businesses.
- Lesson: make it a column whose default differs from its backfill, plus a trigger that seeds saved rows; never change a shared default function.
- Guard: supabase/tests/database/054_x6_protective_alert_defaults.test.sql (an existing business gets none).

Archived 2026-12-23 (records through PR 204): L-109 (0 citations outside the register, guarded by tests/integration/reconcile.test.ts), for L-115.

## L-109 domain: a last retry is not stricter than the normal path
- Symptom: the last read of a call with no full snapshot could leave it without a transcript (PR 193).
- Root cause: the repair look asked for more than the first read did.
- Lesson: a last retry must not be stricter than the normal path.
- Guard: tests/integration/reconcile.test.ts.

Archived 2026-12-23 (records through PR 206): L-111 (0 citations outside the register, guarded by tests/e2e/team.spec.ts and tests/e2e/update-password-mfa.spec.ts), for L-116.

## L-111 security: a one-time link is used by a press
- Symptom: a mail system that opened an invitation or reset link used it up.
- Root cause: opening the link signed in.
- Lesson: a one-time link is used by a press, never by opening it.
- Guard: tests/e2e/team.spec.ts and tests/e2e/update-password-mfa.spec.ts.

Archived 2026-12-25 (records through PR 235): L-113 (0 citations outside the register, guarded by the "Q160" e2e tests), for L-117.

## L-113 domain: a screen that changes before asking treats a throw like a no
- Symptom: a change that never reached the server stayed on screen as saved (PR 195).
- Root cause: only a refusal was handled, not a thrown request.
- Lesson: a screen that changes before asking must treat a thrown request like a "no", and a test makes it throw.
- Guard: the "Q160" e2e tests (calls, measurement, settings-scheduling).

Archived 2026-12-26 (records through PR 244): L-112 (0 citations outside the register), for L-118.

## L-112 domain: a rule kept in app and database is compared by one test
- Symptom: the screen offered free times the database would refuse (PR 194).
- Root cause: the same rule was written twice with different answers.
- Lesson: a rule kept in both app and database needs one test through the real write path comparing both answers.
- Guard: the integration test comparing free times with what the database accepts, and pgTAP 005.

## L-115 domain: an undo also moves back what was written after the act it undoes
- Symptom: undoing a customer merge could move the visits back and leave history lines written after the merge on the kept customer (Q165, fixed before merge).
- Root cause: the undo followed only what the merge itself had recorded as moved.
- Lesson: undoing a merge must also move back the history written after it for the records it returns, not only the rows the merge moved.
- Guard: supabase/tests/database/058_q165_merge_moves_visits.test.sql.
