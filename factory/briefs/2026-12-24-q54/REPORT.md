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
- If book_visit runs past the 4.5 s budget, the caller hears "pending" but the stored answer still carries the question mark.
  A retry replays the question; a text_consent call made without that retry would be accepted.
- A connected business needs the connect repair to get the new tool before a release with booking on can publish
  (publish answers tool_missing otherwise).
- Not done: code map and factory/CURRENT.md (builder may not edit .claude/). BOOKING_REVIEW stays null.
