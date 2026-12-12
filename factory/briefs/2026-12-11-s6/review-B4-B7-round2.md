VERDICT: FAIL

# S6 B4 + B7 review, round 2 (fix round 1, ea5bdb5 over 152366d)

Reviewer: independent, read-only. Tree: worktree s6-admin, branch feat/s6-admin, HEAD ea5bdb5, `git diff 152366d ea5bdb5`.
Judged against review-B4-B7.md (round 1), its side note, the lead's rulings for fix round 1, L-034 and L-050.

Commands run: `corepack pnpm vitest run --project unit tests/unit/platform-model.test.ts tests/unit/pilot-review.test.ts`
(2 files, 33 passed); `node scripts/validate-code-map.mjs` exit 0 (stale-SHA warning only). pgTAP, integration and e2e not run
(lead rule); read against the SQL by hand. supabase/config.jsonc: the staged diff is still exactly the two TOTP lines
(`enroll_enabled`, `verify_enabled` false to true), with no unstaged edits.

## Round 1 findings

| Id | Status | Evidence |
|----|--------|----------|
| B1 | Fixed | 012:151-152 create `answers` before `pg_temp.cell` (:154). `pg_temp.val` calls the already created `cell`; `viewed_n` reads `public.audit_log`. No other LANGUAGE sql helper reads a later object. `plan(62)`, and the file has 62 assertions (counted: 52 - 3 removed + 13 added). |
| M1 | Partly fixed | The Alpha recovery from round 1 is closed: all seven reason cells hide together, and false_commitments hides when the non-commitment-only calls come from 1 or 2 people. The zero rule is implemented as ruled. But a hidden false_commitments can still be worked out from cells shown on the same page. See M2. |
| m1 | Fixed | `formReady` before each of the four fill sites (admin.spec.ts:102, :138, :158; admin-pilot.spec.ts:150). Each page has one `<form>` inside its Suspense content and no other form in the shell. The `offsetParent` check skips hidden copies. Non-role locators carry `.filter({ visible: true })`. |
| m2 | Fixed | docs/09-operations.md:50 now says the limit stays at 2. config.jsonc is unchanged apart from the two approved lines. |
| m3 | Partly fixed | `explainInviteRefusal` (model.ts:207-212) gives each refusal its own true words, and the unit test covers it. But "Your admin session has ended" is also shown when `platform_access` errors or its answer does not parse (actions.ts:71-73). See n1. |
| m4 | No change, as ruled | 20261212020200_texts.sql:636 is untouched. |

The three flipped pgTAP assertions now assert the safe behaviour with exact values and were not loosened:
- a1 `feedback_wrong_price` is `true|null of null`, and counts of exactly 4 and 7 hidden reason cells are asserted.
- a1 `false_commitments` is `true|null of null`.
- g1 `feedback_wrong_price` is `null of null|true`.
The proof that a departed person counts as one person moved to Delta (`1 of null|false`), so that case is still covered. The Beta flag cell now asserts `null of null`. I traced each new value (Alpha, Beta, Gamma and Delta) by hand against the SQL, and every one matches. The Delta fixture meets the composite foreign keys (u6 and u7 are made members of D) and the live-flag unique index.

The fix keeps the things it had to keep: `not_measured` (18 with "needs") and the page's "Not measured yet"; the no-user-id assertion
(012:250); and `formatCell`, which is unchanged (counts below 20, percentages from 20). The e2e expectation changes (admin-pilot.spec.ts:179 and :196) match
the new SQL: one person in the last full week and none this week are both under 3, so every people cell is hidden.

## Major

M2. Privacy, pointer only: supabase/migrations/20261212100100_pilot_review.sql:184-201 together with :379. In one case the
rule that hides false_commitments can be undone from the reason cells shown on the same page. The trigger is narrow, but when
it fires the result is exact. The scenario, size and one-line fix are in the side note
b4b7-review2-security.md (P1). It needs one new pgTAP case.

## Minor

n1. src/modules/platform/actions.ts:71-73. If `platform_access` returns an error or an answer that does not parse, then
`sessionActive` is false, and the admin is told their session has ended even though nothing said so. Scenario: a brief
PostgREST error after a refusal for the admin's own address shows "Your admin session has ended". Fix: when there is an
error or `parseAccess` returns null, return `failed`. Only `access.active === false` may give `forbidden`. Add a unit case.

n2. src/modules/platform/pilot.ts:12 and src/app/admin/tenants/[id]/pilot/page.tsx:74. A cell hidden by complementary
suppression shows "Fewer than 3 people", and the legend says only that cells built from fewer than 3 people are hidden. In
Alpha, wrong price was flagged by 3 people, yet the page tells the operator it was fewer. That is not true. Fix (smallest):
legend "A number built from fewer than 3 people, or one that would let such a number be worked out, is hidden." Optionally
change the cell text to a neutral "Hidden for privacy" and update the e2e regexes. The wording is the lead's call.

n3. Existing before this round, same class as L-050: tests/e2e/admin.spec.ts:172/:178 (Suspend click) and :203-206 (focus
and Enter straight after `goto`). These act on client `type="button"` controls with no hydration wait. Before hydration the
press does nothing and the dialog expectation fails. The axe scan before :172 usually hides the race, but nothing comes
before :203. Fix: wait for the Suspend button to carry `__reactProps$` before acting on it.

## Information

- whyNotInvited calls `loadTenant` (queries.ts:14-19), which audits a `platform.tenant_viewed` row on every refused invitation.
  Harmless (ids only), but the audit trail records a view that did not happen.
- Product impact of the zero rule (as ruled): a business where fewer than 3 people raised anything in a week, including every
  1 or 2 person pilot business and every quiet week, never shows false_commitments or correction_rate. Those are the product's
  counter-measures. The owner should know this before using the pilot review for the first customer.
- Remaining smaller leaks and the cross-week and boundary analysis are in the side note (P2 to P5). None needs action under the
  current ruling.
