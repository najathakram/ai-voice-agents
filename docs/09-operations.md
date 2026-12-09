# Deployment and onboarding runbook
## Environments
Local: mock providers and test fixtures. Staging: separate Supabase, Stripe test mode, Phonic test project and test DID. Production: restricted accounts, backups, alerts, HTTPS, migrations and rollback. CI lint/typecheck/unit/integration/E2E; production promotion manual. Keep environment variables in secret manager (PHONIC_API_KEY, PHONIC_WEBHOOK_SECRET if supported, SUPABASE_URL/ANON_KEY/SERVICE_ROLE_KEY, STRIPE_SECRET_KEY/WEBHOOK_SECRET, calendar OAuth credentials, notification credentials). Verify actual variable naming in chosen app.
## Client onboarding
1. Sign managed-service agreement, recording/retention policy and plan; collect trade/services, service area, approved pricing, objection examples and staff calendars.
2. Create tenant and invite owner; provision Phonic agent and dedicated DID. For pilot use Phonic number if suitable; for production choose Twilio SIP and register number to agent per current docs.
3. Configure tools, webhook mapping, safe transfer destinations and failover. Connect calendar, set durations and buffers. Test direct DID before touching public number.
4. Carrier-specific forwarding: confirm busy/no-answer/unreachable, voicemail, call waiting, original caller ID, fees and rollback. Use 15–20 sec target if supported. Do not transfer to forwarding loop.
5. Run acceptance tests and obtain client approval. Activate forwarding during agreed window. Monitor first real calls and verify bookings/notifications.
6. Offboard: export authorized records, restore original routing and test, then disable agent/DID, revoke OAuth, apply retention policy and settle billing.
## Incidents
P0 cross-tenant leak, routing loop, false pricing/booking: disable affected feature safely, alert owner, preserve audit evidence, restore approved fallback. P1 webhook failures: retry/reconcile, surface data lag. Provider outage: use tested carrier/Twilio fallback where possible. Never guarantee automatic failover until tested. Publish incident and recovery notes.
