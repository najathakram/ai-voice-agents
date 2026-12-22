# ADR-q45: Voice booking (the receptionist offers real times and books a visit during a call)

Status: Proposed (2026-12-14). Owner ruling 2026-12-14: build voice booking before launch. Risk class: tenancy and calendar writes.
Fixes the design of wave 2 row L1 in factory/briefs/2026-12-11-s3/decision.md (it named `availability`, `book`, `find_caller_visits`, `slot_offers`; this record cuts that to two tools and no new table).
Drafts that need the owner's approval: docs/agent/receptionist-prompt.v2.draft.md, docs/agent/tools.v1.draft.json. Tests: docs/testing/q45-test-plan.md.

## Context
- The tool runtime exists: `toolRoute` (src/server/tool-handler.ts) gives every `/api/tools/*` route auth, body limits, language, a 4.5 s budget, `tool_calls` idempotency and an always-200 `{status, say, data}` envelope. `authenticateTool` (src/server/tool-auth.ts) takes `Authorization: Bearer <agentId>.<secret>`, compares sha256 digests with `timingSafeEqual` (dummy digest for unknown agents) and returns the tenant from the `tool_credentials` row.
- The booking engine exists: `appointment_hold_service` (service role, `created_by_kind = 'receptionist'`, lead time enforced), `appointment_confirm` (members only: needs `auth.uid()`), `syncVisit` and the 1-minute reconcile job. A visit with a calendar becomes `confirmed` only inside `calendar_sync_record_service`, after Google answers. A visit without a calendar is confirmed at once (our calendar is the record).
- `slotInputFor`/`computeSlots` compute free times from hours, closed days, our visits and Google free/busy; they take any client and filter by `tenant_id` themselves.
- The text and notification triggers already read `to_jsonb(appointments) ->> 'source_conversation_id'`; the column was never added.
- Missing: a service path to confirm, a way to tie a visit to the call that is still in progress, the two routes, the prompt text.

## Decision

### 1. Two tools, nothing else
`check_availability` (read) and `book_visit` (write). Schemas: docs/agent/tools.v1.draft.json.
- `check_availability {visit_type?, date_from?, lang}` returns up to 3 open starts within 14 days of `date_from` (default: now), lead time applied, as `data.slots[] = {start, say}` plus `data.visit_type_id`. With more than one active visit type and none named, it answers `needs_info` with the names. The model never chooses staff; the server does.
- `book_visit {start, caller_name, callback_number?, site_address?, notes?, caller_confirmed, lang}`. The model passes back a `start` it was given; the visit type comes from the server's own record of that offer, not from the model.
- Rejected: `cancel_visit` / `move_visit` / `find_caller_visits` (docs/05 requires identity checks before cancelling or moving; that is a speculative write path. The callback tool covers it). A `slot_offers` table: the offer is already stored in `tool_calls.result` (step 7). Signed offer tokens: they would be more code doing the same job as the stored offer.

### 2. Endpoints and auth: reuse, per-agent secret
- Routes `src/app/api/tools/check_availability/route.ts` and `src/app/api/tools/book_visit/route.ts`, each `toolRoute({...})`. They are already public through the `/api/tools/` prefix (L-002).
- Auth stays as it is: a per-agent static bearer `<agentId>.<secret>`, kept only as a sha256 hash in `tool_credentials` (service role only, rotated by `tool_credential_rotate_service`, older rows revoked), compared in constant time. It does not go in `platform_secrets`: that table holds platform provider keys, and one shared key would let any agent act as any tenant. Phonic sends the header from each tool's `endpoint_headers: {Authorization: "Bearer <agentId>.<secret>"}`, a literal value written by the connect step on that business's own tools (names `<tool>_<12 hex of the agent id>`). A template variable is not used: Phonic drops variables the prompt or greeting does not use (P51).
- Known limit: the secret sits in each of the business's tools' `endpoint_headers` at Phonic, so whoever can read our Phonic org can read it, and Phonic may record those headers with a conversation's tool calls (docs only, unverified). Our side never stores them: ingest drops `endpoint_headers` and `template_variables` at any depth before a webhook body is saved. Mitigation: "Repair connection" (a new secret, every tool rewritten). No signature exists to use instead (contracts 1.6, re-checked 2026-12-14). The first-connection checklist in docs/09-operations.md checks the unverified parts.

### 3. Tenant from the credential, never from the arguments
The tenant is `tool_credentials.tenant_id` for the bearer's agent. `conversation_id` and the caller number come from `call_info`. These are Phonic-reserved names, so the model cannot set them as tool parameters. No model-supplied value is used for a tenant, staff member, visit type id or visit id. Every read and RPC filters on that tenant. A forged `conversation_id` can only reach that tenant's own rows, and only with that tenant's secret.

