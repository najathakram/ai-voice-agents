# Slice S3: Receptionist (approved facts, prices, the tools the voice agent calls, agent releases)

Requirements: SRS-02 to SRS-08, SRS-18, UC02 to UC09, UC14, UC17, docs/04-integrations.md (our tool endpoints),
docs/12-agent.md, docs/14-sds.md "Tool security", docs/contracts/provider-contracts.md sections 1.6 to 1.10.
Read `RULES.md` first. Packages: P1 database and tool endpoints, P2 runtime compiler and Phonic admin adapter,
P3 screens, P4 browser tests, tool-level evaluations, notes. Do only the package you were given.

## Decisions (do not change)
- **The receptionist only says approved facts.** Tools read PUBLISHED knowledge and APPROVED, in-date price rules.
  Drafts are never served. No language model runs on our server; lookups are deterministic.
- **Two kinds of release.** (1) Business facts and prices: the owner edits a draft and publishes it. (2) The agent
  configuration sent to Phonic (prompt, greeting, tool list): compiled from templates plus the published facts, stored
  as a release, and pushed to Phonic only by a platform admin (screen arrives in S6) and only when `PHONIC_API_KEY`
  exists. Until then the screen says "Not connected yet".
- **Tool calls are authenticated with a per-agent secret**, sent by Phonic as `Authorization: Bearer <agentId>.<secret>`
  (`endpoint_headers`, contracts 1.6). We store only a SHA-256 hash. The tenant comes from the agent row, never from
  the body or the caller's number. Compare in constant time. A wrong or missing secret gets 401 and nothing else.
- **Handled outcomes return HTTP 200** with `{ status, say, data }` because the agent's reaction to non-2xx is not
  documented. `status` is one of `ok`, `unavailable`, `needs_info`, `pending`, `error`. `say` is one short sentence the
  agent can speak; it never contains an internal error, an id or a secret.
- **Every write tool is idempotent** on `(tenant, conversation_id, tool, request_key)`; a repeat returns the first result.
- **Mid-call writes are keyed by the provider conversation id** because the call row does not exist until the call
  ends. When the call is ingested, they are attached to it.
- **Slot offers are short codes stored on our side** (for example `K7Q2`), not long signed tokens, so the agent can
  repeat them reliably. An offer belongs to one conversation and expires after 10 minutes.
- **Booking needs `confirmed: true`** from the tool call and a live offer. The answer states the ACTUAL result:
  booked, not confirmed yet, or taken (with fresh offers).
- **Transfers** use Phonic's built-in transfer tool with a number from the approved list, fixed at release time. A
  destination equal to any number in `phone_numbers` for the tenant is refused (no forwarding loops).

## P1: database and tool endpoints

### Migration `supabase/migrations/20261209000600_receptionist.sql`
- `knowledge_versions`: `version` (unique per tenant), `status` (`draft`, `published`, `archived`), `content jsonb`
  (validated shape, see types), `created_by`, `published_by`, `published_at`. At most one `draft` and one `published`
  per tenant (partial unique indexes).
- `pricing_rules`: `service_key` (slug), `label`, `unit` (`job`, `visit`, `hour`, `sq_ft`, `linear_ft`), `min_cents`,
  `max_cents` (integers, `min <= max`), `assumptions text` (max 400), `valid_from`, `valid_to`, `status` (`draft`,
  `approved`, `retired`), `approved_by`, `approved_at`.
- `phone_numbers`: `public_number`, `forwarding_did`, `carrier` (max 60), `provider_number_id`, `note`.
- `transfer_destinations`: `label`, `phone_e164`, `active`.
- `tool_credentials`: `agent_id`, `secret_hash`, `created_by`, `revoked_at`. Service role only for reads of the hash;
  members see only that a key exists and when it was made.
- `tool_calls`: `provider_conversation_id`, `tool`, `request_key`, `result_status`, `result jsonb` (the stored answer,
  ids and enums and the `say` sentence only), unique `(tenant_id, provider_conversation_id, tool, request_key)`.
- `slot_offers`: `code` (4 chars from an unambiguous alphabet), `provider_conversation_id`, `staff_id`,
  `appointment_type_id`, `starts_at`, `expires_at`, `used_at`. Unique `(tenant_id, provider_conversation_id, code)`.
