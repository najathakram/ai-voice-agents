# Brief: Q54 callers get the booking confirmation text (owner decision D1)

PHASE: Build · Model and effort: Sonnet, high (caller consent and a migration)
Worktree: C:\ClaudeCode\ai-voice-agents\.claude\worktrees\t-q54, branch task/q54. No local database is running: do not start Docker. pgTAP and integration tests are written here and run in CI.

1. Goal. After a visit is really booked on a call, the receptionist asks the fixed question "Can <business> text you about this visit...", records the caller's yes or no, and a yes queues the confirmation text that already exists. English only for now. Everything stays dark: booking is not approved (`BOOKING_REVIEW` null) and no business has a ready text sender.

2. Reuse, do not rebuild.
- `public.text_consent_record_service(p_tenant_id, p_provider_conversation_id, p_phone_e164, p_granted, p_language, p_script_version) returns jsonb` ({"id","created"} or {"error"}): append only, idempotent against the LAST row, and a yes queues the confirmation. `public.caller_text_promise_allowed(p_tenant_id, p_phone_e164) returns boolean`. Both in 20261212020200_texts.sql, service role only, nothing calls them today.
- `consentQuestion`, `CONSENT_SCRIPT_VERSION` in src/modules/texts/consent-script.ts. The question's words do not change.
- `toolRoute` (src/server/tool-handler.ts, unchanged), with the pattern of src/app/api/tools/decline_recording/route.ts, and the "was it offered on this call" read in `offeredType` (src/modules/scheduling/voice.ts).

3. Design.
a. Migration `supabase/migrations/20261224000000_q54_text_consent_tool.sql`: only the `tool_calls_tool_check` list and `tool_call_begin_service` gain `text_consent`. Copy the newest body (20261221100000_q88_recording_refusal.sql) unchanged otherwise.
b. `TOOL_NAMES` gains `text_consent`; `SERVICE_RPC` gains `textConsentRecord` and `textPromiseAllowed`; `providerPrompt` in tool-names.ts renames `text_consent` too.
c. book_visit: only when the outcome is `booked`, the call is in English and the caller id is known, and `caller_text_promise_allowed` is true, `say` is the booked line, a space, then the consent question (business = tenants.name, last 4 digits of the caller id), and `data.text_consent = CONSENT_SCRIPT_VERSION`. Start the two reads BEFORE `bookOffered` and await them after it, each cut at 1.5 s, so they add no time. Any failure means no question, never a changed booking answer. Never start them when `caller_confirmed` is not true.
d. New route src/app/api/tools/text_consent/route.ts, `enabled: bookingApproved`. Parameter `agreed` as `z.unknown().optional()`: only JSON true is a yes, everything else is recorded as a no. The number is always the caller id, never one the caller or the model says. It records only when a `book_visit` row of THIS tenant and conversation, status ok, carries `data.text_consent` (record that script version); otherwise status `unavailable`, nothing written. Language `en`. An rpc error or an {"error"} answer is status `error`. Use `notSaved` (console.error with ids only) because then the write runs every time: without it yes, no, yes, no would replay a stored answer and leave the wrong last word.
e. Spoken answers: yes "Great, thanks."; no "No problem, we won't text you." They live in consent-script.ts, NOT in `FIXED_LINES`: a new fixed line changes the hash that guards stored releases and would block republishing them.
f. Tool definition in `bookingToolDefinitions`, third, emitted only while booking is approved: name text_consent, description "Record the caller's answer to the text message question. Call it only after book_visit asked that question. Say the answer exactly.", flag `agreed` (required) "True only if the caller clearly said yes. False for no, silence or an unclear answer." Add it to QUIET_TOOLS (a save needs no announcement).
g. `SKILL_BOOKING_V2`, last line: replace "Never promise a text message." with "If the book_visit answer asks about text messages, wait for the caller's reply, then call text_consent. Never offer or promise a text message yourself."
h. `bookingCanonical()` also covers the question template and the two spoken answers, so the owner's approval covers them.
i. docs/agent/receptionist-prompt.v2.draft.md and tools.v1.draft.json follow g and f, with the status line saying what changed (2026-12-24, Q54), still waiting for the owner. Never fill `BOOKING_REVIEW`.

4. Rules. The prompt compiled while booking is off must stay byte-identical (keep an assertion for it). No phone number, name or business text in a log. No en or em dashes in any words. Smallest complete change.

5. Tests first, seen failing where they can run here.
- unit, new tests/unit/text-consent.test.ts (real route and wrapper over a fake database, like decline-recording.test.ts): true records a yes with the caller id, version and en; false, "true", 1 and missing record a no; no question asked on this call, or caller id withheld: nothing recorded; booking gate off: nothing recorded; rpc error and {"error"}: status error, no thanks said; yes, no, yes, no records four times with the last one a no.
- unit, book_visit: question asked only on booked; not on pending, refused, Spanish, withheld caller id, promise false, a read that errors, throws or hangs; in all of those the booking answer is as before.
- unit: extend compile, tool-names, phonic-tool-contract, connect-agent and any other test that lists tools. Do not loosen an assertion; update exact lists to the new exact list.
- integration, extend tests/integration/voice-booking.test.ts: with a ready synthetic sender, offer, book, question in `say`, agreed true gives one granted text_consents row and one waiting caller_confirmation for the caller id; agreed false gives none; another tenant's credential with this conversation id records nothing. Also tests/integration/connect-agent.test.ts tool list.
- pgTAP, new supabase/tests/database/059_q54_text_consent_tool.test.sql: text_consent accepted by begin, `nope` still refused, still service role only.

6. Run in the foreground: `corepack pnpm test:changed`, `corepack pnpm typecheck`, `corepack pnpm lint`. Run lint and typecheck at the same time as the tests.
7. Never: commit, stash, push, switch branches, edit `.claude/`, edit an existing migration, weaken a test.
8. Report to factory/briefs/2026-12-24-q54/REPORT.md and hand back at most 250 words: failing assertions seen first, gates with counts and exit codes, changed files, anything not done.