### 4. No user session: narrow service functions (migration needed)
One forward migration `supabase/migrations/20261214010000_voice_booking.sql`:
- `appointments.source_conversation_id text` (1 to 200 characters) and a unique index on `(tenant_id, source_conversation_id)` limited to live statuses (`held, pending_external, confirmed, reconciliation_required`): at most one live voice visit per call.
- `tool_calls.tool` check and `tool_call_begin_service`'s name list gain `check_availability`, `book_visit` (re-create the function verbatim with the two names added).
- `appointment_hold_voice_service(p_tenant_id, p_conversation_id, p_staff_id, p_appointment_type_id, p_starts_at, p_lead_id, p_site_address, p_notes, p_idempotency_key)`: refuses suspended tenants, looks up the call row of the conversation (if it already exists) and passes it as `source_call_id` to `private.appointment_hold_core(..., 'service', 'receptionist', false)`, then sets `source_conversation_id` in the same sub-block. A `unique_violation` rolls back both and returns `{error: 'already_booked'}`.
- `private.appointment_confirm_core(p_tenant_id, p_id, p_actor uuid, p_actor_kind text)`: the body of 0700's `appointment_confirm` moved without changes, with the actor passed in. `appointment_confirm` is re-created as the same membership wrapper around it, so it behaves as before. `appointment_confirm_voice_service(p_tenant_id, p_conversation_id, p_id)` confirms only a visit with `created_by_kind = 'receptionist'` and that same `source_conversation_id` (anything else is `not_found`).
- `appointment_link_conversation_service(p_tenant_id, p_call_id)`: after the call row exists, it sets `source_call_id` on that conversation's visits where it is null, then calls `private.refresh_call_booking`, so the call shows `booked` / `booking_pending` instead of `lead_captured`. Called from `src/modules/calls/process.ts` right after `link_conversation_artifacts_service`.
- All new public functions are `security definer`, `search_path = ''`, revoked from `public, anon, authenticated` and granted to `service_role` only. `confirm_core` is revoked from everyone. RLS on `appointments` is unchanged: no policy is added, and the column is read through the existing row policies.
Rejected: a scoped JWT that impersonates a member (a forged identity, and audit rows would name a person who did nothing). Calling `appointment_confirm` with the service client (fails with 42501). Duplicating the confirm body (two copies would drift apart).

### 5. "Booked" only after the calendar write
`book_visit` runs: offer check, lead upsert (first, before any wait on a calendar, so a call that ends in a refusal or a budget cut still has a job and a callback path), replay lookup, a fresh free-time check, `hold_voice`, `confirm_voice`, an inline `syncVisit`, then `visitState`. It says `booked` only when `visitState` returns ok with `status = confirmed`: Google recorded, or no calendar at all. Anything else (`pending_external`, `reconciliation_required`, a budget cut) answers `status: pending` with the fixed `booking_pending` line. That line says the request is in, it is not confirmed yet, and someone will call if the time cannot go ahead. It never says "booked" and never promises a text, because caller text consent (L2) is not built. The work keeps running after the response (`after()`). The reconcile job finishes the Google write within about 10 minutes, and after 30 minutes a visit still waiting goes to a person. `toolRoute` gains two optional fields. `pendingLine`: the budget timer and the "begun, not finished" replay use it instead of the generic error line. `enabled`: the booking gate, checked before the idempotency record, so a switched-off tool writes no `tool_calls` row.
Phonic's timeout stays 5000 ms with our 4.5 s budget. The Google calls the voice path makes before writing (free/busy) use a 2000 ms budget (`ResolverOptions.budgetMs`). The insert keeps the engine's 8 s budget and finishes in the background.

### 6. Idempotency, in three layers
1. `toolRoute`: the same params give the same `request_key`, so the stored answer is replayed and an unfinished one answers `pending`.
2. Hold key `v1:` + sha256(tenant | conversation | type | start). Before choosing staff, the run looks the key up (tenant-filtered) and, if a visit exists, goes straight to confirm (confirm replays are no-ops). `hold_core` also replays on the key.
3. The live-per-conversation unique index: a second, different start on the same call is refused with `already_booked`. A retry after Phonic cancels the call (caller speech) lands on layers 1 and 2.

### 7. Caller intent: said aloud, attested, checked
- Prompt: read back day, time, name and address (if on site), get a clear yes, then call `book_visit` with `caller_confirmed: true`. `require_speech_before_tool_call` stays at its default (true).
- Server: `caller_confirmed !== true` gives `needs_info` with no write. `start` must appear in a `check_availability` answer (`tool_calls`, same tenant and conversation, `status = ok`, within 30 minutes), otherwise `not_offered` with no write. The time must still be free right now (hours, lead time, our visits, Google free/busy). The database refuses overlaps again inside the hold. A name is required, and a number: the caller id decides which customer the job belongs to; a spoken number is stored only as the callback and stands in when the caller id is withheld (the same rule as the lead tool, so a spoken number can never file the visit under another customer).
- Limit: the server cannot hear the caller say yes. `caller_confirmed` is the model's claim, bounded by the checks above. The post-call transcript audit is L5 (evals). This is stated, not hidden.

