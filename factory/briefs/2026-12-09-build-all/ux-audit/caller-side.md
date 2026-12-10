# UX audit seat: caller-side

Lens: the homeowner who phones the contractor, reaches the AI receptionist, and lives with what was said on the call.
Sources read: BRIEF.md, docs/15-use-cases.md, docs/13-srs.md, docs/01-product.md, docs/05-booking.md, docs/07-security.md,
docs/12-agent.md, docs/14-sds.md, docs/18-release.md, docs/26-measurement.md, docs/contracts/provider-contracts.md
(sections 1.5 to 1.11), S1-customers.md (link_call_contact), S2-appointments.md, S3-receptionist.md, S4-notifications.md,
src/modules/calls/triage.ts, src/modules/calls/types.ts, supabase/migrations/20261209000200_calls_and_inbox.sql.
Nothing here was observed on a live call; every finding is from the specs, plans and code.

### caller-side-01 An emergency ends up in the same pile as a quote request
- **Type:** MISSING-USE-CASE
- **Who it hurts:** A homeowner with water coming through the ceiling at 11 pm, no heat in January, or a gas smell. Then the contractor's reputation.
- **Scenario:** "Water is pouring through my kitchen light. The robot said it would pass it on. Nobody called until 8 the next morning."
- **Evidence:** The only emergency item in any plan is a knowledge field `emergency { script, escalateTo }` (S3-receptionist.md:70). The callback intent has one kind, `callback`, and no urgency (S3:48, tool `callback { reason, best_time? }` S3:94). Its follow-up is "Call back" due today, the same as any callback (S3:63-65). S4 has no emergency or urgent-call kind (S4:40-41), alerts are written at ingest, after the call has ended (S4:51), and go out by email or in the app only (S4:12). Transfers go to one number fixed at release (S3:28); `escalateTo` is free text with no link to the approved transfer list. If the transfer is not answered, the caller goes back to the AI (contracts 1.10:233) and becomes an ordinary callback. docs/26-measurement.md:44 expects "Urgent callbacks; time to owner action" from S3 and S4, but neither plan has the field to measure it. Complaints and warranty calls (UC09) have the same problem.
- **Severity:** 4
- **How often:** weekly (daily in winter for plumbing and heating)
- **Smallest fix:** (1) Add `urgency` (`normal`, `urgent`, `emergency`) and `topic` (`new_work`, `existing_job`, `complaint`, `emergency`) to `conversation_intents`. (2) The callback tool writes the urgent `notification_events` row DURING the call (keyed by conversation id), not at ingest. (3) Urgent sorts first in Today. (4) The emergency script is required before publish, and it includes fixed safety lines in the template that the owner cannot edit: gas or CO smell means leave the house and call the gas company or 911; never give repair steps. (5) The AI tells the truth about timing: "I have marked this urgent and sent it to the owner now. If anyone is in danger, call 911." (6) Lead decision: email does not wake anyone at 2 am. Either an on-call transfer with `keep_retrying`, or an owner SMS or push channel.
- **Effort:** M
- **Planned already?** Partly (the knowledge field only). Urgency, mid-call alert and safety baseline: no.
- **Confidence:** High that it is missing. I would change my mind if the S6 or S9 briefs already define an emergency path.

### caller-side-02 A transfer nobody answered is filed as "handled"
- **Type:** BUG (built) plus a plan gap
- **Who it hurts:** The caller who asked for a real person, and the owner who never learns the transfer failed.
- **Scenario:** "I said I wanted to talk to someone. It rang through to his voicemail. I left a message and never heard back."
- **Evidence:** `supabase/migrations/20261209000200_calls_and_inbox.sql:247` and `:263` set disposition `transferred` whenever `transferred_to_e164` is present. `src/modules/calls/triage.ts:39` and `:58` count `transferred` as handled, so the call never shows in Today. The webhook does not report whether the transfer connected (contracts 1.10:235; docs/26-measurement.md:42 "transfer success No"). S3's compiler (S3:137-141) does not set `detect_voicemail`, which defaults to false (contracts 1.10:232), so a transfer that lands in the owner's personal voicemail counts as answered. The overflow only happened because that same person did not pick up (docs/01-product.md:24), so a failed transfer is likely, not rare. This is NOT the known "outcomes only set for transfers" item. It is about transferred calls being hidden as done.
- **Severity:** 4
- **How often:** weekly
- **Smallest fix:** Take `transferred` out of `AUTO_HANDLED`. Show it under "needs you" as "Sent to <name>. Check that they spoke" until a person marks it done. In `compileAgent`, set `detect_voicemail: true` and `on_transfer_no_answer: return_to_assistant`, and add a handoff skill line: when a transfer comes back, take a callback. Keep S3's rule that a callback intent outranks `transferred` (S3:112-115).
- **Effort:** S
- **Planned already?** no
- **Confidence:** High on the code path. Medium on how often transfers fail, which depends on the owner's phone habits and on the Phonic outcomes still marked UNVERIFIED.

