# PROVIDER-CONTRACTS (AI receptionist: Phonic, Twilio, Stripe, Google Calendar)

Task A03. Seen on 2026-12-09. Method: public official docs fetched through a summarising fetch tool, plus the official OpenAPI file and the published npm packages downloaded and read (not executed).
Rules used: a fact is stated only if it was on a page I fetched. Otherwise it is marked UNVERIFIED. Nothing here is SANDBOX_VERIFIED.

Evidence caveat: WebFetch returns a model summary of each page, not raw HTML. Field lists that matter for fixtures were cross-checked against a second official source where one existed (Phonic OpenAPI YAML `https://docs.phonic.ai/openapi.yaml`, saved locally; `phonic@0.33.12` type definitions; `stripe@23.3.0` type definitions). Where only one summarised page backs a claim, it says so.

---------------------------------------------------------------------------------------------------

## 0. Quick answers

| Question | Answer | Status |
|---|---|---|
| Phonic webhook auth | Phonic's own docs say only "signing secret" (`whsec_...`, from `POST /webhooks` response or `GET /webhooks/{id}/secret`). Phonic's official agent skill says delivery goes through **Svix** and tells you to "Verify the svix signature before touching the body". Svix header names are `svix-id`, `svix-timestamp`, `svix-signature`; signed string `${id}.${timestamp}.${rawBody}`; HMAC-SHA256, base64; key = base64-decode of the secret after stripping `whsec_`. | Mechanism DOCS_VERIFIED (Phonic skill + Svix docs). Exact headers on Phonic's wire UNVERIFIED (no Phonic page lists them). |
| Phonic event names | `conversation.ended`, `conversation.analysis`, `conversation.transferred` | DOCS_VERIFIED |
| Conversation fetch | `GET https://api.phonic.ai/v1/conversations/{id}`, list `GET https://api.phonic.ai/v1/conversations`, header `Authorization: Bearer <PHONIC_API_KEY>` | DOCS_VERIFIED |
| Transcript fields | `conversation.items[]` with `item_idx`, `role` (`user`/`assistant`), `live_transcript`, `post_call_transcript`, `redacted_transcript`, `started_at`, `duration_ms`, `tool_calls[]`. Conversation level: `live_transcript`, `post_call_transcript`, `summary`, `duration_ms`, `started_at`, `ended_at`, `audio_url` | DOCS_VERIFIED |
| Phonic tool-call auth | No signature. Authentication is custom static headers you set on the tool (`endpoint_headers`), for example `Authorization: Bearer ...`; values may use `{{template_variables}}`, but a variable the prompt or greeting does not use is dropped, so P51 writes the literal bearer. | DOCS_VERIFIED |
| SDK | npm `phonic`, latest `0.33.12`, MIT, repo `Phonic-Co/phonic-node`. No webhook verify helper in it. | DOCS_VERIFIED (npm registry + tarball read) |

---------------------------------------------------------------------------------------------------

## 1. PHONIC

Base URL: `https://api.phonic.ai/v1` (shown in doc examples such as `POST https://api.phonic.ai/v1/webhooks`). Auth overview page does not itself state the base URL; the per-endpoint pages do.

Sources fetched:
- https://docs.phonic.ai/llms.txt (index)
- https://docs.phonic.ai/openapi.yaml (OpenAPI 3.1.0, `info.version: 1.0.0`; no `servers` block in the file)
- https://docs.phonic.ai/docs/build/with-webhooks/via-webhooks
- https://docs.phonic.ai/docs/build/with-webhooks/post-call-webhooks (+ `/conversation-ended`, `/conversation-analysis`, `/conversation-transferred`)
- https://docs.phonic.ai/docs/build/with-webhooks/agent-configuration-endpoint
- https://docs.phonic.ai/docs/build/tools/webhook_tools, `.../tools_overview`, `.../how_tools_execute`, `.../transfer_tools`
- https://docs.phonic.ai/api-reference/webhooks/create, `.../webhooks/get-secret`, `.../conversations/get`, `.../tools/create`, `.../agents/create`
- https://docs.phonic.ai/docs/phone-numbers/using_custom_phone_numbers
- https://docs.phonic.ai/docs/platform/retention, `.../platform/rate_limits`, `.../platform/authentication/overview`
- https://docs.phonic.ai/docs/get-started/installation/typescript_sdk
- https://phonic.ai/pricing (phonic.co/pricing redirects 308 to it)
- https://github.com/Phonic-Co/skills (read only; raw `skills/phonic-post-call/SKILL.md`, `skills/phonic-tools/SKILL.md`)
- npm registry: `phonic@0.33.12` tarball

### 1.1 Auth (REST)
- official_source: https://docs.phonic.ai/docs/platform/authentication/overview
- Header: `Authorization: Bearer <PHONIC_API_KEY or JWT>`. API key = server to server only. Keys can be restricted to selected projects. Session tokens (60 s to 1 h) and customer JWTs exist for browsers (not needed for a phone receptionist).
- Errors seen on endpoints: 400 `{error:{message}, param_errors:{<field>:<msg>}}`, 401/403/404/500 `{error:{message, code?}}`.
- UNVERIFIED: API key format and prefix; idempotency-key support on Phonic POST endpoints (none documented).

### 1.2 Webhooks (post-call events): registration
- official_source: https://docs.phonic.ai/api-reference/webhooks/create ; OpenAPI paths `/webhooks`, `/webhooks/{id}`, `/webhooks/{id}/secret`
- Create: `POST /v1/webhooks`, body `{endpoint_url, events[], project_ids[]}`. `endpoint_url` must be publicly routable HTTPS with no embedded credentials, unique per workspace, cannot be changed (create a new one). `events` enum: `conversation.ended | conversation.analysis | conversation.transferred`. Response `201 {id, signing_secret}`; errors 400, 401, 403, 409 (URL already exists), 500.
- Also: `GET /webhooks`, `GET /webhooks/{id}`, `PATCH /webhooks/{id}` (events and projects only), `DELETE /webhooks/{id}`, `GET /webhooks/{id}/secret` -> `{signing_secret}`. Requires an API key with workspace access (project-restricted key only sees webhooks wholly inside its scope).
- Webhook object: `{id, endpoint_url, events[], project_ids[], created_at}`.
- Dashboard alternative: webhooks page at phonic.co/webhooks.

Request fixture (structure):
```json
{ "endpoint_url": "https://app.example.test/api/phonic/webhook",
  "events": ["conversation.ended", "conversation.analysis", "conversation.transferred"],
  "project_ids": ["proj_00000000-0000-0000-0000-000000000000"] }
```
Response fixture:
```json
{ "id": "wh_00000000-0000-0000-0000-000000000000", "signing_secret": "whsec_SYNTHETICBASE64" }
```

### 1.3 Webhook delivery: signature, retries (GAP AREA)
What the Phonic docs state:
- "signing_secret: Secret used to sign the webhook's requests" and the secret is `whsec_`-prefixed. No Phonic docs page (webhooks overview, 3 event pages, create, get-secret, OpenAPI) gives header names, algorithm, signed string, tolerance, retries, timeout, success codes or IPs. Confirmed by grepping the full OpenAPI file and the `phonic` SDK sources: no mention of signature, HMAC, header names.
- Official Phonic skill https://github.com/Phonic-Co/skills (skills/phonic-post-call/SKILL.md) says: Phonic sends webhooks through svix; "Verify the svix signature before touching the body"; because svix retries, "the same event can arrive more than once (and concurrently)"; durably enqueue before returning 2xx; store processed event ids with a unique constraint; use idempotency keys for external side effects.

