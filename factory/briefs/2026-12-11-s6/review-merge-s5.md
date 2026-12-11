VERDICT: PASS

# Review: merge b5f4efd (origin/main 87f6519, S5 billing, into feat/s6)

Reviewer: independent, read-only. Date 2026-12-11. Parents: P1 = 90d2ebb (S6), P2 = 87f6519 (main / S5).

## Commands run (worktree .claude/worktrees/s6, HEAD b5f4efd)
| Command | Exit | Result |
|---|---|---|
| `node scripts/validate-lessons.mjs` | 0 | self-consistent, 40/40 entries, 27.2/40 KB, archived 7, nextId 51 |
| `node scripts/validate-lessons.mjs --digest` | 0 | rewrote LESSONS-DIGEST.md; `git status` stayed clean, so the committed digest is current |
| `node scripts/validate-code-map.mjs` | 0 | INDEX 3694/20000 B, CHANGELOG 27/30 entries, row cap 200 B; warning: mappedSha 90d2ebb != HEAD (see minor 4) |
| `corepack pnpm vitest run --project unit nav settings-sections` | 0 | 2 files, 12 tests passed |
| `corepack pnpm typecheck` | 0 | clean |
| `corepack pnpm lint` | 0 | clean |

## Check 1: both features present — PASS
- `src/components/app-shell/nav.ts:12` one `roles?: readonly MemberRole[]` field. `ownerOnly` and `navItemsFor` are gone everywhere (grep over src and tests finds no hits).
- `nav.ts:23` Settings `roles: ["owner", "manager"]`, `mobile: false`; `nav.ts:24` Billing `roles: ["owner"]`, `mobile: false`; `nav.ts:28-30` `navFor` filters `!i.roles || i.roles.includes(role)`.
- Sidebar: `app-sidebar.tsx:17,37` `navFor(role)`. The file is identical to P1.
- Phone: `mobile-nav.tsx:13-15` `all = navFor(role)`, bar = mobile items (max 4), `more = all` minus bar, then `MoreSheet items={more}` (line 41). An owner's More sheet holds Settings and Billing. A manager's holds Settings only. Staff get an empty item list plus Sign out. `more-sheet.tsx:19,44` renders only the items it is given.
- `src/app/(app)/layout.tsx` is identical to P1: `role = ctx.active.role` goes to `AppSidebar` and `<MobileNav role={role} />`. P2 passed the same value, so nothing from main is lost, and P1's TenantSwitcher is kept.
- Server enforcement is still in place: `src/app/(app)/billing/page.tsx:17` `if (!roleAllows(ctx.active.role, ["owner"])) notFound();`. The API routes are also gated: `api/billing/checkout/route.ts:32` and `api/billing/portal/route.ts:18` `requireRole(["owner"])`.

## Check 2: tests not weakened — PASS
`tests/unit/nav.test.ts` compared with P2's version:
- Billing for owner only (lines 6-8): the same assertions, with `navFor` in place of `navItemsFor`.
- Exactly one Billing entry (line 13-15): `toHaveLength(1)` and `toMatchObject({ href: "/billing", roles: ["owner"] })`. This is the equivalent of `ownerOnly: true`. Widening the role list to `["owner","manager"]` fails it.
- Not on the bottom bar (lines 18-21): unchanged.
- Shared entries (lines 22-28): now filter `!i.roles` instead of `label !== "Billing"`. If `roles` is dropped from Billing or Settings, `shared("owner")` gains that href and the `toEqual(["/","/calls","/customers"])` check fails, so the test is no weaker.
- New lines 30-34 assert the exact href list for each role. Any role-specific entry that leaks to another role fails here. This is stronger than main's version.
- Billing for a manager or staff, a second Billing entry, Billing on the bar, a leak: each still fails a test.
- `tests/e2e/billing.spec.ts` is unchanged from P2. Desktop owner (line 88): a visible Billing link, which the sidebar provides. Desktop manager (line 175): `link "Billing"` count 0. The sidebar shows Settings only, and the More sheet is `md:hidden` and closed. The mobile project skips the nav assertion in both tests, as on main, so the spec still matches the merged nav.

## Check 3: lessons — PASS
Comparison by script, splitting each file on `## L-NNN`:
- L-005 and L-033 in ARCHIVE.md are byte-identical to P2's live entries and absent from LESSONS.md. A header line was appended to ARCHIVE.md: "Archived 2026-12-11 (S6 merge with S5): L-005 (2 citations; guarded by tests/e2e/calls.spec.ts) and L-033 (2 citations; guarded by the CI build step)". `diff P2:ARCHIVE.md ARCHIVE.md` shows additions only (lines 31a32-44).
- L-049 and L-050 are byte-identical to P1.
- Every other live entry is identical to P2. The live set is P2's set minus L-005 and L-033, plus L-049 and L-050, for 40 in total.
- Excluded ids are unchanged from main: L-003, L-011, L-023, L-029, L-031 and L-035 are live and identical; L-004 and L-009 stay archived and identical, as main had them. P1's own archive moves of L-003 and L-023 were correctly not taken.
- The digest lists exactly the 40 live ids, and regenerating it produces no diff. `_meta.json` shows activeCount 40, archivedCount 7, nextId 51.

## Check 4: code map — PASS
- Validator passes. Every row is under 200 B.
- INDEX keeps all of P2's S5 content: the Billing row, Billing `/billing` (owner) in Routes, stripe webhook and billing checkout/portal in API, and `2026121205 billing` in DB. It keeps all of P1's S6 content: the Settings, Team and Pause rows, the Measurement strip and CSV, exports/calls, the Tenancy switcher, and routing in API. billing.md arrives from main unchanged.

## Findings
Blocker: none. Major: none.

Minor (optional; none blocks the merge):
1. `src/components/app-shell/nav.ts:16-17` has a stale comment: "Bookings, Leads, Receptionist and Billing are added by their tasks". Fix: drop "and Billing" ("Bookings, Leads and Receptionist are added by their tasks (C01-C03).").
2. `tests/e2e/billing.spec.ts:87` has a stale comment: "the desktop sidebar carries it". Since S6, a phone owner reaches Billing through More. Fix: on the mobile project, open the More sheet and assert that the owner sees a "Billing" link (line 88) and the manager does not (line 175). This would be the first browser proof that Billing reaches phone owners; today only the unit-level logic proves it.
3. `.claude/code-map/settings.md:14` describes nav.ts as "`roles?`, `navFor(role)`, Settings item". Fix: append "Billing item (owner)". In the same pass, the INDEX DB row could list the S6 migrations `202612120401-05`. That gap was already in P1 and is not a merge loss.
4. `_meta.json` mappedSha is 90d2ebb (P1). The validator warns STALE SHA against HEAD b5f4efd. Fix: bump mappedSha to b5f4efd in the next commit on this branch. A merge commit cannot hold its own SHA.
