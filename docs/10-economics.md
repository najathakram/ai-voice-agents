# Business model and cost assumptions (USD)
Published Dec 9 2026: Phonic Starter $0.07/min, $30 monthly free credits, 10 agents and concurrent calls, described for building/testing; Pro $0.065/min, $200 monthly minimum, 50 agents and concurrent calls. Twilio US local Elastic SIP origination $0.0034/min, DID $1.15/month. Supabase Pro $25/month, Vercel Pro $20+ monthly. Verify production eligibility, telephony surcharges, transfer legs and vendor terms before quoting.
Sources: https://phonic.ai/pricing ; https://www.twilio.com/en-us/sip-trunking/pricing/us ; https://supabase.com/pricing ; https://vercel.com/pricing
Planning formula: M=clients*calls/day*average minutes*30. Voice=0.07*M (Starter ignoring credits) or max(200,0.065*M) (Pro). Total=voice+0.0034*M+1.15*clients+60 shared+10*clients+estimated 3.5% payment fees+0.30 per subscription. Transfer legs, taxes, development, support labor and calendar commercial licensing excluded. $60 shared and $10/client are assumptions.
| Clients | Calls/day/client | Minutes total | Plan | Revenue at $299 | Cost approx (incl estimated fees) |
|---:|---:|---:|---|---:|---:|
| 1 | 5 | 600 | Starter | 299 | 126 |
| 1 | 5 | 600 | Pro | 299 | 284 |
| 5 | 5 | 3000 | Pro | 1495 | 380 |
| 10 | 5 | 6000 | Pro | 2990 | 690 |
| 25 | 5 | 15000 | Pro | 7475 | 1634 |
Pro minimum is shared only if contract permits pooled multi-client workspace. Starter credits not assumed. Overages excluded in these cases.
Proposed offer: $599 setup + $299/mo including 1,000 AI-handled minutes, $0.25/min overage. Define billable duration precisely (actual AI session seconds aggregated monthly, no double count; disclose rounding). Record provider cost separately. Usage thresholds 75/90/100%, configurable grace/spend cap/fallback; no abrupt disconnection. Stripe Checkout + Customer Portal + metered overage; own ledger and reconciliation. Review actual utilization and support costs before final price.
