# Integration and API specification
All paths here are OUR endpoints, not vendor APIs. Use current Phonic documentation and recorded fixtures to implement exact vendor contracts.
| Endpoint | Auth and behavior |
|---|---|
| POST /api/webhooks/phonic/config | DEFER for MVP. Startup webhook failure may terminate calls; use static published agent. If introduced, verify exact vendor failure behavior and measure availability. |
| POST /api/webhooks/phonic/events | Verify documented provider auth; persist event atomically before ACK; dedupe and enqueue reconciliation |
| POST /api/tools/knowledge | Scoped call token; retrieve approved tenant facts |
| POST /api/tools/pricing | Scoped call token; deterministic rules, return range/assumptions or unavailable |
| POST /api/tools/availability | Scoped call token; return eligible slots and expiring tokens |
| POST /api/tools/book | Confirmed caller choice; idempotent booking operation |
| POST /api/tools/lead | Upsert lead by call and normalized contact, preserve history |
| POST /api/tools/callback | Create task and queue notification |
| POST /api/webhooks/stripe | Verify signature against raw body; dedupe; reconcile authoritative subscription state |
| GET /api/calls | Tenant membership, filter, cursor pagination |
| GET /api/calls/:id | Tenant membership, authorized details |
| GET /api/calls/:id/audio | Authorize recording access, proxy or signed URL, no provider keys exposed |
| GET/POST /api/appointments | Tenant membership, validated state transitions |
| POST /api/billing/checkout | Owner only; allowlisted plan IDs and server price mapping |
| POST /api/billing/portal | Owner only; verify Stripe customer belongs to tenant |
## Sequence
```mermaid
sequenceDiagram
 participant Caller
 participant Phonic
 participant API
 participant DB
 participant Calendar
 Caller->>Phonic: Forwarded call
 Note over Phonic: Published agent greets without backend startup dependency
 Phonic->>API: Check availability
 API->>Calendar: Free/busy
 API-->>Phonic: Expiring slot offers
 Caller->>Phonic: Explicitly confirms
 Phonic->>API: Book with idempotency key
 API->>DB: Reserve slot
 API->>Calendar: Create event
 API->>DB: Mark confirmed
 API-->>Phonic: Confirmed or pending/error
 Phonic-->>Caller: Explain actual result
 Phonic->>API: Call-ended event
 API->>DB: Durable inbox
```
## Voice vendor docs
https://docs.phonic.ai/docs/build/with-webhooks/via-webhooks
https://docs.phonic.ai/docs/build/tools/webhook_tools
https://docs.phonic.ai/docs/phone-numbers/using_custom_phone_numbers
https://docs.phonic.ai/docs/get-started/installation/mcp_server
https://docs.phonic.ai/api-reference/agents/create
https://docs.phonic.ai/docs/build/with-web-sockets/live_websocket (preview; defer live monitor)
## Reliability
Verify actual auth/signature mechanisms and retry policy; if no signature exists, use documented secret header/token and rotate it. Never trust caller phone as proof of identity. Poll provider conversation API for missed events. Handle duplicates/out-of-order, rate limits, timeouts, partial events and unavailable recordings. Store provider references and normalize vendor payloads. Use contract tests with sanitized fixtures. No synchronous audio streaming through Next.js.
