# Brief: P11 step B, model tests for the scheduling engine

Builder: Sonnet, high. Spawn as: `general-purpose` (L-012). Reviewer: a fresh Opus agent, high, read only.
Worktree: `C:\ClaudeCode\ai-voice-agents\.claude\worktrees\s2` (branch `fix/s2`, level with main at b835ef9).
Never stage `supabase/config.jsonc` (it carries a local change that must stay out of git).

## Goal
Model tests (fast-check `fc.commands`) written from `S2-spec.md`, which passed review on 2026-12-10 after five page
reviews. They must FAIL on today's engine, with a shrunk command sequence, before any fix is written. No product code
changes in this step: not the migration, not `src/modules/scheduling/**`, not the Google adapter.

## Read first
1. `factory/briefs/2026-12-09-build-all/S2-spec.md` in full; section 6 is the model, sections 4 and 5 are what it
   asserts, section 7 the concurrency rules.
2. `S2-spec-review-5.md`, section "Checks the model tests must carry": items 1 to 12 are your acceptance list.
3. The current harness: `tests/support/fake-calendar.ts`, `tests/support/scheduling-world.ts`,
   `tests/integration/scheduling-ledger.property.test.ts` (the hand-rolled seeded property test this replaces in
   spirit; keep it, do not delete it), and the integration vitest project config.
4. `.claude/lessons/LESSONS-DIGEST.md`; open L-017, L-019, L-020, L-027 in full.

## What to build
- Add `fast-check` as a dev dependency with `corepack pnpm add -D fast-check@<latest 3.x or 4.x, exact>`; record the
  version and its MIT licence in the report.
- `tests/integration/scheduling-model.test.ts`: a model of the spec's state (section 6) and one command class per
  model command, each with `check(model)` and `run(model, real)` that performs the real call through the same entry
  points the app uses, then asserts the postconditions the spec gives and every section 4 invariant after every
  command. The real side runs against the local Supabase stack through the existing world helpers.
- Faults come from the fake calendar: extend `tests/support/fake-calendar.ts` only as far as the model needs (late
  landing writes, lost records, lost answers, 5xx, 401, 403, timeouts), and write assumptions A1, A3 and the
  "patch on a deleted event does not revive it" rule as stated, commented assumptions in the fake (review 5 item 11).
- The deterministic concurrency tests named in review 5 items 1 to 3 (vi, vii, i to v) as plain integration tests in
  `tests/integration/scheduling-concurrency.test.ts`, each with a fixed number of rounds and a clear assertion that
  no 40P01 and no unexplained `busy` occurs.
- Print the seed and path on failure; `MODEL_SEED` and `MODEL_RUNS` environment variables replay and size runs;
  default runs sized so the file finishes in under 3 minutes in CI.

## Proof required
No database runs locally (Docker's engine is down), so CI is the judge. Do what can be done here: lint, typecheck,
unit tests, and `corepack pnpm exec vitest list --project integration` showing the new tests are collected. In the
report, for each of review 5's twelve items, name the test and the assertion that carries it, and say which are
EXPECTED TO FAIL on today's engine (at least F1, item 8) and why. The lead pushes and CI must show those failing with
a shrunk sequence; a model test that passes on today's engine for F1 is a defect in the test.

## Limits
Tests and test support only, plus the dependency. Do not weaken or delete any existing test. Do not commit, push,
stash or switch branches. Plain words in comments, no en or em dashes. Write
`factory/briefs/2026-12-09-build-all/S2-stepB-report.md`; hand back at most 150 words.
