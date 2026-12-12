# Lessons learned (ai-receptionist)
Generalizable rules this project paid for. Cap 40 active entries / 40 KB. Format: Symptom / Root cause / Lesson / Guard.

## L-003 domain: svix@2.11 Webhook.verify returns undefined
- Symptom: every verified webhook was rejected as `invalid_envelope`.
- Root cause: verify() only returns the parsed body when asked to parse; the code trusted its return value.
- Lesson: verify the signature, then JSON.parse the same raw string yourself; test with a real signed round trip, never a mocked verifier.
- Guard: tests/integration/phonic-ingest.test.ts signs with svix and asserts the inbox row.

## L-006 testing: parallel Playwright projects must not share mutable rows
- Symptom: desktop follow-up click timed out after the mobile project toggled the same call.
- Lesson: give each project its own seeded record for any test that writes.
- Guard: global-setup writes aCallIds per project.

## L-008 testing: privileged-role assertions must be scoped to the test's own rows
- Symptom: pgTAP passed on a fresh DB, failed after E2E/seed data existed (admin saw 19 tenants, turns 82).
- Root cause: count(*) under service/admin roles sees every row in the shared local DB.
- Lesson: under RLS-limited roles a global count IS the isolation assertion; under privileged roles always filter by the test's own ids.
- Guard: 001/002 pgTAP scoped counts; verify chain runs pgTAP after integration/E2E.

## L-010 security: an audit row must be in the same transaction as the change it records
- Symptom: column UPDATE grant let members change follow-up via PostgREST with no audit; the app's separate audit insert was unchecked.
- Lesson: audited writes go through one SECURITY DEFINER RPC (check membership, update, insert audit); clients get SELECT only. Dead-lettered payloads are scrubbed and redelivery requeues them.
- Guard: supabase/tests/database/003_security_hardening.test.sql; integration RPC + audit assertions.

## L-012 process: branch work lives in a git worktree, and its builders must be able to enter it
- Symptom: the guard hook refused a branch switch in the shared checkout; then a builder agent stopped without building because it was boxed into its own empty worktree (no node_modules, no .env.local).
- Root cause: the shared checkout stays on main by design, and this repo's agent definitions set `isolation: worktree`, which gives each agent a private tree it cannot leave.
- Lesson: create one worktree per feature branch (`git worktree add -b <branch> .claude/worktrees/<slug> HEAD`), install and copy `.env.local` there once, and spawn sequential builders without worktree isolation, pointed at that path. Never override the guard.
- Guard: the brief names the worktree path and the agent type to spawn (`general-purpose`; the named types isolate), see factory/templates/BRIEF.md; the lead checks `git worktree list` and `git status --short` in it after every builder.

## L-013 tooling: run the pinned pnpm through corepack
- Symptom: `pnpm install` failed with "install the required pnpm version" (host has 9.x, the repo pins 10.34.9).
- Lesson: every command in briefs, docs and gates is `corepack pnpm ...`; a bare `pnpm` in a brief is a defect.
- Guard: brief template line; CI uses the packageManager pin.

## L-014 testing: an overflow check is not a layout check; open the screenshots
- Symptom: at 768 px the Today tabs wrapped onto two lines and the Search button sat on top of the input, while the "no horizontal overflow" test passed at all six widths.
- Root cause: `sm:` and `md:` breakpoints follow the viewport, but the sidebar takes 240 px of it, so the content column at 768 px is narrower than a phone in landscape.
- Lesson: choose breakpoints from the content width that is left after the shell; the lead opens the evidence screenshots at every width before sign-off; any layout defect found by eye gets its own geometric assertion.
- Guard: tests/e2e/screenshots.spec.ts asserts tab height and input/button edges at 768 px.

## L-015 testing: a live region must exist before its text does
- Symptom: review found the toast's `role="status"` on an element that mounted already holding its text, so screen readers could miss "Marked done." and the failed-save message.
- Lesson: one always-mounted `role="status"` wrapper per screen; messages are rendered into it. Never put the role on the element that appears and disappears.
- Guard: tests/e2e/today.spec.ts finds the status region when empty and asserts focus never falls to `<body>` after Undo or Dismiss.

