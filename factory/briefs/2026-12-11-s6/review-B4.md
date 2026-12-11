VERDICT: FAIL

# S6 B4 review: platform admin console with MFA

Reviewer: independent, read-only. Tree: feat/s6 worktree, B4 files uncommitted. Judged against decision.md section 4 and its
B4 failing-tests block, brief-B4-platform-admin.md, BUILD-NOTES.md (overrides the brief), .claude/rules/security.md,
.claude/rules/ui-quality.md, LESSONS-DIGEST.

Commands run: `corepack pnpm lint` exit 0; `corepack pnpm vitest run --project unit platform-model` exit 0 (14 passed).
`node scripts/validate-code-map.mjs` exit 0 (stale-SHA warning only). pgTAP, integration and e2e were not run (lead rule 3);
the SQL and specs were read against the existing migrations and the CI workflow.

## What holds (checked, no finding)

- `private.is_platform_admin()` (migration :21-40): admin row AND `aal = 'aal2'` AND an `amr` object with `method = 'totp'`
  whose timestamp is 1 to 12 digits, read as Unix seconds, between now() - 8 h and now() + 5 min. Missing claims, aal1,
  `amr` not an array, junk entries, password-only amr, millisecond values and future timestamps all fail closed without
  raising. Matches the Supabase JWT field shape recorded in provider-contracts.md section 11 (GoTrue writes seconds).
  pgTAP 010 asserts each case on a value that changes (3 vs 0 tenants).
- Grant (:45-70): service only (revoked from public, anon, authenticated; pgTAP :88-90), refuses no factor and an
  unverified factor (23514), unknown user (22023), idempotent, audited once with ids only. Client INSERT into
  `platform_admins` still refused (pgTAP :120, 42501).
- 001 edit: the claims are restated with aal2 and a fresh totp; both assertions (2 tenants, 0 recordings) are unchanged.
  Nothing weakened. 008 (B2) already sets aal2 + totp, so it survives the new rule.
- Admin reads: `platform_tenants_list` and `platform_tenant_get` are SECURITY DEFINER, `set search_path = ''`, gated by
  `is_platform_admin()`, audited with actor_kind platform_admin (list: count only; get: against the tenant), counts only,
  no emails (pgTAP :198). Unknown id and below-aal2 answer `not_found` with no audit row.
- Writes: create validates name, slug, zone and answers `slug_taken`; status change locks the tenant row first, judges the
  caller again, compares the screen's status (L-017, L-035), audits `{from, to}` enums only.
- `/admin` server guard: every page calls `requirePlatformAdmin()` (page.tsx:15, new/page.tsx:10, [id]/page.tsx:22);
  every server action re-checks `adminOk()` and the database re-checks again. Non-admins get the ordinary not-found page.
  No service client is imported under src/app/admin or src/components/admin.
- `/account/security` enrols through the official client API (`mfa.listFactors`, `mfa.unenroll` for unverified leftovers,
  `mfa.enroll({factorType:'totp', issuer:'oiee'})`, `mfa.challengeAndVerify`). QR and key live only in component state;
  nothing is logged or stored. No lost-device text.
- Zod parses every RPC answer (model.ts). Copy is plain, sentence case, no en or em dash (unit test :103-110), product
  name "oiee". Dialog returns focus (L-018), one always-mounted status region per screen (L-015), table wrapper has
  `min-w-0` (L-004).

## Rulings on the builder's deviations

1. `p_expected_status` as the version of the status change: ACCEPTED. `tenants` has no version column and status is the
   only field this write changes; the compare happens after the parent lock, which is what L-035 asks for.
2. `createTenant` sends through team's `sendInvitationEmail` (service client inside src/modules/team/send.ts): ACCEPTED.
   Decision section 1 rules one send path for every invitation; a second sender would break that. The send runs only with
   an invitation id that `invitation_create` (platform branch, DB-authorized) returned in the same request, and no file
   under /admin touches the service client.
3. No nav link to `/account/security` from the business shell: ACCEPTED. The admin frame links it; owner MFA is LATER;
   docs/09 tells the operator to send the person the URL before the grant.
