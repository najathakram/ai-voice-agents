# Seat: heuristics (structured evaluation of the BUILT screens)

Method. I read the real screenshots in `factory/evidence/screenshots/` (B02 Today, Today detail, Calls, call detail at 390, 768 and 1440, plus 360 where noted; C01 Customers list all, needs you, customer open, edit dialog, merge dialog, merge confirm, empty search at 360, 390 and 1440) and the source behind them. There are no screenshots of sign-in, loading or error states in the evidence folder, so those are judged from source only. Known items in the brief are left out. Synthetic data only; nothing here was observed live.

Note on the screenshots. They are full-page captures. The sidebar stopping at 900 px and the desktop detail panes cut off at the bottom (today-1440.png at "Call details", customer-open-1440.png at "Written as the caller said it") come from `lg:max-h-[calc(100svh-6.5rem)] lg:overflow-y-auto` (customers-screen.tsx:329, today-queue.tsx:444) and are capture artifacts, not render bugs. The fixed bottom nav sitting mid-page at 390 is the same artifact.

## UX health score: 66 / 100

| Part | Weight | Score | Why |
|---|---|---|---|
| Heuristics (H1 to H10, 40 minus total severity points x2) | 40 | 26 | 17 severity points, no catastrophic heuristic |
| Task walkthroughs (4 tasks) | 30 | 18 | a passes, b passes with one hesitation, c has two failures, d fails after 8 seconds |
| Anti-pattern scan | 10 | 7 | no deceptive patterns; one provenance overstatement (job card), one consent label that contradicts the transcript |
| Phone in one hand at 390 | 10 | 7 | targets are 44 px everywhere; primary action placement is uneven |
| Finish at 390 and 1440 | 10 | 8 | consistent type, spacing and cards; a few loose alignments |

## 1. Nielsen heuristics (0 none, 4 catastrophic)

| H | Score | Specific violation and evidence |
|---|---|---|
| H1 Visibility of status | 2 | Empty search on Customers shows neither filter selected: "Needs you today 10" and "All" both plain (C01-customers/empty-search-390.png). Desktop detail panes scroll inside themselves with no cue; on a 900 px screen "Next step", "Looked after by" and History sit below the pane edge (customers-screen.tsx:329). Good: "Saving…", toasts with an 8 second bar, "The recording has not been stored yet." |
| H2 Match with the real world | 2 | Call details says "Recording consent: Not asked" while the transcript above shows "this call may be recorded" (B02/call-detail-390.png, call-detail-view.tsx:153). Calls table column "Reason" holds the summary, not a reason (B02/calls-1440.png, calls/page.tsx:83,98). "Merging in:" is system wording (merge-confirm-390.png). |
| H3 User control and freedom | 3 | A merge can be undone only from an 8 second toast; afterwards no screen offers unmerge, although ADR-004 lines 15 and 31 promise it (merge-dialog.tsx:75-76, queue-toast.tsx:7, history.tsx:36 SystemItem has no action). |
| H4 Consistency and standards | 2 | Three "needs you" filters with different words, order and defaults: Today "Needs you 6 / Handled / All", Calls "All calls / Needs you", Customers "Needs you today 10 / All" (today-390.png, calls-390.png, list-all-390.png). "Done" on the card, "Mark done" in the pane, "Yes, mark done" after a call. Calling is a solid blue "Call back" button on a call but a small underlined "Call" link on a customer (customer-open-390.png). |
| H5 Error prevention | 2 | On Today the only button on each card is "Done", so a thumb on the card's one control closes the item without calling (today-390.png, queue-card.tsx:82-92). Merge confirm shows only the incoming name and phone, not what survives (merge-confirm-390.png). |
| H6 Recognition over recall | 2 | Call detail does not show the customer's open job or stage; the owner must remember or open the customer. A job opened from a call has an empty "Work" field, so the owner re-reads the summary and retypes it (customers.sql:982 inserts no scope). |
| H7 Flexibility and efficiency | 2 | No "start a job from this call"; call to job with next step is 8 or more steps across two screens (walkthrough c). |
| H8 Minimal design | 1 | The job card at 390 shows the next step twice: a read-only "Chase the quote / Done" box and an editable "Change the next step: Chase the quote" field right under it (customer-open-390.png). "Mark lost" sits alone on its own row under the stage grid. |
| H9 Recognize and recover from errors | 1 | Messages are plain and specific ("Email or password is incorrect.", "No customers match. Clear search"). One message asks for an action the UI cannot do: "This customer was merged again later. Undo the later merge first." (messages.ts:4) when no later merge can be undone after 8 seconds. |
| H10 Help and documentation | 0 | Little is needed at this scope; empty states explain what will appear ("Calls your virtual receptionist answers will appear here a few seconds after each call ends."). |

