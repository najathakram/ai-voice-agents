# 17 | Claude Code reuse and build procedure
## Stage 0: safe repository audit
Read `00-decisions` and `templates/repository-audit.md`. Inspect licenses before copying, install only in sandbox, pin commits and package lockfiles. Do not execute unknown install hooks with production secrets. Inspect candidate code for auth, tenant checks, tests, migrations and actual end-to-end flows. Pick one foundation, document rejected alternatives. Use official Supabase scaffold if no candidate passes. A README claim is not proof.

## Stage 1: scaffold and one vertical slice
Suggested default command (verify current tool versions): `pnpm create next-app -e with-supabase ai-receptionist`. Initialize Supabase local environment, add tenant schema and negative RLS tests. Install only needed shadcn components; use existing dashboard/sidebar patterns. Integrate Phonic with its official docs and SDK; provision direct test number with explicit permission. Persist verified webhook, queue processing, build real calls list and call detail. Demo a real synthetic call, not mock UI.

## Stage 2: booking and billing
Use official FullCalendar Standard package, Google Calendar free/busy and events endpoints, timezone library, DB holds and reconciliation. Reuse Stripe official Checkout, Portal and SDK patterns; test events, fixed subscription and overage ledger. Do not use Stripe Connect unless accepting funds on behalf of the contractor later. Use existing PWA manifest support and avoid offline PII. Reuse test libraries (Vitest/Playwright/pgTAP) and Phonic eval/Cekura guidance.

## Development skills
Review official Phonic skills/MCP first; install only relevant audited skills using documented Claude Code installation. Then selected voice design, Twilio, Supabase, Stripe and Cekura skills. Keep skills pinned and inspect executable instructions; do not allow skills to change live routing, charge cards or provision paid resources without approval. Runtime policies are separately compiled and versioned; third-party coding skills do not execute in Phonic.

## Source ownership
Record source URL, commit, license, files reused, modifications and notices. Prefer official SDK/package over copying source. No broad merges of Frontdesk.ai, Voice Agent OSS and multiple SaaS starters. Add dependency scanning and update cadence. Verify provider commercial resale/white-label rights, DPA, support limits and billing pooling separately from code licenses.