## L-016 domain: an undoable bulk move records what it moved, and undo runs in reverse order only
- Symptom: review found that merging A into B, then B into C, then undoing out of order put A's calls and jobs on B; history written between merge and undo stayed on the wrong customer.
- Root cause: undo replayed the recorded ids wherever those rows were now, with no check that they still sat on the merge target, and rows created after the merge were not in the record.
- Lesson: an undo for a move (merge, reassign, reschedule) refuses unless the target is still in the state the move left it, moves only rows still on that target, and carries along rows that hang off a moved parent. Test the stacked case and the "something happened in between" case, not only the round trip.
- Guard: supabase/tests/database/004_customers.test.sql (stacked merge, later history, `merge_order`).

## L-017 domain: every function that locks two related rows takes them in one order
- Symptom: merge (contact, then jobs) against a stage change (job, then contact) deadlocked under 20 parallel rounds; a call linked during a merge landed on the merged-away contact.
- Lesson: lock the parent first everywhere (`private.lock_lead`), re-check after locking that the row is still what was read, and prove it with a parallel-rounds integration test that failed before the fix.
- Guard: tests/integration/customers.test.ts (merge versus link, merge versus stage, 20 rounds each).

## L-018 testing: focus needs a visible target, and a dialog opened from code needs its own way back
- Symptom: keyboard tests found focus on `<body>` after Escape in a dialog opened without a Radix Trigger, and (intermittently) after opening a customer on a phone while the pane was still `visibility: hidden` from `autoAlpha`.
- Lesson: dialogs opened programmatically set `onCloseAutoFocus` to the control that opened them; anything that receives focus is animated with opacity and transform only, never `autoAlpha` or `visibility`.
- Guard: tests/e2e/customers.spec.ts keyboard path asserts `document.activeElement` is never `<body>`.

## L-019 domain: never overwrite what you know about an outside system; append it
- Symptom: the scheduling engine failed three independent reviews in a row, each on a new path that lost a calendar event (a move overwrote the old event id; a revert ran after the new event existed) or treated an unproven outcome as known.
- Lesson: facts about an external resource (which event, on which calendar, through which connection) go in an append-only record; what should exist is derived from our own row, never stored twice. When review keeps finding one more path, change the structure instead of patching the path.
- Guard: S2-fix-brief-3 invariants and property tests (random timeouts, 5xx, disconnects, owner actions; every event that may exist is findable). Pending: round 3 build and its review.

## L-020 domain: a timeout is not a cancellation
- Symptom: a calendar write abandoned at the 8 second budget could still be sent after a slow token refresh, creating an event after the visit was marked failed and its slot freed.
- Lesson: every budgeted outside call carries an abort signal that is checked before each send, including after refresh and retry waits; after a timeout the result is unknown and no lookup started inside the settle window may conclude "absent".
- Guard: tests/integration/scheduling-fixes2.test.ts ("slow refresh, then a late create").

## L-021 testing: sign in once per role in browser tests; local auth has a rate limit
- Symptom: full parallel E2E runs redirected to the sign-in page at random; the local auth service allows 30 sign-ins per 5 minutes per address.
- Lesson: a setup project signs in once per role and project and saves the state; specs load it. Users a spec seeds for itself fall back to the form. Never raise the limit to make tests pass.
- Guard: tests/e2e/auth.setup.ts; `signIn` in tests/e2e/helpers.ts.

## L-025 domain: a form only trusts a version it loaded or wrote
- Symptom: optimistic-concurrency forms adopted any newer version after the person changed something else on the screen, so a colleague's save was overwritten silently while the database check passed.
- Lesson: the database check is only as good as the version the browser sends; a form adopts a new version from its own successful save (returned by the write) or from a refresh in which its own fields are unchanged, never from a screen-wide counter. Every self-limiting retry (link renewal, save retry) is bounded the same way: once per input.
- Guard: tests/e2e/customers-bugs1.spec.ts (Bob saves, Alice changes stage or presses Done, Alice saves: conflict shown); tests/unit/customers-loaded-version.test.ts; recording-player one renewal per link.