- `conversation_intents`: `provider_conversation_id`, `kind` (`callback`), `reason` (max 300), `best_time` (max 100),
  `call_id` (nullable, set at ingest).
- `agent_releases`: `agent_id`, `version`, `knowledge_version_id`, `config jsonb`, `status` (`draft`, `approved`,
  `published`, `superseded`, `failed`), `approved_by`, `published_at`, `provider_version_number`.
- `leads` and `appointments`: add `source_conversation_id text` (indexed with tenant).

Functions (pattern as in RULES):
- Members with lead roles: `knowledge_draft_save(p_tenant_id, p_content)` (creates the draft from the published
  version if none), `knowledge_draft_discard`, `pricing_rule_save`, `pricing_rule_retire`, `transfer_destination_save`
  / `_set_active`, `phone_number_save`. Owner only: `knowledge_publish(p_tenant_id)` (draft becomes published, old
  published becomes archived), `knowledge_restore(p_tenant_id, p_version)` (copies an old version into a new draft),
  `pricing_rule_approve`, `tool_credential_rotate_service` is service role (the action checks owner first, generates
  the secret in Node with `crypto.randomBytes(32)`, stores the hash, returns the secret ONCE).
- Service role: `tool_call_begin_service` / `tool_call_finish_service` (idempotency record), `slot_offers_create_service`,
  `slot_offer_take_service`, `lead_upsert_for_conversation_service`, `callback_request_service`,
  `link_conversation_artifacts_service(p_tenant_id, p_call_id)` (attach leads, appointments and intents with that
  conversation id to the call; a callback intent sets the call's follow-up to `needs_action` and, when the linked job
  has no next step, sets "Call back" due today). Call it from `process.ts` right after `link_call_contact`.

### Module `src/modules/receptionist/` and `src/modules/pricing/`
- `types.ts`: Zod schema of knowledge content: `companyName`, `greeting`, `recordingNotice` (nullable), `about`,
  `services[] { key, name, description, offered }`, `serviceArea { summary, zips[] }`, `faqs[] { question, answer }`,
  `policies[] { topic, text }`, `emergency { script, escalateTo }`, `neverSay[]`. Length limits on every string.
- `lookup.ts` (pure): `findFacts(content, topic, query)` scores by normalised word overlap and returns at most three
  facts, or none. `evaluatePrice(rules, serviceKey, quantity, today)` returns `{ minCents, maxCents, unit,
  assumptions }` or `unavailable` (no rule, not approved, out of date, quantity out of bounds). Integer cents only.
- `queries.ts`, `actions.ts` for the screens.
- `src/server/tool-auth.ts`: parse the bearer, look up the credential with the service client, constant-time compare,
  return `{ tenantId, agentId }`. `src/server/tool-handler.ts`: shared wrapper (auth, Zod, idempotency record, a
  4.5 second overall budget, uniform answers, no payload logging).
