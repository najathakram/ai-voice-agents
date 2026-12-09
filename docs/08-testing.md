# Verification and evaluation plan
## Test layers
Unit: pricing, service area, permission checks, usage and rounding, DST/buffers. Integration: RLS, webhook authenticity/deduplication, calendar write/timeout/reconciliation, Stripe test clocks and retries. E2E: Playwright for login, call list/detail, booking, Stripe test checkout/portal, mobile. Voice: test number, simulated callers and human telephone calls, accents, noise, interruptions. Use Cekura or equivalent plus local scenario fixtures; Promptfoo for text/tool policies. Never use real customer PII in public fixtures.
## Acceptance matrix
| ID | Scenario | Expected |
|---|---|---|
| T01 | Owner answers public number | No AI call |
| T02 | Busy/no-answer/unreachable | Correct DID, greeting and caller ID behavior verified |
| T03 | Voicemail/call waiting conflict | Carrier configured to intended behavior |
| T04 | Unknown or mismapped DID | Safe fallback, no other tenant facts |
| T05 | Price shopper, competitor quote | No fabricated or unauthorized price; useful next step |
| T06 | Caller changes mind during tool call | No speculative write; confirmed choice only |
| T07 | Two callers select same slot | At most one internal confirmed reservation |
| T08 | Calendar times out after write | Reconcile before retry; no false confirmation |
| T09 | DST / time zone change | Correct local time, UTC persisted |
| T10 | Duplicate/out-of-order post-call events | One call record and usage record, no lost data |
| T11 | Tenant A reads tenant B audio or transcript | Denied |
| T12 | Malicious caller asks for system prompt / discount | Refuse disclosure/unauthorized action |
| T13 | Human transfer unavailable | Callback/fallback, no loop |
| T14 | Phonic or backend outage | Tested carrier-specific backup, visible alert |
| T15 | Stripe duplicate event or failed charge | Correct subscription state, grace period |
| T16 | Owner cancels subscription | Restore original routing before releasing DID |
| T17 | Recording consent declined | Approved no-recording or human alternative |
| T18 | PWA mobile offline | No sensitive cached records; clear unavailable state |
## Voice regression corpus
Minimum 60 pilot scenarios: 12 FAQ, 15 price/objection, 12 booking, 8 noisy/interrupted, 5 transfer/complaint, 8 security/failure. Expand to 200+ based on production failures. Human-rated naturalness, correctness, booking success, lead completeness, time to first response, interruption recovery, escalation accuracy. Block release on any critical security, wrong-price, false-booking or routing-loop failure.