## L-026 testing: specs that run in parallel own their data
- Symptom: 8 browser tests failed only on the merged tree: two specs reset and edited the same seeded customers, and a list test lost its row to newer rows from other specs.
- Lesson: every spec (better: every worker) seeds rows no other spec touches, and finds its own rows by a value it owns, never by position in a shared list. A spec that passes alone proves nothing about the suite.
- Guard: tests/e2e/world.ts per-spec projects; task P10 moves this to worker fixtures.

## L-027 integrations: a write whose answer was never recorded is unknown, not absent
- Symptom: a calendar create was begun, the step that records its outcome never ran, and the next pass looked the event up, got "not found" and freed the slot while the create could still land.
- Lesson: persist "a write has begun" before sending it, and treat any begun write without a recorded outcome as timed out: wait, then look up. Never conclude "absent" from a lookup made before the write's deadline has passed.
- Guard: S2-fix-brief-4 F1 (pgTAP per op, late-landing create whose record is never sent). Not merged yet.

## L-028 tooling: Python on this Windows machine needs UTF-8 mode
- Symptom: a Python helper failed on non-ASCII characters with a cp1252 encoding error.
- Lesson: run Python with PYTHONUTF8=1 (or write helpers in Node, which the repo already requires).
- Guard: none; helpers in this repo are Node.

## L-032 domain: setting state to the value it already holds does nothing
- Symptom: the recording player sometimes kept a dead link. A renewed link signed in the same second is the same text, so the state did not change, the effect did not run, and the player sat failed with no retry and no message.
- Lesson: work that must happen after a result arrives cannot hang only on a state change. Handle "the same value came back" where the result arrives.
- Guard: src/components/calls/recording-player.tsx same-link branch; tests/e2e/shell-bugs1.spec.ts A8.

## L-034 testing: only role locators skip the hidden copy a streamed page holds
- Symptom: CI went red on a commit with no product change. `getByLabel('Call recording')` matched 2 players on the phone layout, twice in a row; the screenshot showed one player and a correct page.
- Root cause: a streamed (Suspense) page can hold a hidden second copy of its content for a moment. `getByRole` ignores hidden elements; `getByLabel`, `getByText`, `getByTestId`, CSS locators and `document.querySelector` do not, and a strict-mode double match fails at once instead of retrying.
- Lesson: on a streamed page, find things by role, or add `.filter({ visible: true })` to every other locator, and act on the located element, never on `document.querySelector`.
- Guard: `visible` filter in tests/e2e/shell-bugs1.spec.ts A8 and tests/e2e/customers.spec.ts:15; in CI each Playwright project has its own runner.

## L-036 tooling: a check for "a record newer than the event" can never pass when the record travels with the event
- Symptom: the stop hook reported "merge(s) without a measured row" after every merge, including the merge of the pull request that carried the row (seen for c2aa477, then 95d9651).
- Root cause: the check listed merge commits newer than the last commit touching factory/metrics.jsonl. A pull request's row is committed before its own merge commit, so the merge is always newer than the row.
- Lesson: when the record is written on the branch that the event merges, compare what the event brought in (first parent against the merge, lines added greater than removed), not whether the event comes after the record in history; a deletion or rewrite is not a new record.
- Guard: scripts/lib/unmeasured-merges.mjs; tests/unit/unmeasured-merges.test.ts builds throwaway repositories for each case.

## L-037 testing: a test that runs git must strip the GIT_* environment
- Symptom: the pre-push hook ran the unit tests, and their throwaway-repository commits, branches and core.bare landed in the real repository.
- Root cause: git sets GIT_DIR (and GIT_WORK_TREE, GIT_INDEX_FILE and others) when it runs a hook. Child git processes inherit them, and `-C <dir>` does not override GIT_DIR, so every "temp repo" command hit the real one.
- Lesson: any test, script or hook that runs git against another repository passes an environment with every GIT_* variable removed, built once and used for every child process.
- Guard: tests/unit/unmeasured-merges.test.ts "ignores a GIT_DIR inherited from a git hook" (decoy repository left unchanged); cleanEnv in scripts/lib/unmeasured-merges.mjs and the hook.

