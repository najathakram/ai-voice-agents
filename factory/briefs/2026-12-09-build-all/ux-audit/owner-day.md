# Seat: owner-day (the owner and the office person living a real week)

Lens: one roofer or plumber, a phone in the truck, one or two people in the office. Ranked by how much each gap
would hurt in the first month with a paying customer. Items already known or being fixed (see BRIEF) are not repeated.
All scenarios are synthetic, written in the person's words; nothing here was observed live.

### owner-day-01 "Urgent" has no definition, no record, no place in the queue and no channel that reaches a roof
- Type: MISSING-USE-CASE (plan gap across S3 and S4)
- Who it hurts: owner on a job site; the caller with water coming through the ceiling
- Scenario: "It is 11 am, I am on a roof. A customer's pipe burst. The receptionist took a call back request. I find
  out at 5 pm when I open the app, under five other cards that all say the same thing."
- Evidence: no urgent or emergency value anywhere in the call model: `src/modules/calls/types.ts:40-49` (dispositions),
  `src/modules/calls/triage.ts:8` (NeedReason has no urgent reason); Today sorts newest first only
  (`src/modules/calls/queries.ts:226`). S3 callback tool takes only `{ reason, best_time }` (`S3-receptionist.md:94`);
  knowledge has `emergency { script, escalateTo }` (`S3-receptionist.md:70`) but no tool records that an emergency
  happened. S4 kinds (`S4-notifications.md:40-41`) have no urgent call kind, which kinds are "urgent" is never listed,
  SMS and push are not built (`S4-notifications.md:12-13`), and email carries only the kind of alert. docs/26 line 44
  promises to measure "Urgent callbacks; time to owner action", but no field exists to compute it. UC09 says
  "Policy configured" and no slice defines the policy.
- Severity: 4 (a flooded customer who waits five hours calls the next roofer and tells people)
- How often: weekly, daily in storm season
- Smallest fix: owner-approved list of urgent situations in knowledge (leak, no heat, no power, gas smell, safety);
  an `urgent` flag plus a short reason enum on the callback and lead tools; a new need reason "Urgent" that sorts to
  the top of Today in its own colour with an icon; S4 kind `urgent_call` with urgent = true and email on by default;
  the emergency script transfers to an approved on-call number before falling back to a callback. Write down that
  email is the only channel until SMS is approved, and tell the owner during onboarding to make the sender a VIP.
- Effort: M
- Planned already? no (UC09 exists as a line; no slice defines urgent)
- Confidence: high. Would change my mind: if the emergency script always transfers live and the owner's cell is an
  approved destination, the queue part drops to severity 3; the definition and record are still missing.

### owner-day-02 The caller is never told anything in writing: no booking confirmation, no reminder, no change notice
- Type: MISSING-USE-CASE (spec has it, plans dropped it)
- Who it hurts: owner who drives to an empty house; caller who forgets a phone booking; office person who must phone
  every customer after a move
- Scenario: "The receptionist booked a Tuesday 9 am inspection. Nobody wrote it down, nobody reminded her, she was at
  work. I drove 40 minutes for nothing. Another lady asked for the quote in writing and nothing went to her."
- Evidence: UC05 detailed scenario: "Send confirmation through approved channel and record delivery"
  (`docs/15-use-cases.md:32`). S4 is owner alerts only and forbids caller details in email
  (`S4-notifications.md:12-19`). S2 has move, cancel and "Did not happen" (`S2-appointments.md:134-137`) but no message
  to the customer and no "tell the customer" task. S3 `book` tool collects no email (`S3-receptionist.md:86`). SMS is
  P1 (`docs/01-product.md:21`).
- Severity: 4 (no-shows waste a half day and the customer blames the business)
- How often: every receptionist booking; reminders daily
- Smallest fix: until SMS is approved, every receptionist booking and every move or cancel made in the app creates a
  job next step "Confirm with customer" due today, shown on Today, with the customer's number and a Call back button.
  Then: email confirmation and a day-before reminder to the caller from a fixed template (date, time, address,
  business phone) when the caller gives an email, with delivery recorded in the same outbox as S4.