## 2. Cognitive walkthroughs (M motivation, V visibility, U understanding, F feedback)

**(a) "See who needs me and call the first one back" (owner, 390)**
1. Open app, land on Today: headline "6 callers need you", first card on top. M V U F yes. Pass.
2. Find the call button on the first card: only "Done" is on the card (today-390.png). V no. Hesitation.
3. Tap the card, detail opens with "Call back" as the first blue button above the fold (today-detail-390.png). Pass.
4. Phone dialer opens; on return "Did you reach them? Yes, mark done / Not yet" (call-actions.tsx:73-92). Pass.
5. Choose "Not yet" (voicemail): the prompt closes and nothing is recorded (call-actions.tsx:88). F no. Hesitation.
Result: pass with two hesitations. 3 taps to the dialer.

**(b) "Check what the receptionist told a caller" (office staff, 1440)**
1. Calls, find the number with "Search by caller number". Pass. Search button sits 700 px right of the field (calls-1440.png): Hesitation on V.
2. Click the row (whole row is a link, calls/page.tsx:93). Pass.
3. Read Transcript: Receptionist and Caller turns with offsets (call-detail-1440.png). Pass.
4. Check whether a recording consent was handled: "Recording consent: Not asked" contradicts the disclosure line. U no. Hesitation.
Result: pass with two hesitations.

**(c) "Turn a call into a job with a next step" (owner, 390)**
1. On call detail, look for a job action: none; only "Call back" and "Mark done". M yes, V no, U no. Failure.
2. Tap "Customer: (555) 010-0100" link (call-detail-view.tsx:61-69). Hesitation: the link text is a phone number, not "Open customer". For a withheld caller there is no link and no path at all.
3. On the customer, tap "New job" (job-card.tsx:69). Pass; toast "New job added." with Undo.
4. Job "Work" is "Not known yet"; tap "Edit", retype what the caller said from memory (summary is on another screen). Failure on recall (H6).
5. Under it the caption says "Written as the caller said it." about text the owner just typed (job-card.tsx:263). U wrong.
6. Type or quick-pick the next step, set due date, "Save next step". Pass.
Result: 2 failures, 2 hesitations, about 9 taps plus typing; the new job is not linked to the call (createJob passes only contactId, job-card.tsx:56).

**(d) "I merged the wrong two customers, undo it" (office staff)**
1. Right after merging, toast "Merged. You can undo this." with Undo for 8 seconds, paused on hover or focus (queue-toast.tsx:7,107-123). Pass if noticed in time.
2. Noticed later (the normal case: the mistake shows up when the next call lands on the wrong name): History shows "Merged with Dana Alpha shots" with no action (present.ts:96, history.tsx:36). V no, U no, F no. Failure.
3. Search Customers for the merged-in person: merged contacts are hidden (queries.ts:78). Failure. Only route is support.
Result: pass within 8 seconds, failure after.

## 3. Anti-pattern scan

- No confirmshaming, prechecked defaults, fake urgency, nagging or hidden costs on any built screen. Choices are symmetric: "Back" and "Merge customers" are equal-size buttons; "Cancel" sits next to every primary.
- Overstates provenance: "Written as the caller said it." is shown on every job, including jobs the owner created by hand and edited (job-card.tsx:263). This tells staff the customer said something they may not have said, for example a budget. Medium severity for an honesty-first product (finding 02).
- Understates what the receptionist did, in a way that can alarm: "Recording consent: Not asked" next to a recorded disclosure (finding 06).
- "SYNTHETIC:" prefixes are fixture text, correctly labelled; not a pattern.

## 4. Apple-bar questions per screen

