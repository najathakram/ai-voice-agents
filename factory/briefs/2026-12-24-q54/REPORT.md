# Q54 build report (branch task/q54, not committed)

## Seen failing first
7 assertions (compile: text_consent speech flags, three tools equal to the draft, its parameters; connect-agent: last tool x2;
phonic-tool-contract: tool list; tool-names: prompt names text_consent). The new tests/unit/text-consent.test.ts failed only at
import (no route yet), so its assertions were not seen failing one by one.

## Gates
- `corepack pnpm test:changed`: 37 files, 1004 tests, exit 0
- `corepack pnpm test` (all unit): 193 files, 3172 tests
- `corepack pnpm typecheck`: exit 0. `corepack pnpm lint`: exit 0
- `corepack pnpm check:migrations`: 0 changed migrations
- Not run (no local database): integration tests and pgTAP 059. CI must run them.

## Changed
- New: src/app/api/tools/text_consent/route.ts, supabase/migrations/20261224000000_q54_text_consent_tool.sql,
  supabase/tests/database/059_q54_text_consent_tool.test.sql, tests/unit/text-consent.test.ts
- src: book_visit/route.ts, receptionist/{compile,skills,tool-names,types}.ts, texts/consent-script.ts
- docs: agent/receptionist-prompt.v2.draft.md, agent/tools.v1.draft.json, 12-agent.md (one line, not in the brief)
- tests: unit compile, connect-agent, phonic-tool-contract, tool-names; integration connect-agent, voice-booking

## To check
- Lead, after the build: the prompt size limit was put back to 6907 characters and 1275 words; the instruction to wait and then
  call the tool moved from the skill (brief 3g) into the tool description (3f).
- If book_visit runs past the 4.5 s budget, the caller hears "pending". The row is still stored `ok` with the question
  mark, but text_consent only reads rows with duration_ms under the budget, so it answers `unavailable` and records
  nothing. A retry that replays the stored answer does say the question; a yes or no to that replay is also refused.
- A connected business needs the connect repair to get the new tool before a release with booking on can publish
  (publish answers tool_missing otherwise).
- Not done: code map and factory/CURRENT.md (builder may not edit .claude/). BOOKING_REVIEW stays null.

## Review 1 fixes (at 6d055c91)
- text_consent: `.lt("duration_ms", TOOL_BUDGET_MS)`; a failed "no" is saved once more (own 1 s limit), a yes is not.
- book_visit: waits at most 200 ms for the question after the booking answers. The read keeps its own 1.5 s abort.
- skills.ts, compile.ts: comments only.

Seen failing first (12 of 45 in tests/unit/text-consent.test.ts):
- hung read, both tables: `expected 1507 to be less than 1000`, `expected 1502 to be less than 1000`
- duration_ms 4500, 5000, null: expected `status: 'unavailable'`, received `status: 'ok'`, say "Great, thanks."
- "no" failing once (error, throw, hang, {"error"}): expected `status: 'ok'`, received `status: 'error'`
- "no" failing twice (error, throw, {"error"}): `expected [ { …(2) } ] to have a length of 2 but got 1`

After the fix, run together: `corepack pnpm test:changed` 16 files, 375 tests, exit 0; `corepack pnpm typecheck` exit 0;
`corepack pnpm lint` exit 0. Not run: the new integration case in voice-booking (no local database; CI runs it).
