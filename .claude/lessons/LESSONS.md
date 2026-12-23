# Lessons learned (ai-receptionist)
Generalizable rules this project paid for. Cap 40 active entries / 40 KB. Format: Symptom / Root cause / Lesson / Guard.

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

## L-015 testing: a live region must exist before its text does
- Symptom: review found the toast's `role="status"` on an element that mounted already holding its text, so screen readers could miss "Marked done." and the failed-save message.
- Lesson: one always-mounted `role="status"` wrapper per screen; messages are rendered into it. Never put the role on the element that appears and disappears. When two actions show the same toast, dismiss the first before the second.
- Again (PR 175): two saves showed one message, so the second check matched the first toast, and the second appeared under the resting pointer and never timed out.
- Guard: tests/e2e/today.spec.ts finds the status region when empty and asserts focus never falls to `<body>` after Undo or Dismiss.
- Again (Q102, PR 141, 2026-12-18): an e2e helper clicked a toast's Dismiss once and then waited for the region to empty; on mobile CI the click landed on a toast still mounting and was lost. Retry the action and its check together (`expect(async () => {...}).toPass()`), never a single click followed by a long wait. Guard: tests/e2e/customers.spec.ts dismissToast.

## L-017 domain: every function that locks two related rows takes them in one order
- Symptom: merge (contact, then jobs) against a stage change (job, then contact) deadlocked under 20 parallel rounds; a call linked during a merge landed on the merged-away contact.
- Lesson: lock the parent first everywhere (`private.lock_lead`), re-check after locking that the row is still what was read, and prove it with a parallel-rounds integration test that failed before the fix. "Write only if none exists" is one database step under a lock every writer takes, never a read and then a write from the application; decide whether the product means one per call or one per reason.
- Guard: tests/integration/customers.test.ts (merge versus link, merge versus stage, 20 rounds each).
- Again (PR 168): two writers of an urgent flag could each read "none" and both write. A uniqueness key with the reason in it does not give one per call. Prove it by holding a lock that lets both read and stops both writing, then releasing it. Guard: supabase/tests/database/057_q117_one_urgent_alert.test.sql.

## L-019 domain: never overwrite what you know about an outside system; append it
- Symptom: the scheduling engine failed three independent reviews in a row, each on a new path that lost which event was on which calendar through which connection (a move overwrote the old event id; a revert ran after the new event existed) or treated an unproven outcome as known.
- Lesson: facts about an external resource go in an append-only record; what should exist is derived from our own row, never stored twice. When review keeps finding one more path, change the structure instead of patching the path. Before writing to a provider object found by name, check it is the same kind of object as ours, not only that it points at our address.
- Guard: S2-fix-brief-3 invariants and property tests (random timeouts, 5xx, disconnects, owner actions; every event that may exist is findable). Pending: round 3 build and its review.
- Again (PR 165): a tool the provider held under one of our names with another type was not recognised as someone else's. Guard: tests/unit/connect-agent.test.ts and tests/unit/publish-release.test.ts.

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
- Lesson: the database check is only as good as the version the browser sends; a form adopts a new version from its own successful save (returned by the write) or from a refresh in which its own fields are unchanged, never from a screen-wide counter. Every self-limiting retry is bounded the same way: once per input. Before adding a button that saves, check which other half-typed form the save redraws.
- Guard: tests/e2e/customers-bugs1.spec.ts (Bob saves, Alice changes stage or presses Done, Alice saves: conflict shown); tests/unit/customers-loaded-version.test.ts; recording-player one renewal per link. The self-limiting retries are link renewal and save retry.
- Again (PR 183): a new save button redraws the screen, so another form there that is half typed has to be considered first. Guard: none (process).

## L-026 testing: specs that run in parallel own their data
- Symptom: 8 browser tests failed only on the merged tree: two specs reset and edited the same seeded customers, and a list test lost its row to newer rows from other specs.
- Lesson: every spec (better: every worker) seeds rows no other spec touches, and finds its own rows by a value it owns, never by position in a shared list. A spec that passes alone proves nothing about the suite.
- Guard: tests/e2e/world.ts per-spec projects; task P10 moves this to worker fixtures.

