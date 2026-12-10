# Shared context (read first; every agent brief starts here; keep under 2 KB)

Product: a managed overflow AI receptionist for trades businesses (one Next.js app, Supabase, Phonic voice,
Twilio SIP, Google Calendar, Stripe). Rules: `CLAUDE.md`, `.claude/rules/*.md`. Everything runs on synthetic data;
no live service is connected until hosting.

Where things are (open only the one you need):
- How we work (binding): `factory/PROCESS.md`; `pnpm resume` shows open and half-done work.
- Status now: `factory/CURRENT.md`; task ledger `factory/TASKS.csv`; evidence `factory/evidence/`.
- Code: `.claude/code-map/INDEX.md`, then one area file. Lessons: `.claude/lessons/LESSONS-DIGEST.md`.
- Specs: `docs/13-srs`, `14-sds`, `15-use-cases`, `24-dashboard-design-system`, `26-measurement`, `docs/adr/`.
- Owner decisions: `factory/briefs/2026-12-09-build-all/OWNER-DECISIONS.md` (texts, Spanish, pause, refund).
- Current briefs and audit: `factory/briefs/2026-12-09-build-all/` (`RULES.md`, `SWARM.md`, `S*-*.md`, `ux-audit/RANKED.md`).

Terms: Today (the owner's queue of calls that need them), visit (a booked appointment), job (a piece of work for a
customer, with a stage and next step), hold (a slot kept while a caller decides), tenant (one business).

How work runs: the lead session decides and merges; each task is one subagent with a written brief, its own model
and effort, and a short report; its context is discarded when it ends. Builders never commit; the lead commits by
path. Every commit that changes source also updates the code map, the lessons (for fixes) and `factory/CURRENT.md`;
the Stop hook `.claude/hooks/docs-sync.mjs` blocks a turn until they are, and `pnpm check:docs` validates them.
