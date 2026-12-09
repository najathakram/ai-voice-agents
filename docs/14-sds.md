# 14 | Software Design Specification (SDS)
## Design boundaries
One deployable web app, thin routes, server-only service modules. Use pnpm and TypeScript strict. Split into packages only if the selected scaffold benefits. Keep voice transport in Phonic; no synchronous audio through Next.js. Treat provider calls as external side effects. Supabase is application source of truth, Stripe for payment state, Phonic for call artifacts, Google for externally created busy events. Never dual-write blindly.

| Module | Public interface | Invariants |
|---|---|---|
| Tenancy | requireMembership, requireRole, resolveServiceIdentity | Tenant from trusted membership/mapping; never body alone |
| Calls | ingestEvent, upsertConversation, listCalls, authorizeAudio | Unique provider/project/conversation ID; tolerate delayed analysis |
| Voice adapter | publishAgent, fetchConversation, normalizeEvent | Provider-specific fields confined to adapter; versioned config |
| Knowledge | searchApprovedFacts, publishVersion | Published versions only; provenance and approval |
| Pricing | evaluateRange(service, inputs) | Deterministic cents, approved rule validity and scope |
| Leads | upsertLead, assign, addNote | Source call and contact; unknown facts stay null |
| Scheduling | listSlots, reserve, confirm, cancel, reconcile | No overlapping active holds/confirmed rows; explicit confirmation |
| Billing | createCheckout, createPortal, ingestStripe, reportOverage | Owner only; idempotent events and ledger; no card data |
| Notifications | enqueue, deliver, retry | Durable outbox; consent and deduplication |
| Audit | recordAction, queryAudit | Append-only business events; redact secrets/PII |
| Operations | provision, reconcile, rollback | Explicit approval for production effects; idempotent jobs |

## Event and job semantics
Verify raw webhook according to vendor docs; map project/agent to tenant; persist event and outbox in one transaction before 2xx. Worker claims bounded batches with leases, retries transient errors with jitter, moves permanent failures to a dead-letter state. Unique keys prevent reprocessing. Upsert calls using event timestamps/state precedence; analysis arriving before end may create a partial record. Reconcile provider calls by bounded time windows and durable cursor. Alert on lag and oldest pending event; never use detached in-process promises as durable work. On serverless, schedule bounded worker invocations; dedicated worker only if latency/backlog requires it.

## Tool security
Per-tenant scoped static secret configured server-side if vendor supports custom headers; validate against secret reference and trusted agent/project mapping. Do not use caller ID as identity. Verify call association against provider when feasible; reject mismatches. Read-only tools may run speculatively, writes require explicit caller choice, expiring signed slot token, request ID and server validation. Restrict transfer targets to approved numbers. Reject arbitrary URLs, unauthorized pricing and free-form SQL. Return structured status and short user-safe message. Never expose raw error/secret to caller.

## Booking transaction
Read staff hours and external free/busy, create signed offers with TTL. On selected offer, verify inputs and use database exclusion constraint/transaction to create active hold. Use deterministic provider event ID or supported idempotency mechanism. On timeout mark pending_external; query provider before retry. Confirm only after provider success; expire unused holds, reconcile uncertain writes. External calendar edits can race; recheck immediately before write and reconcile external conflicts, notifying staff. No false guarantee of atomicity across Google and database. Cancellation/reschedule requires authorized request; reserve replacement before canceling old appointment, reconcile partial failures.

## PWA and portal
Server-side access check on every operation, tenant switch verified against membership. Cache only static assets, no authenticated API or PII offline. Calls list uses cursor pagination, server filters and empty/error/loading states. Audio via short-lived signed link or authorized server proxy. Owner billing uses Stripe hosted pages. Admin access MFA and audited, least privilege; no default broad transcript access.

## Repository skeleton
```
app/                     # Next.js routes, dashboard, admin, API
src/domain/              # calls, leads, scheduling, billing, knowledge, tenants
src/integrations/        # phonic, twilio, google, stripe, email
src/contracts/           # Zod and shared types
src/server/              # auth, db, event inbox, jobs, logging
runtime/                 # skills, prompt compiler, releases (no client data)
industries/              # approved industry templates
supabase/migrations/     # SQL and RLS
supabase/tests/          # pgTAP
 tests/                  # unit, contract, E2E and isolation
 evaluations/            # synthetic callers and voice tests
 docs/                   # decisions, architecture, operations
 .claude/                # pinned development skills and rules
```
Use a simple src/ layout first. Preserve boundaries if starter requires different paths. Add a monorepo workspace only when two deployables or shared packages actually justify it.