4. Mail limit: the builder's claim is not right as written. Each e2e matrix job starts its own stack. The desktop job
   sends exactly 2 emails (team.spec 1, admin.spec 1); the mobile job sends 1 (admin's create test is desktop only).
   That fits `email_sent: 2` with zero headroom; see minor m2. The e2e specs are red in CI for a different reason
   (blocker B1).

## Blocker

B1. tests/e2e/admin.spec.ts:48 with tests/support/platform.ts:57, :68, :71, :94. Wrong behaviour: the spec makes its admin
through `mfa.enroll` and `mfa.challengeAndVerify`. supabase/config.jsonc:357-360 has `totp.enroll_enabled` and
`verify_enabled` false, and CI starts Supabase from that file with no override (.github/workflows/ci.yml:38 and :71), so
enrol fails, `beforeAll` throws and every test in the serial file fails in both e2e jobs. This breaks lead rule 4
("Tests must not depend on that config"); docs/09-operations.md (B4 block) even says the spec fails at enrolment.
Exact fix, test side only:
- In tests/support/platform.ts replace `enrolFactor` inside `createPlatformAdmin` with `seedVerifiedFactor(userId)`: make
  a random 20-byte base32 secret and insert `auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret,
  created_at, updated_at)` with `'totp', 'verified'` through `ownerSql` (tests/support/owner-sql.ts, loopback only), then
  call `platform_admin_grant_service` as now. `listFactors` reads the user's factors whatever the TOTP switches say, so
  the decision's listed e2e ("an admin without aal2 is sent to the code check and sees no tenant list"), the not-admin
  test and the account-security test (switch it to the aal1 cookies; it needs only a verified factor) run in CI today.
- In `beforeAll`, probe verify once on an aal1 client with the next code; if Auth answers `mfa_totp_verify_not_enabled`
  (or any error naming TOTP verify as disabled), set `world.totpVerify = false` and add
  `test.skip(!world.totpVerify, "TOTP verify is off in supabase/config.jsonc; runs after the lead enables it")` to the
  code check, create, suspend/resume and keyboard tests. Record the probe step in `lastStep` so the next code waits.
- Rewrite the docs/09 B4 line to say which tests skip until the config change and that none fail.
The lead then enables the two mfa keys in config.jsonc in a later integration commit (decision section 4 "Config"), at
which point the skips switch off by themselves. (CI-side alternative, UNVERIFIED: an env override on the `supabase
start` step, only if the pinned CLI 3.5.0 honours `SUPABASE_AUTH_MFA_TOTP_*` overrides.)

## Major

M1. src/app/admin/tenants/[id]/page.tsx:16-18, src/modules/platform/actions.ts:62-65, src/modules/platform/model.ts:186-188.
Wrong behaviour: after a failed or unconfirmed send the notice says "Use Invite the first owner below to try again". The
admin retypes the same address; `invitation_create` answers `already_invited` (the open row from the first attempt),
which maps to "That change is not possible." and nothing is sent. The admin has no other resend path (not a member, so
no team roster). A visible recovery instruction that cannot succeed (ui-quality rule: controls work or explain).
Exact fix: in `inviteOwner`, when the answer is `{error:'already_invited', invitation_id}`, call
`sendInvitationEmail(invitation_id, { tenantId, minGapSeconds: RESEND_GAP_SECONDS })` (the RPC has already applied the
admin, no-owner and not-self checks before it reports `already_invited`, migration 20261212040200_team.sql:122-155) and
return its state; map `too_soon` to "An invitation was just sent. Try again in a minute." Extend `parseFirstOwnerAnswer`
to return `{ok:false, code:'already_invited', invitationId}` and add a unit case that fails on today's "invalid".

## Minor

m1. L-034: admin.spec uses non-role locators on streamed (Suspense) pages with no `.filter({ visible: true })`:
:77 `getByText("Everything you open here is recorded.")`, :86 and :90 `getByLabel("Code from your authenticator app")`,
:94 `getByText("Platform admin")`, :95, :120-124 and :138-140 `getByLabel(...)`, :127 `getByTestId("admin-notice")`,
:194 `getByText(...)`. A hidden second copy gives a strict-mode double match. Fix: add `.filter({ visible: true })` or
use role locators.
m2. Mail headroom (tests/e2e/admin.spec.ts:113-143). The desktop job sits exactly at the 2-per-hour limit and CI has
`retries: 1`; a retry of admin's serial group re-runs the create test and spends a third email, which turns
team.spec's "Email sent." assertion red. Fix: in the create test, `test.skip(test.info().retry > 0, "the local mail
allowance is spent by the first attempt")`. (Moot while B1's skip is active.)
m3. src/components/account/security-form.tsx:41-43: a thrown `listFactors` sets `idle` with no message, so a person with
a factor is offered "Set up" again. Fix: show the same "could not be loaded" message and set `failed`.
m4. src/modules/platform/actions.ts:41-47: `name`, `slug`, `timezone` reach the RPC unparsed. Fix: a Zod object with
`z.string().max(...)` for each before `adminOk()`; the database still validates.
m5. src/app/account/security/page.tsx:31-33: "Go to Today" leads a platform admin who has no business to a page with no
business. Fix: link to `/admin` when `platform_access().admin_row` is true, otherwise to Today.
m6. Information for the lead, not a B4 defect: the existing select policies on tenants, memberships and audit_log
(20261209000100_tenancy.sql:188-207) let an aal2 admin read across businesses through the data API without an audit
row. The console path is audited; the decision keeps these policies. Worth a line in the LATER list.
