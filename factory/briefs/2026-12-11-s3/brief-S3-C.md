role: builder
Item S3-C, decision `factory/briefs/2026-12-11-s3/decision.md`. Files (only these): `runtime/skills/{discovery,price-shopping,construction-intake,booking,handoff,post-call}.md` (generic, short, each says what the agent must never do; from docs/12-agent.md; booking skill says booking is not available yet and offers a callback), `runtime/compile.ts` (contracts 1.6 and 1.8 fields only, `generate_welcome_message: false`, no `configuration_endpoint`, the Spanish gate, coverage), `src/modules/receptionist/releases.ts` (`createRelease`, `approveRelease`, rollback guard; no Phonic calls), `tests/unit/{compile,fixed-lines,releases}.test.ts` with snapshots. Make the Brief C tests pass.

Read the full decision first: Commit 0, Decision, Failing tests (Brief C list).
