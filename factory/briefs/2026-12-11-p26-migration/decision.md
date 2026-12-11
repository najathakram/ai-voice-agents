# P26 migration ruling (lead, Lens tier, 2026-12-11)

Problem: branch fix/s2 edits main's `supabase/migrations/20261209000500_scheduling.sql` in place (+760/-540, made
before P26). The new CI guard `scripts/check-migrations-immutable.mjs` (PR 5) fails on that, correctly.

Facts: no staging or production database exists; this migration has only ever run in throwaway local and CI stacks.
Main's `20261209000600_measurement.sql` references scheduling objects and already runs against the fix/s2 version
of 0500 in fix/s2's own tests.

Options:
- O0 merge as is: CI fails. Rejected.
- O1 exempt the file in the guard: weakens a check to get green. Rejected (owner rule).
- O2 forward migration (chosen): restore main's 0500 byte for byte; add `20261209000550_scheduling_v2.sql`, which
  drops every object main's 0500 created that fix/s2's version changes or removes, then creates fix/s2's version.
  It sorts before main's 0600, so a fresh apply runs 0500 (old), 0550 (new shape), 0600 (unchanged, as tested).

Why Lens, not Full: only one option satisfies the rules; the design is mechanical. The review is Opus high.

Builder brief (Sonnet high, worktree `.claude/worktrees/s2`, branch fix/s2):
1. `git show origin/main:supabase/migrations/20261209000500_scheduling.sql > supabase/migrations/20261209000500_scheduling.sql`.
2. Write `supabase/migrations/20261209000550_scheduling_v2.sql`: a header comment saying why; drops (tables with
   cascade only where no object outside scheduling depends on them; list every function, type, view, policy,
   trigger and grant from main's 0500 explicitly); then fix/s2's former 0500 body verbatim. Idempotent where the
   body already uses `create or replace` / `if not exists`.
3. Prove: `git diff origin/main -- supabase/migrations/20261209000500_scheduling.sql` is empty;
   `node scripts/check-migrations-immutable.mjs` exits 0; a fresh `supabase db reset` applies cleanly; the schema
   after reset equals the fix/s2 schema before this change (dump both with `supabase db dump --local --schema public,private`
   or pg_dump and diff; only ordering noise allowed); pgTAP all pass; lint, typecheck, unit pass.
4. Commit by path, push, update BUILD-REPORT.md with the schema-diff evidence.
