# V4 repository bootstrap addendum
Start at [REPO-SETUP.md](REPO-SETUP.md). Eight phase prompts, eight Claude subagent profiles, six supplemental engineering documents, preflight and environment templates are included. Existing specifications and diagrams retained. This is not an implemented application.

# Factory edition addendum
For autonomous implementation, start with `FACTORY-START.md` and `CLAUDE-FACTORY-LAUNCH.md`. The `factory/` folder contains initial state templates. These override older launch workflow guidance without relaxing engineering or release gates.

# AI receptionist | Production engineering handoff
Revision 2.0 | 9 December 2026 | Proposed, not deployed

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