## L-038 testing: a test that writes a field by hand hides that production never writes it
- Symptom: the per-tenant "Delayed" rule passed its pgTAP test but could never fire: `inbox_fail` never wrote `webhook_inbox.tenant_id`, and the test inserted the dead row with the tenant already set.
- Root cause: the fixture built the end state directly instead of driving the writer; the reader's filter (`tenant_id is not null`) then matched only test data.
- Lesson: for every column a rule reads, at least one test must produce that column through the real write path (the RPC or worker production calls), never by direct insert.
- Guard: tests/integration/ops-status.test.ts (a mapped event dies through the worker, then the tenant reads delayed); 022_s7_ops_status dead rows go through inbox_enqueue, inbox_claim and inbox_fail.

## L-039 domain: an empty answer from a provider list never moves a cursor on its own
- Symptom (review, before release): reconcile sent our project id where the contract documents a project name; an empty or wrong page closed each slice, the cursor advanced every run and nothing was reconciled while staff metrics looked healthy.
- Root cause: "no items" was read as "nothing happened", and the filter parameter's meaning was UNVERIFIED.
- Lesson: before a poller advances past a window, cross-check it against what we already hold for that window; if we hold data the provider did not list, stop and report (fail closed), and treat a check that errors as a mismatch.
- Guard: `heldInSlice` and `slice_matched` in src/modules/calls/reconcile.ts; tests/unit/reconcile.test.ts "a listing that ignores the project parameter does not move the cursor".

## L-041 testing: a feature that adds a page-wide element or a service worker changes every browser test, not only its own
- Symptom (S8 CI): 83 E2E failures in customers and Today specs that S8 never touched: `getByRole('status')` matched two elements, and skeleton tests that delay responses with `context.route` saw no delay.
- Root cause: the offline bar mounted an empty `role="status"` region on every app page, and the registered service worker (fetch handler) hid requests from Playwright routing.
- Lesson: anything mounted in a shared layout must not reuse a role that existing specs query by role (use `aria-live` without the role); a service worker is blocked for all specs (`serviceWorkers: "block"`) and allowed only in the spec that tests it.
- Guard: playwright.config.ts `serviceWorkers: "block"`; tests/e2e/pwa.spec.ts `test.use({ serviceWorkers: "allow" })`; src/components/pwa/offline-bar.tsx has no role.

