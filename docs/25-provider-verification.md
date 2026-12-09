# 25 | Provider contract and operational proof
Verify live provider documentation using approved official MCP or SDK docs. Record exact URL, version/date, auth method, example payload redacted, signature verification, timeout/retry, status enums, idempotency, pagination, limits and retention. Draft internal API contracts are not vendor contracts. Update ADR and tests before coding if mismatch.

| Integration | Minimum sandbox evidence |
|---|---|
| Phonic | test project/agent; dedicated number or approved SIP; real caller; transcript and recording availability; signed post-call event; duplicate and missing event recovery; transfer/fallback; provider deletion |
| Twilio | approved test DID, SIP routing and termination where used; caller ID preservation; busy/no-answer and voicemail interaction tested with client's carrier only after authorization; loop avoidance and rollback |
| Google Calendar | least-scope test OAuth, free/busy, explicit selection, lock, confirmed write, retry, external conflict, cancellation, timezone/DST |
| Stripe | Checkout/Portal test mode, signed raw webhook, duplicate/out-of-order, usage ledger and invoices reconciled, failed payment grace/fallback |
| Supabase | two synthetic tenants, server role scope, RLS/recording isolation, durable job recovery, backup/restore rehearsal |
| Notifications | consent and sandbox deliveries, retry/dead-letter, opt-out, no PII in logs |

If provider credentials or budget are missing, implement typed adapters and fixture tests, but record actual integration as BLOCKED. Basic greeting should be published statically in Phonic; do not add a startup webhook that makes greeting depend on our app unless tested fallback and customer approves. No real payments, real recording, phone forwarding or resource provisioning without approval. No production customer data in CI or evaluations.
