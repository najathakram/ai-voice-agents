# V4 startup
Use REPO-SETUP.md first for initial repository setup and the phase prompts. The older launch options below remain useful after foundation initialization.

# Start the software factory
1. Open a terminal in the extracted repository root. Confirm the CLI with `claude --version` and `claude --help`. Review the existing project and permission policy.
2. Start with `claude "Read CLAUDE-FACTORY-LAUNCH.md and execute it. Use factory/CURRENT.md to track your progress."`
3. Optional native team mode (bash/zsh): `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 claude "Read CLAUDE-FACTORY-LAUNCH.md and execute it. Use agent teams only where the lead decides they are worth the overhead."`
4. Leave the normal permission protections enabled. Configure only approved sandbox credentials and approved safe local operations. Never bypass permissions for convenience.
5. Resume from the current handoff, ledger and evidence files; use `claude -c` when appropriate. Avoid repeating the full launch prompt in every worker. The team feature is experimental and availability depends on the installed Claude Code version.

The supplied package has specifications and state templates, not implemented software. The prompt supersedes the older START-CLAUDE.md workflow where they differ; security and customer launch approval remain mandatory.