- Effort: S for the task, M for caller email
- Planned already? no
- Confidence: high on the gap; medium on email versus text (most trade callers expect a text).

### owner-day-03 Before I call back I cannot see what the receptionist promised or captured in my name
- Type: MISSING-USE-CASE (data planned in S3, screen not)
- Who it hurts: owner and office person returning calls
- Scenario: "Before I ring Mrs. Lopez I need to know: did it give her a price, which one, did it promise someone would
  call today, what time she said is best, what address. Right now I read a one line summary or scroll the transcript."
- Evidence: `src/components/calls/call-detail-view.tsx:102-157` renders Summary (model written), Recording, Transcript
  and Call details only; screenshot `factory/evidence/screenshots/B02/call-detail-390.png` shows exactly that. S3 stores
  every tool answer with its `say` sentence (`S3-receptionist.md:44-45`) and the callback `reason` and `best_time`
  (`S3-receptionist.md:48-49`) and attaches them to the call (`S3-receptionist.md:63-65`), but S3 P3 only builds
  `/receptionist` (`S3-receptionist.md:150`); no package adds them to call detail. docs/06 line 30 asks for
  "lead/booking links" on call detail.
- Severity: 3 (the owner repeats or contradicts a promise; a quoted range the owner cannot see becomes an argument)
- How often: daily
- Smallest fix: a "What the receptionist did" card above Summary, built only from our records (never the model's
  summary): price given (range, service, rule name and version), times offered and the result (Booked, Not confirmed
  yet, Taken), call back promised (reason, best time), details captured (name, address, work), transfer attempted.
  Each line links to the job, visit or price rule. Same card in the Today pane.
- Effort: S to M
- Planned already? no
- Confidence: high.

### owner-day-04 "Publish changes" says callers will hear it, but greeting, emergency script and transfer number wait for a platform admin
- Type: FRICTION (plan says something untrue to the owner)
- Who it hurts: owner closing for the holidays or changing the on-call number
- Scenario: "December 23 I wrote 'We are closed until January 2, for a burst pipe call Dave' and pressed Publish. It
  said callers will hear this. They did not, and the urgent calls still went to my old number."
- Evidence: agent configuration (greeting, prompt, tool list) is pushed to Phonic only by a platform admin, screen in
  S6 (`S3-receptionist.md:12-14`); transfer numbers are fixed at release time (`S3-receptionist.md:28-29`); the
  welcome message is compiled into the release (`S3-receptionist.md:138-139`); yet the owner's confirm says "callers
  will hear this" (`S3-receptionist.md:155-156`). The first paying month is likely December.
- Severity: 3 (trust; also a wrong transfer target in an emergency)
- How often: rare, but certain in the first month (holidays)
- Smallest fix: split "Changes waiting" into "Live on the next call" (facts, prices, hours, closed days, all served by
  tools) and "Needs a release from our team" (greeting, recording notice, emergency script, transfers), with a status
  line "Waiting for release since ..." and an alert to the platform admin. Add a dated "Temporary notice" fact (closed
  until, back on) that the knowledge tool serves, so a holiday never needs a release.
- Effort: S for the honest split and status; M for the temporary notice
- Planned already? no
- Confidence: medium high. Would change my mind: if the compiled prompt never contains facts and S6 commits to a
  same-day release with an alert to the owner when it goes live.

### owner-day-05 Two people working the list call the same customer; call back attempts leave no trace
- Type: FRICTION
- Who it hurts: office person and owner working Today at the same time
- Scenario: "Sara left a voicemail at 4:10. I did not know, I called him again at 4:30. He said we seem disorganised.
  Next morning nobody knew whether anyone had tried."
- Evidence: after Call back, "Not yet" only hides the prompt and saves nothing (`src/components/calls/call-actions.tsx:73-91`);
  calls have no assignee (only jobs do, `supabase/migrations/20261209000400_customers.sql:52`); `today-queue.tsx` has
  no refresh on focus or timer (no `setInterval`, `router.refresh` or `visibilitychange` in the file), so one person's
  Done is invisible to the other until a reload.