- Routes `src/app/api/tools/{knowledge,pricing,availability,book,lead,callback}/route.ts`, POST only. Body: tool
  parameters at the root plus `call_info { conversation_id, from_phone_number?, to_phone_number? }` (contracts 1.6).
  - `knowledge`: `{ topic: services | area | hours | policies | faq | about, question }`. Hours come from
    `business_hours` and `closed_dates`.
  - `pricing`: `{ service_key, quantity? }`. Never returns a number without an approved rule. A request for a discount
    or price match is `unavailable` with a `say` that an estimator will follow up.
  - `availability`: `{ visit_type?, earliest_date?, part_of_day? }` returns up to three offers `{ code, spoken }`
    ("Thursday at 9:30 am") built with `nextFreeSlots` from S2 with lead time applied.
  - `book`: `{ offer_code, confirmed, caller_name?, callback_number?, site_address? }`. Refuses unless `confirmed` is
    true. Finds or creates the contact (caller number unless withheld, else `callback_number`, else `needs_info`),
    upserts the job for the conversation, takes the offer, `appointment_hold_service`, then `bookVisit` with a
    3 second provider budget. Answers `ok` (booked, with the spoken time), `pending` ("I have put the request in but
    I cannot confirm it yet. Someone will call you to confirm."), or `unavailable` with fresh offers when taken.
  - `lead`: `{ caller_name?, callback_number?, service_key?, scope?, site_address?, timeline?, budget_said?,
    existing_customer? }`. One job per conversation; later calls fill blanks and never erase a value with null.
    Text fields are stored as the caller's statements.
  - `callback`: `{ reason, best_time? }`.

### Tests for P1
pgTAP `006_receptionist.test.sql` (grants, one draft and one published, owner-only publish and approve, hash never
readable by members, idempotency unique key, cross tenant). Unit: `lookup.test.ts`, `pricing.test.ts` (boundaries,
dates, unapproved, cents), tool auth (missing, malformed, wrong secret, revoked, right secret). Integration
`tools.test.ts` against the route handlers with a fake calendar: every tool happy path; draft facts are not served;
unapproved price is `unavailable`; `book` without `confirmed` refuses; expired or foreign offer refuses; repeat of the
same `request_key` returns the stored answer and books once; two conversations racing for one slot: one books, the
other gets fresh offers; provider timeout gives `pending`, never `ok`; withheld number without a callback number gives
`needs_info`; after the call is ingested the job, visit and callback are attached to it and the call needs action.

### Measurement (docs/26; binding)
- `tool_calls` also stores `duration_ms` (server time spent) and `reason` (enum, nullable): knowledge
  `no_match`; pricing `no_rule`, `unapproved`, `out_of_date`, `out_of_bounds`, `discount_request`; book
  `slot_taken`, `offer_expired`, `not_confirmed`, `needs_info`, `calendar_pending`. Knowledge calls also store
  `topic` (the enum the tool receives). Never the caller's question text.
- `slot_offers` rows are kept 90 days (purge after), so the booking funnel offered, taken, confirmed is measurable.
- `link_conversation_artifacts_service` sets the call's disposition from OUR records, in this precedence, and only
  when the call is `unknown` or `transferred`: confirmed visit `booked` (via `private.refresh_call_booking` from
  S2), pending visit `booking_pending`, callback intent `callback_requested`, job `lead_captured`, transfer
  attempted `transferred`, any successful knowledge or pricing answer and nothing else `info_only`. Never from the
  model's summary.
- Receptionist page, owners and managers: "Questions it could not answer" (last 30 days): knowledge `no_match` by
  topic and pricing `no_rule` by service, each with a count and links to the calls; "Mark as handled" hides an entry
  until a new miss appears (audited). This is the loop that turns misses into approved facts.
- Runtime skills: offer a visit at most once per call unless the caller asks; accept "no" without a second push;
  never ask for details as a condition of giving a price range. Tool-level evaluation scenarios add "caller declines
  a visit twice" and "price shopper refuses details" with the expected tool calls (no `book`, no `lead` without
  consent to be called back).

### Reuse (from reuse-audit.md, lead ruling)
- Knowledge "Changes waiting" diff: `diff` (exact `9.0.0`, BSD-3-Clause) rendered with our own components; no
  diff-viewer package.
- Prices table: `@tanstack/react-table` (exact `9.3.1`) through the shadcn data-table pattern; first table in the
  app, so it becomes the shared table component (`src/components/ui/data-table.tsx`).
- Evaluations: use the installed `phonic` SDK's documented evaluation and replay calls for the voice-level harness
  that runs at hosting time; the tool-level evaluations in P4 stay ours. Read the official Phonic examples repository
  (pattern 07) before writing the runner.

### From the UX audit (ux-audit/RANKED.md; binding)
- B3: "Publish changes" must say what happens for each kind of change. Facts and prices: "Callers hear this on
  the next call." Greeting, emergency script, transfer numbers: "Sent for release. Callers hear it after we
  release it, usually within one working day." Show a "Waiting for release" status until it is live. Never say
  callers will hear something that is not live.
- B4: call detail gets a "What the receptionist did" block built from our own records: price range said (and the
  rule it came from), slots offered and the one accepted, callback promised with reason and best time, transfer
  attempted. Empty when nothing was recorded; never filled from the model's summary.
- B5: a tool `find_caller_visits` (by caller number, this tenant only) so "move my visit" changes the existing visit
  instead of creating a second one; the receptionist greets a known caller by confirming the last four digits, not
  by reading out details. UC06 and UC08 evaluation scenarios must use it.