- **Today (390, 1440).** Eye lands on the headline and first card: good. One obvious next step on a card? No, the card's one button is "Done", not "Call back". Undo of a wrong Done: one tap within 8 s. Anything unneeded: no. Finish: clean at both widths; at 1440 the search block sits right-aligned and floats away from the filter it pairs with (today-1440.png).
- **Today detail.** "Call back" is where the eye already is and is the one primary. Good. "Open full page" is a quiet link: fine.
- **Calls list.** Next step obvious (tap a row). At 1440 the Search button is detached from its field (calls-1440.png). "Reason" header mislabels the summary column.
- **Call detail.** One primary ("Call back"). Missing the bridge to the customer's job (task c). Badges are good.
- **Customers list.** Cards read well: name, number, warning line, next step, owner. Filter toggle reverses the order used on Today.
- **Customer detail with jobs.** Too many equal-weight controls at 390: Edit details, Merge, New job, two job pills, five stages, Mark lost, Edit, Done, three quick picks, Save next step, owner select, note Save. The thing the owner most often does, call the customer, is the smallest control (underlined "Call"). The selected job pill uses the same solid blue as the primary button, so it reads as an action (customer-open-390.png "Fix the old fence").
- **Edit dialog.** Name pre-selected for quick retype, Save primary, Cancel beside it (edit-dialog-390.png). Finished.
- **Merge dialog and confirm.** Search pre-filled, results tappable at 44 px. Confirm does not show what the survivor keeps, and the merge cannot be undone later.
- **Sign-in (source only).** Plain, honest errors; but always lands on "/" (login-form.tsx:41) and the redirect drops the requested page (proxy.ts:38-41).

## 5. Phone in one hand at 390

- Tap targets: every button and link checked is `min-h-11` (44 px), including stage buttons, quick picks, the toast Undo, and text links. The customer "Call" link is 44 px tall but about 28 px wide (customer-detail.tsx:60-65): passes WCAG 2.5.8, weak for a thumb.
- Thumb reach: the call detail primary sits at about y 325 of 844 (call-detail-390.png), in the upper half; reachable but a stretch one-handed on larger phones. On Today the reachable per-card control is "Done", the opposite of the wanted action.
- Wrapping: "Merging in: Dana Alpha shots, (555) 010-\n1303" breaks the phone number across lines (merge-confirm-390.png). Stage grid at 390 wraps "Visit booked" (known, not repeated).
- Below the fold that should be above: on customer detail the next step and its due date start at about y 1150 (customer-open-390.png), under Edit details, Merge, job pills, stage grid and Mark lost. The owner's real question on this screen is "what do I do next for this person".

## Findings (ranked)

