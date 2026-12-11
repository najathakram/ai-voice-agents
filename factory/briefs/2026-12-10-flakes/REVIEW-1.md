# REVIEW-1: PR #9 fix/flakes (f081eaf, base 4d04470)

Reviewer: independent adversarial read (Opus). Read-only, except this file.

## Verdict: PASS (no blockers)

Checked: the full diff; the FK graph for calls/contacts (supabase/migrations 0200, 0400, 0500, 0600); today.spec.ts for collisions with the
new worker rows. Ran `node scripts/validate-code-map.mjs` (exit 0, stale-SHA warning), `node scripts/validate-lessons.mjs` (exit 0, 39/40) and
`corepack pnpm typecheck` (exit 0). E2E was not run (no Supabase here), so the build report's repeat results are taken as stated and CI is the judge.

## What holds
- No weakened axe check. The full axe scan runs with every tag as before. No rule is disabled, excluded or filtered. The serious/critical
  filter was already there before this PR.
- `waitForSettledTitle` (tests/e2e/helpers.ts:59) cannot pass a page with no title. An empty title resets the timer and returns false, so the
  poll times out and throws. tests/e2e/helpers-title.spec.ts:5-8 proves this against a `<head>` with no title (`rejects.toThrow(/no stable title/)`).
  The wait is stricter than the old `toHaveTitle(/\S/)`: the title must also hold for 250 ms. Its 10 s default replaces the 5 s expect timeout,
  which only delays a real failure. It never turns one into a pass.
- No skips, `.only`, `fixme`, new retries or retry loops. `retries: CI ? 1 : 0` in playwright.config.ts is unchanged.
- Every assertion that was dropped is replaced by something at least as strong. The contact insert `expect(error).toBeNull()` becomes a throw in
  `mine.customer`. `resetFollowUp` on shared world rows becomes fresh rows from `mine.group()`. `.filter(visible)` is added only to
  `toBeVisible` checks. The `toHaveCount(0)` checks keep their unfiltered locators, so they stay as strict as before.
- Data isolation: rows live in the run's own tenant, each worker gets its own phone slot (parallelIndex), contact names carry `w<slot>`, and
  `provider_conversation_id` is a UUID. Playwright puts `repeatEachIndex` in the worker hash, so repeats run in fresh workers and the
  stale-row sweep at worker start covers a reused slot. Workers in one run never share a slot at the same time.
- PII: the numbers +1 555 010 8xxx are synthetic (area code 555; an exchange code starting with 0 is not a valid NANP exchange). The emails
  are `@synthetic.test`. There are no secrets.
- Lessons and code map: L-038 and L-039 are generalizable, have guards and match the digest. _meta nextId 40 / active 39 is consistent.
  The code-map rows and CHANGELOG are present.

## Blockers
None.

## Majors
None.

## Minors
1. tests/e2e/fixtures.ts:89-97: `cleanup` ignores the `{ error }` of every delete. If a delete is blocked, the rows stay without a word. FKs
   to calls that do not cascade: call_feedback, leads.source_call_id, appointments.source_call_id; contacts.merged_into_id is also not
   cascaded. A replacement worker in the same slot would then fail in the stale sweep (line 42) with a message unrelated to the real
   problem. Throw, or at least log, on a cleanup error. No test in shell-bugs1 creates those child rows today, so this is latent.
2. tests/e2e/fixtures.ts:30: `8000 + slot*10 + n` turns into a 12-digit number at slot 200 or above, and the `w<slot>` name search in
   shell-bugs1.spec.ts:187 would match `w1` against `w10..w19` at 11 or more workers. Neither happens at the current worker counts. Add a
   guard (throw if slot > 99) so it fails loudly.
3. tests/e2e/shell-bugs1.spec.ts:91 (and helpers.ts:50): `/\/(\?pane=[\w-]+)?$/` does not anchor to the origin, so any path that ends in
   `/` passes. The old `/\/$/` had the same looseness. Anchoring with `localhost:\d+\/` would make "lands on Today" exact, as line ~62 already does.
4. Unverified cross-spec effect: `mine.group()` adds a callback_requested caller with two calls (plus a third caller) to tenant A's Today on every
   T1 run, and these stay until the worker ends. today.spec.ts filters by phone or call id where checked (lines 114, 257), so no clash
   was found. A screenshot or Today count assertion that does not filter could still see them when run in parallel. Worth one full-suite
   CI pass before merge. The old insertCall calls already polluted Today in the same way.
5. helpers.ts:91: the second settled-title wait narrows the race but does not close it. A refresh that starts during `analyze()` can
   still empty the title. This is documented in L-039 as framework behaviour, the product gap is still open, and the lead accepted it. It is
   not a masking risk, because axe still fails on a real gap.
6. .claude/code-map/_meta.json: `mappedSha` was not bumped (validator warns STALE SHA 1f9edaa1 != HEAD). Bump it at merge.
7. The lessons register is at 39 of 40. The next fix must archive one entry first. The build report also says `validate-lessons --digest`
   wrote an empty digest for `##` entries and that the digest lines were added by hand. That is a tooling defect to log separately.
