# Repository bootstrap | V4
Status: specification and executable setup aids only. No application has been built.

## Start here
1. Extract the V4 archive into a clean private working directory, or inspect and merge into an existing repository without overwriting work. Open a terminal at the package root. Run `git status --short` if already a Git repository; otherwise initialize one with `git init -b main` after confirming it is not inside another repository. Never push automatically.
2. Run `bash scripts/preflight.sh`. It reports tool availability and repository state without installing, starting services or reading credential values. Review `.gitignore` and verify `git check-ignore .env.local` before creating any secrets. Keep this repository private. Do not commit the actual customer profile or provider keys.
3. Review the supplied files and commit the clean documentation baseline locally (inspect staged diff, then commit). This is necessary before creating worktrees. Do not commit generated dependencies, caches or local secrets. A private remote can be added after owner authorization.
4. Launch `claude` from the repository root and submit the short bootstrap prompt below. Keep the default permission policy, approve only understood local operations. No production accounts or paid provisioning are required for bootstrap.

## Bootstrap prompt (copy into Claude Code)
Read REPO-SETUP.md, CLAUDE.md, docs/20-repository-bootstrap.md and prompts/00-bootstrap.md. Execute the bootstrap phase now, preserving all existing work. Audit and select one app foundation, establish reproducible local tooling, Git, test commands, tenant isolation and safe CI. Use the supplied subagent profiles only as needed. Do not merely return a plan. Stop at the foundation gate with command evidence, commit IDs, and exact external blockers. Do not create or activate paid resources, live routing or production deployments. When bootstrap passes, continue with prompts/01-vertical-slice.md if unblocked, then the main factory workflow. Record progress in factory/CURRENT.md and TASKS.csv.

## Resume or run the full factory
`claude "Read REPO-SETUP.md and prompts/00-bootstrap.md. Execute the bootstrap and continue through the factory gates in CLAUDE-FACTORY-LAUNCH.md; resume from factory/CURRENT.md."`
Use `claude -c` only if the correct local session is still available. A new session can resume from the repository state instead. Do not repeat the whole package to each agent.

## Native swarm (optional, after the foundation gate)
In Bash/Zsh: `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 claude`
Then paste prompts/04-parallel-build.md. Prefer ordinary subagents by default. Native teams may share the working directory. Do not assume the isolation frontmatter is honored for teammates; check worktree location and commit before edits, or use exclusive disjoint paths and one integration writer. Confirm CLI capabilities and project agent discovery. Do not enable permission bypass. See docs/21-factory-control.md.

## Prompt map
| File | When to use |
|---|---|
| prompts/00-bootstrap.md | First run, repo initialization |
| prompts/01-vertical-slice.md | Foundation ready; test call to authenticated dashboard |
| prompts/02-dashboard.md | UI design, mock fixtures and real browser review |
| prompts/03-provider-setup.md | Sandbox provider integration and runbooks |
| prompts/04-parallel-build.md | Frozen contracts; three workstreams |
| prompts/05-review-release.md | Independent verification and human release gate |
| prompts/06-resume.md | Resume after interruption or usage limits |
| prompts/07-recovery.md | Failed build, repeated defects or agent divergence |

The original SRS, SDS, diagrams and wireframes are retained. This addendum controls repo setup and agent orchestration; it does not relax product or launch requirements. If there is conflict, record an ADR and keep the stricter safety condition.