### 8. Failure modes
| Case | Answer | Writes |
|---|---|---|
| Unknown, revoked or malformed bearer | empty 401 (existing) | none |
| Booking not approved (gate off) | `unavailable`, `fallback` line | none |
| No active visit type / no staff for it | `unavailable`, `fallback` | none |
| No open time in 14 days | `unavailable` `no_slots` | none |
| Google free/busy unreadable or over 2 s (offer or recheck) | `unavailable` `calendar_unavailable`, `fallback` (no times offered from our records alone) | none on the offer; the job only on the recheck |
| Person has no calendar connected | normal; confirm is immediate; `booked` | visit |
| Start not offered on this call / offer older than 30 min | `needs_info` `not_offered`, `confirm_first`-style line asking to check times again | none |
| Slot taken between offer and book (our DB or Google) | `unavailable` `slot_taken`, `slot_gone` line; prompt checks again | the job only |
| Second booking on the same call | `unavailable` `already_booked` | none |
| Google write slow (budget) | `pending`, `booking_pending` | visit `pending_external`; job finishes it |
| Free/busy recheck slow (request budget cut), then refuses (`slot_taken` or `calendar_unavailable`) | `pending`, `booking_pending` (already sent) | the job only, written before the recheck, so the owner sees a lead to call back |
| Google refuses the event (`failed`) | `error`, `error` line (offers callback) | visit `failed`, shown to the owner by the existing card |
| Process dies between hold and confirm | caller heard `pending`; the hold expires in 15 min; the lead row exists, so the call is `lead_captured` for the owner | lead only |
| DB error anywhere | `error` line | none or the visit as the DB left it |

## Provider points that are UNVERIFIED (re-checked 2026-12-14 on webhook_tools and how_tools_execute)
Verified: POST body = params at the root plus `call_info {conversation_id, from_phone_number?, to_phone_number?}` (only on Phonic infrastructure). No signature; auth is `endpoint_headers` with `{{template_variables}}`. `endpoint_timeout_ms` defaults to 5000 (range 1000 to 180000). The response body goes into the agent's context, cut at 16,000 characters. Sync: the agent is silent until the tool returns. Async needs `wait_for_response`. `require_speech_before_tool_call` defaults to true. Caller speech cancels a sync call unless `uninterruptible` is set.
UNVERIFIED (do not rely on them; the design covers each):
- U1 Whether Phonic retries a tool call (on timeout, 5xx or cancel). Covered: three idempotency layers.
- U2 What the agent does with a non-2xx, a timeout or a non-JSON body. Covered: we always answer 200 JSON inside 4.5 s; a 401 is a setup fault and is tested in staging (G4).
- U3 Whether a cancelled sync call aborts our HTTP request. Covered: the work continues server-side; the retry replays.
- U4 Whether `can_run_during_user_speech` is accepted on `custom_webhook` (the flag-by-type table was not readable). Not sent. Since Q154 `uninterruptible` IS sent on every tool (the Phonic 0.33.12 request types allow it on a sync `custom_webhook`; not yet tried live): true for each tool that does something, `book_visit` included, false for the look-ups (knowledge, pricing, check_availability). `require_speech_before_tool_call` is sent too: false for emergency, decline_recording and lead.
- U5 Whether `twilio_call_sid` appears in tool `call_info`. Not used.
- U6 How array-form `boolean` parameters show up in the body (true/false JSON, or a string). Covered: the server accepts only JSON `true`. A string `"true"` is refused as `needs_info`, and G4 checks it on staging.

## Owner gates (nothing goes live without them)
- G1 The owner approves docs/agent/receptionist-prompt.v2.draft.md and docs/agent/tools.v1.draft.json. The lead then fills `BOOKING_REVIEW` (name, date, sha256 of `bookingCanonical()`) in a lead commit, as with `SPANISH_REVIEW`. Until then `bookingApproved()` is false: compile emits the old booking skill and no booking tools, and both routes answer `unavailable`. One exported gate checked on every path (L-051).
- G2 The owner approves the new agent release (`agent_release_approve`). The Phonic agent and tool update is done by hand (L4 is BLK-02), on staging first (owner answers 2026-12-14).
- G3 A staging test call against a test Google calendar with synthetic data. No live routing change and no production push without release sign-off (docs/18).
- G4 A staging check of U2 and U6 (bad bearer, slow answer, boolean wire shape), recorded in docs/contracts/provider-contracts.md 1.6.
- Spanish stays off. The new `es` lines are drafts and join `spanishCanonical()`, so the Spanish review covers them.

## Consequences
- Contract files that "builders never edit" change in a Commit 0 under this record: `receptionist/types.ts` (`TOOL_NAMES`, `TOOL_REASONS`, `SERVICE_RPC`) and `receptionist/fixed-lines.ts` (the booking lines, `MONTH_NAMES`, `spanishCanonical`). Compile snapshots and the fixed-lines sha change once.
- Residual risk, accepted and documented in docs/05: someone adds a Google event between our free/busy check and our insert.
- `slotInputFor` reads free/busy one person at a time. With 3 or more people on the 2 s budget, a check can reach the 4.5 s cut and answer `pending`. That is acceptable at launch (one customer, small team); parallel reads are a board item, not this change.
