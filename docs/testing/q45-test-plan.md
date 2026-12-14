# Q45 test plan: voice booking (failing first)

Decision: docs/adr/ADR-q45-voice-booking.md. Every test below is written first and seen to fail on main 8f9dd3a (L-066). No live provider calls, no keys: Google is `tests/support/fake-calendar.ts`, Phonic is the recorded payload shape. Synthetic tenants and 555-01xx numbers only. Assert only on this file's own rows (L-008, L-026). New SQL is applied and run once before review (L-044).

## A. pgTAP: supabase/tests/database/035_q45_voice_booking.test.sql
1. `appointments.source_conversation_id` exists, and its length check refuses '' and 201 characters.
2. Grants: `appointment_hold_voice_service`, `appointment_confirm_voice_service` and `appointment_link_conversation_service` are executable by `service_role` only (not anon, not authenticated); `private.appointment_confirm_core` is executable by none of the three.
3. `hold_voice` sets `source_conversation_id`, `created_by_kind = 'receptionist'` and status `held`, and enforces lead time (a start inside lead time gives `too_soon`).
4. `hold_voice` with the same key and the same staff, type and start replays (`replayed: true`, one row).
5. `hold_voice` with a second, different start on the same conversation returns `already_booked`. Row count unchanged; the second hold is rolled back too.
6. After the first visit is cancelled, a new hold on the same conversation succeeds (the index covers live statuses only).
7. Suspended tenant: `hold_voice` returns `not_found`.
8. `confirm_voice` with no calendar gives `confirmed`. With a connected calendar it gives `pending_external` and `needs_external: true`.
9. `confirm_voice` refuses (`not_found`) a visit from another conversation, a visit created by a user (`created_by_kind = 'user'`), and a visit from another tenant (cross-tenant attempt, L-062).
10. `appointment_confirm` (member) is unchanged: member gives confirmed, non-member gives not_found, anon gives 42501 (re-run of the 005 cases against the wrapper).
11. `tool_call_begin_service` accepts `check_availability` and `book_visit` and still refuses `nope`.
12. `appointment_link_conversation_service`: a confirmed voice visit plus its call row gives `source_call_id` set and `calls.disposition = 'booked'` (over `lead_captured`). A `pending_external` one gives `booking_pending`. A second run changes nothing.

## B. Unit (vitest --project unit)
- `tests/unit/compile.test.ts` (extend): with `BOOKING_REVIEW` empty, no `check_availability` or `book_visit` tool and the v1 booking skill. With the review filled and the hash matching, both tools, deep-equal to `docs/agent/tools.v1.draft.json` `.tools`, and the v2 skill. With the review filled but the text changed by one character, the gate is off again.
- `tests/unit/booking-prompt-doc.test.ts`: the text between the `SKILL_BOOKING_V2` markers in docs/agent/receptionist-prompt.v2.draft.md equals `SKILL_BOOKING_V2` byte for byte, and has no en or em dash.
- `tests/unit/fixed-lines.test.ts` (extend): the booking keys exist in en and es; `spanishCanonical()` includes `MONTH_NAMES.es`; no dashes.
- `tests/unit/receptionist-say.test.ts` (extend): `slotSay("2026-12-16T14:00:00Z", "America/New_York", "en")` gives "Wednesday, December 16 at 9 am". A DST edge (2026-11-01, 1:30 local) is spoken in the local time.
- `tests/unit/tool-handler.test.ts` (extend): a slow `run` with `pendingLine: "booking_pending"` answers `{status: "pending", say: <booking_pending en>}` at the budget. A "begun, not finished" replay says the same. Without `pendingLine` the behaviour is unchanged.

## C. Contract: tests/unit/phonic-tool-contract.test.ts
- New fixture `tests/fixtures/contracts/phonic/tool-request-post.json` with `_source.urls` = docs.phonic.ai/docs/build/tools/webhook_tools and the contracts 1.6 fixture, and `_source.version` = "seen 2026-12-14". Payload: params at the root, `call_info {conversation_id, from_phone_number, to_phone_number}`.
- Its `call_info` parses with `CallInfoSchema`. Adding `call_info.twilio_call_sid` still parses (U5).
- Reserved names: no booking parameter is in compile's reserved-name list.
- `caller_confirmed` variants: JSON `true` passes the server check; `"true"`, `false`, missing and `1` give `needs_info` with no write (U6).