What Svix documents (third-party but it is the vendor named by Phonic's own skill):
- https://docs.svix.com/receiving/verifying-payloads/how-manual : headers `svix-id`, `svix-timestamp`, `svix-signature` (paid Svix plans can white-label them to `webhook-id`, `webhook-timestamp`, `webhook-signature`); signed content `${svix_id}.${svix_timestamp}.${body}` with the unmodified raw body; HMAC-SHA256, base64; key: strip `whsec_`, base64-decode the rest; `svix-signature` is a space-delimited list of `v1,<base64>` entries; compare in constant time; check timestamp against your own tolerance.
- Tolerance in code: `svix@2.11.2` (MIT) delegates to `standardwebhooks@1.4.2` (MIT) which hard-codes `WEBHOOK_TOLERANCE_IN_SECONDS = 300` (read in `dist/index.js`). Svix SDK accepts `svix-*` or `webhook-*` header names.
- https://docs.svix.com/retries : retry schedule immediately, 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h; 2xx (200-299) = success, 3xx = failure; receiver should answer within 30 s; `webhook-delivery: abort-message` response header stops retries. Phonic's own retry and timeout values are UNVERIFIED (these are Svix defaults, not a Phonic statement).

Build guidance that follows from the above (engineering recommendation, not a quoted contract):
- Verify with the raw body (`await req.text()` in a Next.js route handler) before JSON.parse. Accept both `svix-*` and `webhook-*` header sets. Use `svix` npm package `new Webhook(signing_secret).verify(rawBody, headers)`.
- Dedupe on a key built from `svix-id` (UNVERIFIED that Phonic exposes it) plus `data.conversation.id` plus `event_type`; the payload has no event id field of its own.
- Event ordering: not documented. `conversation.ended` and `conversation.analysis` are separate events, so the handler must tolerate either arriving first (UNVERIFIED which is first).
- Keep the per-tenant webhook secret strategy in mind: one webhook per URL per workspace, so route by `data.conversation.agent.id` / `project.id` / `to_phone_number` inside one endpoint. The official `conversation.analysis` and `conversation.transferred` payloads carry NO agent or project (only `data.conversation.id`, checked against the official examples in `tests/fixtures/contracts/phonic/`): those two resolve their tenant from the existing `calls` row for that conversation id (written by `conversation.ended`), never from the payload. No row yet means the inbox row is retried with backoff (transient `call_not_yet_known`) and dead-lettered only after the normal attempt cap (8 attempts, backoff 5·2^n s, about 21 minutes in all; a dead row is scrubbed and only a provider redelivery brings it back); a tenant is never guessed.

### 1.4 Webhook payloads
Sources: https://docs.phonic.ai/docs/build/with-webhooks/post-call-webhooks/conversation-ended (and `-analysis`, `-transferred`); types cross-checked in `phonic@0.33.12` `dist/cjs/api/types/overrides.d.ts` (`ConversationEndedWebhookPayload`, `ConversationAnalysisWebhookPayload`, `ConversationTransferredWebhookPayload`).

Envelope for all three: `{ event_type, created_at (ISO 8601 UTC "Z"), data: {...} }`. `call_info` is `null` for web conversations and `{from_phone_number, to_phone_number, twilio_call_sid?}` for phone ones (`twilio_call_sid` only for user SIP trunking calls). `from_phone_number` can be the literal `"anonymous"` for inbound calls whose caller withheld the number (OpenAPI `ConversationCallInfo`).

`conversation.ended` fixture (structure only; the data.conversation object is the same `Conversation` schema as `GET /conversations/{id}`):
```json
{
  "event_type": "conversation.ended",
  "created_at": "2026-01-01T00:00:00.000Z",
  "data": {
    "conversation": {
      "id": "conv_00000000-0000-0000-0000-000000000000",
      "agent": { "id": "agent_x", "name": "receptionist", "is_deleted": false },
      "workspace": "ws-name",
      "project": { "id": "proj_x", "name": "main" },
      "external_id": null,
      "model": "phonic-1.1",
      "welcome_message": "Hello",
      "template_variables": {},
      "input_format": "mulaw_8000",
      "output_format": "mulaw_8000",
      "live_transcript": "full text",
      "post_call_transcript": null,
      "duration_ms": 12345,
      "audio_url": "https://signed.example.test/conv.wav.gz",
      "started_at": "2026-01-01T00:00:00.000Z",
      "ended_at": "2026-01-01T00:01:00.000Z",
      "ended_by": "user",
      "task_results": {},
      "items": [
        { "item_idx": 0, "role": "assistant", "live_transcript": "Hello",
          "voice_id": "v", "audio_speed": 1, "duration_ms": 900,
          "started_at": "2026-01-01T00:00:01.000Z", "tool_calls": [] }
      ]
    },
    "call_info": { "from_phone_number": "+15550000001", "to_phone_number": "+15550000002", "twilio_call_sid": "CA00000000000000000000000000000000" }
  }
}
```
Notes: the example page also shows other config echo fields (`generate_welcome_message`, `pronunciation_dictionary`, `min_words_to_interrupt`, `default_language`, `additional_languages`, `multilingual_mode`, `push_to_talk`, `no_input_*`, `boosted_keywords`, `background_noise*`). Treat the full OpenAPI `Conversation` schema (section 1.5) as the typed contract. The webhook example page shows `items[].system_prompt` (deprecated in OpenAPI). Under zero data retention `conversation.ended` still includes the full transcript and Phonic then discards it (retention page), so the webhook is the only copy in that mode. `welcome_message` (Q137, checked 2026-12-25, docs only): the OpenAPI `Conversation` has it as string or null, "Welcome message played at start", null when `generate_welcome_message` is true (we always send false), and this page shows it in its example and calls `data.conversation` the full object of Get Conversation. So it is documented for the webhook and for the REST read. UNVERIFIED: that a live call carries exactly our greeting text.

`conversation.analysis` fixture:
```json
{ "event_type": "conversation.analysis", "created_at": "2026-01-01T00:00:00.000Z",
  "data": { "conversation": { "id": "conv_0000...", "latencies_ms": [3179, 935, 595], "interruptions_count": 1 },
            "call_info": { "from_phone_number": "+15550000001", "to_phone_number": "+15550000002" } } }
```

`conversation.transferred` fixture (note the item shape is NOT the full ConversationItem: only `role`, `text`):
```json
{ "event_type": "conversation.transferred", "created_at": "2026-01-01T00:00:00.000Z",
  "data": { "conversation": { "id": "conv_0000...", "items": [ { "role": "assistant", "text": "Let me transfer you now." }, { "role": "user", "text": "Thanks!" } ] },
            "transferred_to": "+15550000003",
            "call_info": { "from_phone_number": "+15550000001", "to_phone_number": "+15550000002" } } }
```
UNVERIFIED: whether `conversation.ended` fires for a call that was transferred (and its `ended_by` value then); whether there is a failed-transfer event (only three events exist in the enum); maximum payload size.

### 1.5 Conversations REST (get/list/delete)
- official_source: OpenAPI `/conversations`, `/conversations/{id}`; https://docs.phonic.ai/api-reference/conversations/get
- ID format: `conv_` + UUID (e.g. `conv_12cf6e88-c254-4d3e-a149-ddf1bdd2254c`, per Get page).
- `GET /v1/conversations/{id}?audio_container=wav.gz|wav` (default `wav.gz`) -> `200 {conversation}`; errors 401, 403, 404, 500.
- `GET /v1/conversations` query params: `project` (name, default `main`), `external_id` (exact match; then response is a single `{conversation}` instead of a list), `duration_min`, `duration_max` (seconds, integer >= 0), `started_at_min`, `started_at_max` (UTC date `2025-04-17` or UTC date-time with milliseconds `2025-04-17T02:48:52.708Z`; offsets unsupported), `before`, `after` (cursor = a conversation id taken from `pagination.prev_cursor` / `pagination.next_cursor`; mutually exclusive), `limit` (1-100, default 20), `audio_container`. Each list item is the full conversation including transcripts and `items`. Response `{conversations[], pagination:{prev_cursor|null, next_cursor|null}}`; `next_cursor` goes to `after` and means older, `prev_cursor` goes to `before` and means newer.
- No filter by phone number or agent id is in the OpenAPI parameter list (UNVERIFIED that none exists beyond what the spec shows). Filter client-side on `call_info` / `agent`.
- `audio_url`: presigned, "Expires in 1 day" (OpenAPI + Get page). Recording must be copied to our own storage within that window, or re-fetched through the Get endpoint to mint a new URL (re-fetch behaviour implied, UNVERIFIED).
- `external_id`: settable on the conversation (SDK has a `set_external_id` message) and used for lookup. How to set it on an inbound phone call before it starts: UNVERIFIED (the configuration endpoint response schema does not list `external_id`; it does list `metadata`).

Conversation schema, field names exact (OpenAPI `Conversation`):
`id, agent{id,name,is_deleted}|null, workspace, project{id,name}, external_id|null, origin, model, generate_welcome_message, is_welcome_message_interruptible, listen_only, welcome_message|null, template_variables{}, system_prompt|null, input_format, output_format, background_noise_level, background_noise, live_transcript|null, post_call_transcript|null, summary|null, duration_ms|null, audio_url|null, started_at|null, ended_at|null, ended_by, boosted_keywords, pronunciation_dictionary[], min_words_to_interrupt, default_language, additional_languages, multilingual_mode, push_to_talk, intelligence_level, heard_languages[], no_input_poke_sec, no_input_poke_text, no_input_end_conversation_sec, websocket_timeout_sec, turn_taking, max_conversation_duration_sec, detect_voicemail_tone, input_modality, output_modality, task_results{}, items[], call_info|null, analysis{id,latencies_ms[],interruptions_count}, is_redacted, redacted_transcript|null, metadata{}|null, enable_watermarking, data_retention_policy, deletion_info{transcripts_deleted_at|null,audio_recordings_deleted_at|null}, enable_assistant_backchannel, assistant_backchannel_aggressiveness`.
Plus deprecated `phonic_model`, `languages`, `vad_*`.

Enums (exact):
- `origin`: `web, web-playground, web-demo, direct, livekit-agents-py, livekit-agents-js, pipecat-py, sdk-py, sdk-js, inbound, telephony-inbound, outbound, telephony-outbound, replay`.
- `ended_by`: `user, user_canceled, user_validation_failed, assistant, assistant_silence_limit_reached, assistant_time_limit_reached, configuration_endpoint_timed_out, configuration_endpoint_error, configuration_endpoint_invalid_response, error`.
- `items[].role`: `user | assistant`.
- `model`: `phonic-0.5 | phonic-1 | phonic-1.1 | <any string>`.
- `audio_container`: `wav.gz | wav`.

`items[]` (OpenAPI `ConversationItem`): `id, item_idx, role, live_transcript|null (null when redacted), post_call_transcript|null, redacted_transcript|null, duration_ms, started_at, voice_id, audio_speed, system_prompt (deprecated), tool_calls[]`. There is NO per-item `ended_at`; end = `started_at + duration_ms` (derived, our inference). There is no word-level timestamp field.

`items[].tool_calls[]` (OpenAPI `ConversationItemToolCallsItems`): `id, tool{id,name}, integration|null, endpoint_method|null, endpoint_url|null, endpoint_headers|null, endpoint_timeout_ms|null, endpoint_called_at|null, query_params|null, response_status_code|null, tool_call_output_timeout_ms|null, request_body, response_body, timed_out, error_message`. Note `endpoint_headers` is recorded per call ("Tool-call secrets are redacted before logging", retention page). P51: our bearer sits in `endpoint_headers`, so `ingest.ts` drops `endpoint_headers` and `template_variables` at any depth after the signature check and before anything is stored (docs only: whether Phonic really sends them is UNVERIFIED). Tool calls made while the user is still speaking attach to the user's turn.

Phone number fields: `call_info.from_phone_number` (E.164, or `"anonymous"`), `call_info.to_phone_number` (E.164), `call_info.twilio_call_sid` (only for user SIP trunk calls). Duration: `duration_ms` (conversation) and `analysis.latencies_ms[]`.

`DELETE /v1/conversations/{id}`: see 1.10.

Used by (S7 B1, ADR-005): `src/integrations/phonic/client.ts` (get with `audio_container`, list with `project`, `started_at_min`, `started_at_max`, `after`, `limit`) and `src/modules/calls/reconcile.ts` (15 minute slices of `started_at`, 2 minute overlap, newest first, `after` = `pagination.next_cursor`). Still UNVERIFIED, to be settled on the first real conversation list (BLK-06):
- Whether the list `project` parameter accepts the project id we store as `agents.provider_project_id` (the page says "name, default `main`"). Reconcile sends the stored id; if Phonic wants the name, an error shows as a stale cursor, but an empty page would advance the cursor. Reconcile therefore refuses to close a slice when it holds calls of that project in the slice and the listing showed none (`last_result = listing_mismatch`, an error is counted).
- Whether `started_at_min` and `started_at_max` are inclusive on both edges (reconcile reads with 2 minutes of overlap and keys every row, so either way is safe).
- Whether list order is stable while new conversations arrive (reconcile reads closed slices only).
- Whether `items[].post_call_transcript` is filled for assistant turns or only caller turns. Reconcile treats a snapshot as full when the conversation ended and every caller turn has one; anything else lands partial and the repair pass looks once more.
- Whether the list item carries `call_info` (reconcile stores it when present; a late real webhook fills what is missing).

### 1.6 Webhook tools (the agent calls our server mid-call)
- re-checked 2026-12-14 for Q45 (book_visit and check_availability): POST body shape, `endpoint_headers` auth, boolean parameter type and the reserved names are unchanged; no full example body is published, so tests/fixtures/contracts/phonic/tool-request-post.json follows this section. Unverified items stay in docs/adr/ADR-q45-voice-booking.md (U1 to U6).
- official_source: https://docs.phonic.ai/docs/build/tools/webhook_tools ; https://docs.phonic.ai/api-reference/tools/create ; OpenAPI `/tools`; https://docs.phonic.ai/docs/build/tools/tools_overview ; https://docs.phonic.ai/docs/build/tools/how_tools_execute
- Create: `POST /v1/tools?project=<name, default main>`, body core: `name` (snake_case, unique within the organization), `description`, `type` (`custom_webhook`, `custom_context`, `custom_websocket`, `built_in_transfer_to_phone_number`, `built_in_transfer_to_agent`, `built_in_natural_conversation_ending`, `built_in_keypad_input`, `built_in_choose_not_to_respond`), `execution_mode` (`sync` default | `async`; only webhook and websocket may be async), `parameters`. Response `201 {id, name}`; 400, 403, 409 (name exists).
- Webhook fields: `endpoint_method` (`GET|POST`, required), `endpoint_url` (required, public HTTPS, no credentials; `{name}` placeholders allowed in path or query, each needs a required parameter with `location: url_path`), `endpoint_headers` (optional string map), `endpoint_timeout_ms` (default 5000; doc page states 1000 to 180000).
- Parameters (array form): `name`, `type` (`string|integer|number|boolean|array|enum`), `description`, `is_required`, `item_type` (for arrays), `enum_values` (for enums), `location` (`request_body|query_string|url_path`; required on every parameter for POST; GET defaults to `query_string` and forbids `request_body`). JSON Schema form is also accepted for webhooks with `parameter_locations` (max nesting 5, no `$ref`).
- Reserved parameter names (cannot be used): `call_info, conversation_id, from_phone_number, pre_tool_speech, pre_tool_text, to_phone_number, twilio_call_sid` (the webhook_tools-adjacent tools_overview page lists a 5-name subset; create page lists 7).
- Flags: `require_speech_before_tool_call` (default true), `wait_for_speech_before_tool_call`, `forbid_tool_call_after_speech`, `forbid_speech_after_tool_call`, `allow_tool_chaining`, `can_run_during_user_speech`, `wait_for_response` (async only, not with `allow_tool_chaining: true`), `uninterruptible` (sync only). Sending a flag not valid for the type returns 400 even when `false`.
- Request to our server:
  - GET: parameters in query string plus `conversation_id`, `from_phone_number`, `to_phone_number` (example: `GET /your-endpoint?city=Seattle&conversation_id=conv_abc123&from_phone_number=%2B1555...&to_phone_number=%2B1555...`).
  - POST: JSON body with tool parameters at the root and call context in a nested `call_info` object (`conversation_id`, `from_phone_number`, `to_phone_number`). Call context only when the agent runs on Phonic infrastructure; phone numbers only when available. (`twilio_call_sid` is a reserved name; whether it appears inside `call_info` for tools is UNVERIFIED.)
- Auth of our endpoint: NO signature header is documented. Docs: "relies on optional custom headers" set as `endpoint_headers` (example `Authorization`; values may contain template variables such as `Bearer {{customer_api_token}}`, filled per conversation). The Phonic tools skill adds that Phonic's MCP cannot submit custom headers, so webhook auth must be set in the dashboard or SDK. Implication: our server must authenticate tool calls with a per-tenant (or per-agent) static secret header, and also cross-check `conversation_id` against a conversation we know about (design suggestion). No IP allowlist is published (UNVERIFIED).
- Timeout: `endpoint_timeout_ms` default 5000 ms.
- Response: no schema is defined. "The response body is added to the agent's context"; if its JSON serialisation exceeds 16,000 characters it is truncated. Behaviour on non-2xx, redirects, non-JSON bodies, or retries: UNVERIFIED (the tool-call record has `timed_out`, `error_message`, `response_status_code` fields, which shows these are tracked, not how the agent reacts).
- Retries of tool calls: not documented (UNVERIFIED). Treat every tool endpoint as potentially called more than once and make writes idempotent (for example keyed on `conversation_id` + tool name + a client-visible request key).

POST tool request fixture (structure; parameter names are ours):
```json
{ "requested_start": "2026-01-01T15:00:00-05:00",
  "service": "consultation",
  "call_info": { "conversation_id": "conv_0000...", "from_phone_number": "+15550000001", "to_phone_number": "+15550000002" } }
```
Create-tool fixture:
```json
{ "name": "book_appointment", "description": "Book a slot after the caller confirms the time", "type": "custom_webhook",
  "execution_mode": "sync", "endpoint_method": "POST", "endpoint_url": "https://app.example.test/api/phonic/tools/book",
  "endpoint_headers": { "Authorization": "Bearer <agentId>.<secret>" }, "endpoint_timeout_ms": 7000,
  "parameters": [ { "name": "requested_start", "type": "string", "description": "ISO 8601 start", "is_required": true, "location": "request_body" } ] }
```

### 1.7 Per-call configuration endpoint (alternative to static agent config; good for tenant routing by dialed number)
- official_source: https://docs.phonic.ai/docs/build/with-webhooks/agent-configuration-endpoint ; OpenAPI `AgentConfigurationEndpoint`, `CreateAgentRequestConfigurationEndpoint`
- Agent field `configuration_endpoint: {url, headers{}, timeout_ms}`. `url` public HTTPS without credentials; `headers` are our static auth headers (no signature documented; exact on-wire use of `headers` is described only as "configured here", the page says check Update Agent docs); `timeout_ms` default 3000 (create schema); the page states 1000 to 20000. A custom phone number can carry its own `configuration_endpoint`, which replaces the agent's for inbound calls to that number.
- Phonic POSTs at the start of each conversation:
```json
{ "project": { "name": "main" },
  "agent": { "name": "a", "welcome_message": "w", "voice_id": "v", "additional_voice_ids": [], "system_prompt": "p", "tools": ["t"], "tasks": [], "boosted_keywords": [] },
  "template_variables": { "system_conversation_timezone": "America/New_York" },
  "conversation_id": "conv_0000...", "from_phone_number": "+15550000001", "to_phone_number": "+15550000002", "twilio_call_sid": "CA..." }
```
(`from_phone_number`, `to_phone_number`, `twilio_call_sid` optional; `agent` is null for agent-less websocket conversations.)
- Response (all optional; `{}` = no change; unknown fields rejected; accepts the Create Agent fields except `outbound_number_pool`, `configuration_endpoint`, `agent`, `project`): `welcome_message, system_prompt, template_variables, voice_id, tools, default_language, additional_languages, metadata`. The page's table lists these; the SDK type `PhonicConfigurationEndpointResponsePayload` lists `welcome_message, system_prompt, template_variables, tools, boosted_keywords, default_language, additional_languages, metadata`.
- Failure handling: the conversation ends, no fallback to static config. WebSocket close codes: `4305` timeout, `4306` non-2xx (redirects not followed) / unreachable / non-JSON, `4307` response failed validation. In stored conversations this appears as `ended_by`: `configuration_endpoint_timed_out | configuration_endpoint_error | configuration_endpoint_invalid_response`. How this sounds to a live phone caller (silence? drop?) is UNVERIFIED. Risk for a receptionist: a slow or failing config endpoint = a dropped call. Prefer static agent config plus per-call fixed prompts, or use inbound_rollout forwarding as a safety net (1.9).

### 1.8 Agents: create / update, config versioning, project scoping
- official_source: https://docs.phonic.ai/api-reference/agents/create ; OpenAPI `/agents`, `/agents/upsert`, `/agents/{nameOrId}`
- `POST /v1/agents?project=<name, default main>` -> 201 `{id, name}`. `PATCH /v1/agents/{nameOrId}?project=` -> `200 {success, version_number, agent}`. `PUT /v1/agents/upsert?project=` (create or update by name; 409 if agent disabled). `GET /v1/agents`, `GET /v1/agents/{nameOrId}`, `DELETE /v1/agents/{nameOrId}`, plus `POST .../disable`, `POST .../enable`. A disabled agent can only be updated to release its phone numbers (409 otherwise).
- Scoping: project is a query param (default `main`), applies to agents, tools (create), conversations list. Agent `name` always equals `slug`; agents have no separate display name. Tools: name unique within the organization (not per project). API keys can be limited to projects.
- Static greeting / prompt: `welcome_message` (supports `{{template_vars}}`), `generate_welcome_message` DEFAULTS TO `true` (Phonic generates the greeting and ignores `welcome_message`; set `false` to play exact text), `is_welcome_message_interruptible` (default true), `system_prompt`, `template_variables` (each saved as `{default_value, is_boosted_keyword?}`), `timezone` (used for `{{system_time}}`), `tools[]` (built-in names `keypad_input, natural_conversation_ending, choose_not_to_respond, web_search, web_fetch` or custom tool names), `built_in_tool_configs` (keys need `tool_` prefix), `default_language`, `additional_languages` (max 2 if `multilingual_mode=auto`), `multilingual_mode` (`auto|request|initial`), `max_conversation_duration_sec` (default 7200), `no_input_poke_sec`, `no_input_end_conversation_sec` (default 180), `turn_taking`, `detect_voicemail_tone` (default true), `boosted_keywords`, `inbound_rollout`, `inbound_rollout_forward_phone_number`, `enable_redaction`, `data_retention_policy`, `configuration_endpoint`, `is_disabled`. Text modality agents cannot have phone numbers.
- Versioning: the update response returns `version_number` ("the version number of the agent after the update"), so agent config is versioned. UNVERIFIED: whether old versions can be listed or rolled back via API, and whether conversations record which version they ran on. Each stored conversation does snapshot its resolved `system_prompt`, `welcome_message`, `model` etc., which is the practical audit trail.
- Plan gating: custom data retention and `enable_redaction` return 403 on non-Enterprise plans (`data_retention_not_allowed`, `redaction_not_allowed`).

### 1.9 Phone numbers: Phonic-provided vs custom (Twilio SIP)
- official_source: https://docs.phonic.ai/docs/phone-numbers/using_custom_phone_numbers ; https://docs.phonic.ai/api-reference/agents/create
- Phonic-provided: agent field `phone_number: "assign-automatically"` (Phonic assigns a random number; `null` = no phone number). Country availability for inbound numbers: UNVERIFIED. Outbound from Phonic-assigned numbers is limited to AU, BR, FR, DE, IN, IL, JP, UK, US/CA (+61, +55, +33, +49, +91, +972, +81, +44, +1); other destinations get HTTP 403 `international_calling_not_permitted`; carrier blocks return `phone_number_blocked`.
- Custom (Twilio SIP trunk), inbound steps as documented: (1) create a Twilio trunk; (2) Origination page: Origination URI `sip:2j1rahun317.us.sip.livekit.cloud` (host is the same for every workspace per the page); (3) add your number to the trunk (Numbers page); (4) create/update the Phonic agent with `phone_number: "custom"` and `custom_phone_numbers: ["+E164", ...]` (`POST /v1/agents/<agent>/custom-phone-numbers` also exists, body `{phone_number, sip?}`); (5) optional `configuration_endpoint` to vary by number.
- Inbound requirements (any carrier): Request-URI user part must equal the registered number in exact E.164 (`sip:+61XXXXXXXXX@2j1rahun317.us.sip.livekit.cloud`); `From` must be E.164 or `anonymous`; inbound uses no credentials (static route / origination URI, not registration); transport chosen by the carrier; if `media_encryption=required`, carriers that cannot negotiate SRTP fail.
- Custom number `sip` object: `transport` (`auto` default|`udp`|`tcp`|`tls`, outbound only), `media_encryption` (`disabled` default|`allowed`|`required`). To change either, remove and re-add the number. `X-Sip-Address` is a bare host or IP with optional port; `;transport=tls` is rejected. Outbound call: `POST /v1/conversations/sip/outbound_call` with headers `X-Sip-Address`, `X-Sip-Auth-Username`, `X-Sip-Auth-Password`, `Authorization` and body `{to_phone_number, from_phone_number, config:{welcome_message, system_prompt, voice_id}, sip?}`. Outbound termination URI plus optional credentials list on the Twilio trunk.
- `inbound_rollout` (0.0 to 1.0, default 1.0) = share of inbound calls the agent handles; below 1.0 requires `phone_number` set and `inbound_rollout_forward_phone_number` (E.164); the remainder is forwarded. Useful as a staged-launch and fallback lever. Behaviour if Phonic itself is down: UNVERIFIED.
- `twilio_call_sid` appears in `call_info` for custom SIP trunk calls, so we can join Twilio CDRs to Phonic conversations.
- UNVERIFIED: number porting; max numbers per agent; whether one number can be shared by two agents; per-number configuration_endpoint field names (OpenAPI path `/agents/{nameOrId}/custom-phone-numbers` accepts one, not read in detail).

### 1.10 Transfer / forwarding and failure handling
- official_source: https://docs.phonic.ai/docs/build/tools/transfer_tools ; docs.phonic.ai/docs/phone-numbers/using_custom_phone_numbers ("Transfers")
- Tool types: `built_in_transfer_to_phone_number` (phone number or SIP URI), `built_in_transfer_to_agent` (`agents_to_transfer_to[]`). Both are always `sync`, take no tool parameters.
- Fields: `phone_number` (E.164, or `null` to let the agent choose at runtime), `sip{uri, headers?, auth?}` (exclusive with `phone_number`), `dtmf`, `dynamic_dtmf`, `keep_listening` (true = bridged, Phonic stays on the call; false = hand-off via SIP REFER, Phonic leaves), `use_agent_phone_number` (default true; false shows the caller's number, inbound only), `post_transfer_message`, `detect_voicemail` (false), `on_transfer_no_answer` (`return_to_assistant` default | `keep_retrying`, retrying needs a bridged transfer), `uninterruptible` (true), `require_speech_before_tool_call` (true). Invalid combos rejected at creation (for example `use_agent_phone_number:true` with `keep_listening:false`; `post_transfer_message` with `detect_voicemail:true`; both `phone_number` and `sip`).
- Failure: no answer -> `return_to_assistant` resumes the conversation (agent can apologise or offer alternatives); `keep_retrying` re-dials until answered then falls back to `return_to_assistant`. Voicemail with `detect_voicemail:true` -> transfer ended, caller returned to the agent. Busy / reject / invalid number outcomes: UNVERIFIED (not listed).
- Twilio specifics from Phonic: enable SIP REFER and PSTN transfers on the trunk; showing the caller's number (`use_agent_phone_number:false`) needs the Twilio Elastic SIP Trunking CallToken beta (`X-Twilio-CallToken`, forwarded by Phonic; termination URI must be on the same Twilio account).
- Event: `conversation.transferred` webhook (1.4) carries `transferred_to`; success or failure of the transfer leg is not in the payload (UNVERIFIED).

### 1.11 Recording deletion and data retention
- official_source: https://docs.phonic.ai/docs/platform/retention ; OpenAPI `DELETE /conversations/{id}`
- `DELETE /v1/conversations/{id}` -> `200 {success}`; schedules transcript and audio deletion regardless of policy; asynchronous and irreversible; the conversation must have ended (409 `Cannot delete an active conversation`); 404 if unknown.
- Policy per agent via `data_retention_policy`: Standard (default, kept indefinitely); custom `{zero_data_retention:false, transcripts:{delete_after_hours|null}, audio_recordings:{delete_after_hours|null}}` (whole hours > 0; both fields required); zero data retention `{zero_data_retention:true}` (content deleted at call end; metadata and billing aggregates kept; replay, async evals and extractions unavailable; webhooks still fire and `conversation.ended` carries the transcript). Custom retention and ZDR are Enterprise-only (403 `data_retention_not_allowed`). Per-conversation override via the STS WebSocket `config` message (not applicable to phone calls).
- Observable state: `conversation.deletion_info.{transcripts_deleted_at, audio_recordings_deleted_at}`; `is_redacted`. PII/PHI redaction `enable_redaction` + `redaction_entities` is Enterprise-only.
- Transcript deletion removes tool calls, evals, extractions, summaries, system prompt, welcome message, template variables, debug logs; audio deletion removes the `.wav` (and redacted one), buffered chunks, TTS generations.
- Q88 (checked 2026-12-21, docs only, never run live): oiee calls `DELETE /conversations/{id}` for a call whose caller refused the recording (`forget` job, after the full snapshot). Q124 (checked 2026-12-22, docs only): the holding line cannot be left unrecorded either. The retention page describes no recording switch per agent, number or call; zero data retention is per agent and Enterprise-only, and the per-conversation override is the STS WebSocket `config` message, which phone calls do not send. So oiee also sends `DELETE /conversations/{id}` for every holding-line call: one of a business out of service is counted and not stored, one of a business in service keeps its call row without words, summary or audio (Q137). Recording cannot be stopped mid-call: the built-in tools page (https://docs.phonic.ai/docs/build/tools/built_in_tools.md) lists no such tool and no per-call recording switch for phone calls was found, so Phonic holds the audio and transcript until the delete. UNVERIFIED: how long deletion takes, what GET returns afterwards and whether the list still shows the conversation (Q178, checked 2026-12-25: the OpenAPI and the retention page do not say), so reconcile never takes a call Phonic deleted for us as proof that a listing is wrong. The after-call check also reads `items[].tool_calls[].tool.name` (section 1.5); this is documented but not yet seen on a live webhook, and a missing or odd value is ignored.
- External storage (ZDR only): policies under `/external_storage_policies`, output `<key_prefix>/<conversation_id>/conversation.wav` and `conversation.json` (JSON written last as completion marker).
- UNVERIFIED: a bulk delete or per-phone-number erase API (none seen in the endpoint list, only per-conversation delete); backups retention window; subprocessors list.

### 1.12 Rate limits and commercial terms
- Rate limits (https://docs.phonic.ai/docs/platform/rate_limits, per organization, 429 on breach): `/conversations/sip/outbound_call` and `/sts/ws` 500 req/s total shared; `/conversations/outbound_call` 5 req/s; all other authenticated endpoints 500 req/s shared. UNVERIFIED: rate-limit response headers, Retry-After, concurrency caps beyond plan.
- Pricing (https://phonic.ai/pricing, seen 2026-12-09, from a summarised fetch; re-check before quoting): Starter $0.07/min, no minimum, $30 free credit monthly, 10 concurrent calls, 10 agents, 3 seats; Pro $0.065/min, $200 monthly minimum (about 3,100 min), 50 concurrent calls, 50 agents, 30 seats; Enterprise custom. Enterprise-only: custom voices, security and compliance, on-prem/VPC, custom terms/DPA/SLA, BAA (HIPAA), PII/PHI redaction, audit logs, custom retention (per docs). Telephony (Twilio) cost is separate and not on this page (UNVERIFIED whether Phonic-assigned numbers cost extra). Implication: concurrency cap of 10 on Starter is a hard design input.

### 1.13 Official SDK
- npm `phonic`: latest `0.33.12` (dist-tags `latest: 0.33.12`, `rc: 0.30.2-rc1`), license MIT, repo `git+https://github.com/Phonic-Co/phonic-node.git`, registry `modified` 2026-12-09, published via GitHub Actions trusted publisher (npm view `publisher`). Install `npm install phonic`; `import { PhonicClient } from "phonic"`; `new PhonicClient({ apiKey })` (page says key read from `PHONIC_API_KEY`). Types exported include `Phonic.PhonicConfigurationEndpointRequestPayload`, `...ResponsePayload`, and webhook payload types `ConversationEndedWebhookPayload`, `ConversationAnalysisWebhookPayload`, `ConversationTransferredWebhookPayload` (in `dist/cjs/api/types/overrides.d.ts`). Resources include `agents`, `tools`, `conversations`, `webhooks`, `externalStoragePolicies`, `projects`.
- NO webhook signature verification helper exists in `phonic@0.33.12` (grep found none). Use `svix` (npm `svix@2.11.2`, MIT) or `standardwebhooks@1.4.2` (MIT) for verification (GAP: confirm in a sandbox that Phonic's headers are accepted by it).
- Python SDK also exists (docs page `python_sdk`, not fetched). CLI and MCP server exist (docs index) but are not needed.

### 1.14 Phonic UNVERIFIED gaps (summary)
1. Exact webhook header names, signed-string format, and tolerance on Phonic's wire (Svix inferred from Phonic's own skill; no Phonic page lists them).
2. Phonic webhook retry schedule, timeout, success codes, source IPs, ordering of `ended` vs `analysis`, whether a delivery id exists.
3. Tool-call response contract (status handling, schema), tool retries, IP allowlist, whether `twilio_call_sid` is in tool `call_info`.
4. How a configuration-endpoint failure sounds on a live phone call.
5. Agent version listing and rollback; per-conversation agent version stamp.
6. Setting `external_id` on an inbound phone call; conversation list filter by number.
7. Transfer failure outcomes beyond no-answer/voicemail; transfer success signal in webhook.
8. Bulk or per-caller deletion API; backup retention; subprocessor and DPA details; SLA.
9. Inbound number availability and per-number pricing; Phonic status page and uptime guarantees.

---------------------------------------------------------------------------------------------------

## 2. TWILIO (brief)

Sources fetched:
- https://www.twilio.com/docs/sip-trunking
- https://www.twilio.com/docs/sip-trunking/api/originationurl-resource
- https://www.twilio.com/docs/usage/security
Version/date: pages seen 2026-12-09 (no version stamp on page). npm `twilio@6.4.0` MIT (registry view, not needed unless we use the REST API).

### 2.1 Elastic SIP origination to a third-party SIP URI
- Origination SIP URI: up to 10 per trunk; each has `priority` (0-65535, lowest first) and `weight` (1-65535) and can be enabled or disabled. Host may be IP or FQDN. Twilio puts the dialed Twilio number in the user part (`sip:+14158675309@host`) unless you fix a user part. Optional URI params: `transport` (TCP/TLS), `edge`, `X-` headers. Failover to the next URI if no response within 4 s; some SIP codes (400, 404, 486) do not fail over. Disaster recovery URL can point to a TwiML app.
- REST: `https://trunking.twilio.com/v1/Trunks/{TrunkSid}/OriginationUrls` (create POST, list GET, fetch GET `/{Sid}`, update POST `/{Sid}`, delete DELETE). Fields `sip_url` (param `SipUrl`; must use `sip:`; `sips` not supported on update), `priority`, `weight`, `enabled`, `friendly_name` (max 64). Create requires all five parameters. The page contradicts itself on defaults (0 vs 10) and shows `sip://` and `https://` examples, so treat `sip_url` format as: `sip:<host>[;transport=...]` and test it.
- Use for Phonic: SIP URI `sip:2j1rahun317.us.sip.livekit.cloud` (from Phonic doc); Twilio's default user part (the called E.164 number) matches Phonic's requirement of a `+E.164` Request-URI user part. UNVERIFIED on Twilio's side: transport and TLS/SRTP defaults when originating to that host; interoperability of `edge` param.
- Numbers: a Twilio number must be associated to the trunk (Console: Voice > SIP Trunking radio button); all numbers on a trunk share its settings; disassociating does not release the number.

### 2.2 Caller ID preservation
- Twilio docs do NOT explicitly describe preserving the `From` header on origination (UNVERIFIED). Stated facts: the dialed Twilio number is conveyed in a `Diversion` header on origination; CNAM Lookup (when on) writes caller ID name into From, Contact, P-Asserted-Identity. Phonic requires `From` to be E.164 or `anonymous`, and exposes it as `call_info.from_phone_number`. Verify with a real test call that `from_phone_number` equals the PSTN caller.
- Termination (outbound) caller ID rules: number must be a Twilio number or verified caller ID; falls back to Remote-Party-ID or P-Asserted-Identity if From lacks a number.

### 2.3 Request validation (`X-Twilio-Signature`)
- official_source: https://www.twilio.com/docs/usage/security
- Applies to Twilio HTTP webhooks to our server only (for example if we add a Twilio status callback or voice webhook). It is not involved on the SIP trunk path to Phonic.
- HMAC-SHA1 with the account Auth Token as key, base64, in header `X-Twilio-Signature`. Signed string: full request URL (scheme, port, path, query) followed, for POST form requests, by each form field name and value sorted alphabetically with no delimiter; GET signs the URL only. Username and password are dropped from the URL; voice callbacks over HTTPS drop the port. JSON bodies: Twilio adds `bodySHA256` query parameter (hex SHA-256 of the raw body) to the URL; validate with the raw body string.
- Node helpers: `validateRequest(authToken, twilioSignature, url, params)` (form encoded) and `validateRequestWithBody(authToken, twilioSignature, url, body)` (JSON). Pitfalls listed: frameworks trimming whitespace, trailing-slash rewrites.
- UNVERIFIED: Twilio SIP trunk call-detail/status webhook options and their fields; Twilio price list; Elastic SIP Trunking CallToken beta availability.

---------------------------------------------------------------------------------------------------

## 3. STRIPE

Version seen: Stripe API version shown in docs `2026-11-18.endive` (`Stripe-Version` header in every curl example, and equal to `ApiVersion` inside `stripe@23.3.0`). Node SDK: npm `stripe@23.3.0` latest, MIT, `engines.node >= 20`. Sources fetched:
- https://docs.stripe.com/webhooks
- https://docs.stripe.com/api/checkout/sessions/create
- https://docs.stripe.com/api/customer_portal/sessions/create
- https://docs.stripe.com/api/billing/meter-event/create ; https://docs.stripe.com/api/billing/meter/create
- https://docs.stripe.com/billing/subscriptions/usage-based/recording-usage-api
- https://docs.stripe.com/billing/subscriptions/webhooks
- https://docs.stripe.com/api/idempotent_requests
Auth: secret key `Authorization: Bearer sk_...` (curl `-u key:`). Version pin: send `Stripe-Version` or rely on the SDK pin.

### 3.1 Webhook signature verification
- Header `Stripe-Signature`: comma-separated `t=<unix seconds>`, one or more `v1=<hex>`, plus `v0` (sandbox only, ignore) and optional debug entries `secret`, `destination`, `payload` (not covered by HMAC; never use for auth; ignore unknown entries). Signed string `"{t}.{rawBody}"`; HMAC-SHA256 hex with the endpoint secret `whsec_...`; compare constant-time against every `v1`; reject if timestamp outside tolerance. Library default tolerance 5 minutes; do not pass 0 (disables the recency check).
- Node (types read in `stripe@23.3.0`): `stripe.webhooks.constructEvent(payload: string|Buffer, header: string, secret: string, tolerance?: number, cryptoProvider?, receivedAt?) -> Event`; `constructEventAsync` returns a Promise; also `verifyHeader`, `constructEventWithoutVerification`. Raw body is required (framework must not alter it). For thin (v2) events the SDK has `stripe.parseEventNotification(payload, header, secret, tolerance?, ...)` (in `stripe.core.d.ts`). The webhooks page code samples shown were Ruby/Python; the Node form is from the SDK types.
- Secret source: Workbench Webhooks tab or the `webhook_endpoint.signing_secret` from `POST /v2/core/event_destinations` (with `include: ["webhook_endpoint.signing_secret"]`) or `stripe listen` for local. Different secret per endpoint and per mode (test/live). Roll secret: old secret can stay valid up to 7 days, and the header then carries one `v1` per active secret.
- Delivery: return 2xx quickly before heavy work; 3xx counts as failure; live mode retries up to 3 days with exponential backoff; sandbox retries 3 times over a few hours; manual resend in Dashboard up to 15 days, CLI `stripe events resend` up to 30 days; no ordering guarantee; dedupe on `event.id`; also two separate events can describe one thing, so key on `data.object.id` + `type`. Up to 16 event destinations. TLS 1.2 or 1.3 only. Source IPs are published (https://docs.stripe.com/ips) for allowlisting (page not fetched).
- Two event styles: snapshot (full object, `data.object`) and thin (v2 notifications). For subscriptions use snapshot events.

Events to handle for subscriptions (from the subscription webhooks page): `checkout.session.completed` (named on the Checkout docs and in webhook docs for redirect behaviour; its payload fields not fetched), `customer.subscription.created|updated|deleted|paused|resumed|trial_will_end`, `invoice.created|finalized|finalization_failed|paid|payment_failed|payment_action_required|upcoming|updated`, `payment_intent.succeeded`, `charge.refunded`, `charge.dispute.created`, `radar.early_fraud_warning.created`, `customer.updated`, `entitlements.active_entitlement_summary.updated`. After `invoice.paid`, retrieve the subscription and confirm `status = active` before granting access. API version `2025-03-31.basil` and later: a subscription invoice has non-null `parent` with `parent.type = "subscription_details"` and the id at `parent.subscription_details.subscription` (older versions: `invoice.subscription`).
Subscription `status` enum: `trialing, active, incomplete, incomplete_expired, past_due, canceled, unpaid, paused`. Revoke access on `canceled` or `unpaid`; notify on `past_due`.
Meter error events (thin): `v1.billing.meter.error_report_triggered`, `v1.billing.meter.no_meter_found`; they need a separate thin event destination (`event_payload: "thin"`).

Event envelope fixture (snapshot, structure only; standard Event shape is not on the fetched pages, so only the fields the pages name are listed):
```json
{ "id": "evt_SYNTH", "type": "invoice.paid", "created": 1798765432, "data": { "object": { } } }
```
UNVERIFIED on fetched pages: full Event object field list (`api_version`, `livemode`, `request`, `pending_webhooks`); fetch https://docs.stripe.com/api/events/object before building fixtures.

### 3.2 Checkout Session for subscriptions (hosted)
- `POST https://api.stripe.com/v1/checkout/sessions` (form-encoded). Key params: `mode` (required: `payment|setup|subscription`), `line_items[0][price]` + `line_items[0][quantity]` (subscription mode max 20 recurring and 20 one-time items), `success_url` (required unless `ui_mode` is `embedded_page`/`elements`), `cancel_url`, `customer` (existing id) or `customer_email`, `client_reference_id` (max 200 chars), `metadata` (map), `subscription_data` (object; sub-fields not expanded on the fetched page, UNVERIFIED which ones), `payment_method_collection` (`always|if_required`, subscription only), `allow_promotion_codes`, `expires_at` (30 min to 24 h; default 24 h), `locale`, `ui_mode` (`hosted_page` default | `embedded_page` | `form` | `elements`), `automatic_tax`, `tax_id_collection`, `billing_address_collection` (`auto|required`).
- Response fields shown: `id` (`cs_test_...`), `object: "checkout.session"`, `url` (hosted page URL), `status` (example `open`), `payment_status`, `mode`, `customer`, `subscription` (null until completed), `client_reference_id`, `metadata`, `expires_at`, `success_url`, `cancel_url`, `ui_mode`, `livemode`, `amount_total`, `currency`, `customer_details`.
- Idempotency: send `Idempotency-Key` header (see 3.5).
- Fixture (response, structure):
```json
{ "id": "cs_test_SYNTH", "object": "checkout.session", "mode": "subscription", "status": "open", "payment_status": "unpaid",
  "url": "https://checkout.stripe.com/c/pay/cs_test_SYNTH", "customer": null, "subscription": null,
  "client_reference_id": "tenant_000", "metadata": {}, "expires_at": 1798851832, "ui_mode": "hosted_page", "livemode": false }
```
- Fulfilment pattern: the `checkout.session.completed` handler reads `client_reference_id`/`metadata` to map to our tenant (design suggestion; `checkout.session.completed` payload not fetched).

### 3.3 Customer Portal session
- `POST https://api.stripe.com/v1/billing_portal/sessions`; params `customer` (existing id; or `customer_account`), `return_url`, `configuration` (id; default configuration if omitted), `flow_data` (deep links), `locale`, `on_behalf_of`, `after_expiration`.
- Response: `{id: "bps_...", object: "billing_portal.session", configuration, created, customer, flow, livemode, locale, on_behalf_of, return_url, url}`. Redirect the user to `url`. Portal behaviour must be configured first in a portal configuration (Dashboard or `/v1/billing_portal/configurations`, not fetched; UNVERIFIED which features are on by default).
```json
{ "id": "bps_SYNTH", "object": "billing_portal.session", "configuration": "bpc_SYNTH", "customer": "cus_SYNTH", "flow": null,
  "livemode": false, "locale": null, "on_behalf_of": null, "return_url": "https://app.example.test/billing", "url": "https://billing.stripe.com/p/session?secret=SYNTH" }
```

### 3.4 Usage-based billing: Billing Meters and meter events
- Create meter: `POST /v1/billing/meters` with `display_name` (required, max 250), `event_name` (required, max 100), `default_aggregation[formula]` (required; example `sum`; full enum not on page, UNVERIFIED beyond `sum`), `customer_mapping[type]=by_id` + `customer_mapping[event_payload_key]=stripe_customer_id`, `value_settings[event_payload_key]=value`, `event_time_window` (`day|hour`, optional). Response `{id: "mtr_...", object: "billing.meter", status: "active", ...}`.
- Record usage: `POST https://api.stripe.com/v1/billing/meter_events`:
  - `event_name` (required, max 100 chars, must match a meter),
  - `payload` (required map): must contain the meter's `customer_mapping.event_payload_key` (default `stripe_customer_id`) and `value_settings.event_payload_key` (default `value`); value accepts decimals,
  - `identifier` (optional, max 100 chars; auto-generated if omitted; UUID-like recommended). "Stripe enforces uniqueness within a rolling period of at least 24 hours". This is the idempotency field for usage; reuse the same `identifier` on retries (for example derive from `conversation_id`),
  - `timestamp` (optional, Unix seconds, must be within the past 35 calendar days or up to 5 minutes in the future; default now).
  - Response: `{object: "billing.meter_event", created, event_name, identifier, livemode, payload:{value, stripe_customer_id}, timestamp}`.
- Limits: live mode 1000 calls/s per account (separate from global limit); one concurrent call per customer per meter; sandbox counts toward the global limit; 10,000 unique dimension combinations per meter per hour and 100 per customer per meter (only for configured dimensions). 429 -> exponential backoff. High-volume v2 meter event stream exists (10,000 events/s live, session token valid 15 min) but is not needed.
- Processing is asynchronous: summaries and upcoming invoices lag. Accepting an event inside 35 days does not guarantee it lands on an invoice: report before the invoice finalizes. Errors surface later as thin events with codes `meter_event_customer_not_found, meter_event_no_customer_defined, meter_event_dimension_count_too_high, archived_meter, timestamp_too_far_in_past, timestamp_in_future, meter_event_value_not_found, meter_event_invalid_value, no_meter`.
```json
{ "object": "billing.meter_event", "created": 1798765432, "event_name": "call_minutes", "identifier": "conv_0000...",
  "livemode": false, "payload": { "value": "3", "stripe_customer_id": "cus_SYNTH" }, "timestamp": 1798765000 }
```
- Pricing/subscription wiring (attaching a metered price with `recurring.usage_type=metered` and `meter`) was not on a fetched page: UNVERIFIED here (page https://docs.stripe.com/billing/subscriptions/usage-based/implementation-guide not fetched).

### 3.5 Idempotency (all POST)
- Header `Idempotency-Key` (SDK option `idempotencyKey`), up to 255 chars, V4 UUID suggested; API v1 stores status and body of the first request (even 500s) and replays them; keys may be pruned after at least 24 h; different parameters with the same key return an error; validation failures and concurrent conflicts are not saved and can be retried; GET and DELETE ignore it.
- A replayed answer carries the header `Idempotent-Replayed: true` (docs.stripe.com/error-low-level, read 2026-12-26). It is the stored first response, so it can name an object deleted since (Q142).
- Pending invoice items and a cancel (docs.stripe.com/billing/invoices/subscription and /billing/subscriptions/cancel, read 2026-12-26): a subscription set to cancel at period end has its pending items on the final invoice; one canceled at once does not, unless an invoice is asked for. To stop it, delete the items. From the docs, not tried on a test clock.

### 3.6 Stripe UNVERIFIED gaps
Full Event object fields; `checkout.session.completed` payload; `subscription_data` sub-fields; portal configuration defaults; metered price creation fields; pricing of Stripe fees; Stripe IP list contents; whether `constructEvent` accepts `Uint8Array` payloads in `stripe@23.3.0` (type is `WebhookPayload`; definition not expanded here).

---------------------------------------------------------------------------------------------------

## 4. GOOGLE CALENDAR

Sources fetched (seen 2026-12-09):
- https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query
- https://developers.google.com/workspace/calendar/api/v3/reference/events/insert
- https://developers.google.com/workspace/calendar/api/auth
- https://developers.google.com/workspace/calendar/api/guides/errors
- https://developers.google.com/workspace/calendar/api/guides/quota
npm: `googleapis@191.0.0` (Apache-2.0) and `@googleapis/calendar@20.2.0` (Apache-2.0) exist per registry view; client choice is ours (not required by docs).

### 4.1 freeBusy.query
- `POST https://www.googleapis.com/calendar/v3/freeBusy`. Body: `timeMin` (RFC3339), `timeMax` (RFC3339), `timeZone` (default UTC), `groupExpansionMax` (max 100), `calendarExpansionMax` (max 50), `items[].id` (calendar or group id). Accepted scopes (any one): `calendar.readonly`, `calendar`, `calendar.events.freebusy`, `calendar.freebusy` (all under `https://www.googleapis.com/auth/`). (Page also says authorization is optional.)
- Response: `kind: "calendar#freeBusy"`, `timeMin`, `timeMax`, `calendars.{calendarId}.busy[] {start, end}` (start inclusive, end exclusive), `calendars.{calendarId}.errors[] {domain, reason}`, `groups.{key}.calendars[]`, `groups.{key}.errors[]`. Error reasons: `groupTooBig`, `tooManyCalendarsRequested`, `notFound`, `internalError` (more may be added; handle unknown).
- Limits: not a query-level cap beyond the above (UNVERIFIED max `timeMax - timeMin` span).
```json
{ "kind": "calendar#freeBusy", "timeMin": "2026-01-01T00:00:00Z", "timeMax": "2026-01-02T00:00:00Z",
  "calendars": { "primary": { "busy": [ { "start": "2026-01-01T15:00:00Z", "end": "2026-01-01T16:00:00Z" } ], "errors": [] } } }
```

### 4.2 events.insert with client-supplied id (idempotent create)
- `POST https://www.googleapis.com/calendar/v3/calendars/{calendarId}/events`. Query: `sendUpdates` (`all | externalOnly` default | `none`), `conferenceDataVersion` (0 default | 1), `supportsAttachments` (default false). Scopes (any one): `calendar`, `calendar.events`, `calendar.app.created`, `calendar.events.owned`.
- Body: `start` and `end` required (`date` for all-day, or `dateTime` RFC3339 with offset unless `timeZone` set; `timeZone` IANA, required for recurring); optional `summary, description, location, attendees[], recurrence[], reminders, status, visibility, transparency`, and `id`.
- Client-supplied `id`: allowed characters lowercase a-v and digits 0-9 (base32hex), length 5 to 1024, unique per calendar, UUID recommended (without hyphens implied by the charset; hyphens are not in the allowed set), supply either `id` or `iCalUID` not both. Page warns "collisions may not be detected at creation time".
- Duplicate: errors guide says `409` with reason `duplicate` ("generate a new ID ... or use update"). So a retry with the same id returns 409 duplicate (then GET the event by id to confirm it is ours). Note the insert page itself says nothing about 409; the 409 comes from the errors page.
- Errors/limits: 403 `userRateLimitExceeded`, 403 `rateLimitExceeded` (also 429 `rateLimitExceeded`), 403 `quotaExceeded`, 500 `backendError`: exponential backoff. 410 `fullSyncRequired|updatedMinTooLongAgo|deleted` for sync use. Quotas: 10,000 requests/min per project, 600 requests/min per user per project (sliding window).
```json
{ "id": "0123456789abcdefghijklmnopqrstuv", "summary": "Consultation", "start": { "dateTime": "2026-01-01T10:00:00-05:00", "timeZone": "America/New_York" },
  "end": { "dateTime": "2026-01-01T10:30:00-05:00", "timeZone": "America/New_York" }, "attendees": [ { "email": "caller@example.test" } ] }
```
Id idempotency design hint (not a doc claim): derive the id deterministically from the booking id by hex or base32hex encoding (hex digits 0-9 a-f are a subset of the allowed set).

### 4.3 Minimal OAuth scope for free/busy plus event write
- No single scope appears in both lists: free/busy accepts `calendar.readonly | calendar | calendar.events.freebusy | calendar.freebusy`; insert accepts `calendar | calendar.events | calendar.app.created | calendar.events.owned`. Narrowest documented pair: `https://www.googleapis.com/auth/calendar.freebusy` (availability only) + `https://www.googleapis.com/auth/calendar.events.owned` (view, create, change, delete events on calendars the user owns). `calendar.events.freebusy` instead covers calendars the user can access but does not own. `calendar.app.created` only reaches secondary calendars the app itself creates, so the receptionist would have to create and use a dedicated calendar and could not read the user's primary calendar busy times with it. Single broad scope `calendar` satisfies both but is full access (Google advises avoiding it).
- Page does not label scopes sensitive or restricted; public-app verification requirement is mentioned generally. UNVERIFIED: the sensitivity classification of each scope and whether `calendar.events.owned` + `calendar.freebusy` avoid the restricted-scope security assessment (check the OAuth scopes list page https://developers.google.com/identity/protocols/oauth2/scopes and the verification docs before a public launch).
- UNVERIFIED: refresh token lifetime for apps in "Testing" vs "Production" consent-screen status; `watch`/push-notification channel contracts (not needed for v1 free/busy polling).

---------------------------------------------------------------------------------------------------

## 5. CONTRACT REGISTER (CSV)

Notes: `status` is DOCS_VERIFIED only where the whole operation contract was read on an official page; UNVERIFIED where a core element (such as signature headers) is missing. `owner` is a role placeholder (the human assignee is for the caller to fill). Commas inside fields are avoided; separators inside fields use `;`.

```csv
provider,operation,official_source,version_or_date,auth,signature_or_idempotency,evidence,status,owner
Phonic,webhook create/get-secret/list,https://docs.phonic.ai/api-reference/webhooks/create,docs+openapi 1.0.0 seen 2026-12-09,Authorization: Bearer <API key>,n/a (returns signing_secret whsec_),openapi.yaml /webhooks paths; create page,DOCS_VERIFIED,voice-integration
Phonic,webhook delivery signature (inbound to us),https://github.com/Phonic-Co/skills (skills/phonic-post-call/SKILL.md) + https://docs.svix.com/receiving/verifying-payloads/how-manual,seen 2026-12-09,whsec_ signing secret,Svix: svix-id/svix-timestamp/svix-signature; HMAC-SHA256 base64 of id.timestamp.rawBody; 300 s tolerance in svix/standardwebhooks SDK; Phonic-specific headers not on any Phonic page,Phonic skill says svix; no Phonic page lists headers; SDK has no verifier,UNVERIFIED,voice-integration
Phonic,webhook event conversation.ended,https://docs.phonic.ai/docs/build/with-webhooks/post-call-webhooks/conversation-ended,seen 2026-12-09,signing secret (see delivery row),dedupe on conversation.id+event_type (no event id field),page example + phonic@0.33.12 overrides.d.ts,DOCS_VERIFIED,voice-integration
Phonic,webhook event conversation.analysis,https://docs.phonic.ai/docs/build/with-webhooks/post-call-webhooks/conversation-analysis,seen 2026-12-09,signing secret,dedupe on conversation.id+event_type,page example + SDK types,DOCS_VERIFIED,voice-integration
Phonic,webhook event conversation.transferred,https://docs.phonic.ai/docs/build/with-webhooks/post-call-webhooks/conversation-transferred,seen 2026-12-09,signing secret,dedupe on conversation.id+event_type,page example + SDK types,DOCS_VERIFIED,voice-integration
Phonic,get conversation,https://docs.phonic.ai/api-reference/conversations/get,openapi 1.0.0 seen 2026-12-09,Authorization: Bearer <API key>,n/a (read; audio_url presigned 1 day),openapi /conversations/{id} + Conversation schema,DOCS_VERIFIED,voice-integration
Phonic,list conversations (cursor pagination),https://docs.phonic.ai/openapi.yaml (path /conversations),openapi 1.0.0 seen 2026-12-09,Authorization: Bearer <API key>,n/a (cursor before/after; limit 1-100),openapi parameters,DOCS_VERIFIED,voice-integration
Phonic,delete conversation (recording+transcript),https://docs.phonic.ai/docs/platform/retention,seen 2026-12-09,Authorization: Bearer <API key>,async irreversible; 409 if active,retention page + openapi DELETE /conversations/{id},DOCS_VERIFIED,voice-integration
Phonic,data retention policy per agent,https://docs.phonic.ai/docs/platform/retention,seen 2026-12-09,Authorization: Bearer <API key>,n/a (custom/ZDR Enterprise-only),retention page + openapi DataRetentionPolicy,DOCS_VERIFIED,voice-integration
Phonic,webhook tool create,https://docs.phonic.ai/api-reference/tools/create,seen 2026-12-09,Authorization: Bearer <API key>,n/a,tools create page + openapi /tools,DOCS_VERIFIED,voice-integration
Phonic,webhook tool call to our server,https://docs.phonic.ai/docs/build/tools/webhook_tools,seen 2026-12-09,custom static headers via endpoint_headers (no signature),none documented; make our handler idempotent; timeout default 5000 ms; response schema undefined (16000 char cap),webhook_tools page + create page; response status handling and retries not documented,UNVERIFIED,voice-integration
Phonic,agent configuration endpoint (per-call),https://docs.phonic.ai/docs/build/with-webhooks/agent-configuration-endpoint,seen 2026-12-09,custom static headers (no signature documented),none; failure ends the call (ended_by configuration_endpoint_*),doc page + openapi AgentConfigurationEndpoint,DOCS_VERIFIED,voice-integration
Phonic,agent create/update/upsert + version_number,https://docs.phonic.ai/api-reference/agents/create,openapi 1.0.0 seen 2026-12-09,Authorization: Bearer <API key>,n/a (PATCH returns version_number; rollback not documented),openapi /agents* + create page,DOCS_VERIFIED,voice-integration
Phonic,custom phone number via Twilio SIP (inbound),https://docs.phonic.ai/docs/phone-numbers/using_custom_phone_numbers,seen 2026-12-09,no credentials inbound (static origination URI sip:2j1rahun317.us.sip.livekit.cloud),n/a; E.164 Request-URI user part required,custom numbers page,DOCS_VERIFIED,telephony
Phonic,transfer tools and failure handling,https://docs.phonic.ai/docs/build/tools/transfer_tools,seen 2026-12-09,tool config via API key,n/a; on_transfer_no_answer return_to_assistant|keep_retrying,transfer tools page; busy/reject outcomes undocumented,DOCS_VERIFIED,telephony
Phonic,rate limits,https://docs.phonic.ai/docs/platform/rate_limits,seen 2026-12-09,n/a,429 on breach; no headers documented,rate limits page,DOCS_VERIFIED,voice-integration
Phonic,pricing,https://phonic.ai/pricing,seen 2026-12-09 (summarised fetch),n/a,n/a,pricing page (re-check before quoting),DOCS_VERIFIED,commercial
Phonic,npm SDK phonic,https://www.npmjs.com/package/phonic,0.33.12 MIT seen 2026-12-09,API key,no webhook verifier in SDK,npm registry + tarball read,DOCS_VERIFIED,voice-integration
Twilio,elastic SIP origination URI,https://www.twilio.com/docs/sip-trunking/api/originationurl-resource,seen 2026-12-09,Twilio account auth (REST),n/a; sip: scheme only; failover after 4 s,origination-url resource + sip-trunking page; sip_url examples inconsistent,DOCS_VERIFIED,telephony
Twilio,caller ID preservation on origination,https://www.twilio.com/docs/sip-trunking,seen 2026-12-09,n/a,n/a; From header preservation not stated (Diversion carries dialed number),sip-trunking page,UNVERIFIED,telephony
Twilio,request validation X-Twilio-Signature,https://www.twilio.com/docs/usage/security,seen 2026-12-09,Auth Token,HMAC-SHA1 base64 of URL + sorted form params; JSON uses bodySHA256 query param,security page,DOCS_VERIFIED,platform
Stripe,webhook signature verification,https://docs.stripe.com/webhooks,api 2026-11-18.endive; stripe@23.3.0,whsec_ endpoint secret,Stripe-Signature t=;v1= HMAC-SHA256 of t.rawBody; 300 s default tolerance; dedupe on event.id,webhooks page + SDK Webhooks.d.ts,DOCS_VERIFIED,billing
Stripe,checkout session (subscription mode),https://docs.stripe.com/api/checkout/sessions/create,api 2026-11-18.endive,Bearer secret key,Idempotency-Key header (<=255 chars; 24 h min retention),create page; subscription_data sub-fields not expanded,DOCS_VERIFIED,billing
Stripe,customer portal session,https://docs.stripe.com/api/customer_portal/sessions/create,api 2026-11-18.endive,Bearer secret key,Idempotency-Key header,create page,DOCS_VERIFIED,billing
Stripe,billing meter create,https://docs.stripe.com/api/billing/meter/create,api 2026-11-18.endive,Bearer secret key,Idempotency-Key header,create page; aggregation formula enum not fully listed,DOCS_VERIFIED,billing
Stripe,billing meter event create,https://docs.stripe.com/api/billing/meter-event/create,api 2026-11-18.endive,Bearer secret key,identifier field (<=100 chars; unique over >=24 h) plus Idempotency-Key,create page + recording-usage-api page,DOCS_VERIFIED,billing
Stripe,subscription lifecycle events,https://docs.stripe.com/billing/subscriptions/webhooks,api 2026-11-18.endive,signed webhook,dedupe on event.id,subscription webhooks page,DOCS_VERIFIED,billing
Stripe,metered price attached to subscription,https://docs.stripe.com/billing/subscriptions/usage-based/implementation-guide,not fetched,Bearer secret key,Idempotency-Key header,page not fetched,UNVERIFIED,billing
Google Calendar,freeBusy.query,https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query,seen 2026-12-09,OAuth2 scope calendar.freebusy (or calendar.events.freebusy),n/a (read),reference page,DOCS_VERIFIED,calendar
Google Calendar,events.insert with client id,https://developers.google.com/workspace/calendar/api/v3/reference/events/insert,seen 2026-12-09,OAuth2 scope calendar.events.owned (or calendar.events),client id a-v 0-9 length 5-1024; 409 duplicate (errors guide),insert page + errors guide,DOCS_VERIFIED,calendar
Google Calendar,OAuth scope sensitivity classification,https://developers.google.com/identity/protocols/oauth2/scopes,not fetched,OAuth2,n/a,scope list page not fetched; auth page does not classify,UNVERIFIED,calendar
Twilio,messages create (SMS via Messaging Service),https://www.twilio.com/docs/messaging/api/message-resource,page modified 2026-03-09; twilio@6.4.0 seen 2026-12-11,Account SID + Auth Token (SDK),none documented for create: a timeout or 5xx is `unknown` and never re-sent; statusCallback per message,message-resource page + twilio@6.4.0 message.d.ts (messagingServiceSid; to; body; statusCallback),DOCS_VERIFIED,platform
Twilio,message status callback (inbound to us),https://www.twilio.com/docs/messaging/api/message-resource,page modified 2026-03-09,X-Twilio-Signature (Auth Token),dedupe status:<MessageSid>:<MessageStatus>; ErrorCode on failed or undelivered; parameters may change without notice,message-resource page,DOCS_VERIFIED,platform
Twilio,status callback body field MessagingServiceSid,https://www.twilio.com/docs/messaging/api/message-resource,not confirmed,n/a,UNVERIFIED that callbacks carry it; sender also sent as signed query parameter m,none read,UNVERIFIED,platform
Twilio,inbound SMS webhook with Advanced Opt-Out (OptOutType STOP/START/HELP),https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out,page modified 2026-09-25,X-Twilio-Signature (Auth Token),dedupe inbound:<MessageSid>; reply with empty TwiML; the app never answers STOP START or HELP,advanced-opt-out page,DOCS_VERIFIED,platform
Twilio,webhook signature validation (Messaging),https://www.twilio.com/docs/usage/webhooks/webhooks-security,page seen 2026-11-18,Auth Token (HMAC-SHA1); shared key HMAC-SHA256 not used,URL exact incl. query + sorted form params; twilio/lib/webhooks validateRequest,webhooks-security page + SDK webhooks.d.ts,DOCS_VERIFIED,platform
Twilio,error 21610 recipient opted out,https://www.twilio.com/docs/api/errors/21610,page modified 2026-03-11,n/a,permanent suppression for that recipient and sender; never retried,error page,DOCS_VERIFIED,platform
Twilio,error 30034 unregistered 10DLC traffic,https://www.twilio.com/docs/api/errors/30034,page modified 2026-04-21,n/a,messages from a number not tied to an approved campaign are blocked,error page,DOCS_VERIFIED,platform
Twilio,verbal consent script (errors 30909 and 30979),https://www.twilio.com/docs/api/errors/30979,page modified 2026-12-08,n/a,exact words filed with the campaign; consent-v1 is versioned in code,error pages,DOCS_VERIFIED,platform
Twilio,A2P 10DLC fees and review time,https://www.twilio.com/docs/messaging/compliance/a2p-10dlc,page modified 2026-10-30; fee help articles not readable,n/a,n/a; amounts from search summaries only,a2p page (fees from search summaries),UNVERIFIED,commercial
Twilio,error codes 21211 21214 21217 21401 21614 30007 and 21606 (adapter classification),https://www.twilio.com/docs/api/errors,not fetched,n/a,n/a; classified as bad number or sender problem from the public error directory by name only,none read in this pass,UNVERIFIED,platform
Resend,send email with idempotencyKey (SDK resend@6.43.1),https://resend.com/docs/api-reference/emails/send-email,seen 2026-12-09; resend@6.43.1 types read 2026-12-11,Bearer API key,Idempotency-Key = delivery id (SDK idempotencyKey option); no tags or tracking fields sent,send-email page + resend@6.43.1 index.d.mts,DOCS_VERIFIED,platform
```

---------------------------------------------------------------------------------------------------

## 6. GOOGLE CALENDAR (pass 2): events.get, patch, update, delete

Task research:provider-contracts-2. Seen 2026-12-09. Sources (all fetched, summarised by the fetch tool):
- https://developers.google.com/workspace/calendar/api/v3/reference/events/get ; .../patch ; .../update ; .../delete
- https://developers.google.com/workspace/calendar/api/guides/errors
- https://developers.google.com/workspace/calendar/api/guides/version-resources

### 6.1 events.get
- `GET https://www.googleapis.com/calendar/v3/calendars/{calendarId}/events/{eventId}` (`primary` keyword allowed). No body. Optional query: `maxAttendees`, `timeZone` (default calendar zone), `alwaysIncludeEmail` (deprecated, ignored).
- Scopes (any one; page says auth is optional): `calendar.readonly`, `calendar`, `calendar.events.readonly`, `calendar.events`, `calendar.app.created`, `calendar.events.freebusy`, `calendar.events.owned`, `calendar.events.owned.readonly`, `calendar.events.public.readonly` (all under `https://www.googleapis.com/auth/`).
- Success: an Events resource (includes `etag`). The reference page lists no error codes; use the errors guide (404 `notFound`: never existed or no access). Whether a deleted event is still returned with `status: "cancelled"` is not stated on this page, UNVERIFIED.
- By iCalUID instead of id: `events.list` with `iCalUID`.

### 6.2 events.patch vs events.update
- `PATCH .../calendars/{calendarId}/events/{eventId}` and `PUT` (update) on the same path. Query on both: `sendUpdates` (`all | externalOnly` default | `none`), `conferenceDataVersion` (0 default | 1), `supportsAttachments` (default false), `maxAttendees`, `eventLabelVersion` (0|1), `sendNotifications` (deprecated, use `sendUpdates`), `alwaysIncludeEmail` (ignored).
- Scopes for both (any one): `calendar`, `calendar.events`, `calendar.app.created`, `calendar.events.owned`.
- Patch: body holds only the fields to change; omitted fields stay; **array fields you send replace the whole array** (for example `attendees`, `reminders.overrides`, `recurrence`). Page: each patch costs 3 quota units and recommends get-then-update instead.
- Update: "does not support patch semantics and always updates the entire event resource"; for a partial change do `get`, modify, `update`, "using etags to ensure atomicity" (the only etag mention on these pages).
- Conditional writes: the versioning guide documents `If-Match: <etag from previous retrieval>` on update or delete; mismatch returns `412` reason `conditionNotMet` (errors guide: re-fetch and reapply). `If-None-Match` is for reads (304). Inserts are not conditional, but a supplied id fails if it already exists. The patch and update reference pages themselves do not list `If-Match`; the support comes from the guide. Whether `If-Match` is honoured on PATCH specifically is UNVERIFIED (guide says "updates or deletes").
- Design implication: for booking reschedule use `patch` with only `start`/`end` (never send partial `attendees`), pass `sendUpdates` explicitly, and send `If-Match` when the etag is known.
```json
PATCH /calendar/v3/calendars/primary/events/0123456789abcdefghijklmnopqrstuv?sendUpdates=none
If-Match: "etag-from-get"
{ "start": { "dateTime": "2026-01-02T10:00:00-05:00", "timeZone": "America/New_York" },
  "end":   { "dateTime": "2026-01-02T10:30:00-05:00", "timeZone": "America/New_York" } }
```

### 6.3 events.delete
- `DELETE .../calendars/{calendarId}/events/{eventId}`. Query: `sendUpdates` (`all | externalOnly` default | `none`), `sendNotifications` (deprecated). Scopes (any one): `calendar`, `calendar.events`, `calendar.app.created`, `calendar.events.owned`. No body; success returns an empty body (the page does not print the status; 204 is the conventional value, UNVERIFIED on this page).
- Already deleted: reference page silent. Errors guide: `410 Gone` reason `deleted` ("Resource has been deleted"), and its note says a 410 "can occur" when deleting an already-deleted event and "no further action is necessary". `404 notFound` means never existed or caller cannot access the calendar. So treat both 404 and 410 on delete as idempotent success only after checking the 404 is not an access problem; 410 `deleted` is safe to treat as done.
- `If-Match` on delete is supported per the versioning guide; mismatch is `412 conditionNotMet`.
- Other errors/limits: see 4.2 (403/429 rate reasons, 500 `backendError`, exponential backoff).

---------------------------------------------------------------------------------------------------

## 7. GOOGLE OAUTH 2.0 for web server applications

Sources: https://developers.google.com/identity/protocols/oauth2/web-server ; https://developers.google.com/identity/protocols/oauth2 (refresh token expiration section) ; https://support.google.com/cloud/answer/15549945 (publishing status) ; https://developers.google.com/identity/protocols/oauth2/native-app (PKCE only). Seen 2026-12-09.

- Authorization endpoint `GET https://accounts.google.com/o/oauth2/v2/auth` (HTTPS only). Params: `client_id`, `redirect_uri` (exact match with registered URI, else `redirect_uri_mismatch`), `response_type=code`, `scope` (space separated) are required. `access_type` recommended: `online` default | `offline` (needed to receive a refresh token). `state` recommended (CSRF; echoed back; verify). `include_granted_scopes=true` optional (incremental authorization). `enable_granular_consent` default true (only matters for pre-2019 clients). `login_hint` optional. `prompt` optional space-delimited: `none` (alone), `consent`, `select_account`; omitted means the user is prompted only the first time.
- PKCE: the web-server page does NOT mention PKCE (UNVERIFIED for this flow). The installed/native-app page documents `code_challenge` and `code_challenge_method` (`S256` recommended or `plain`) on the auth request and `code_verifier` on the token request. Sending PKCE on a web flow is plausible but not documented here; keep `client_secret` and `state` as the documented protections.
- Code exchange `POST https://oauth2.googleapis.com/token`, form body: `client_id`, `client_secret` (the page's table marks it optional; confidential web clients send it), `code`, `grant_type=authorization_code`, `redirect_uri` (must match). Optional `DPoP` header (proof JWT) exists.
- Refresh: same endpoint with `client_id`, `client_secret` (optional per page), `grant_type=refresh_token`, `refresh_token`. Response 200 with a new access token (the page does not say a new refresh token is returned; keep the stored one).
- Token response fields: `access_token`, `expires_in` (seconds), `token_type` (`Bearer`), `scope` (space-delimited granted scopes; check it, users can untick scopes under granular consent), `refresh_token` (only if `access_type=offline`), `refresh_token_expires_in` (only for time-based grants). Ignore unknown fields.
- Refresh token issuance: returned on the first authorization with `access_type=offline`. To get a new one when the user already granted, the user must revoke the grant or you must send `prompt=consent` (page wording is in the DPoP paragraph; the oauth2 overview treats it generally).
- Revocation: `POST https://oauth2.googleapis.com/revoke` with `token` param (access or refresh token, form body or query). 200 success; errors 400. Revoking a refresh token also kills its access tokens; it revokes the project-level grant for all clients in the project; full effect "may take some time".
- Refresh token stops working when (overview page): user revoked access; unused for 6 months; user changed password and the token holds Gmail scopes; account exceeded the live-token cap (100 per Google Account per client id; the oldest is silently invalidated); time-based access expired; admin set a requested service to Restricted (`admin_policy_enforced`); GCP session-length control exceeded.
- Testing status: for external user type with publishing status Testing, the authorization (and its refresh token) expires 7 days after consent, unless only `openid`/`userinfo.email`/`userinfo.profile` are requested. Any Calendar scope removes the exemption. Production status removes the 7-day rule (Google's page states the Testing rule; "Production has no 7-day expiry" is an inference, the other expiry reasons still apply).
- `invalid_grant`: on code exchange = code invalid, malformed, or already used (restart flow); on refresh = token expired or invalidated (re-consent needed); can also mean account deleted or disabled; DPoP failures too. Design: on `invalid_grant` mark the calendar connection `needs_reauth`, stop booking attempts, notify the tenant.
```json
{ "access_token": "ya29.SYNTH", "expires_in": 3599, "token_type": "Bearer",
  "scope": "https://www.googleapis.com/auth/calendar.events.owned https://www.googleapis.com/auth/calendar.freebusy",
  "refresh_token": "1//SYNTH" }
```

---------------------------------------------------------------------------------------------------

## 8. RESEND (email)

Sources: https://resend.com/docs/api-reference/emails/send-email ; .../api-reference/rate-limit ; .../api-reference/errors ; https://resend.com/docs/webhooks/event-types ; .../webhooks/verify-webhooks-requests ; .../webhooks/retries-and-replays ; npm registry `resend`. Seen 2026-12-09.

- `POST https://api.resend.com/emails`; headers `Authorization: Bearer re_...`, `Content-Type: application/json`, optional `Idempotency-Key`.
- Body: required `from` (may be `Name <addr>`), `to` (string or array, max 50), `subject`. Optional `cc`, `bcc`, `reply_to`, `html`, `text` (auto-generated from html if omitted; empty string opts out), `react` (Node SDK only), `headers` (object), `attachments[]` (`content` buffer/base64, `filename`, `path` URL, `content_type`, content id for `cid:` images; 40 MB max after base64), `tags[]` (`name`, `value`: ASCII letters, digits, `_`, `-`, max 256 chars each), `template` (`id`, `variables`; cannot be combined with `html`/`text`/`react`), a scheduling field and a topic id field (the page does not name them; field names UNVERIFIED, check the OpenAPI before use).
- Idempotency: header `Idempotency-Key`, unique per request, keys expire after 24 h, max 256 chars. Errors: 400 `invalid_idempotency_key`, 409 `concurrent_idempotent_requests`, 409 `invalid_idempotent_request` (same key, different payload).
- Success: `{ "id": "<uuid>" }` (status code not printed on the page; 200 is the usual value, UNVERIFIED).
- Rate limit: 10 requests/second per team across all keys (raisable on request). Headers `ratelimit-limit`, `ratelimit-remaining`, `ratelimit-reset`, `retry-after`; quota headers `x-resend-daily-quota` (Free plan), `x-resend-monthly-quota`. Over limit: 429. Quota errors 429 `daily_quota_exceeded`, `monthly_quota_exceeded`; 403 `email_above_quota`.
- Errors page lists names per status: 400 `validation_error`; 401 `missing_api_key`, `restricted_api_key`; 403 `invalid_permission`, `suspended_api_key`; 404 `not_found`; 422 `invalid_parameter`, `missing_required_field`, `invalid_attachment`; 429 `rate_limit_exceeded`; 500 `application_error`; 503 `service_unavailable`. The JSON error body shape is NOT shown on the fetched pages (UNVERIFIED; do not hard-code `{name,message,statusCode}`).
- SDK: npm `resend@6.43.0` latest, license MIT, dependencies `postal-mime`, `standardwebhooks`; optional peer `@react-email/render`.
- Webhooks: yes. Email events: `email.sent`, `email.scheduled`, `email.delivered`, `email.delivery_delayed`, `email.bounced` (permanent), `email.complained`, `email.failed`, `email.suppressed`, `email.opened`, `email.clicked`, `email.received` (inbound). Signed with Svix headers `svix-id`, `svix-timestamp`, `svix-signature`; verify on the RAW body with `resend.webhooks.verify({ payload, headers: { id, timestamp, signature }, webhookSecret })` (throws if invalid, returns parsed payload) or the `svix` package `new Webhook(secret).verify(raw, headers)`. Timestamp tolerance and the secret format are not stated (UNVERIFIED). Retries: exponential, about 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h; endpoints that keep failing are auto-disabled and the team is emailed; manual replay in the dashboard. Which HTTP codes count as success is not stated (UNVERIFIED; return 2xx).
```json
POST /emails  { "from": "Reception <booking@example.test>", "to": ["caller@example.test"], "subject": "Booking confirmed", "text": "See you Jan 2 at 10:00." }
```

---------------------------------------------------------------------------------------------------

## 9. STRIPE (pass 2): metered price, invoices.list, subscription status, events

Api version shown on pages: `2026-11-18.endive`. Sources: https://docs.stripe.com/billing/subscriptions/usage-based/implementation-guide ; https://docs.stripe.com/api/invoices/list ; https://docs.stripe.com/api/subscriptions/object ; https://docs.stripe.com/billing/subscriptions/webhooks. Seen 2026-12-09.

- **Important caveat on the guide**: the page is labelled "Not Recommended" for new work: "Unless you maintain an existing Billing Meters integration, use Metronome ... instead", and says adding metering to regular subscriptions should start with Metronome. Billing Meters still work and "you don't need to migrate" if already integrated. Product decision needed before building (see 3.4). Contract below is the Billing Meters path.
- Wiring (guide curl examples): (1) `POST /v1/billing/meters` with `display_name`, `event_name`, `default_aggregation[formula]` (`sum`, `count`, `last` per Dashboard choices), `customer_mapping[type]=by_id`, `customer_mapping[event_payload_key]=stripe_customer_id`, `value_settings[event_payload_key]=value`. (2) `POST /v1/prices` with `currency`, `unit_amount`, `billing_scheme=per_unit`, optional `transform_quantity[divide_by]` and `[round]`, `recurring[usage_type]=metered`, `recurring[interval]=month`, `recurring[meter]=<meter id>`, and `product_data[name]` (or `product`). (3) `POST /v1/subscriptions` with `customer` (or `customer_account`) and `items[0][price]=<price id>`; a metered price needs no quantity. One metered price can attach to many subscriptions. (4) report `POST /v1/billing/meter_events` (see 3.4). Billing: usage is invoiced in arrears at period end; `billing_mode=flexible` omits metered lines from the first invoice, `classic` adds a zero line. Upcoming invoice preview: `POST /v1/invoices/create_preview` with `subscription`. Usage readback: `GET /v1/billing/meters/{id}/event_summaries?customer=&start_time=&end_time=` (async, may lag).
- Mixing a flat plan fee and metered usage in one Checkout subscription (two `line_items`, one licensed price and one metered price): not on the fetched guide, UNVERIFIED here (Checkout page lists metered prices in subscription mode only generally).
- `GET /v1/invoices`: params `customer`, `customer_account`, `subscription`, `status` (`draft|open|paid|uncollectible|void`), `collection_method`, `created` (integer or `{gt,gte,lt,lte}` object), `limit` 1 to 100 default 10, cursors `starting_after` / `ending_before` (object ids). Newest first. Response `{ "object":"list", "url":"/v1/invoices", "has_more":bool, "data":[invoice...] }`; loop while `has_more`, passing the last id as `starting_after`. Invoice fields seen: `id`, `customer`, `status`, `amount_due`, `amount_paid`, `currency`, `created`, `period_start/end`, `hosted_invoice_url`, `invoice_pdf`, `billing_reason`, `parent` (see 3.1).
- Subscription `status` values and access meaning (from the object and webhooks pages): `trialing` provision access; `active` good standing, provision; `incomplete` first payment pending (customer has 23 h), do not provision; `incomplete_expired` terminal, never billed; `past_due` latest invoice failed or unattempted, invoices continue, notify customer (Stripe may retry; settings decide next state); `canceled` terminal, revoke; `unpaid` only if Dashboard settings choose it, invoices generated but no payment attempted, revoke; `paused` trial ended with no payment method and `end_behavior.missing_payment_method=pause`, no invoices until resumed. `pause_collection` does NOT change status to `paused`. Page rule: revoke on `canceled` or `unpaid`; `past_due` is notify-only (grace is our product choice).
- Events Stripe lists for subscriptions: `customer.subscription.created|updated|deleted|paused|resumed|trial_will_end`; `invoice.created|finalized|finalization_failed|paid|payment_failed|payment_action_required|upcoming|updated`; `payment_intent.succeeded`; plus `customer.created`, `entitlements.active_entitlement_summary.updated`, and risk events `charge.refunded`, `charge.dispute.created`, `radar.early_fraud_warning.created`, `customer.updated`. Guidance: after `invoice.paid` fetch the subscription and confirm `active` before extending access; on `invoice.payment_failed` notify and let Smart Retries run; failing to answer `invoice.created` delays automatic finalization up to 72 h (an hour wait after a 2xx, then payment is attempted). `checkout.session.completed` is not in the subscription events table (payload still UNVERIFIED, see 3.6); minimal recommended set for our Checkout flow: `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `invoice.finalization_failed`, plus `customer.subscription.trial_will_end` if trials are offered (selection is ours; the page recommends handling "the most common" and subscribing only to what is needed).

---------------------------------------------------------------------------------------------------

## 10. FULLCALENDAR (React 19)

Sources: https://fullcalendar.io/docs/upgrading-from-v6 ; https://fullcalendar.io/docs/react ; https://fullcalendar.io/docs/timegrid-view ; npm registry JSON and `package.json` `exports` of `@fullcalendar/react@7.1.5`. Seen 2026-12-09. The interaction plugin doc URL guessed (`/docs/interaction-plugin`) returned 404; interaction evidence is the package exports only.

- Current major is 7 (`latest` tag `7.1.5` on `@fullcalendar/react`, `@fullcalendar/core`, `fullcalendar`; dist-tag `legacy` = `6.1.22`). v7 restructures packaging: the framework package now carries the Standard views as sub-path entrypoints. React: keep `@fullcalendar/react`; standard features import from `@fullcalendar/react/*` (docs: `import dayGridPlugin from "@fullcalendar/react/daygrid"`; skeleton CSS `@fullcalendar/react/skeleton.css` is mandatory; themes under `@fullcalendar/react/themes/<name>/theme.css` plus palette CSS). Premium moves to the new `@fullcalendar/react-scheduler` (needs `schedulerLicenseKey`).
- `@fullcalendar/react@7.1.5` `exports` (read from the registry manifest) include `./daygrid`, `./timegrid`, `./list`, `./interaction`, `./multimonth`, `./all`, `./locales/*`, `./themes/*`. So in v7 day grid, time grid, list and interaction all live INSIDE `@fullcalendar/react`; the separate `@fullcalendar/daygrid|timegrid|list|interaction` packages are not used (their `latest` is the 6.1.22 line, peer `@fullcalendar/core ~6.1.22`, and must not be mixed with a v7 core). The upgrade page itself names only the daygrid entrypoint explicitly and does not name `interaction`; timegrid page shows the vanilla form `fullcalendar/timegrid`.
- `@fullcalendar/react@7.1.5`: license MIT; dependencies `@fullcalendar/core 7.1.5`, `@full-ui/headless-calendar 7.1.5` (MIT); peers `react ^17 || ^18 || ^19`, `react-dom ^17 || ^18 || ^19`, `temporal-polyfill ^1.0.7`. Docs: `temporal-polyfill` is a peer of all FullCalendar packages, must be installed, is NOT installed globally unless you `import 'temporal-polyfill/global'`. `temporal-polyfill@1.0.9` latest, MIT. Docs: v7 React component is native React (no Preact connector), StrictMode and SSR work, `@fullcalendar/core` no longer a peer.
- Licensing: Standard packages are MIT (docs). Premium (resource timeline, resource timegrid, scrollgrid, etc.; `@fullcalendar/premium-common`, `resource-timegrid`, `scrollgrid` show "SEE LICENSE IN LICENSE.md") need a license key (commercial, or AGPLv3 key for open source in v7). We do not need any Premium view: month grid, week/day time grid, list and drag/select are Standard. `@fullcalendar/multimonth` is MIT.
- v6.1.x line: `@fullcalendar/react@6.1.22` peers `react ^16.7.0 || ^17 || ^18 || ^19`, `react-dom` same, `@fullcalendar/core ~6.1.22`; so 6.1.x DOES support React 19 on paper. All of `core, daygrid, timegrid, list, interaction, react` at `6.1.22` are MIT. (Peer range only; runtime behaviour with React 19 not verified by docs.)
- RECOMMENDATION (one set, all MIT): install exactly `@fullcalendar/react@7.1.5` and `temporal-polyfill@1.0.9`; import views from `@fullcalendar/react/daygrid`, `/timegrid`, `/list`, `/interaction`; import `@fullcalendar/react/skeleton.css` and one theme CSS. Do not install `@fullcalendar/core`, `daygrid`, `timegrid`, `list` or `interaction` separately. Fallback if v7 proves unstable: the entirely-6.1.22 set `@fullcalendar/{core,react,daygrid,timegrid,list,interaction}@6.1.22` with no temporal-polyfill. Never mix the two.

---------------------------------------------------------------------------------------------------

## 11. SUPABASE AUTH MFA (TOTP)

Sources: https://supabase.com/docs/guides/auth/auth-mfa/totp ; https://supabase.com/docs/guides/auth/auth-mfa ; published type definitions of `@supabase/auth-js@2.120.0` (MIT; the reference pages `.../reference/javascript/auth-mfa-*` returned 404 on the `.md` form). Seen 2026-12-09.

- Enrol: `supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName?: string, issuer?: string })` returns `{ data: { id, type: 'totp', friendly_name?, totp: { qr_code, secret, uri } } }`; the factor is created unverified. `qr_code` is an SVG string (prefix `data:image/svg+xml;utf-8,` to use as an image); do not log `qr_code`, `secret`, `uri` (types warn). `friendlyName` must be unique among the user's factors (stated for recovery codes; for TOTP UNVERIFIED).
- Challenge: `supabase.auth.mfa.challenge({ factorId })` returns `{ data: { id: <challengeId>, ... } }` (the `expires_at` field is not confirmed here).
- Verify: `supabase.auth.mfa.verify({ factorId, challengeId, code })` returns a new session `{ access_token, token_type: 'bearer', expires_in, refresh_token, user }`; the JWT now carries `aal2`. One call alternative: `mfa.challengeAndVerify({ factorId, code })`. Other methods: `mfa.listFactors()` (`{ all, totp, phone, webauthn }` verified factors per type), `mfa.unenroll({ factorId })`. TOTP codes: 30 s step, one interval of clock skew. TOTP MFA is free and enabled by default (guide). Users can enrol several factors (overview says up to 10).
- Assurance level: `mfa.getAuthenticatorAssuranceLevel(jwt?)` returns `{ currentLevel: 'aal1'|'aal2'|null, nextLevel, currentAuthenticationMethods }`. Matrix (guide): aal1/aal1 no MFA enrolled; aal1/aal2 enrolled but not verified this session (send to challenge); aal2/aal2 verified; aal2/aal1 factor removed, stale JWT. Without `jwt` it reads the session (no network); with a `jwt` (server, Edge Function) it calls the network to validate. The access token has claim `aal` (JWTs without it count as `aal1`).
- Server-side: create a new Supabase client per request, call `getAuthenticatorAssuranceLevel()` and `listFactors()`; on mismatch redirect to the MFA page rather than returning 401 or 403.
- JWT claims (S6 B4; source https://supabase.com/docs/guides/auth/jwt-fields, seen 2026-12-11): `aal` is the string `aal1` (single factor) or `aal2` (password plus TOTP); `amr` is an optional array of objects `{ method, timestamp }`, example `[{"method":"password","timestamp":1640991600}]`. `method` values include `password`, `totp`, `otp`, `oauth`, `recovery`, `invite`, `magiclink`, `token_refresh`, `anonymous`. The page does not state the timestamp unit; the example is Unix SECONDS (UNVERIFIED by the docs, inferred; `private.is_platform_admin()` reads 1 to 12 digit values as seconds and refuses anything else, and the e2e admin tests run a real verify against local Auth, so a wrong unit fails CI instead of passing silently). The rule reads the `totp` entry rather than any entry, so a password sign-in or token refresh alone never counts (whether a refresh rewrites the `totp` timestamp is UNVERIFIED).
- RLS pattern (guide), requires `aal2` for everyone via a restrictive policy:
```sql
create policy "Require aal2" on table_name as restrictive to authenticated
  using ((select auth.jwt()->>'aal') = 'aal2');
```
  A restrictive policy limits all commands whatever other policies say. A variant requiring aal2 only for users with a verified factor is not on the fetched pages (UNVERIFIED); the documented pattern above applies to all users.

---------------------------------------------------------------------------------------------------

## 12. Still UNVERIFIED after this pass

- Google: PKCE on the web-server flow; `If-Match` honoured on PATCH specifically; the success status code of delete and whether `get` returns cancelled events; Production status ending the 7-day rule (inferred); scope sensitivity classification (from 4.3).
- Resend: JSON error body shape; success status of `POST /emails`; names of the schedule and topic fields; webhook timestamp tolerance, secret format and success status codes.
- Stripe: Checkout with a licensed plus metered line item together; `checkout.session.completed` payload (from 3.6); whether to build on Billing Meters or Metronome (product decision, Stripe labels Meters "not recommended" for new builds).
- FullCalendar: runtime behaviour of 6.1.22 under React 19 (peer range only); `interaction` sub-path usage text (exports only, doc 404).
- Supabase: `challenge` return fields beyond `id`; TOTP friendly name uniqueness; an enrolled-users-only RLS variant (not documented on fetched pages).

---------------------------------------------------------------------------------------------------

## 13. GOOGLE CALENDAR AND OAUTH (pass 3): error shapes

Seen 2026-12-09. Sources: https://developers.google.com/workspace/calendar/api/guides/errors ; .../api/v3/reference/events (resource page) ; .../events/get ; .../events/insert ; .../events/patch ; .../events/list ; https://developers.google.com/identity/protocols/oauth2/web-server ; https://developers.google.com/identity/protocols/oauth2 . Pages were read through the fetch tool (summaries, not raw HTML).

- Calendar error envelope (errors guide): top-level `error` with `code` (HTTP status), `message`, and `errors[]` of `{domain, reason, message}`; items may add `locationType` and `location` (the 403 example has neither). Key off `errors[0].reason`, not `message`.
```json
{ "error": { "errors": [ { "domain": "usageLimits", "reason": "rateLimitExceeded", "message": "Rate Limit Exceeded" } ], "code": 403, "message": "Rate Limit Exceeded" } }
```
- Status / reason / message exactly as listed: 400 `timeRangeEmpty` "The specified time range is empty." (permanent, no retry); 401 `authError` "Invalid Credentials" (refresh token, else re-run OAuth); 403 `userRateLimitExceeded` "User Rate Limit Exceeded"; 403 `rateLimitExceeded` "Rate Limit Exceeded"; 403 `quotaExceeded` "Calendar usage limits exceeded."; 403 `forbiddenForNonOrganizer` "Shared properties can only be changed by the organizer of the event."; 404 `notFound` "Not Found"; 409 `duplicate` "The requested identifier already exists."; 409 `conflict` "Conflict" (batch); 410 `fullSyncRequired`, 410 `updatedMinTooLongAgo`, 410 `deleted` "Resource has been deleted"; 412 `conditionNotMet` "Precondition Failed"; 429 `rateLimitExceeded` "Rate Limit Exceeded"; 500 `backendError` "Backend Error". The guide says `rateLimitExceeded` can arrive as 403 or 429 (handle both). Backoff listed for 403 rate reasons, 404, 429, 500. The guide's 404 action is "use exponential backoff" and 404 means never existed or calendar not accessible; the usual `domain` (`global` or `usageLimits`) is shown only for the rate example, other domains UNVERIFIED.
- events.get on a deleted event: VERIFIED on the events resource page, `status` `cancelled` means "The event is cancelled (deleted)" and "The get method always returns them" (list returns them only with `showDeleted=true` or incremental sync via `syncToken`/`updatedMin`). So get returns 200 with `status: "cancelled"`, not 404/410, while the cancelled record still exists; page also says cancelled events "will eventually disappear" and "Deleted events are only guaranteed to have the `id` field populated" (details are kept on the organizer's calendar so they can be restored). After disappearance a get is presumably 404 (inference, UNVERIFIED). The get page itself says only "returns an Events resource".
- events.patch on a deleted/cancelled event: the patch page is silent (UNVERIFIED). Design: get first, and treat `status == "cancelled"` as gone before patching.
- events.insert success: page says only "returns an Events resource in the response body"; no HTTP status stated for success (200 conventional, UNVERIFIED). Response carries the event `id` and `etag`.
- Id reuse after delete: NOT addressed on insert or resource pages (UNVERIFIED). Stated: id must be unique per calendar, charset a-v 0-9, length 5 to 1024; "we cannot guarantee that ID collisions will be detected at event creation time". Since a cancelled event still holds its id (get returns it), assume a deleted id collides (409 `duplicate`, per guide); never reuse; derive a new id per booking attempt after a cancel.
- OAuth token endpoint errors: the web-server page and the oauth2 overview show NO JSON error body. Documented fragments only: DPoP failures return `400 Bad Request` with codes `invalid_dpop_proof`, `use_dpop_nonce` (plus `DPoP-Nonce` header); other failures "might return `invalid_grant`"; overview mentions an `error_subtype` field (example `invalid_rapt`) and `admin_policy_enforced`. The RFC 6749 shape `{ "error": "invalid_grant", "error_description": "..." }` is NOT on these pages (UNVERIFIED here); parse defensively, key on `error` string, and treat HTTP 400 as the status.
- Revoke `POST https://oauth2.googleapis.com/revoke`: "If the revocation is successfully processed, then the HTTP status code of the response is `200`. For error conditions, an HTTP status code `400` is returned along with an error code." Response body shape not documented.

Still UNVERIFIED (pass 3): patch on a cancelled event; id reuse after delete; success status of insert and delete; token-endpoint error JSON body and its HTTP status for `invalid_grant`; revoke error body; get behaviour after cancelled events are purged; `domain` values besides `usageLimits`.

---------------------------------------------------------------------------------------------------

## 14. RECORDING COPY (S7 B2): hosting limits and Supabase upload

Seen 2026-12-11. Sources: https://vercel.com/docs/functions/limitations and https://vercel.com/docs/functions/configuring-functions/duration (both last updated 2026-08-24); https://supabase.com/docs/guides/storage/uploads/standard-uploads ; .../resumable-uploads ; .../file-limits ; https://supabase.com/docs/reference/javascript/storage-from-upload . Read through the fetch tool (summaries, not raw HTML). Nothing here is SANDBOX_VERIFIED.

Vercel Functions (Fluid compute, on by default) - DOCS_VERIFIED:
- Maximum duration: Hobby default and maximum 300 s. Pro and Enterprise default 300 s, maximum 800 s; an extended 1800 s maximum is Beta and needs per-function config. Next.js App Router sets it with `export const maxDuration = <seconds>` in the route file. A function over the limit is ended with 504 `FUNCTION_INVOCATION_TIMEOUT`.
- Memory: Hobby 2 GB / 1 vCPU. Pro and Enterprise default 2 GB / 1 vCPU, maximum 4 GB / 2 vCPU.
- Request body 4.5 MB (our job route receives no body); streamed responses are not size limited.
- The hosting plan for oiee is not recorded anywhere in the repo. The recordings route therefore sets `maxDuration = 300` (the Hobby maximum and the Pro default, so it is valid on every plan) and the queue lease is 300 s + 30 s = 330 s. Raising it to 800 s on Pro is a one-line change in `src/app/api/jobs/recordings/route.ts` once the plan is chosen.
- The copy holds at most 104857600 bytes (the bucket limit) in memory, well inside 2 GB.

Supabase Storage - DOCS_VERIFIED unless marked:
- Standard upload: one request; the page says "Standard uploads suit files up to 6 MB" and "For larger files, use resumable uploads, which are more reliable"; a standard upload accepts "files up to 5 GB, or up to your project's file size limit if that's lower". Replace by uploading to the same path with `upsert` true (REST header `x-upsert`).
- Resumable (TUS): endpoint `https://<project-id>.storage.supabase.co/storage/v1/upload/resumable` (direct storage host recommended for large files); `chunkSize` must be 6 MB ("for now"); `x-upsert: true` overwrites (default 400 Asset Already Exists); each upload URL is valid up to 24 hours. The page does not state a maximum file size and its examples use a signed-in user's token; use with the service role key is UNVERIFIED.
- File size limits: global limit on Free cannot exceed 50 MB; on Pro and up it can be set to 500 GB. A per-bucket limit cannot exceed the global one. Our bucket `recordings` is 104857600 bytes (migration 20261209000100). Whether the live project's global limit is at least 100 MB is UNVERIFIED (check the dashboard before the first real call).
- supabase-js `storage.from(bucket).upload(path, fileBody, options)`: options `cacheControl`, `contentType`, `contentEncoding`, `upsert`, `metadata`. The reference page does not list accepted body types (examples: `File`, `ArrayBuffer`) and does not mention `ReadableStream` or `duplex`. Stream upload through supabase-js is therefore UNVERIFIED.
- Design consequence (S7 B2): the copy streams the DOWNLOAD (and gunzip) with a decompressed byte counter that aborts at 104857600, collects the bytes (at most 100 MB), then uploads once with the standard method (documented up to 5 GB, so valid for our cap) with `upsert: true` and `contentType: audio/wav`. A true streamed or TUS upload is LATER, after a live proof that it is needed (speed on large calls) and that TUS accepts the service role key.
- Phonic: re-minting an expired `audio_url` through the Get endpoint stays UNVERIFIED (section 1.5); `deletion_info.audio_recordings_deleted_at` is read from the Get response (OpenAPI `Conversation`).

---------------------------------------------------------------------------------------------------

## 15. GOOGLE CALENDAR (pass 4): events.list and private extended properties (task P26)

Checked 2026-12-11 by the architect panel for P26 (`factory/briefs/2026-12-11-p26/decision.md`, "Google facts checked"). Sources: https://developers.google.com/workspace/calendar/api/v3/reference/events/list ; https://developers.google.com/workspace/calendar/api/guides/extended-properties ; https://developers.google.com/workspace/calendar/api/v3/reference/events (resource page). Summaries, not raw HTML (see the caveat at the top). Used by the calendar reconciler (`src/modules/scheduling/sync.ts`) and its fake (`tests/support/fake-calendar.ts`).

- `GET https://www.googleapis.com/calendar/v3/calendars/{calendarId}/events` lists events. Paging: `maxResults` default 250, maximum 2500; `pageToken` continues a list and `nextPageToken` is present only when more pages follow. A list that stops before its last page is incomplete.
- `privateExtendedProperty=name=value` "matches only private properties" (not shared ones). A repeated constraint of the same type is OR-ed with the others (extended-properties guide), so the reconciler sends exactly one (`rcpt_tenant=<tenant id>`) and checks everything else in code.
- `privateExtendedProperty`, `timeMin`, `timeMax` and `updatedMin` cannot be combined with `syncToken`. The reconciler uses no `syncToken`: every pass is a bounded full list (`timeMin` now minus 24 hours, `timeMax` the booking horizon, 250 per page). `singleEvents` is not needed (we never create recurring events).
- Deleted events: `showDeleted=true` returns events with `status: "cancelled"`; "Deleted events are only guaranteed to have the `id` field populated" and they "will eventually disappear" (resource page). An id-only cancelled event therefore carries no times and no private properties. Absence from a list is not proof of deletion (list lag, a page not fetched): only a `GET` of the exact id answering 404 or `status: "cancelled"` counts.
- Writing the properties: `extendedProperties.private` is an object of string pairs sent in the `events.insert` body and the `events.patch` body. A patch with `extendedProperties.private` leaves other private properties untouched (guide). A drag of the event in Google does not change them. The properties are readable by anyone with access to the event, so they hold ids only (tenant id and a version number), never a name, number or address.
- Id collisions: Google "cannot guarantee ID collisions are detected at creation" (see 4.2), so a second event with the same id may exist and a delete by id cannot choose between them. The reconciler reports that case and deletes neither.
- Id reuse after a delete is undocumented (section 13): a deleted id is never reused. Replacing an event that was deleted by a person takes the next generation (the last two hex digits of the id).
- Quota (see 4.2): 10,000 requests per minute per project and 600 per minute per user per project. One list pass per calendar every 5 minutes at 100 tenants with 10 staff is about 200 list calls per minute.
- `sendUpdates=none` is sent on every write and no attendees are ever sent (see 4.2 and 6.2).

Still UNVERIFIED (pass 4): whether `events.list` honours a `privateExtendedProperty` filter on events that were created without the property (assumed: it does not match them); how long a cancelled event stays listable; the exact lag between a successful write and its appearance in a list (the fake models a lag; the planner never trusts absence).

## 16. TWILIO MESSAGING (S4: owner alert texts and caller texts)

Seen 2026-12-10 (docs read by the S4 panel, factory/briefs/2026-12-11-s4/twilio-docs.md) and 2026-12-11 (SDK types). SDK: npm `twilio@6.4.0` (pinned exact, the registry's latest on 2026-12-11, modified 2026-12-04; section 2 saw the same version). Help Center pages were blocked for the reader, so every fee below is from a search summary: confirm in the Twilio Console before any spend.

**Sources read:** https://www.twilio.com/docs/messaging/compliance/a2p-10dlc (2026-10-30) ; .../a2p-10dlc/onboarding-isv-api (2026-10-30) ; .../a2p-10dlc/collect-business-info (2026-10-30) ; https://www.twilio.com/docs/api/errors/30034 (2026-04-21) ; .../errors/30909 (2026-12-08) ; .../errors/30979 (2026-12-08) ; .../errors/21610 (2026-03-11) ; https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out (2026-09-25) ; https://www.twilio.com/docs/messaging/api/message-resource (2026-03-09) ; https://www.twilio.com/docs/usage/webhooks/webhooks-security (2026-11-18) ; https://www.twilio.com/docs/messaging/features/compliance-toolkit (2026-12-01) ; toll-free: .../compliance/toll-free/api-onboarding and console-onboarding (2026-12-01).

### 16.1 Send
- Node: `twilio(accountSid, authToken, { timeout }).messages.create({ messagingServiceSid, to, body, statusCallback })`. Messages go out through a Messaging Service (the sender pool), never a bare number. `statusCallback` on the request overrides the service's own URL; it must have a valid hostname with no underscores. The only call site is `src/integrations/twilio/sms.ts`, reached only from `src/modules/texts/send.ts`.
- Message statuses: `queued`, `sent`, `delivered`, `undelivered`, `failed` (others exist and change nothing for us). `ErrorCode` is present on `failed` and `undelivered`. Twilio says parameters may change without notice: accept unknown fields.
- No idempotency key is documented for message creation. So: a timeout, a 5xx, or a dropped connection is `unknown` (the message may exist), the worker never claims such a row again, and a person decides. HTTP 429 is the only answer treated as "nothing was created, try later". Other 4xx answers are refusals.
- UNVERIFIED: the success status code of create; the exact JSON error body (the SDK exposes `status`, `code`, `moreInfo` on `RestException`); which error codes Twilio returns synchronously versus later in a status callback. 21211, 21214, 21217 and 21614 (bad or unreachable number) are classified by name only from the public error directory, not read in this pass. 21401 and 21606 are sender faults (the From side is not valid; 21401 confirmed against its error page by the contract fixtures, PR 68).

### 16.2 Registration and sender state
- Sending from a US 10DLC number needs an approved A2P campaign; traffic without one is blocked with error 30034. One brand per customer business (ISV flow: Primary Business Profile as ISV Reseller or Partner, then a Secondary Customer Profile per business, then brand, then campaign). Campaign use cases: CUSTOMER_CARE, LOW_VOLUME, MIXED, MARKETING, 2FA. Review up to 5 business days (an older quickstart says 10 to 15). Toll-free verification: about 3 business days, fee not found; an unverified toll-free number cannot send to the US or Canada.
- Fees [search summaries, help articles 1260803965530 and 11587910480155, "as of Aug 1 2025"]: brand 4.50 USD (Sole Proprietor, Low-Volume Standard), Standard brand 46 USD; campaign vetting 15 USD one time; monthly campaign fee 2 USD (Sole Proprietor), 10 USD (Standard), 1.50 USD (Low-Volume Mixed); long code SMS 0.0083 USD plus a carrier fee of 0.0035 to 0.005 USD per segment (pricing page, Nov 2026). Number rental was not found.
- Code consequence: nothing is sent until that sender's `text_senders.state` is `ready` and `TEXTS_LIVE=on`.

### 16.3 Opt-out, consent, content
- Advanced Opt-Out is configured per Messaging Service. Default keywords on long code: STOP, UNSUBSCRIBE, END, QUIT, STOPALL, REVOKE, OPTOUT, CANCEL; reserved: stop, start, unstop, help. Other languages need a keyword set we supply (Spanish: PARAR, ALTO, DETENER, CANCELAR, BAJA); Twilio does not translate.
- The inbound webhook of the Messaging Service carries `OptOutType` = START, STOP or HELP. After an opt-out, sends to that number fail with 21610 until START. Our own list in `src/modules/texts/optout-words.ts` also matches the words when `OptOutType` is missing (defence in depth). The app never replies to STOP, START or HELP.
- Verbal consent: the campaign's message flow must hold the exact words used to ask (error 30979, 2026-12-08); a one-line summary is rejected. The question is versioned `consent-v1` in `src/modules/texts/consent-script.ts`; changing a word means a new version and a new filing. Privacy policy and terms must be public, with "Message and data rates may apply".
- Content: public URL shorteners are filtered (search summary); no SHAFT content; no marketing. Each caller text names the business; the first one carries "Msg and data rates may apply. Reply STOP to opt out, HELP for help."
- Compliance Toolkit (quiet hours checked by Twilio, English US SMS only): not used; our own gate holds caller texts to 8 am to 9 pm tenant time. Price 0.015 USD per message is from a search summary only.

### 16.4 Webhook signature (inbound to us)
- Header `X-Twilio-Signature`: HMAC-SHA1 with the account Auth Token, base64, over the full URL (scheme, host, path and query) followed by the form fields sorted by name. The URL must be exactly what was configured in Twilio; a trailing slash or a rewritten host fails. If `X-Twilio-Webhooks-Signature-Settings` is present it names a key and an algorithm (shared keys, HMAC-SHA256); we have no shared key and so such a request fails closed.
- Node helper: `validateRequest(authToken, signature, url, params, algorithm?)` from `twilio/lib/webhooks/webhooks` (same function as `twilio.validateRequest`; the deep import avoids loading the whole SDK on the webhook path). The URL is built from `APP_BASE_URL` plus the request path and query, never from the Host header. Status callback URLs carry `?d=<table letter><row id>&m=<Messaging Service SID>` (`d` deliveries, `c` caller texts) and are therefore signed with both. We do NOT depend on Twilio sending `MessagingServiceSid` in status callbacks (UNVERIFIED that it does): the recorder takes the sender from the body when present and otherwise from the signed `m` parameter. Without either, the callback is dead-lettered as `status_rejected_unknown_sender`.
- Dedupe keys in `webhook_inbox`: `inbound:<MessageSid>` and `status:<MessageSid>:<MessageStatus>`. The inbound body is read in memory to match a stop word and is never stored.

### 16.5 Still UNVERIFIED after this pass
Twilio: whether status callbacks carry `MessagingServiceSid` (we do not depend on it, see 15.4); fees (search summaries only); number rental price; toll-free verification fee; Compliance Toolkit availability and price; success status and error body of `messages.create`; behaviour of status callbacks for a Messaging Service whose number pool changes. Resend: see section 12; the SDK `resend@6.43.1` returns `{ data, error, headers }` and does not throw, with `error.name` from the documented list in section 8 (the HTTP status is not always present on `error`).

---------------------------------------------------------------------------------------------------

## 17. SUPABASE AUTH INVITES AND SIGN-IN LINKS (S6 B2)

Sources: https://supabase.com/docs/reference/javascript/auth-admin-inviteuserbyemail ; https://supabase.com/docs/reference/javascript/auth-signinwithotp ; https://supabase.com/docs/guides/auth/auth-email-templates ; https://supabase.com/docs/guides/auth/auth-email-passwordless ; https://supabase.com/docs/guides/auth/redirect-urls ; published type definitions of `@supabase/auth-js@2.120.0` (MIT; the reference pages show only the one-argument example, so the option fields below come from the types). Seen 2026-12-11. Fetch tool returned summaries, not raw HTML.

- Invite (new address): `supabase.auth.admin.inviteUserByEmail(email: string, options?: { data?: object; redirectTo?: string })` returns `UserResponse` (`{ data: { user }, error }`). Service-role key only (admin API). `data` maps to `auth.users.user_metadata`; `redirectTo` "will be appended to the email link". Types note: PKCE is not supported for invites (the browser that opens the mail is often not the one that asked). VERIFIED (types and reference). Our call passes `redirectTo` only; `data` is not used (the invite email says nothing business specific).
- Existing confirmed user: the reference page is silent. Source behaviour (GoTrue) is a 422 `email_exists`; UNVERIFIED in the docs. Design: we never rely on it. A service-only SQL function (`invitation_send_target_service`) reads `auth.users` and answers `account_confirmed`; the server action picks the call from that fact. If a race still returns `email_exists`, the mailer falls back to the sign-in link call. An invited but never confirmed address is treated as "not confirmed" and is invited again; that GoTrue re-sends the invite for an unconfirmed user is UNVERIFIED (staging check).
- Sign-in link (existing address): `supabase.auth.signInWithOtp({ email, options: { shouldCreateUser?: boolean; emailRedirectTo?: string; data?: object; captchaToken?: string } })` returns `{ data, error }`. `shouldCreateUser` defaults to true; "If set to false, this method will not create a new user" (types). The guide: set it to false to avoid creating accounts. A link is sent if the Magic link template contains `{{ .ConfirmationURL }}`, an OTP if it contains `{{ .Token }}`. The reference warns that an error may not distinguish an unknown account: we never branch on it. We call it from a client made with the publishable key, flow type implicit, nothing persisted (signInWithOtp is a public endpoint; it supports PKCE only when the client uses the pkce flow, which ours does not). VERIFIED (types, reference, guide).
- Template variables (guide): `{{ .ConfirmationURL }}`, `{{ .Token }}` (6 digits), `{{ .TokenHash }}`, `{{ .SiteURL }}`, `{{ .RedirectTo }}`, `{{ .Data }}`, `{{ .Email }}`. The guide's confirm-route pattern is `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email` (magic link) and `...&type=invite` for the invite, then `verifyOtp({ token_hash, type })`. Our `/auth/confirm` already does this and allows types invite, email, magiclink, recovery, email_change. Our templates use `{{ .RedirectTo }}` so the invitation id survives (see below).
- Expiry: default 1 hour for links and OTPs. The passwordless guide says "Avoid an expiry longer than 86,400 seconds (one day)" and that a longer value can be set only through the Management API. So 86400 (24 hours) is the longest value we use: config key `auth.email.otp_expiry` (local config.jsonc and the hosted project). The invitation itself stays open 7 days; the 24-hour link is renewed by "Send me a new link". VERIFIED (guide); the hosted dashboard maximum is UNVERIFIED (set 86400 and read it back at hosting).
- Redirect allow-list: values are exact URLs unless they use glob characters: `*` matches any run of characters except `.` and `/`, `**` matches any run of characters, `?` one non-separator character. The page does not say how a query string is matched. If `redirectTo` is missing or not allowed, Auth falls back to the Site URL (page). Our `redirectTo` is `<APP_BASE_URL>/auth/confirm?next=/join&inv=<invitation id>`; the hosted allow-list therefore needs `<APP_BASE_URL>/auth/confirm**` (hosting instruction in docs/09-operations.md). UNVERIFIED on staging until a mail is opened.
- Reset links: a reset asked for by the browser form (pkce flow) has a token hash that starts with `pkce_`, and `verifyOtp({ token_hash, type: "recovery" })` from the server returns a session, so the link works in another browser. From supabase/auth source. Both are covered by the end-to-end reset test in update-password-mfa.spec.ts, on the local Auth. UNVERIFIED on the hosted project.
- Mail delivery: the built-in Supabase mailer delivers only to team addresses and is rate limited (guide, cited in decision.md money box 2). Real invitees need custom SMTP on hosted. Local and CI use the local mail catcher (Mailpit, port 54324 in config.jsonc `local_smtp`).
- Still UNVERIFIED: whether `email_exists` is the code for an invite to a confirmed user; re-invite of an unconfirmed user; the exact `AuthApiError.code` strings we map (`over_email_send_rate_limit`, `email_address_invalid`, `email_exists`, `user_not_found`; the first two are listed in Supabase's error-code list, to be checked on staging).

---------------------------------------------------------------------------------------------------

## 18. SUPABASE PG_CRON, PG_NET AND VAULT (S7 job schedules)
Used by `supabase/migrations/20261212060000_job_schedules.sql`; source: Supabase docs "Scheduling Edge Functions", pg_cron and pg_net guides. Proven on the Supabase image by `supabase/tests/database/023_s7_job_schedules.test.sql` in CI.
- `cron.schedule(job_name, schedule, command)`: a second call with the same name replaces the job. Rows in `cron.job` (jobname, schedule, command, active, username); one row per run in `cron.job_run_details`, never purged on its own.
- `net.http_post(url, body jsonb, params, headers jsonb, timeout_milliseconds)` returns a request id and queues the request in `net.http_request_queue`; it is sent only after the transaction commits, and the response lands in `net._http_response` (kept about 6 hours).
- `vault.create_secret(secret, name)` and `vault.update_secret(id, secret)`; read through `vault.decrypted_secrets` (name, decrypted_secret).
- pg_net grants schema `net` to PUBLIC, so at SQL level `anon` and `authenticated` could read `net.http_request_queue`, which holds the Authorization header until sent. Accepted with two walls: `net` is not in the Data API schemas (guard `tests/unit/job-schedules-exposure.test.ts`), and the migration revokes the API roles' table access where it can.
- VERIFIED (read 2026-12-12, `src/worker.c` of supabase/pg_net, v0.8.0 and v0.20.5): the worker takes a batch (`pg_net.batch_size`, default 200) and runs the curl multi loop until every request of that batch has finished or timed out; only then does it fetch the next batch. So one long call holds up every job request queued after that batch was taken. The recordings route therefore loops for only 45 s (`LOOP_SECONDS`) and cron starts a new run each minute.
- UNVERIFIED: whether Vercel keeps running a route after pg_net's timeout closes the connection. The timeouts are set at or above each route's `maxDuration`, so this does not arise in normal runs.

## 19. GOOGLE CALENDAR CONNECT (S6 B8): the real primary calendar id and the account email (read 2026-12-11)
Pages: developers.google.com/workspace/calendar/api/concepts/events-calendars, .../v3/reference/{calendars/get, calendarList/get, freebusy/query, events/list, events}, developers.google.com/identity/openid-connect/openid-connect, developers.google.com/identity/protocols/oauth2/scopes.
- `calendars.get` accepts only `calendar.readonly`, `calendar`, `calendar.app.created`, `calendar.calendars`, `calendar.calendars.readonly`. `calendarList.get` accepts only `calendar.readonly`, `calendar`, `calendar.app.created`, `calendar.calendarlist`, `calendar.calendarlist.readonly`. Neither accepts `calendar.freebusy` or `calendar.events.owned`. VERIFIED (reference pages).
- Primary calendar id: the concepts page says each calendar id is an email address and that for a primary calendar "its ID usually matches the user's primary email address". "Usually" is not a guarantee. VERIFIED wording; no page promises equality.
- `freebusy.query` (scope `calendar.freebusy` accepted): the response map `calendars.(key)` is not described; whether a request for `primary` comes back under `primary` or under the real id is NOT STATED.
- `events.list` (scope `calendar.events.owned` accepted, `primary` allowed): the list response carries no calendar id (`summary` is the title). Event `organizer.self` is "Whether the organizer corresponds to the calendar on which this copy of the event appears"; the concepts page says the organizer "is the calendar containing the main copy of the event". No page says `organizer.email` is the calendar id (inference only).
- OpenID Connect: the code exchange returns `id_token` when `openid` is requested; with the `email` scope it carries `email` and `email_verified`. A token received directly from Google's token endpoint over HTTPS with the client secret need not have its signature checked; any token passed on to other components must be validated. `sub` is the stable id ("never changed"); `email` "could change over time" and must not be used as an identifier. VERIFIED.
- Result for B8: with `calendar.freebusy`, `calendar.events.owned`, `openid` and `email` alone there is NO documented way to read the real primary calendar id.
- RULING (lead, architect panel Lens tier, 2026-12-11): option A. The consent asks for exactly five scopes: `https://www.googleapis.com/auth/calendar.freebusy`, `https://www.googleapis.com/auth/calendar.events.owned`, `https://www.googleapis.com/auth/calendar.calendars.readonly`, `openid`, `email`. At connect the callback calls `GET https://www.googleapis.com/calendar/v3/calendars/primary` (`calendars.get` accepts `calendar.calendars.readonly`, reference page above) and stores the returned `id`. It fails closed: if any of the five scopes was not granted, or the call fails, or the id is missing or is `primary`, no connection is saved and the person sees a plain error. The email scope may come back in the token response as `https://www.googleapis.com/auth/userinfo.email`; both spellings count. Option B (the id-token email as the calendar id) is rejected: it rests on "usually", and P26 keys shared calendars by this id, so a wrong id means stray or missing events. Docs: developers.google.com/workspace/calendar/api/v3/reference/calendars/get, developers.google.com/workspace/calendar/api/concepts/events-calendars, developers.google.com/identity/openid-connect/openid-connect, developers.google.com/identity/protocols/oauth2/scopes.