## L-027 integrations: a write whose answer was never recorded is unknown, not absent
- Symptom: a calendar create was begun, the step that records its outcome never ran, and the next pass looked the event up, got "not found" and freed the slot while the create could still land.
- Lesson: persist "a write has begun" before sending it, and treat any begun write without a recorded outcome as timed out: wait, then look up. Never conclude "absent" from a lookup made before the write's deadline has passed.
- Guard: S2-fix-brief-4 F1 (pgTAP per op, late-landing create whose record is never sent). Not merged yet.

## L-034 testing: only role locators skip the hidden copy a streamed page holds
- Symptom: CI went red on a commit with no product change. `getByLabel('Call recording')` matched 2 players on the phone layout, twice in a row; the screenshot showed one player and a correct page.
- Root cause: a streamed (Suspense) page can hold a hidden second copy of its content for a moment. `getByRole` ignores hidden elements; `getByLabel`, `getByText`, `getByTestId`, CSS locators and `document.querySelector` do not, and a strict-mode double match fails at once instead of retrying.
- Lesson: on a streamed page, find things by role, or add `.filter({ visible: true })` to every other locator, and act on the located element, never on `document.querySelector`. Remove the cause too: a value that changes right after hydration is read in the component that draws it, not in a context above a Suspense boundary.
- Guard: `visible` filter in tests/e2e/shell-bugs1.spec.ts A8 and tests/e2e/customers.spec.ts:15; in CI each Playwright project has its own runner.
- Again (PR 161): the hidden second copy has a cause that can be removed. React client-renders a not-yet-revealed boundary when a context above it changes, so the page is in the DOM twice and the server HTML is wasted. Do not keep a value that changes right after hydration (media query, online state, storage) in a context above a Suspense boundary; read it in the component that draws it. Guard: tests/e2e/streamed-page.spec.ts.