### caller-side-03 The caller gets nothing in writing: no confirmation, no reminder, no word when the visit moves
- **Type:** MISSING-USE-CASE
- **Who it hurts:** Every caller who books, and the contractor who pays for missed visits.
- **Scenario:** "I booked by phone but got no text or email. Was it Thursday or Tuesday? I took the day off and nobody came, because they had moved it in their calendar."
- **Evidence:** UC05 requires "Send confirmation through approved channel and record delivery" (docs/15-use-cases.md:32), but no slice delivers it. S4 sends to owners and staff only, in the app and by email, with no SMS (S4:8-13), and its email may carry no caller details (S4:18). The `book` tool collects no caller email (S3:86). S2's move and cancel actions (S2:66-68, :136) have no "tell the customer" step, so a visit the receptionist booked can be moved or cancelled without telling the caller. Caller SMS is P1 (docs/01-product.md:21) and needs consent and registration (docs/07-security.md:6). No plan mentions a reminder the day before.
- **Severity:** 4
- **How often:** daily
- **Smallest fix:** (1) The `book` success line reads back the weekday, full date, time, address and company name, and says how to change it ("call this number"). (2) Add an optional `caller_email` to `book`, and send one plain confirmation through the existing Resend adapter (fixed template, no app link). Recording that delivery meets UC05. (3) In the S2 move and cancel dialogs, add a "Customer has been told" checkbox. When staff move or cancel a visit the receptionist booked, create a "Tell the customer" next step. (4) Lead decision: day-before reminders need SMS, so make the 10DLC registration a pilot item or accept more no-shows. Checking whether a Google Calendar attendee invite would work is optional: `attendees[]` exists (contracts:389), but how Google sends it is not verified.
- **Effort:** M
- **Planned already?** no (UC05 asks for it, but no slice carries it)
- **Confidence:** High.

### caller-side-04 A repeat caller is a stranger: the AI cannot see their visit, job or open callback
- **Type:** MISSING-USE-CASE
- **Who it hurts:** Existing customers: someone moving a visit, someone waiting at home for a late technician, someone chasing a callback that never came, someone with a warranty or invoice question. Also the contractor, who ends up with duplicate visits.
- **Scenario:** "I called to move Thursday's visit. It offered me new times and booked one, so now there are two visits. Then I called to ask where the tech was, and it just said someone would call me back."
- **Evidence:** S3 lists UC02 to UC09 as requirements (S3:3), but its tools are only knowledge, pricing, availability, book, lead and callback (S3:78-94). There is no lookup, reschedule or cancel tool, so UC06 (reschedule or cancel) and UC08 (existing project) have no caller-side path. docs/26-measurement.md:41 puts UC06 in S2 only, which is the portal side. The caller is matched to a contact only after the call (S1-customers.md:54). `book` finds or creates the contact and books, without checking for an open visit on that number (S3:86-90). A caller who rings again about an open callback creates a second callback intent and hears the same promise again.
- **Severity:** 3
- **How often:** daily once live
- **Smallest fix:** Keep identity rules intact (docs/01-product.md:29: caller ID is not proof). (1) Server side, when the caller's number matches a contact with an open visit or open callback, `book` refuses a second visit and returns "I see something already on file for this number. I will have the office call you to change it", then records a callback with topic `existing_job`. (2) At link time, a second callback on the same contact marks the first one "Called again" and raises its urgency. (3) The evaluation scenario "existing customer" (S3:166) asserts no second visit. A real self-service reschedule tool can come later, behind identity checks.
- **Effort:** M
- **Planned already?** no (UC06 and UC08 appear in the S3 header with no tool)
- **Confidence:** High.