## L-042 testing: data a spec changes belongs to the Playwright worker, not to the project name
- Symptom: with `--repeat-each=10` on mobile, 14 of 100 runs of tests/e2e/shell-bugs1.spec.ts failed (duplicate phone number 23505 in the name-search test, the pane showing "Not sorted yet" instead of the older call's reason, an unexpected `?pane=` in the URL). In CI the same shapes appear as rare one-off reds.
- Root cause: rows were keyed by project ("desktop" or "mobile") and by fixed phone numbers. Two workers running the same test, or two specs sharing the Today group rows, changed each other's data, so a pass alone proved nothing (L-026 was applied per spec, not per worker).
- Lesson: a spec that creates or changes rows takes them from the worker-scoped `mine` fixture (tests/e2e/fixtures.ts): phone numbers come from the worker's own slot, every row is removed when the worker ends, and stale rows of a crashed worker are cleared at start. Name and phone assertions use `mine`, never a literal number.
- Guard: tests/e2e/fixtures.ts; tests/e2e/shell-bugs1.spec.ts passes `--repeat-each=3` on both projects with 2 workers. Pending: the other specs (today, today-race, refresh, customers, measurement, shots) still use project-keyed rows from `world`.

## L-043 testing: axe reads document.title once, and the title is briefly absent while a screen refreshes
- Symptom: CI on 6eac152: axe reported `document-title` on /customers right after `toHaveTitle` had passed.
- Root cause: measured with a MutationObserver on a 4x CPU-throttled browser: after `router.refresh()` (the screen's own refresh) or a soft URL change, React deletes the old `<title>` and adds the new one in a later commit; `document.title` is empty for 1 to 120 ms. Static metadata, `htmlLimitedBots: /.*/` (blocking metadata) made no difference. Not caused by a streamed title being moved: the title is in `<head>` from the first byte.
- Lesson: a one-shot read of the title (axe's rule) races a refresh. The helper waits until the title is non-empty and unchanged for 250 ms (failing if none ever appears), then runs the full scan with document-title still on. Never drop or replace an axe rule.
- Guard: waitForSettledTitle in tests/e2e/helpers.ts; tests/e2e/helpers-title.spec.ts proves a page with no title still fails. The page itself still has the one-commit gap (framework behaviour, open).

## L-044 testing: SQL that no one has run is not reviewed
- Symptom: two migrations passed two read-only reviews, then failed to parse on the first real apply: `as $` and `$;` where `$$` was meant, and pgTAP expectations that no run had checked.
- Root cause: the builders were told not to start a database stack (laptop load), so the only parse of the SQL was the reviewers' eyes; a lone `$` reads like a typo-free line.
- Lesson: every new or changed migration and pgTAP file is applied and run once before review is called done, in CI or a throwaway Postgres container; a reviewer of SQL applies it rather than only reading it.
- Guard: S4 review-db-2, review-final and review-fixes apply all migrations in a throwaway supabase/postgres container; CI runs pgTAP on every push.

## L-048 domain: a failed read stops the decision; missing data is never "nothing exists"
- Symptom (P26 review 1): the calendar pass read the tenant's connections, dropped the error (`data ?? []`), so every listed live visit looked like it had no calendar and the planner deleted each one's Google event, reporting errors: 0.
- Root cause: an error on a read the plan depends on became an empty answer, and an empty answer was read as "nothing is assigned".
- Lesson: every read a destructive plan depends on fails closed: an error aborts that pass with zero writes and counts an error; a key missing from an answer is unknown (plan nothing for it), and only the row's own explicit null means "none". Prove it by injecting the error and asserting zero deletes.
- Guard: tests/unit/scheduling-reconcile-errors.test.ts; `visitsFor` in src/modules/scheduling/sync.ts.

## L-049 testing: a browser test goes offline only when the page is quiet
- Symptom: CI e2e desktop pwa.spec.ts "shows the offline bar" failed its first attempt on the S4 branch (the page was the /offline page) and passed on retry; main passed first time.
- Root cause: just after load, Today records its pane in the URL with router.replace (a server fetch) and the S4 bell asks for its count. When the test cut the connection while the router's fetch was in flight, Next fell back to a full page load and the service worker answered with /offline. More requests at load (the bell) widened the window. A first diagnostic guess (the bell's server action) was only part of it; logging main-frame navigations and console errors in CI named the replace.
- Lesson: before a test cuts the connection, wait until the page has no request in flight (networkidle); and when a browser test fails only on its first attempt, log navigations and console errors for that test in CI before changing product code.
- Guard: networkidle wait in tests/e2e/pwa.spec.ts before setOffline; the bell polls a GET route with fetch, never a server action (tests/unit/notifications-bell-route.test.ts).

## L-051 domain: a language or feature gate is one function, called at every output path, with a test per path
- Symptom: review 1 of S3 found unreviewed Spanish fixed lines in the compiled agent prompt and in two tool routes, while the flag that said "Spanish off" was correct. A route test passed against a nonexistent column because the fixture never published the version it read.
- Root cause: each path checked its own condition (a null review, a lang parameter), so a new path or a changed condition skipped the gate; the test asserted on a state its setup never reached.
- Lesson: put the gate in one exported function that every output path calls (compile, each tool route, each fallback line), and test it per path with the gate off; every fixture first reaches the state it asserts on (published, reviewed) and checks that it got there.
- Guard: spanishLinesReviewed() in src/modules/receptionist/fixed-lines.ts; tests/unit/tools-spanish-gate.test.ts (every route, gate off, no Spanish) and the compile snapshot.

## L-053 testing: a volatile call in a WHERE clause cannot see the row it inserts
- Symptom (S7 schedules review, before CI): `select url from net.http_request_queue where id = public.job_invoke(...)` returned NULL, so four pgTAP checks would have failed.
- Root cause: the scan's snapshot is taken before the volatile function runs as a filter; the row the function inserts belongs to a later command and is invisible to that same statement (a CTE shares the snapshot too).
- Lesson: when a function both writes a row and returns its id, capture the id in one statement (temp table or variable) and read the row in the next.
- Guard: temp tables `req`, `r_sched`, `r_long`, `r_short`, `r_trim`, `r_local` in supabase/tests/database/023_s7_job_schedules.test.sql.

## L-057 testing: a toast outside an open Radix modal is hidden from assistive tech and unreachable
- Symptom (P2 review 1): after "Move here" the drawer (Radix Sheet, modal) stayed open; the toast host had role=status but no aria-live, so Radix hideOthers set aria-hidden on it and the focus trap kept Tab from its Undo button. The E2E getByRole("button", {name: "Undo"}) could never resolve.
- Root cause: Radix modal content marks every element outside it aria-hidden, sparing only [aria-live] and [data-radix-aria-hidden-exclude], and traps focus inside; feedback rendered in a page-level host while a modal is open is invisible to screen readers and out of keyboard reach.
- Lesson: feedback that follows an action taken inside a modal either closes the modal first (then focuses the feedback control) or renders inside it; a page-level toast host carries aria-live so it is never hidden. Test the keyboard path to the toast control, not only its text.
- Guard: aria-live on src/components/appointments/toast-host.tsx; keyboard Undo test in tests/e2e/appointments.spec.ts.

## L-058 testing: a test that needs a scheduled run inside N simulated minutes pins when that run is due
- Symptom: tests/integration/scheduling-ledger.test.ts T2 ("the old event goes after the new one is recorded") failed in CI on three branches and passed on others: the old generation's Google event was left next to the new one after three simulated minutes. Locally 3 of 6 repeats failed. A stray event looked like an engine bug.
- Root cause: not the engine. `calendar_connection_save_service` first lists a new calendar 0 to 4 minutes after it is saved (`hashtext(connection id) % 5`, so calendars do not all fall due together). The old generation is removed by the listing of the OLD calendar, once the new copy is synced. When the random id gave 4 minutes, the first listing came after the test's third minute. The engine removed the event at minute 4, within five minutes of the new copy syncing.
- Lesson: when production spreads first runs by a hash or jitter, a test whose assertion needs that first run inside its few simulated minutes pins the moment (`w.listIn`), and a second test covers the worst jitter with the bound the design gives (five minutes after the new copy syncs). Before calling an intermittent "left behind" result an engine bug or a timing bug, print the due times of the clocks involved for a failing repeat; both answers then come from evidence.
- Guard: `w.listIn` in tests/support/scheduling-world.ts; T2 (pinned) and T2b (worst jitter, event gone within five minutes of the new copy syncing) in tests/integration/scheduling-ledger.test.ts.

## L-050 testing: an e2e test types into a controlled field only after React has hydrated it
- Symptom: CI on 1b7dbec: the pause confirm line kept its default text and the scheduling "standard week" confirm never opened; both failed again on retry, and passed locally.
- Root cause: the spec filled date and time inputs in a streamed section before React attached; hydration reset the controlled values to state, so the screen never saw the edit.
- Lesson: before fill() on a form in a streamed or client section, wait until that form carries React props (the signInWithForm pattern); a typed value that vanishes is hydration, not the product.
- Guard: open() in tests/e2e/pause.spec.ts and tests/e2e/settings-scheduling.spec.ts waits for the form; signInWithForm in tests/e2e/helpers.ts.

## L-054 testing: a PostgREST bulk insert sends null for a column one row omits and another names
- Symptom: CI on 1b7dbec: the Last 7 days strip integration test failed with a not-null error on leads.created_at, a column with a default.
- Root cause: inserting an array of rows sends the union of their keys; a row without created_at sent an explicit null, so the column default never applied.
- Lesson: in a multi-row insert, every row names the same columns; give each row the defaulted value explicitly, or insert the odd row on its own.
- Guard: tests/integration/measurement.test.ts seeds every lead and visit with created_at.

## L-056 domain: a time written after waiting for a lock is never earlier than a time another writer committed
- Symptom: CI on 0559d3c: under parallel pause, resume and schedule calls, pause_resume failed the check `ended_at >= started_at` (23514).
- Root cause: now() is the transaction start. A resume began, waited on the business lock while a pause_now that began later committed its started_at, then wrote ended_at = its own earlier now().
- Lesson: after a row lock, a time compared with rows other writers may have just committed is `greatest(now(), that committed time)` (or clock_timestamp() when same-transaction reads need not agree); prove it in pgTAP by seeding a row timed after now() and calling the function.
- Guard: supabase/tests/database/009_s6_pause.test.sql (pause delta: resume and re-pause after a later-timed row); tests/integration/pause-routing.test.ts parallel rounds.

## L-062 security: a role rule held only by the screen or the action is not enforced
- Symptom: review of the settings route group found a role rule that lived only in the action layer; the database function behind it did not state the same role set.
- Root cause: the rule was written where the control lives; the function was reviewed for business membership only, never for the role set the action states.
- Lesson: every role rule an action states (the LEAD and ANY sets) is restated by the SECURITY DEFINER function it calls, with the same role set, and refused whole with a neutral error before any write or audit row; add a pgTAP case per role and one cross-business attempt in the same change. A rule found in one layer only gets its other layer in a forward migration.
- Guard: supabase/tests/database/025_s4_pref_switch.test.sql (owner, manager, staff, member of another business, ended membership, no session).

## L-060 security: a CSP form-action also covers the redirect after a form post
- Symptom: B8 review round 2 (before CI): the Connect button is a plain form post whose answer is a 303 to accounts.google.com, and the page's CSP said `form-action 'self'`. Chrome and Edge refuse the hop and nothing happens on screen; Firefox lets it through, so a Firefox smoke test would have passed.
- Root cause: Chromium checks `form-action` against every redirect of a form submission, not only the first target; the start route had been judged by its own address ('self') and never by where it sends the browser.
- Lesson: a CSP form-action also applies to the redirect after a form post in Chromium; an OAuth start route that answers a form with a redirect needs the provider origin in form-action (exactly that origin, nothing broader). Check every directive against every hop of a new flow.
- Guard: tests/unit/pwa-headers.test.ts asserts form-action is exactly 'self' and https://accounts.google.com; the e2e "Connect goes to Google" (tests/e2e/settings-google.spec.ts) only sees the request to accounts.google.com if the browser really navigates there.

## L-065 tooling: a GET route whose catch answers everything must go dynamic before its try
- Symptom (PR 22 CI e2e): the Google callback answered 500 "Internal Server Error" to every request; the build listed it as `○` (static) and the server logged "couldn't be rendered statically because it used IO that was not cached".
- Root cause: with cacheComponents, Next runs a GET route at build time and marks it dynamic by throwing from the first dynamic call (cookies(), connection(), a request read). The handler wrapped everything in `try { ... } catch { return done(...) }`, so the catch swallowed that signal and the build saved a static answer that then failed at runtime. Unit and integration tests call the handler directly and never see the build.
- Lesson: in a GET route handler, `await connection()` (or read the request) BEFORE any try whose catch answers every error; check `next build`'s route list shows `ƒ` for every route that reads cookies or a session.
- Guard: tests/unit/dynamic-get-routes.test.ts (every GET route with a `catch {` touches connection() or the request before that try; red on the B8 callback before the fix).
