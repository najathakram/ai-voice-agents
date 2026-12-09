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
| Phonic tool-call auth | No signature. Authentication is custom static headers you set on the tool (`endpoint_headers`), for example `Authorization: Bearer ...`; values may use `{{template_variables}}`. | DOCS_VERIFIED |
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
- Keep the per-tenant webhook secret strategy in mind: one webhook per URL per workspace, so route by `data.conversation.agent.id` / `project.id` / `to_phone_number` inside one endpoint.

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
Notes: the example page also shows other config echo fields (`generate_welcome_message`, `pronunciation_dictionary`, `min_words_to_interrupt`, `default_language`, `additional_languages`, `multilingual_mode`, `push_to_talk`, `no_input_*`, `boosted_keywords`, `background_noise*`). Treat the full OpenAPI `Conversation` schema (section 1.5) as the typed contract. The webhook example page shows `items[].system_prompt` (deprecated in OpenAPI). Under zero data retention `conversation.ended` still includes the full transcript and Phonic then discards it (retention page), so the webhook is the only copy in that mode.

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

`items[].tool_calls[]` (OpenAPI `ConversationItemToolCallsItems`): `id, tool{id,name}, integration|null, endpoint_method|null, endpoint_url|null, endpoint_headers|null, endpoint_timeout_ms|null, endpoint_called_at|null, query_params|null, response_status_code|null, tool_call_output_timeout_ms|null, request_body, response_body, timed_out, error_message`. Note `endpoint_headers` is recorded per call ("Tool-call secrets are redacted before logging", retention page). Tool calls made while the user is still speaking attach to the user's turn.

Phone number fields: `call_info.from_phone_number` (E.164, or `"anonymous"`), `call_info.to_phone_number` (E.164), `call_info.twilio_call_sid` (only for user SIP trunk calls). Duration: `duration_ms` (conversation) and `analysis.latencies_ms[]`.

`DELETE /v1/conversations/{id}`: see 1.10.

### 1.6 Webhook tools (the agent calls our server mid-call)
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
  "endpoint_headers": { "Authorization": "Bearer {{tool_secret}}" }, "endpoint_timeout_ms": 7000,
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
- Custom (Twilio SIP trunk), inbound steps as documented: (1) create a Twilio trunk; (2) Origination page: Origination URI `sip:2j1rahun317.sip.livekit.cloud` (host is the same for every workspace per the page); (3) add your number to the trunk (Numbers page); (4) create/update the Phonic agent with `phone_number: "custom"` and `custom_phone_numbers: ["+E164", ...]` (`POST /v1/agents/<agent>/custom-phone-numbers` also exists, body `{phone_number, sip?}`); (5) optional `configuration_endpoint` to vary by number.
- Inbound requirements (any carrier): Request-URI user part must equal the registered number in exact E.164 (`sip:+61XXXXXXXXX@2j1rahun317.sip.livekit.cloud`); `From` must be E.164 or `anonymous`; inbound uses no credentials (static route / origination URI, not registration); transport chosen by the carrier; if `media_encryption=required`, carriers that cannot negotiate SRTP fail.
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
- Use for Phonic: SIP URI `sip:2j1rahun317.sip.livekit.cloud` (from Phonic doc); Twilio's default user part (the called E.164 number) matches Phonic's requirement of a `+E.164` Request-URI user part. UNVERIFIED on Twilio's side: transport and TLS/SRTP defaults when originating to that host; interoperability of `edge` param.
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
Phonic,custom phone number via Twilio SIP (inbound),https://docs.phonic.ai/docs/phone-numbers/using_custom_phone_numbers,seen 2026-12-09,no credentials inbound (static origination URI sip:2j1rahun317.sip.livekit.cloud),n/a; E.164 Request-URI user part required,custom numbers page,DOCS_VERIFIED,telephony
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
```
