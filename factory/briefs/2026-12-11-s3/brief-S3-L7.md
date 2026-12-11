role: builder
Item S3-L7 (live transfer to ONE approved number), decisions `factory/briefs/2026-12-11-s3/decision.md` and the pricing panel's `factory/briefs/2026-12-11-pricing/decision.md` (product-build worktree; section "Decision" item 4 and "Transfer (S3 row L7)" tests, copied below). Runs AFTER S3-A and S3-C are in the tree (it edits their outputs in a sequential step, never concurrently). Sonnet, effort medium. About 4 h.

Rules (pricing decision item 4, binding):
- Destination: a fixed E.164 number only, never `phone_number: null` (CLAUDE.md:11: never transfer to an arbitrary number).
- Call settings: bridged, `keep_listening: true`, `use_agent_phone_number: true`, `detect_voicemail: true`, on no answer `return_to_assistant`; never `keep_retrying` (provider-contracts.md:231-234).
- One validator in `src/modules/receptionist/transfer.ts`, used at destination save AND at compile: rejects anything not E.164, any number in `phone_numbers` (every tenant: all oiee numbers) and the tenant's forwarded business line (`phone_numbers.public_number` of that tenant).
- A follow-up on every transfer: a call with a transfer attempt or a `conversation.transferred` event gets `follow_up_status = needs_action` and `follow_up_need = 'transfer_check'` until a person closes it.
- Loop alert at ingest: a call whose caller number is any number in `phone_numbers` writes one `audit_log` row, action `call.loop_suspected` (platform scope; S4 delivers alerts later).
- Wording: "transfer you", never "warm" and never "connected".
- The transfer tool entry is compiled now but the config is never pushed (L4, BLK-02). Live use only after a real test call covering busy, no answer, voicemail and reject.

Files (only these):
- `factory/contract-register.csv`: add `built_in_transfer_to_phone_number` and its fields with `docs/contracts/provider-contracts.md:231-235` BEFORE coding (follow the file's existing columns).
- `src/modules/receptionist/transfer.ts` (new): `validateTransferDestination(e164, ourNumbers, tenantPublicNumbers)` pure, and `transferToolConfig(dest)` returning the exact Phonic tool fields.
- `src/modules/receptionist/compile.ts`: add the transfer tool from the tenant's ONE active approved destination (if any) through `transferToolConfig`, after validating; an invalid destination compiles no transfer tool and records the reason in the release output.
- `supabase/migrations/20261212010100_transfer.sql` (new): `calls.follow_up_need text` (null or one of `callback`, `lead`, `booking_pending`, `failed`, `transfer_check`); replace `transfer_destination_save` and `transfer_destination_set_active` so the same rules hold in SQL (E.164, not in any tenant's `phone_numbers`, at most ONE active destination per tenant); `private` helper used by ingest for the follow-up and the loop audit row.
- `src/modules/calls/process.ts`: after `link_conversation_artifacts_service`, call the ingest helper (or extend via the new SQL helper) so transfer calls get the follow-up and DID callers the audit row.
- Tests: `tests/unit/transfer-destination.test.ts`, `tests/unit/calls-transfer-followup.test.ts` (pure rule function if you extract one), `tests/integration/calls-loop-alert.test.ts`, and add the transfer cases to `supabase/tests/database/009_receptionist.test.sql` only in a new pgTAP file `supabase/tests/database/010_transfer.test.sql`.

Failing tests (pricing decision lines 138-142):
- `tests/unit/transfer-destination.test.ts` :: "a destination equal to any oiee DID (any tenant) or the tenant's forwarded business number is rejected at save and at compile" :: accepted -> rejected.
- `tests/unit/transfer-destination.test.ts` :: "compiled transfer tool has a fixed E.164, keep_listening true, use_agent_phone_number true, detect_voicemail true, no keep_retrying" :: n/a -> exact params.
- `tests/unit/calls-transfer-followup.test.ts` :: "a call with a transfer attempt or conversation.transferred and no outcome gets needs_action transfer_check" :: 0 open follow-ups -> 1.
- `tests/integration/calls-loop-alert.test.ts` :: "an inbound call whose caller number is an oiee DID raises one platform alert" :: 0 alerts -> 1.
- `010_transfer.test.sql` :: "second active destination is refused"; "destination equal to another tenant's phone_numbers is refused".

Locally only lint, typecheck and these unit tests. Do not change the design; a blocker goes to the lead.
