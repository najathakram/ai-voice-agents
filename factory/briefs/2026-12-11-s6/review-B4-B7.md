VERDICT: FAIL

# S6 B4 + B7 review: platform admin console with MFA, pilot review

Reviewer: independent, read-only. Tree: worktree s6-admin, branch feat/s6-admin, everything over main 304e16d (`git diff 304e16d`,
committed plus working tree plus the staged supabase/config.jsonc; no untracked files). Judged against brief-B4, brief-B7,
BUILD-NOTES.md, decision.md sections 4 and 5 and their failing-test blocks, review-B4.md, provider-contracts.md section 11,
.claude/rules/security.md and ui-quality.md, LESSONS-DIGEST.

Commands run: `corepack pnpm vitest run --project unit tests/unit/pilot-review.test.ts tests/unit/platform-model.test.ts` exit 0
(32 passed, RFC 6238 vectors included); `node scripts/validate-code-map.mjs` exit 0 (stale-SHA warning only);
`node scripts/validate-lessons.mjs` exit 0 (40/40 entries, at cap). pgTAP, integration and e2e not run (lead rule); read against the SQL.

## Blocker

B1. supabase/tests/database/012_s6_pilot_review.test.sql:126-128 with :135. `pg_temp.cell` is a LANGUAGE sql function whose body
reads the temp table `answers`, which is created nine lines later. CI runs `supabase test db` (ci.yml:46, package.json `test:rls`)
with the default `check_function_bodies = on`, so CREATE FUNCTION analyses the body and raises `relation "answers" does not exist`.
The transaction aborts, every later statement fails, and all 52 assertions of 012 (the whole B7 database proof, including the decision's
two failing tests) are red. It is the only test file with this order (checked all files). This was in the committed version too, so it
has never run. Fix: move `create temp table answers (k text primary key, v jsonb); grant all on answers to authenticated;` (:135-136)
above the first helper (:116). Nothing else changes.

## Major

M1. Privacy pointer: supabase/migrations/20261212100100_pilot_review.sql:136-154, :299-319 and :336 (with 012:198-208 and
admin-pilot.spec.ts:163-164). The fewer-than-3-people rule can be defeated from cells the page shows; the builder's own Alpha fixture
demonstrates it. Detail, scenario and fix were handed to the lead separately.

## Minor

m1. L-050, tests/e2e/admin.spec.ts:89-92, :122-131, :143-147 and tests/e2e/admin-pilot.spec.ts:135-137. `fill()` runs straight after
`goto` on streamed client forms with no wait for React props. Scenario: the code check is filled before hydration, the click does a
native submit and reloads, and "That code is not right" never appears; or the second new-business visit submits an empty name and the
test sees "Enter the business name." instead of "already in use". Fix: after each `goto` that precedes a fill, wait for the form to
carry `__reactProps$` (the `signInNoBusiness` pattern in the same files).
m2. docs/09-operations.md:50 (B4 block) tells the lead to raise `auth.rate_limit.email_sent` to 10 "in the same change that turns TOTP
on". The owner approved exactly the two TOTP lines, and the staged config rightly does not change it. Fix: say the limit stays at 2 and
that admin.spec's create test runs on desktop, first attempt only; anything more is a separate owner question.
m3. src/modules/platform/model.ts:190 with src/modules/platform/actions.ts:135. Every `not_found` from `invitation_create` shows
"Your admin session has ended. Check your code again." But that RPC also answers `not_found` for the admin's own address and for a
business that already has an owner (20261212040200_team.sql:122-131). Scenario: the admin types their own address on the tenant page
and is told the session ended, which is false. Fix: on `not_found` in `inviteOwner`, re-run `adminOk()`; if the session is still
active, return `invalid` with "That address cannot be invited as the first owner."
m4. Information: 20261212020200_texts.sql:636 checks a bare `platform_admins` row, not `is_platform_admin()`. It is service only with
no app caller today. Add a line to the LATER list; detail handed to the lead.

## review-B4 findings: checked against the code, not the builder's table