## L-042 testing: data a spec changes belongs to the Playwright worker, not to the project name
- Symptom: with `--repeat-each=10` on mobile, 14 of 100 runs of tests/e2e/shell-bugs1.spec.ts failed (duplicate phone number 23505 in the name-search test, the pane showing "Not sorted yet" instead of the older call's reason, an unexpected `?pane=` in the URL). In CI the same shapes appear as rare one-off reds.
- Root cause: rows were keyed by project ("desktop" or "mobile") and by fixed phone numbers. Two workers running the same test, or two specs sharing the Today group rows, changed each other's data, so a pass alone proved nothing (L-026 was applied per spec, not per worker).
- Lesson: a spec that creates or changes rows takes them from the worker-scoped `mine` fixture; name and phone assertions use `mine`, never a literal number.
- Guard: tests/e2e/fixtures.ts (phone numbers come from the worker's own slot, rows are removed when the worker ends, a crashed worker's stale rows are cleared at start); tests/e2e/shell-bugs1.spec.ts passes `--repeat-each=3` on both projects with 2 workers. Pending: the other specs (today, today-race, refresh, customers, measurement, shots) still use project-keyed rows from `world`.

## L-050 testing: an e2e test types into a controlled field only after React has hydrated it
- Symptom: CI on 1b7dbec: the pause confirm line kept its default text and the scheduling "standard week" confirm never opened; both failed again on retry, and passed locally.
- Root cause: the spec filled date and time inputs in a streamed section before React attached; hydration reset the controlled values to state, so the screen never saw the edit.
- Lesson: before fill() on a form in a streamed or client section, wait until that form carries React props; a typed value that vanishes is hydration, not the product. The product must survive it too: an effect that moves or scrolls the page on mount also runs inside a person's first tap, so it skips the move inside an input event. A server `redirect()` reached during a refresh unmounts the whole page; follow the change with a client `router.replace`. To freeze React in a test, hold the scheduler's message where it arrives, not where it is sent.
- Guard: open() in tests/e2e/pause.spec.ts and tests/e2e/settings-scheduling.spec.ts waits for the form; signInWithForm in tests/e2e/helpers.ts.
- Again (PR 169): React hydrates an untouched server-drawn part synchronously on `pointerdown`, so a mount effect scrolled the page under the finger and the tap landed elsewhere. Skip the move when the effect runs inside an input event, and test it by holding hydration and clicking. Guard: tests/e2e/streamed-page.spec.ts.
- Again (PR 175): a customer merged elsewhere made a streamed pane redirect on refresh, closing an open dialog and losing the typed text. Guard: tests/e2e/customers.spec.ts "Q118".
- Again (Q145): a test paused React where the message was sent, so one already in flight was still delivered. Guard: tests/e2e/streamed-page.spec.ts.

## L-066 testing: a test for a fix is run against the old code before it counts
- Symptom: PR 27 was green with a new test for the stuck-calendar fix, but the test also passed without the fix.
- Root cause: the test deleted the event straight from the fake's map instead of through the fake's own delete, so the fake gave the easy answer and the new path never ran.
- Lesson: before a regression test counts, see it fail on the old code (revert the fix); put a fake into a state only through its own methods, never by editing its data. A guard's precondition is set, read back and required each round, never left to chance; read which assertion failed before calling it a timing flake.
- Guard: none (process); reviewers repeat the old-code run for every fix test.
- Again (PR 170): a lock-order guard needed random ids to fall in one order and failed its own set-up check about 1 run in 1,024. Guard: tests/integration/scheduling-concurrency.test.ts requires the order in every round.

## L-080 process: anything that reports state from a checkout must say how far that checkout is from its remote
- Symptom: the lead offered the owner three "next" items that main had finished days before; every status line in the session showed an old queue.
- Root cause: the task hook read factory/TASKS.csv from CLAUDE_PROJECT_DIR, the main checkout, which sat 359 commits behind origin/main; an edit to the list in a worktree also never rewrote that worktree's board.
- Lesson: a status a session plans from comes from the repository being worked in, and it states plainly when that checkout is behind its remote; read the list from origin before asking the owner to choose. A green check hides tests that passed only on retry, so read the e2e jobs' flaky count before merging.
- Guard: .claude/hooks/tasks-trigger.mjs and scripts/resume.mjs (STALE note; the hook roots at the edited repo); scripts/test-process-gate.sh cases "a checkout behind its remote says so" (trigger and resume) and "an edit in a worktree rewrites that worktree's board". The repository being worked in is the edited file's repo, then the cwd's.
- Again (PR 161, 2026-12-21): merged on a green check before the retry count was read; 3 phone tests had passed only on retry.

## L-081 security: what a caller says never replaces what the carrier proves, and a switched-off tool writes nothing
- Symptom: PR 82 review: book_visit filed a job and visit under another customer when the caller spoke that customer's number as the callback; with booking switched off the routes still wrote tool_calls rows; the AI said "someone will call you" before anything was saved.
- Root cause: the spoken number was passed as the caller id to the contact match; the on/off gate sat inside run(), after the shared route had begun its record; the lead was written only after a slow re-check.
- Lesson: identity comes from the carrier (caller id) and a spoken value only fills a field or stands in when the carrier gave none; check an on/off gate before any read or write; write the thing a promise depends on before the promise can be spoken.
- Again (voice tools hunt, 2026-12-18): the callback tool passed the spoken number to the contact match and filed the job on that other customer; the lead and book_visit routes already followed this rule. When a rule is fixed in one tool, grep every sibling tool for the same pattern in the same change.
- Guard: tests/integration/voice-booking.test.ts cases 2, 20, 21 and 22; tests/unit/tool-handler.test.ts "enabled gate"; tests/unit/voice-tools-hunt.test.ts and the callback case in tests/integration/tools.test.ts.

## L-092 tooling: on Windows, unlink every junction before deleting the tree that holds it
- Symptom: 2026-12-18 removing merged worktrees (git worktree remove --force, then robocopy /MIR) emptied the shared node_modules in another worktree that their node_modules junctions pointed to.
- Root cause: recursive deletes on Windows (git worktree remove, robocopy /MIR, rmdir /s on some paths) can follow a directory junction and delete the target's contents, not just the link.
- Lesson: before removing a worktree or any tree, find reparse points (Get-ChildItem -Attributes ReparsePoint) and remove each link alone with [IO.Directory]::Delete(path) (non-recursive), then delete the tree; better, give each worktree its own install instead of a junction.
- Guard: none (process); lead brief for builders says install per worktree (pnpm hard-links from the store), never junction node_modules.

## L-093 domain: a serial batch on one lease checks the lease before each row
- Symptom: the inbox worker claimed 25 rows on a 60 s lease and ran them one after another; with slow Stripe calls, late rows outlived the lease, were reclaimed by the next tick and ran twice (a lost dispute could not be healed by the hourly reconcile). A failed fail-mark was also counted as a harmless fence.
- Root cause: the lease was sized for one row, the batch for twenty-five, and nothing connected the two. The settle call's own error was never read.
- Lesson: when rows share one lease, start no row without time left on it (leave the rest to be reclaimed), size the route's lease to the function's lifetime, and read the error of every settle call; a failed settle is its own count, never a fence.
- Guard: tests/unit/process-dispatch.test.ts (lease and settle failures); tests/unit/process-inbox-route.test.ts.

## L-094 domain: a failed save must reach a caller that can retry it
- Symptom: Q100: when an alert could be neither delivered nor written down, the webhook went on as if the owner had been told, and nobody learned it was lost.
- Root cause: the notifier port answered "failed" but never threw, the thin adapter dropped the answer, and a catch-all wrapper (safeAlert) swallowed any error to protect the money path.
- Lesson: a "never throws" port returns its failure and the first caller that can retry raises it; a catch-all around a dedupe-keyed write only hides the loss. Write the alert before the step that makes a retry impossible (alert, then state change). Give "nothing was written" its own value, apart from "not delivered", and re-check every `=== "failed"` when you split it. A model tool call that decides safety or consent also gets a server-side check on the stored conversation.
- Guard: tests/unit/billing-job.test.ts (createBillingAlert raises on failed), billing-events.test.ts (retryable, not permanent), billing-overage.test.ts (period stays in billing).
- Again (PR 165): one answer meant both not delivered and not recorded, so every caller had to guess. Guard: tests/unit/billing-notifier.test.ts.
- Again (PR 158): a caller's refusal to be recorded could not rest on the tool call alone, and a failed save of it had to reach a person.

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

## L-097 domain: a caller-facing answer or status follows the record's state, never a default or a proxy
- Symptom: the voice tools said "already booked" for a visit only held, answered a repeated call whose write was still running with the generic error line, and quoted the newest size band's price with no quantity. Setup showed "payment is in" because a subscription was `active`, though no invoice was paid yet.
- Root cause: each path fell to a default (one fixed line, the generic error, the newest rule) or to a proxy (subscription status) instead of reading the record that decides what is true.
- Lesson: for every caller-facing answer list the states of the thing it describes; each gets its own wording or a question; a pending or in-progress state never gets the error line; a missing input never lets a sort order choose among options that differ in money; "paid" is read only from the payment row. A database `not_found` after the action has already proven the role means the thing is gone; never word it as a permission refusal. The message chosen for a `not_found` is true for every way of reaching it.
- Guard: tests/unit/tool-handler.test.ts (pending line), tests/unit/pricing-evaluate.test.ts (size bands), case 15b in tests/integration/voice-booking.test.ts, tests/unit/billing-queries.test.ts "[Q99] active or ending with no paid payment row". The states are confirmed, held, pending, finished, still running and input missing.
- Again (PR 163): a `not_found` shown as a permission refusal told an owner that only an owner could do it.
- Again (PR 171): a removed person's `not_found` can also be reached from a paused Undo toast pressed after the database's window, so the wording must hold there too.

## L-098 integrations: list a provider flow's status values before wiring its event
- Symptom: a Stripe trial Checkout completes with `payment_status: no_payment_required`, not `paid`; a handler that accepted only `paid` silently ignored every trial.
- Root cause: the handler was written for the paid flow and never checked what the new flow reports.
- Lesson: before wiring a provider event for a new flow, list the status values that flow can carry and prove the handler with each, including the one that looks like "nothing happened".
- Guard: tests/unit/billing-events.test.ts "Q99 trial".

## L-099 tooling: String.replace reads `$` in the replacement; never use it to edit SQL
- Symptom: a scripted edit of SQL through `replace(a, b)` broke pgTAP 050 in CI because `$$` dollar-quotes became `$`.
- Root cause: in a replacement string `$$`, `$&` and `$1` are patterns, not text.
- Lesson: change SQL with the Edit tool or a replacer function (`replace(a, () => b)`); after any scripted edit of a file with dollar-quoting, diff it.
- Guard: none (process); CI runs the migration and pgTAP.

## L-100 domain: a cancel path's cleanup lists every state the object can reach
- Symptom: a cancel deleted only the pending setup item; once Stripe attached it to a draft or open trial-end invoice, the customer was still billed the setup fee.
- Root cause: the cleanup covered only the pending state of the object.
- Lesson: for every object a cancel path cleans, list the states it can reach and give each a verdict, then test each. A delete carries forward any fact a later step needs from the rows it removes.
- Guard: tests/unit/billing-events.test.ts "voids the open trial-end invoice". The states were pending, attached to draft, attached to open and paid.
- Again (PR 178): a customer's delete removed the records a later step would have read to see a refusal. Guard: tests/unit/unkept-call-delete.test.ts.

## L-101 domain: an amount owed is read from the terms recorded when the offer was made
- Symptom: a handler charged the setup fee from the current plan row, which could differ from what the buyer was shown at Checkout.
- Root cause: the handler and the offer read the amount from two different sources.
- Lesson: read what is owed from the terms recorded when the offer was made, so the handler and the offer share one source. Immediately before any deferred charge, compare what is about to be billed with the recorded terms and charge nothing on a difference. Find a billed line by what was recorded when it was agreed, never by today's config, and charge only an object our own flow marked.
- Guard: tests/unit/billing-events.test.ts "owed by the recorded Checkout terms".
- Again (PR 166): a charge made later than the offer was priced by a reference in a mutable config row, so it could differ from what the buyer saw. Guard: tests/unit/billing-events.test.ts "Q119: the setup Price changed after Checkout".
- Again (PR 173): the recorded line was looked up by the current plan Price, and a stored amount owed let any subscription of the business be charged. Guard: tests/unit/billing-events.test.ts "Q129" and "Q130".

## L-102 domain: a status word on a screen comes from the fact that makes it true, and one word means one thing there
- Symptom: Today said all caught up for a business that was not live, and "Published" meant saved as the next version on one card and heard by callers on another (PR 151).
- Root cause: the status was read from an empty list and not from the business being live; one word named two different steps.
- Lesson: derive each status word from the fact that makes it true, never from an empty list or a step order, and use one word for one thing on a screen. A setup text that repeats a name the code reads gets a test that takes the name from the code.
- Guard: a unit test per state in tests/unit/count-headline.test.ts and tests/unit/setup-steps.test.ts.
- Again (PR 176): a setup step and a doc named a Vault secret the scheduled jobs do not read, so following them gave jobs that did nothing. Guard: tests/unit/platform-keys.test.ts reads the names from the latest job_invoke migration.

## L-103 domain: a stop rule gates every output, and a live provider agent is one of them
- Symptom: a rule that stops service was first written for our own routes, while a live agent at the voice provider would have gone on saying what it said before (PR 157).
- Root cause: blocking our routes does not change what an agent already running at the provider says.
- Lesson: a stop rule has to gate every output, including what a live provider agent says; list the outputs that do not pass through our code and change each one. Judge what a call was from a fact recorded on it, not from service being off now.
- Guard: tests/unit/service-stop.test.ts.
- Again (PR 177): a late event was judged by whether service was off when it arrived, which does not say what the call was. Guard: tests/unit/unkept-call-delete.test.ts.

## L-104 testing: a safety check is judged by danger sentences, and a rule that quiets it can hide the danger
- Symptom: PR 152 failed review on plain emergencies the word list missed, and a later rule added to quiet a false alarm hid sentences where someone was hurt.
- Root cause: the words and their exceptions were tried against the sentences they were written for, not against injured-person sentences written by someone else.
- Lesson: judge a safety word list against plain danger and ordinary sentences written by someone other than its author, and assert which reason came back; test every quieting rule with sentences where someone is hurt, and when the two cannot be told apart keep the false alarm. For a sentence that must be true to callers, list what is allowed, not forbidden.
- Guard: tests/unit/safety-words.test.ts.
- Again (PR 180): a list of forbidden phrases accepted recording notices that said calls are not recorded and refused an ordinary one. Guard: the allow-list check on a business's own notice.

## L-105 domain: a new default that must spare existing rows differs from its backfill
- Symptom: PR 152 had to turn alerts on for new businesses without changing any existing one.
- Root cause: a shared default function answers for old and new rows alike, so changing it changes existing businesses.
- Lesson: make it a column whose default differs from its backfill, plus a trigger that seeds saved rows; never change a shared default function.
- Guard: supabase/tests/database/054_x6_protective_alert_defaults.test.sql (an existing business gets none).

## L-106 process: two PRs with no text conflict can still break each other's tests
- Symptom: the review of PR 168 against the open PR 158 found tests that would break once both were in, with no merge conflict to show it.
- Root cause: both changed the behaviour of the same function, and each was tested only against main without the other.
- Lesson: before calling open PRs that touch the same function compatible, test-merge them and run the unit suite on the result.
- Guard: none (process); the reviewer runs the merged tree.

## L-107 integrations: a provider can say one thing in two fields, and an unmatched event still reaches a person
- Symptom: a plan canceled from the provider's billing page could still show as renewing, and a card dispute that matched no saved payment told nobody (PR 181).
- Root cause: only one of the two fields that mean "ending" was read, and a "no matching row" answer returned normally.
- Lesson: check every field a provider can use to say the same thing, and make sure a "no matching row" answer still reaches a person when there is a deadline.
- Guard: tests/unit/contract-stripe.test.ts "cancel_at" cases; tests/unit/billing-events.test.ts Q141 cases.

## L-108 integrations: a new tool field joins the publish comparison
- Symptom: two new flags on the voice tools could differ at the provider with publish seeing no change (Q154).
- Root cause: publish compares a listed set of fields.
- Lesson: a new tool field must join the publish comparison.
- Guard: none (process).

## L-109 domain: a last retry is not stricter than the normal path
- Symptom: the last read of a call with no full snapshot could leave it without a transcript (PR 193).
- Root cause: the repair look asked for more than the first read did.
- Lesson: a last retry must not be stricter than the normal path.
- Guard: tests/integration/reconcile.test.ts.

## L-110 domain: an expired lease in a final state drops work silently
- Symptom: an alert whose worker died was never sent again (PR 197).
- Root cause: an expired lease ended in a final state that nobody reads.
- Lesson: an expired lease that ends in a final state drops work silently; send again wherever an idempotency key makes that safe.
- Guard: the integration and pgTAP cases of PR 197.

## L-111 security: a one-time link is used by a press
- Symptom: a mail system that opened an invitation or reset link used it up.
- Root cause: opening the link signed in.
- Lesson: a one-time link is used by a press, never by opening it.
- Guard: tests/e2e/team.spec.ts and tests/e2e/update-password-mfa.spec.ts.

## L-112 domain: a rule kept in app and database is compared by one test
- Symptom: the screen offered free times the database would refuse (PR 194).
- Root cause: the same rule was written twice with different answers.
- Lesson: a rule kept in both app and database needs one test through the real write path comparing both answers.
- Guard: the integration test comparing free times with what the database accepts, and pgTAP 005.

## L-113 domain: a screen that changes before asking treats a throw like a no
- Symptom: a change that never reached the server stayed on screen as saved (PR 195).
- Root cause: only a refusal was handled, not a thrown request.
- Lesson: a screen that changes before asking must treat a thrown request like a "no", and a test makes it throw.
- Guard: the "Q160" e2e tests (calls, measurement, settings-scheduling).

## L-114 domain: a check that decides about money sits in the writing statement
- Symptom: a wrong setup amount was recorded as eligible and held only by a second call (PR 173, PR 174).
- Root cause: the check and the write were two steps.
- Lesson: a check that decides about money belongs in the statement that writes the row.
- Guard: none until PR 174 merges, then tests/unit/billing-events.test.ts.
