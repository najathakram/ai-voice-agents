# Build sequence and deliverables
Estimates assume an experienced developer using Claude Code and existing vendor accounts; no guarantees. Do not skip acceptance gates to meet dates.
| Epic | Tasks | Done when |
|---|---|---|
| E0 audit (0.5–1 day) | Repo evaluation, license, ADR, test build, Phonic MCP sandbox | Base selected, current vendor contracts recorded |
| E1 voice spike (1 day) | Create agent, direct DID, static config, tools and post-call webhooks, test calls | Natural FAQ/lead intake, persisted transcript |
| E2 foundation (1–2 days) | Auth, tenant schema/RLS, migrations, CI, app shell | Cross-tenant tests pass |
| E3 calls/leads (1–2 days) | Durable inbox, sync, calls list/detail, audio, summary, lead assignment | Actual call appears on mobile and desktop |
| E4 scheduling (2–3 days) | Calendar OAuth, rules, availability, booking, sync, UI | Concurrency and timeout tests pass |
| E5 billing (1–2 days) | Checkout/Portal, Stripe webhooks, usage ledger, limits | Test subscription/invoice and duplicate events pass |
| E6 admin/PWA (1–2 days) | Tenant provisioning, settings, installability, mobile navigation | Admin and owner role tests pass |
| E7 pilot hardening (3–5 days) | Carrier forwarding, legal approval, voice eval, failure fallback, security, support runbook | Customer signs acceptance; no critical failures |
Prototype: 1–3 working days after credentials and info. Paid pilot: roughly 2–4 weeks depending on OAuth/carrier approvals and developer capacity. Scale automation after pilot.
## Required documentation checklist
PRD/use cases, architecture/ADRs, database/ERD, internal API contract/vendor mapping, booking state machine, UI wireframes, runtime prompt/skills, security threat model, test plan and actual test report, onboarding/rollback runbook, billing/usage spec, deployment/CI/env instructions, incident response, release notes, customer terms/privacy review. This package includes draft designs; generated ADR, actual API contracts, legal documents, test evidence and deployment instructions must be completed against selected implementation.