### heuristics-01 A wrong merge can only be undone in the first 8 seconds
Type: BUG
Who it hurts: office staff and owner tidying duplicates; the customer whose calls and jobs end up under someone else's name.
Scenario: "I merged Dana Alpha into Casey by mistake. I only noticed when Dana called back today and her roof job showed up under Casey. There is no way to split them."
Evidence: merge-dialog.tsx:75-76 (undo only in the toast), queue-toast.tsx:7 `TOAST_MS = 8000`; history.tsx:36 renders the "merged" event via SystemItem with no button; queries.ts:78 hides merged contacts from search; ADR-004 lines 15 and 31 say "it can be unmerged later"; messages.ts:4 tells the user to "Undo the later merge first", which no screen allows.
Severity: 3
How often: rare (but each one mixes two customers' jobs and calls)
Smallest fix: an "Undo merge" button on the "Merged with X" history row that calls the existing `unmergeContact` (actions.ts:245), with the same confirm and failure messages.
Effort: S
Planned already?: no (ADR promises it; no slice builds the UI)
Confidence: high. Would change if an unmerge entry point exists outside `src/components` that I did not find.

### heuristics-02 "Written as the caller said it" is stamped on text the caller never said
Type: BUG
Who it hurts: owner quoting a job; trust in the honesty promise.
Scenario: "It says the caller wrote the budget, so I quoted to it. My office manager typed that, not the customer."
Evidence: job-card.tsx:263 renders `Written as the caller said it. Started {job.started}.` unconditionally; job-card.tsx:56 creates manual jobs with no source; DetailsForm (job-card.tsx:298-348) lets anyone edit the fields without changing the caption. Visible on customer-open-390.png and list-all-1440.png.
Severity: 3
How often: daily once jobs are in use
Smallest fix: show the caption only when the job has a `source_call_id` and the field is unchanged since; otherwise "Added by you" or "Edited Dec 9". Link the caption to the source call.
Effort: S
Planned already?: no
Confidence: high on the code; medium on how much staff rely on the caption.

### heuristics-03 Turning a call into a job is about nine taps, loses the call, and is impossible for withheld callers
Type: FRICTION
Who it hurts: owner on a job site between tasks.
Scenario: "The caller wants a quote for gutters. I open the call, there's nothing to make it a job. I tap the phone number, tap New job, then type what they wanted from memory because the summary is on the other screen."
Evidence: call-detail-view.tsx:92-99 (only Call back and Mark done); job-card.tsx:56 `createJob({ contactId })` with no scope or call id; auto-opened jobs also get no scope (supabase/migrations/20261209000400_customers.sql:982); call-detail-view.tsx:61 shows no customer link when `call.customer` is null (withheld caller).
Severity: 2
How often: daily
Smallest fix: on call detail, a "Start a job" button (or "Open job" when one exists) that creates the job with `source_call_id` and Work prefilled from the summary, then lands on the next-step field.
Effort: M
Planned already?: no (S3 sets dispositions so some jobs auto-open, but still with an empty Work field)
Confidence: medium. Would change if S3 fills scope from the summary when it opens the job.

### heuristics-04 Today cards offer "Done" but not "Call back"
Type: FRICTION
Who it hurts: owner on a phone working down the list.
Scenario: "I hit the button on the card thinking it would call them. It closed the item instead, and I didn't see the undo before it went."
Evidence: queue-card.tsx:82-92 (the only card button is Done); B02/today-390.png, today-768.png. The detail pane has "Call back" as primary (today-detail-390.png), so the card and the pane disagree about the main action.
Severity: 2
How often: daily
Smallest fix: put a `tel:` "Call back" button on each card (primary, left) and keep "Done" as the outline button; reuse the after-call prompt.
Effort: S
Planned already?: no
Confidence: medium. A live walk with an owner would show whether people tap the card body first.

### heuristics-05 Sign-in always lands on Today and drops the page that was asked for
Type: BUG
Who it hurts: anyone opening a shared or bookmarked call link while signed out; every notification link once S4 ships.
Scenario: "I tapped the link to the call from Mark. It asked me to sign in, then showed me Today and I had to hunt for the call."
Evidence: lib/supabase/proxy.ts:38-41 sets path to /auth/login and `url.search = ""` with no return path; components/login-form.tsx:41 `router.push("/")`. S4-notifications.md has no mention of a return path (searched "return", "deep link", "next=").
Severity: 2 now, 3 once notifications link to calls
How often: weekly now, daily after S4
Smallest fix: pass `next=<path+query>` on the redirect and push to `safeRedirectPath(next)` after sign-in (the helper already exists in auth/confirm/route.ts:19).
Effort: S
Planned already?: no
Confidence: high.

### heuristics-06 "Recording consent: Not asked" sits under a transcript that discloses recording
Type: BUG
Who it hurts: owner who worries about recording law; staff answering a caller who asks "was I recorded?".
Scenario: "It says consent not asked. Did the AI record people without telling them?"
Evidence: B02/call-detail-390.png and call-detail-1440.png: transcript "this call may be recorded", Call details "Recording consent Not asked"; call-detail-view.tsx:153 maps every state other than granted or refused to "Not asked".
Severity: 2
How often: daily (every call until consent capture is set)
Smallest fix: a third label driven by the disclosure, for example "Told the caller at the start" when disclosure was played and no answer was needed; keep "Not asked" only when no disclosure was played.
Effort: S
Planned already?: no (S3 may own consent capture; the label is in the built screen)
Confidence: medium. Depends on what `consentState` means legally; if notice-only is the policy, the wording still needs to say so.

### heuristics-07 Merge confirm does not say what the surviving customer keeps
Type: FRICTION
Who it hurts: office staff merging duplicates.
Scenario: "Both had an email. Which one stayed? And where did Dana's name go?"
Evidence: C01-customers/merge-confirm-390.png and merge-confirm-1440.png show only "Their calls, jobs and notes move to Casey Calm shots." and "Merging in: Dana Alpha shots, (555) 010-1303" (merge-dialog.tsx:92-99). No side by side of name, phone, email, address; no line that "Dana Alpha shots" will leave the list.
Severity: 2
How often: rare
Smallest fix: a two-column "Keeps / Goes" summary of name, phone, email, address, and one line "Dana Alpha shots will no longer show in Customers."
Effort: S
Planned already?: no
Confidence: high.

### heuristics-08 Three "needs you" filters with different words, order and defaults
Type: FRICTION
Who it hurts: office staff moving between tabs.
Scenario: "On Today the count is first, on Calls it's second, on Customers it says 'today' and the number is different. Which one is my to-do list?"
Evidence: B02/today-390.png "Needs you 6 / Handled / All"; B02/calls-390.png "All calls / Needs you" (default All); C01-customers/list-all-390.png "Needs you today 10 / All"; C01-customers/empty-search-390.png shows neither option selected after a search.
Severity: 1
How often: daily
Smallest fix: one segmented control order everywhere ("Needs you N" first, then "All"), same words, and keep the active state visible during search.
Effort: S
Planned already?: partly (outcome filter on Calls is being built; align it while there)
Confidence: medium.

### heuristics-09 On a phone the next step is the last thing on the customer page
Type: FRICTION
Who it hurts: owner checking "what do I owe this person".
Scenario: "I open Casey to see what I'm supposed to do. I scroll past edit, merge, the two jobs, five stages and lost before I see 'Chase the quote, overdue'."
Evidence: C01-customers/customer-open-390.png: Next step block starts about y 1150 of 2115, below Edit details, Merge with another customer, job pills, stage grid and Mark lost. The same step is shown twice (read-only box and the "Change the next step" field). On desktop the same block is below the inner pane edge (customers-screen.tsx:329).
Severity: 2
How often: daily
Smallest fix: move the Next step box (with Done and due date) directly under the customer header; collapse "Change the next step" behind an "Edit" on that box; move Merge into a less prominent spot.
Effort: M
Planned already?: no
Confidence: medium. A live walk would confirm the scroll cost.

### heuristics-10 Calling a customer is the weakest control on the customer screen
Type: FRICTION
Who it hurts: owner one-handed on site.
Scenario: "I want to ring Casey. The big buttons are Edit and Merge; the call is a small blue word."
Evidence: customer-detail.tsx:60-65 underlined text link "Call", about 28 px wide; customer-open-390.png. On call detail the same act is a solid primary "Call back" button (call-detail-390.png).
Severity: 1
How often: daily
Smallest fix: render "Call" as the primary button in the header button row, ahead of Edit details.
Effort: S
Planned already?: no
Confidence: high.

### heuristics-11 "Not yet" after a call back leaves no trace
Type: FRICTION
Who it hurts: owner and office staff sharing the queue.
Scenario: "I called, got voicemail, tapped Not yet. An hour later my office manager called them again because nothing showed I'd tried."
Evidence: call-actions.tsx:88 "Not yet" only hides the prompt; no note, no attempt time, the card is unchanged on Today.
Severity: 2
How often: daily
Smallest fix: "Not yet" writes a "Tried calling 2:14 PM" line to the customer history and shows "Tried 2:14 PM" on the Today card.
Effort: S
Planned already?: no
Confidence: medium.

### heuristics-12 Calls table on desktop: "Reason" holds the summary, search button is detached
Type: FRICTION
Who it hurts: office staff on desktop.
Scenario: "The Reason column is a cut-off sentence, and I have to move across the whole screen to hit Search."
Evidence: B02/calls-1440.png; calls/page.tsx:83 header "Reason", :97-98 shows `c.summary`; :38-44 the input wrapper is `flex-1` with the input capped at `max-w-xs`, so the Search button sits about 700 px to the right.
Severity: 1
How often: daily
Smallest fix: rename the column "Summary"; drop `flex-1` on the field wrapper so the button sits beside the input.
Effort: S
Planned already?: no
Confidence: high.

## Keep
1. The after-call prompt "Did you reach them? Yes, mark done / Not yet" on call detail (call-actions.tsx:73-92): it closes the loop at the right moment.
2. Undo on every customer and queue change with plain toasts ("Merged. You can undo this.", "Next step done."), pause on hover and focus, 44 px targets throughout.
3. Honest empty and pending copy: "The recording has not been stored yet. It appears here once it has been copied to secure storage.", "Calls your virtual receptionist answers will appear here a few seconds after each call ends."

## Needs a live walk (screenshots cannot show)
- Toast timing and whether 8 seconds is enough for an owner outdoors; whether the optimistic removal on Done feels like a loss.
- Nested scrolling of the desktop detail panes at 1440 x 900 and 1280 x 720 (wheel, trackpad, keyboard Page Down).
- Keyboard order and focus return after dialogs (code sets `restoreFocusTo`, not exercised).
- Sign-in, loading and error states: no screenshots exist in `factory/evidence/screenshots/`.
- What happens on return from the phone dialer on iOS and Android (prompt still there, page reloaded or not).
- Screen reader reading of the stage grid (`aria-current="step"`) and job pills (`aria-pressed`).