## D. Integration (vitest --project integration; local Supabase)
File `tests/integration/voice-booking.test.ts`. The routes go through the real handlers (auth, idempotency). The engine cases drive `src/modules/scheduling/voice.ts` with `fake-calendar` through `scheduling-world.ts`. `BOOKING_REVIEW` is filled for the file and restored after each test, as tools.test.ts does with `SPANISH_REVIEW`.
1. Auth: no bearer, a wrong secret, a revoked key, or another tenant's agent id with this tenant's secret gives 401 and no `tool_calls` row.
2. Gate off: both routes answer `unavailable` with the `fallback` line and nothing is written (L-051).
3. Offer: hours Mon to Fri 9 to 5, one type, lead time 24 h. Answers up to 3 starts, all after lead time, none on a closed date, none over an existing visit or a fake-calendar busy block; `say` is the fixed line.
4. Two active types and no `visit_type`: `needs_info` with both names. A wrong name gives the same.
5. Free/busy times out (fake delay over 2 s) or fails: `unavailable` `calendar_unavailable`, no slots offered.
6. Happy path, no calendar: offer, then book with `caller_confirmed` true. The answer is `ok` with the `booked` line; the visit is `confirmed`, `created_by_kind = receptionist`, `source_conversation_id` set, and the lead holds the name.
7. Happy path, with a calendar: the fake insert answers. The answer is `ok` `booked`, the visit is `confirmed` and synced, and the fake calendar holds one event with the visit's event id.
8. Google slow: the fake insert waits past the budget. The answer is `pending` with the `booking_pending` line and contains no "booked". After the background work finishes and one reconcile run, the visit is `confirmed` and there is exactly one event.
9. Google down (`unavailable` on insert): the answer is `pending`. The visit is `pending_external`; after the fake recovers, the job confirms it.
10. Google refuses (`failed`): the answer is `error` and the visit is `failed`. The word "booked" is never said.
11. Not offered: a `start` never offered on this conversation, or offered on another conversation, or offered 31 minutes ago, gives `needs_info` and no visit.
12. `caller_confirmed` false or missing gives `needs_info` `confirm_first` and no visit, no lead write.
13. Slot taken mid-call: offer, then another visit (member hold) takes that start, then book. Gives `unavailable` `slot_taken` with the `slot_gone` line and no second visit. Same when a fake-calendar busy block appears after the offer.
14. Idempotency: the same body sent twice in parallel gives one visit and one event, and both answers equal. Same body again after it finished gives the stored answer. A different `caller_name` spelling with the same `start` gives the same visit (key layer 2).
15. Second booking on one call: book A, then book a different offered start B. Gives `unavailable` `already_booked`; still one live visit.
16. Cross-tenant: tenant B's credential with tenant A's `conversation_id` and a start offered to A gives `needs_info` `not_offered`. A's rows are untouched.
17. No caller id and no `callback_number` gives `need_number` and no visit.
18. Logs: a spy on console shows no phone number, name, address or bearer from any case above.
19. Link: after case 6, the post-call path (`applyPhonicEvent` with the ended fixture for that conversation) sets `source_call_id` and the call disposition `booked`.

## E. Commands (all must exit 0; record each exit code in the PR)
```
pnpm db:reset
pnpm test:rls
pnpm test -- compile fixed-lines receptionist-say tool-handler booking-prompt-doc phonic-tool-contract
pnpm test:integration -- voice-booking tools scheduling
pnpm lint && pnpm typecheck && pnpm build && pnpm check:docs && pnpm check:migrations && pnpm check:tamper
```
Regression floor: the existing `tools.test.ts`, every `scheduling-*.test.ts`, pgTAP 005 and 009 pass unchanged (the confirm core extraction must be behaviour-neutral).
