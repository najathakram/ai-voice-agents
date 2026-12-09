# Database, tenancy and conceptual ERD
```mermaid
erDiagram
 TENANT ||--o{ MEMBERSHIP : grants
 TENANT ||--o{ AGENT : owns
 TENANT ||--o{ PHONE_NUMBER : owns
 TENANT ||--o{ CALL : receives
 TENANT ||--o{ CONTACT : owns
 TENANT ||--o{ LEAD : owns
 TENANT ||--o{ APPOINTMENT : owns
 TENANT ||--o{ USAGE_EVENT : bills
 TENANT ||--o{ KNOWLEDGE_VERSION : publishes
 AGENT ||--o{ CALL : handles
 CONTACT ||--o{ LEAD : creates
 CALL ||--o{ TRANSCRIPT_TURN : contains
 CALL ||--o{ USAGE_EVENT : generates
 LEAD ||--o{ APPOINTMENT : schedules
 TENANT ||--o{ CALENDAR_CONNECTION : authorizes
```
## Tables (proposed)
| Table | Key fields |
|---|---|
| tenants | id, slug, name, timezone, status, plan_id |
| memberships | tenant_id,user_id,role, active |
| agents | tenant_id, provider_agent_id, provider_project_id, published_version, status |
| phone_numbers | tenant_id, public_number, forwarding_did, carrier, provider_number_id, safe_transfer_destinations |
| calls | tenant_id, provider_conversation_id UNIQUE, agent_id, caller_e164, start/end, duration_seconds, disposition, summary, consent_state, audio_object_key |
| transcript_turns | tenant_id, call_id, sequence, speaker, timestamp, text |
| contacts / leads | tenant_id, contact_id, source_call_id, scope, address, timeline, budget, status, assigned_user |
| knowledge_versions | tenant_id, version, approved_by, published_at, configuration_json |
| knowledge_documents | tenant_id, version_id, object_key, status, provenance |
| pricing_rules | tenant_id, service_id, rate_range, unit, conditions, validity, approved_by |
| staff / appointment_types | tenant_id, staff skills, service areas, durations, buffers |
| calendar_connections | tenant_id, staff_id, encrypted_token_ref, provider_calendar_id, status |
| appointments | tenant_id, staff_id, start/end timestamptz, status, external_event_id, idempotency_key, lead_id |
| subscriptions | tenant_id, stripe_customer_id, stripe_subscription_id, plan, period, state |
| usage_events | tenant_id, call_id, unique source event, provider_seconds, billable_seconds, costs, period |
| webhook_inbox / outbox | provider, unique event_id, tenant_id, payload, state, attempts, next_attempt |
| audit_log | tenant_id, actor, action, resource, timestamp, safe metadata |
## Integrity
All business-owned rows include tenant_id. Use composite foreign keys or equivalent checks to prevent cross-tenant references. RLS uses membership checks, not caller-supplied tenant IDs. Service role stays server-only and uses explicit tenant scoping. Private audio storage with tenant-authorized short-lived links. Unique provider conversation and event IDs. Booking exclusion constraint on active overlapping ranges for each staff member. UTC storage with IANA time zones for display. Keep retention/deletion state and audit trail; never retain raw secrets in event logs.
