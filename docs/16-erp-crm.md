# 16 | CRM and ERP integration design
ERP here means the downstream business management system (not a full ERP built in MVP). The ERD is documented separately. Our receptionist owns intake, conversation evidence, appointment and lead workflow. The client's existing construction CRM/ERP owns projects, estimates, invoicing and fulfillment once a lead converts. Stripe subscription payments are OUR SaaS revenue, never contractor job payments.

## Integration mapping
| Entity | Local ID | External mapping | Sync direction |
|---|---|---|---|
| Contact | contact_id | crm_contact_id | Outbound upsert; optional inbound read |
| Lead | lead_id | opportunity_id | Outbound after qualification/approval |
| Appointment | appointment_id | calendar event ID | Calendar read busy / write own events |
| Project | external_project_ref | ERP project ID | Read authorized summary only, later |
| Estimate | external_estimate_ref | ERP quote ID | Read status, later; no quote generation in MVP |
| Call | call_id | source_ref on opportunity | Summary/link only, no raw recording by default |
| Subscription | subscription_id | Stripe subscription ID | Stripe -> our ledger; separate from client ERP |

## Integration flow
Call -> contact -> lead -> qualified -> appointment -> owner review -> CRM upsert (optional P1) -> estimator creates quote/project in existing system. Avoid syncing full transcripts unless approved. Use outbox jobs, external mapping table, unique idempotency key, retries, rate limit and dead-letter. For conflict: preserve source of truth, record conflict and request staff resolution. Offer CSV export first, only then implement one actual CRM adapter. No bid or project accounting in release 1.

## Proposed external adapter contract
`upsertContact(tenant, contact)`, `upsertOpportunity(tenant, lead)`, `getProjectStatus(tenant, externalId)`, `reconcile(tenant, cursor)`; adapter converts to vendor-specific schemas. Verify OAuth/scopes, data processing terms and commercial use. No direct access to customer ERP until approved.
