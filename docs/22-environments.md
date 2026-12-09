# 22 | Environment and external account inventory
| Environment | Data | Phonic | Telephony | Stripe | Calendar | Deployment |
|---|---|---|---|---|---|---|
| Local | synthetic two tenants | fixtures by default | fixtures | test only | fake adapter | localhost |
| Staging | synthetic / approved test data | dedicated project/agent | test DID (approved spend) | test mode | test calendar | separate approved staging |
| Production | customer-authorized | dedicated tenant projects | real forwarding | live mode | client OAuth | protected environment |

Use `.env.example` for variable names only. Put local values in ignored `.env.local` or secret manager. Production values in deployment secret manager; scoped per-tenant credentials in approved encrypted vault. Never log values or paste in agents. Validate key scope/tenant, audience, endpoints and environment; separate keys and webhook secrets, rotation and revocation process. No live keys in local test runner or screenshots. Do not set `NEXT_PUBLIC_` on secrets. Prefer current Supabase key names supported by the actual starter; legacy keys only if required and documented. No implicit provider calls from tests; opt-in sandbox test commands with explicit approved budget.

## Provisioning sequence
Owner confirms private GitHub repository, cloud account ownership and budget. Operator creates approved staging Supabase, Vercel, Phonic project, dedicated test DID, Stripe test project/config, Google OAuth test client, email sandbox. Agent verifies current docs/MCP contracts, endpoint authentication, signature checks, provider identifiers and webhook destination. Record external resource IDs only in approved secure inventory, not public docs. Set up domain/TLS, callback URLs, scopes and signed webhook delivery. Owner approves carrier forwarding and production settings separately. No agent requests production credentials in chat.

## External dependencies to verify
Phonic reseller/white-label terms, plan/concurrency limits, signed events and recording access/deletion, caller ID behavior; Twilio SIP origination and fallback, transfers, provider rates; Google OAuth verification/scopes, calendar conflicts; Stripe legal merchant configuration and taxes; SMS registration and consent. Build against verified local contracts while waiting. If missing, status BLOCKED for real provider verification; never mark mock tests as live.
