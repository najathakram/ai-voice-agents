# 18 | Production acceptance and launch control
## Gate A: prerequisites
Signed scope and price; provider commercial eligibility and data handling confirmed; approved trade, service area, pricing, escalation, recording policy and retention; carrier capabilities, costs, original voicemail settings and rollback recorded. No real customer secrets in repo.
## Gate B: software
CI lint/typecheck/unit/contract/E2E and RLS negative tests pass. Webhook duplicates, out-of-order delivery, retries, dropped events and provider timeouts tested. Booking collision, DST, cancel/reschedule and pending write tested. Stripe test-mode checkout/portal/usage reconcile. Admin MFA and audit; no sensitive logs/offline cache. Restore test backup and verify monitoring.
## Gate C: voice and carrier
Test direct DID first; human calls with background noise, accents, interruptions, price shoppers, incorrect address, objections, unknown technical facts, emergency, recording refusal and attempted manipulation. Owner approves behavior. Test public-number answered, busy, no-answer, unreachable, voicemail conflict, caller ID, simultaneous calls, transfer failure, fallback, and deactivation. All critical scenarios must pass. No unauthorized price, booking, cross-tenant disclosure or routing loop.
## Gate D: controlled launch
Agree activation window and escalation contacts. Record current carrier settings. Activate conditional forwarding only after approval; make test calls from external networks. Watch first actual calls and compare dashboard records; verify notifications and appointments. If failure, restore previous forwarding/voicemail, confirm external calls reach business, disable unsafe agent release, log incident. No silent failure or suspension on exhausted minutes.
## Gate E: support and exit
Agree monitoring hours, incident severity and response expectations; track cost and usage. Weekly pilot review of call quality, lead conversion, corrections and false commitments. Export client data under agreement; restore original routing before releasing dedicated DID. Revoke credentials and delete data in provider and application according to policy.