- B6: the receptionist may end a call as spam only for the fixed list in the brief (recorded message, silence, sales
  pitch after one clarifying question); a person can mark a call spam and block that number from call detail (with
  Undo); blocked numbers hear a short message and are not offered tools.
- B2 (database half): calls get `urgency` (`normal`, `urgent`) set only by the fixed emergency rules the owner
  approved, never by model judgment alone; Today sorts urgent first with the reason shown. A fixed safety line for
  gas smell or carbon monoxide ("leave the building and call the emergency number") is part of the base script and
  cannot be edited away.

## P2: runtime compiler and Phonic admin adapter
- `runtime/skills/*.md`: discovery, price-shopping, construction-intake, booking, handoff, post-call, written from
  docs/12-agent.md. Generic: no client facts. Short. Each states what the agent must never do.
- `runtime/compile.ts`: `compileAgent({ tenant, knowledge, tools, transferDestination, baseUrl })` returns the Phonic
  agent body (contracts 1.8: `generate_welcome_message: false`, exact `welcome_message` with the recording notice when
  set, `system_prompt`, `timezone`, `tools`, no `configuration_endpoint`) and the tool definitions (contracts 1.6:
  `custom_webhook`, POST, `endpoint_headers` with `Authorization: Bearer {{tool_secret}}`... use only fields recorded
  there; parameter names must avoid the reserved names). Deterministic output, snapshot tested.
- `src/integrations/phonic/admin.ts`: `upsertTools`, `upsertAgent`, `disableAgent` using the installed `phonic`
  SDK 0.33.12 if its types cover these calls, else `fetch` per the recorded REST contract. Behind an interface with a
  fake. Never called in tests. `releases.ts`: `createRelease` (compile and store as draft), `approveRelease`,
  `publishRelease` (service: needs the key; records `provider_version_number`; on failure the release is `failed`
  and the previous one stays current), `rollbackRelease` (publishes the previous config again as a new release).
- Tests: compiler snapshots for a full and a minimal knowledge set; adapter request-shape tests against fixtures;
  release state machine in integration with the fake.

## P3: screens `/receptionist` (owner and manager edit; staff read only)
Nav item "Receptionist" (lucide `Headset`), desktop and the mobile "More" sheet. Sections on one page with a section
list: Status (what is live: facts version, last published; Phonic "Not connected yet" or connected; tool key exists or
"Create key", shown once with a copy button and a plain warning; rotate with confirm), What it says (greeting,
recording notice), Business facts (services, area, FAQs, policies, emergency script), Prices (rules table, draft or
approved, valid dates), Transfers (approved destinations), Changes waiting (a readable list of what differs between
draft and live, "Publish changes" for the owner with a confirm that says callers will hear this, "Discard draft"),
History (versions with who and when, "Go back to this version" creates a draft), and "Try it": ask a question or a
price and see exactly what the receptionist would be told (runs the same lookup functions on the DRAFT or the LIVE
facts, switchable). Autosave is off: explicit Save per section with Undo toast; unsaved changes warn before leaving.

## P4: browser tests, evaluations, notes
`tests/e2e/receptionist.spec.ts` (edit, save, undo, publish as owner, manager cannot publish, staff read only, restore
a version, price rule approve and retire, try-it shows draft versus live, key shown once, axe, keyboard, mobile,
second tenant). Screenshots at six widths into `factory/evidence/screenshots/C03-receptionist/`.
`evaluations/tool-scenarios/*.json` plus a runner in `tests/integration/evaluations.test.ts`: scripted callers at the
TOOL level only (price shopper asking for a discount, unknown fact, booking a stale offer, double booking, callback,
existing customer). `evaluations/README.md` must say plainly that voice behaviour (accents, interruptions,
manipulation, tone) is NOT tested here and needs a Phonic account. `docs/adr/ADR-006-receptionist.md`. All gates.

## Owner decisions 2026-12-09 (binding)
Read `OWNER-DECISIONS.md` in this folder: D1 texts to owner and caller, D2 Spanish, D3 pause switch and scheduled pauses, D4 setup fee refund. Where this brief says otherwise (for example `caller_confirmation` reserved, not sent), the decisions win.
