# V4 start rule
Start with REPO-SETUP.md and prompts/00-bootstrap.md. Read the targeted docs in task packets, rather than loading all files into each agent. docs/20–25 add setup and engineering controls; retain all earlier P0 and customer approval gates. Factory launch file governs subsequent orchestration.

# Production engineering rules
First paying customer. Build a reliable managed overflow receptionist, not a generic voice platform. Read README, docs/00-decisions, 13-srs, 14-sds, 15-use-cases, 18-release and the remaining specs before code. Follow revision 2 architecture where older ideas differ.

- Choose ONE foundation using audit gate; default official Supabase Next.js starter. Prefer native SDKs and packages; no merge of multiple SaaS repos or duplicate auth. Record every reuse, license, commit and ADR. Do not assume third-party repo is safe or functional.
- One Next.js TypeScript deployable. Supabase Auth/Postgres/RLS/private storage/durable jobs; Phonic hosted voice, Twilio SIP, Google Calendar, Stripe, FullCalendar Standard. No extra speech stack, GPU, microservices or Cal.diy production dependency.
- Enforce tenant membership and composite FK/RLS at DB; service role server-only and explicitly scoped. No customer data/secrets in source or logs. Use staging/synthetic data and Stripe test mode. Never charge real cards, provision paid resources or alter live routing without approval.
- Verify official provider contracts using current docs/MCP; never invent APIs. Prefer static published Phonic agent config; startup config webhook deferred. Authenticate webhooks, persist before ACK, dedupe, reconcile, process via durable jobs.
- AI may never invent prices, execute arbitrary SQL or transfer to arbitrary number. Tool writes require confirmed caller intent and server validation. Booking only confirmed after actual calendar write; pending is not success. Do not bypass scheduling API with provider direct calendar writes.
- Version and approve prompts, policies and skills. Use concise prompts and backend enforcement. Human review before release.
- Each change: identify requirement, implement smallest slice, test, review security, update docs, record results. No dummy data presented as real. Do not deploy to production without release sign-off.

First assignment: repository audit and ADR, scaffold, tenant isolation tests, direct test DID call -> durable webhook -> real authenticated call history/detail and transcript. Demonstrate actual results before expanding to booking, billing, mobile and live forwarding. Use `START-CLAUDE.md` for initial task.