- B1 (e2e needed TOTP config): fixed by the owner-approved config. The staged diff of supabase/config.jsonc is exactly
  `enroll_enabled` and `verify_enabled` false to true under `auth.mfa.totp`, nothing else, with no unstaged edits. Specs skip nothing for
  TOTP or aal2. The only skips are the mail-limit ones (desktop only, first attempt only, both tagged tamper-ok).
- M1 (retry after a failed send): fixed. `already_invited` with its `invitation_id` is re-sent through `sendInvitationEmail` with the
  resend gap, and `too_soon` has its own words (actions.ts:132-139, model.ts:193). There is a unit case.
- m1 (L-034): fixed. Non-role locators on streamed pages carry `.filter({ visible: true })`, or assert a count of 0.
- m2: fixed (admin.spec.ts:119). m3: fixed (security-form.tsx:31-45, error phase, no Set up offered). m4: fixed (CreateInput Zod).
  m5: fixed (account/security links to /admin for an admin row). m6: information only, not acted on.

## The lead's specific checks

- pgTAP edits 009, 022, 050 (and 001): each changes only the claim line, which becomes `set_config(..., true)` (transaction local,
  the same scope as `set local`) and adds aal2 plus a totp amr of now(). Every assertion, its expected value and its description are
  unchanged (001 only extends the description). Nothing is weakened. 008_s6_team already carried aal2. 008_texts uses the admin only
  through a service function, so it is unaffected.
- Renamed migrations after main: they define only `private.is_platform_admin` (replacing tenancy.sql:115, same signature, so OIDs,
  grants and every policy or function that calls it carry over), plus `platform_*` and `pilot_*` objects that no main migration
  defines. They drop nothing and alter no table. No later migration exists. `write_audit`, `is_valid_timezone`, `active_owner_count`
  and every table, column and enum value the pilot function reads exist on main. The plpgsql bodies are not checked at create time:
  each column was looked up by hand. Main callers that now need aal2 are billing approvals, agent_release_approve, ops_metrics_admin
  and the RLS policies; none has an app caller below aal2, and their pgTAP is restated.

## Checked and sound

- `is_platform_admin()` passes only with an admin row, `aal = 'aal2'`, and an object amr entry with `method = 'totp'` whose timestamp
  is 1 to 12 digits, read as seconds, within -8 h to +5 min. Wrong shapes fail closed without raising. provider-contracts section 11
  records the shape. pgTAP 010 asserts each case (81 assertions, plan matches) against a value that changes.
- Grant, writes and reads: the grant is service only and needs a verified factor; a client INSERT is refused. Every admin RPC is
  SECURITY DEFINER with search_path '', fails closed, and is audited as platform_admin with ids and enums only. The status change
  locks the tenant row first, judges again and compares the status (L-017, L-035). Below aal2 and unknown ids get `not_found` with no audit.
- /admin guards: every page calls `requirePlatformAdmin()` inside its Suspense content, and the fallbacks leak nothing. Every server
  action re-checks `adminOk()`, then the database checks again. A non-admin gets the ordinary not-found page. No service client is used
  anywhere under the admin and platform paths.
- TOTP helper: base32 and RFC 6238 are correct (the vectors pass), and `nextTotpCode` waits past the used step. Auth's one-step skew
  covers a 30 s boundary crossed during enrolment. The secret and password stay in Node memory and are never printed or committed.
- B7: the result holds no user id or email (asserted). Not-measured rows (18) carry "needs". The page shows counts below 20 cases and
  percentages from 20 (`formatCell`). The week comes from the URL, is validated in TypeScript (a real Monday) and in SQL (Monday,
  2026 or later, not in the future), and an invalid week falls back to the last full week with no audit. The `platform.pilot_viewed`
  metadata is `{week_start}` only. Admins below aal2, members and a stale totp are refused. There is no drill-down: the only link goes
  back to the business. The departed-person (null user_id counts as one more) and withdrawn-flag cases are implemented and tested.
- UI: copy is plain and in sentence case, with no en or em dashes (grepped). There is one always-mounted status region (L-015); the
  dialog returns focus (L-018); targets are min-h-11; tables have captions and th scope. The keyboard and axe e2e cases are present.
