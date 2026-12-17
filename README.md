# V4 repository bootstrap addendum
Start at [REPO-SETUP.md](REPO-SETUP.md). Eight phase prompts, eight Claude subagent profiles, six supplemental engineering documents, preflight and environment templates are included. Existing specifications and diagrams retained. This is not an implemented application.

# Factory edition addendum
For autonomous implementation, start with `FACTORY-START.md` and `CLAUDE-FACTORY-LAUNCH.md`. The `factory/` folder contains initial state templates. These override older launch workflow guidance without relaxing engineering or release gates.

# AI receptionist | Production engineering handoff
Revision 2.0 | 9 December 2026 | Proposed, not deployed

**Who it is for:** oiee is for contractors: plumbers, roofers, builders, electricians and HVAC companies. It also fits any business that takes calls from customers, such as clinics, salons, cleaners, law and accounting offices, property managers and repair shops.

**Start here:** Read `CLAUDE.md`, `START-CLAUDE.md`, `docs/00-decisions.md`, and `docs/13-srs.md`. The original planning documents are updated and supplemented here. This package is a specification, not application source code. No customer secrets, data, vendor accounts or production routing have been configured.

## Deliverables
- `docs/`: PRD, SRS, SDS, ERD/data, API, UI, security, testing, operations, economics, backlog, voice behavior, reuse register, use cases, ERP/CRM interface, release criteria and traceability.
- `diagrams/`: editable Graphviz DOT sources and rendered SVG/PNG diagrams.
- `wireframes/`: editable SVG and PNG wireframes, desktop and mobile; fictional data.
- `contracts/`: draft OpenAPI, tool payload examples and runtime configuration schema. Vendor contracts must be verified in sandbox.
- `templates/`: tenant onboarding, ADR, repository audit, environment checklist and acceptance sign-off.
- `evaluations/`: starter voice test cases. Extend against actual customer requirements.
- `.claude/rules/`: project-specific development guidance; third-party skills are not bundled or installed.

## First milestone
A direct test DID -> Phonic -> authenticated webhook -> durable database -> tenant-authorized call detail screen. Then booking, sales qualification, billing, and verified conditional forwarding. Do not activate the client's existing public number until signed acceptance.

## Navigation
Read docs in numerical order after the decision summary. `docs/18-release.md` is the controlling launch gate. Where a draft vendor contract conflicts with current provider docs, stop, record an ADR and update contracts. Where earlier pilot ideas conflict with revision 2, `00-decisions` and `14-sds` govern.

## Local development
Requires Node 24.14.0, Docker, and corepack (pnpm 10.34.9 is pinned in `packageManager`).

```
corepack enable
pnpm install
pnpm db:start                 # local Supabase (API 54321, DB 54322, Studio 54323, Mailpit 54324)
pnpm env:local                # writes .env.local from supabase status plus random local secrets
pnpm db:reset                 # applies migrations; refuses non-local targets
pnpm db:seed-users            # synthetic tenant; credentials go to local-data/dev-users.json (ignored)
pnpm dev
```

Verify chain (all local, synthetic data only):

```
pnpm check            # lint, typecheck, unit, build, env exposure
pnpm test:rls         # pgTAP tenant isolation
pnpm test:integration # signed webhook -> inbox -> calls against local Supabase
pnpm test:e2e         # Playwright + axe; PW_CHANNEL=msedge uses an installed browser; CAPTURE_EVIDENCE=1 saves screenshots
```

Webhook ingest is `POST /api/webhooks/phonic` (Svix-signed). The inbox worker is `POST /api/jobs/process-inbox` with `Authorization: Bearer $JOB_RUNNER_SECRET`. Status, evidence and blockers live in `factory/`.
