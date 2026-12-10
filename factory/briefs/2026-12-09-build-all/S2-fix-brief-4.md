# Order of work (added 2026-12-10; factory/PROCESS.md 3.2 applies: this task has had 4 failed reviews)

A. Spec first (Opus, no code): one page, `S2-spec.md` in this folder. The states of an event row, every step the
   database may answer, what each outcome proves, and the safety rules INV-1 to INV-7 from brief 3 section 7,
   corrected by review 4. An independent read-only review of the page before step B.
B. Model tests (task P11, Sonnet high): `fast-check` (add as a dev dependency) with `fc.commands` over the fake
   calendar: actions book, move, cancel, release, keep, finish, undo finish, job pass; faults timeout, 5xx,
   401, 403, late landing write, record never lands, claim lapse. The rules of step A are the checks. This
   replaces the hand written harness and F4 below. It must fail on 39c5146 with a shrunk sequence for F1.
C. F1 to F3 below, each made green against step B.
D. Fifth independent review limited to the spec, F1 to F3 and the model tests. Then one full integration run by
   the lead, a pull request into the integration branch, and a metrics row.
While building run only `pnpm test:changed` and the scheduling test files; the lead runs the full suite once.

# S2 fix brief 4 (from review 4, FAIL; read S2-review-4.md for line numbers)

Worktree `s2`, branch fix/s2 at 39c5146, stack ai-receptionist-s2 (544xx). Read `.claude/CONTEXT.md`, RULES.md,
S2-fix-brief-3.md sections 7 and 8, S2-review-4.md. Unreleased migration: edit 20261209000500 in place.
Every fix starts with a test that fails on the current code (paste the failing assertion).

F1 (P1, required). `calendar_event_begin_service` ignores a leftover `step_op`. If a create, patch or delete
began and its `record` never landed (transient error, lock_appointment null, not_claimed, claim lapse), the next
begin answers `get`, the lookup says not found, and the row is concluded gone while the late write can still land.
Fix: in begin, before anything else, a row with `step_op in ('create','patch','delete')` is treated as timed
out: `check_after = now() + 120 s`, state `unknown` for create and delete, seen times null for patch, clear
`step_op`, return `wait`. Tests: pgTAP for each op; integration with a fake create that lands late and whose
`record` is never sent: after the drain the event is on a live row and the visit is not failed.

F2 (P2). Keep on reconciliation_required with a gone/never_sent current row must call `open_event_row`, not null
`current_event`. `calendar_event_release` accepts a gone/refused or gone/never_sent current row on a confirmed
visit. Tests: Keep then calendar returns: an event row exists; release clears needs_person in one step.

F3. When `record` gets `no_access` for a `create`, clear `sent_at` (no false failure afterwards). Test it.

F4 (harness). Property test: replace the blanket `current &&` skip (property file near :424) with the explicit
allowed cases. Add faults: record never lands, claim lapses mid-sync. Add finish and undo-finish actions. Await
`ownerSqlFuture` in T13. Run the property file with the seeds printed; no further relaxations without saying why.

Gates: lint, typecheck, test, test:integration (FULL, once at the end), build, check:env-exposure, test:rls.
Do not commit, stash, push, switch branches, `git add -A`, stage supabase/config.jsonc, or edit `.claude/`.
Report at most 250 words: failing assertions per fix, gates with counts, changed files.