- Severity: 3
- How often: daily once there are two people
- Smallest fix: "Not yet" offers three taps: No answer, Left a message, Wrong number. Each writes a history line with
  who and when, shown on the Today card ("Sara tried 4:10 pm, left a message"). Refresh Today on focus and every 60 s,
  the same rule S4 uses for the bell.
- Effort: S
- Planned already? no
- Confidence: high.

### owner-day-06 Month end: nothing answers "did it pay for itself, should I keep paying?"
- Type: MISSING-USE-CASE
- Who it hurts: owner at the first renewal (the plan is priced at $299 a month, `docs/10-economics.md:5`)
- Scenario: "My card was charged. How many calls did it take that I would have missed, how many after hours, how many
  turned into jobs, visits, jobs I won, and roughly how much were they worth?"
- Evidence: owners get only a "Last 7 days" strip (S6, `docs/26-measurement.md:83-85`; `M-measurement.md:81-83`);
  won-versus-missed is "a conversation, not a dashboard claim" (`docs/26-measurement.md:93-94`); a job has no value
  field (`src/modules/customers/types.ts:46-57`, only `budgetNote`, the caller's statement); S5 shows minutes against
  the allowance only.
- Severity: 3 (this is the churn decision at day 30)
- How often: monthly, decisive once
- Smallest fix: a period switch on the S6 strip (Last 7 days, This month, Last month), adding "after hours" and "jobs
  won from calls", every count linked to its list; an optional owner-entered "Job value" when a job is marked Won
  (first party, so it fits docs/26); show the month's plan charge from S5 beside it. A monthly email with counts only.
- Effort: M
- Planned already? partly (7 day strip in S6)
- Confidence: medium. Would change my mind: if the platform team commits to a monthly review call with every pilot
  customer, the screen can wait one month.

### owner-day-07 A caller who rings three times shows up as three strangers
- Type: FRICTION
- Who it hurts: owner at 7 am deciding who to call first
- Scenario: "The same customer called at 7:02, 7:15 and 7:40 because water was coming in. I saw three cards with
  numbers and called a different one first. Then I had to mark three cards done."
- Evidence: `QueueItem` has no contact, name or count (`src/components/today/queue-card.tsx:12-21`); Today lists calls,
  not callers (`src/modules/calls/queries.ts:226`); Done acts on one call only (`queue-card.tsx:82-92`).
- Severity: 3 (repeat calls are the strongest urgency signal the product already has)
- How often: weekly
- Smallest fix: group needs-you calls by caller number on Today ("3 calls since 7:02"), lift groups with repeat calls
  up, and let Done on the group mark all of them (one Undo).
- Effort: S to M
- Planned already? no
- Confidence: high.

### owner-day-08 "Something was wrong" goes nowhere the owner can fix, so the same mistake repeats
- Type: MISSING-USE-CASE (the button is planned; the loop is not)
- Who it hurts: owner correcting the receptionist
- Scenario: "It told a caller we do metal roofs. We do not. I tapped 'It gave wrong information'. Next day it said it
  again, and I could not see which fact it had used."
- Evidence: M1 reasons with no free text (`M-measurement.md:15-29`); flags are read only in the platform admin pilot
  review, in aggregate (`M-measurement.md:82-84`); the Receptionist page lists only knowledge `no_match` and pricing
  `no_rule` misses (`S3-receptionist.md:117-119`), not flagged calls or the fact or rule that was served.
- Severity: 3
- How often: weekly in the first month
- Smallest fix: on `/receptionist`, a "Calls you flagged" list next to "Questions it could not answer"; each entry
  shows the fact or price rule the tool served on that call (from `tool_calls`) with "Fix this" opening the draft at
  that entry; it clears when a publish changes that entry or the owner marks it handled.
- Effort: S to M
- Planned already? no
- Confidence: medium. Would change my mind: a committed weekly platform review that fixes flagged facts for the owner.

### owner-day-09 "I am sick today": closing a day ignores the visits already on it, and one person cannot take time off
- Type: MISSING-USE-CASE
- Who it hurts: owner, office person, customers booked that day
- Scenario: "Flu. Three visits today, two tomorrow. I need the list of who to call, to move them, and the receptionist
  must stop booking me for two days while my helper keeps working."
- Evidence: `closed_date_add` inserts the date and returns, with no check or list of existing visits
  (`supabase/migrations/20261209000500_scheduling.sql:1435-1475`); staff have only `active`, and deactivating with
  future visits is refused (`S2-appointments.md:71`); no per-person time off in the S2 schema
  (`S2-appointments.md:34-55`); without Google connected there is no way to block one person's time.
  "Did not happen" (no show) creates no follow-up either (`S2-appointments.md:69`).
- Severity: 3
- How often: monthly
- Smallest fix: when a closed day is added, show the visits on it with Move and Cancel and the customer's phone, and
  create "Tell customer" next steps (shared with fix 02). Add a "Time off" block per person that the slot engine
  treats as busy. "Did not happen" creates a "Call to rebook" next step.
- Effort: M
- Planned already? no
- Confidence: high.

### owner-day-10 Today cards show a number and a two line summary: no name, no waiting time, no Call back
- Type: FRICTION
- Who it hurts: owner in the truck, one hand, gloves
- Scenario: "Which of these six numbers is the Johnson job? Who has waited longest? I have to open each card, press
  Call back, come back, open the next."
- Evidence: card heading is the phone number (`src/components/today/queue-card.tsx:66`); time is an absolute date
  (`src/app/(app)/page.tsx:62`); the only card button is Done (`queue-card.tsx:82-92`); screenshot
  `factory/evidence/screenshots/B02/today-390.png` shows "(555) 010-0302 ... Dec 9, 11:35 AM" on every card.
- Severity: 2
- How often: daily
- Smallest fix: show the customer name when the call is linked, "waiting 9 h" beside the time, and a Call back button
  on the card (tel link, 44 px) next to Done, followed by the same "Did you reach them?" prompt.
- Effort: S
- Planned already? no
- Confidence: high.

### owner-day-11 No way to say "never this caller" or "this is my supplier or my wife"; Spam can never be set
- Type: MISSING-USE-CASE
- Who it hurts: owner and office person cleaning the queue and the customer list
- Scenario: "The supply rep calls every Tuesday when I am busy; it made him a New lead twice. My wife called about
  dinner and became a job. A warranty robocall sat in Needs you."
- Evidence: `spam` exists only in `src/modules/calls/types.ts:47`, `triage.ts:39` and the calls migration line 49;
  S3's disposition precedence never produces it (`S3-receptionist.md:112-116`) and no member action sets it;
  contacts have no kind or blocked flag (`src/modules/customers/types.ts:70-79`); the S3 `lead` tool makes one job per
  conversation (`S3-receptionist.md:91-93`); docs/12 asks the agent to classify "vendor" but nothing records it.
- Severity: 2
- How often: weekly
- Smallest fix: on call detail, "Not a customer" with three choices and Undo: Spam (call becomes Handled, future calls
  from that number are sorted Spam), Supplier, Personal (contact kind set; future calls go to Handled with a one line
  message note and no job is created by the `lead` tool).
- Effort: M
- Planned already? no
- Confidence: medium. Would change my mind: if overflow volume is so low that suppliers and family rarely reach it.

## Keep
- Honest booking states: "Booked" only after the calendar write, "Not confirmed yet" otherwise (S2 Decisions), and
  the outbox rule that email without a key stays "Not connected yet" and is never marked sent (S4 Decisions).
- "Why it is here" on every needs-you call plus the "Did you reach them?" prompt right after Call back
  (`call-detail-view.tsx:87-91`, `call-actions.tsx:73-91`): the right moments; extend them, do not remove them.
- "Questions it could not answer" on the Receptionist page (S3): the right loop for turning misses into approved facts.