### caller-side-05 The AI makes spoken promises that nothing in the system keeps
- **Type:** MISSING-USE-CASE (broken promise)
- **Who it hurts:** Price shoppers, callers whose booking timed out, callers who ring after hours.
- **Scenario:** "It said an estimator would follow up about the discount. Nobody did." / "It said someone would call to confirm my visit. Nobody did." / "I called Saturday night and it said someone would call me back. They called Monday, and the app had shown it overdue all weekend."
- **Evidence:** The pricing tool answers a discount or price-match request with `unavailable` and a line saying "an estimator will follow up" (S3:82-83). Pricing is a read tool and records no callback, and S3:122-123 forbids a lead without consent. The pending `book` line is "Someone will call you to confirm" (S3:89-90), but the only thing that creates a "Call back" next step is a callback intent (S3:63-65). S3 adds the `booking_pending` disposition (S3:113-114), but `triage.ts:21-31` has no case for it and S3 does not say to add one, so a pending call would show neither under "needs you" nor under "handled". If the reconciler later confirms the visit, the caller is still waiting for a call that never comes. A callback is always due "today", whatever the time of the call or the caller's `best_time` (S3:64-65), and nothing on the server decides what timing the AI states.
- **Severity:** 4
- **How often:** daily
- **Smallest fix:** Rule for every tool: any `say` that promises a person will act must come with a write. (1) A pending booking automatically records a callback intent, "Confirm the visit with the customer". (2) The pricing `unavailable` line becomes a question ("Would you like an estimator to call you?"), and a yes is followed by the callback tool. (3) Triage maps `booking_pending` to "needs you". (4) The callback due time is the next opening from `business_hours`, honouring `best_time`. The callback `say` is built on the server from those hours ("We open Monday at 8 am; someone will call you Monday morning").
- **Effort:** S
- **Planned already?** Partly (callbacks exist). The pairing rule, pending follow-up and due-time logic: no.
- **Confidence:** High.

### caller-side-06 Recording refusal, AI disclosure and "delete my data" have no enforced path
- **Type:** MISSING-USE-CASE
- **Who it hurts:** Callers who object to being recorded or who ask for deletion. The contractor's legal exposure in all-party-consent states.
- **Scenario:** "I said don't record me. It kept going." / "Am I talking to a real person?" / "Please delete my recording."
- **Evidence:** `recordingNotice` is nullable (S3:70), and the owner can edit the greeting (S3 P3, "What it says") with no check that it still says "virtual receptionist" (docs/12-agent.md:2, SRS-02). On phone calls, recording cannot be switched off per call. The per-conversation retention override does not apply to phone calls, Standard retention keeps everything indefinitely, and custom retention is Enterprise-only (contracts 1.11:240). docs/07-security.md:5 says to "follow approved no-recording or human fallback", and docs/18-release.md:7 tests "recording refusal", but no plan defines what the AI does. Deletion (UC20) is started only by the owner (docs/15-use-cases.md:26), with no way to record a caller's request.
- **Severity:** 4
- **How often:** weekly to rare
- **Smallest fix:** (1) At compile time, refuse to publish if the greeting lacks the disclosure phrase, or if `recordingNotice` is empty, unless a platform admin records a legal basis. (2) Handoff skill: when the caller refuses recording, offer a transfer, or take only a name and number for a callback, then end the call. (3) A `delete_requested` flag on the call (set from that path or when a caller asks for deletion) puts it in the owner's queue, and later in S6 runs the per-conversation `DELETE /conversations/{id}`.
- **Effort:** S
- **Planned already?** Deletion tooling: S6. Refusal path and disclosure lock: no.
- **Confidence:** Medium-high. Counsel decides the exact consent rules, but the missing behaviour is clear.

### caller-side-07 The receptionist can book a visit outside the service area or the trade
- **Type:** MISSING-USE-CASE
- **Who it hurts:** A caller 60 miles out who takes a morning off for a visit the contractor will cancel.
- **Scenario:** "They booked me, then the owner called to say they don't come out this far."
- **Evidence:** The `book` tool checks the offer, `confirmed`, and contact details only (S3:86-90). It does not check the site ZIP against `serviceArea.zips` or the service against `services[].offered` (S3:70). `availability` takes no address (S3:84). docs/05-booking.md:5 makes service area an appointment-type rule, but S2's `appointment_types` has no area column (S2:36-37). UC05's "Agent checks service eligibility" (docs/15-use-cases.md:32) is left to the model.
- **Severity:** 3
- **How often:** weekly
- **Smallest fix:** When the tenant has ZIPs configured, `book` requires the site ZIP and refuses with "That address is outside the area we cover" plus the approved referral line. A service marked not offered returns `unavailable`. Add both to the tool tests.
- **Effort:** S
- **Planned already?** no
- **Confidence:** High.

### caller-side-08 Spoken times are ambiguous, and the caller has nothing to check them against
- **Type:** FRICTION
- **Who it hurts:** Callers near midnight, callers booking for a parent in another state, callers offered a slot next week.
- **Scenario:** "It said Thursday. I thought it meant this Thursday, but it was next week." / "I asked for tomorrow morning at 11:55 pm and got the day after."
- **Evidence:** A spoken offer is a weekday and time only, for example "Thursday at 9:30 am" (S3:85), while the booking horizon runs up to 30 days (S2:37). The model computes `earliest_date` itself (S3:84), and the plan does not say the prompt carries the current local date and time (`{{system_time}}`, contracts 1.8:215). docs/05-booking.md:5 asks for a caller-confirmed local time zone, but no plan carries it. With no written confirmation (finding 03), the spoken words are all the caller has.
- **Severity:** 3
- **How often:** weekly
- **Smallest fix:** The spoken offer becomes "Thursday, December 17, at 9:30 in the morning", saying "this" or "next" where it helps and naming the tenant time zone. `availability` accepts `when_said` (for example "tomorrow" or "this weekend") and resolves it on the server in the tenant time zone. Add a DST and near-midnight scenario to the tool evaluations.
- **Effort:** S
- **Planned already?** no
- **Confidence:** Medium. It depends on how the model phrases dates, which needs a voice test.

### caller-side-09 There is no decision on callers who do not speak English
- **Type:** MISSING-USE-CASE
- **Who it hurts:** For example, Spanish-speaking homeowners in many US service areas.
- **Scenario:** "I started in Spanish. It answered in English, then I hung up." Or, if multilingual mode is on: "It told me a price in Spanish that was not what the owner charges."
- **Evidence:** `compileAgent` sets the welcome message, prompt, time zone and tools only (S3:137-141). Phonic supports `default_language`, `additional_languages` and `multilingual_mode` (contracts 1.8:215), and the plan never decides on them. The knowledge schema is a single language (S3:68-70). No use case covers it. docs/18-release.md:7 tests accents but not other languages. If the model translates approved facts and prices on the fly, those are no longer approved wording.
- **Severity:** 3
- **How often:** weekly in many markets, rare in others
- **Smallest fix:** A per-tenant setting decided at onboarding. Option A: English only, plus one fixed, approved line in the second language that takes a name and number for a callback, tagged `language: es`. Option B: multilingual mode with an approved translation of greeting, prices and policies. Add one evaluation scenario.
- **Effort:** S (decision and config) to M (translations)
- **Planned already?** no
- **Confidence:** Medium. How often this happens depends on the first tenant's market.

### caller-side-10 Robocalls, sales pitches and suppliers land in "Not sorted yet" and bury real callers
- **Type:** FRICTION
- **Who it hurts:** Real callers whose callbacks sink under junk, and the owner's time.
- **Scenario:** Owner: "Half my 'needs you' list is warranty-extension robocalls and SEO salesmen. I missed the lady who needed a roof tarp."
- **Evidence:** S3's disposition precedence (S3:112-115) never sets `spam`, and nothing else sets it from our records. A call with no tool result stays `unknown`, which triage puts under "Not sorted yet, take a look" (`triage.ts:28-29`, `:55-56`). The discovery skill classifies "vendor" (docs/12-agent.md:4), but no tool records it.
- **Severity:** 2
- **How often:** daily
- **Smallest fix:** Add an optional `caller_kind` (`customer`, `supplier`, `sales`, `wrong_number`, `automated`) to the `lead` and `callback` tools, or add a tiny `not_a_customer` tool, and map it to `spam` or `info_only`. Let the agent end automated calls with the built-in conversation ending.
- **Effort:** S
- **Planned already?** no
- **Confidence:** Medium. How much junk arrives depends on the number's history.

## Keep
1. Prices: no number is ever spoken without an approved, in-date rule, and a discount or price match is never committed (S3:9, :82). Callers are never told a made-up figure.
2. "Booked" means written. A pending visit is described honestly, and a slot taken between offer and acceptance comes back with fresh offers instead of a false yes (S3:26-27, S2:13-15).
3. The AI offers a visit once and accepts "no", and it never makes details the price of a price range (S3:120-123). This respects the caller and protects the brand.
