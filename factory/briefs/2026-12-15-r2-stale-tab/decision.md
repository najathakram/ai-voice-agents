# Q76 stale tab writes into the other business: panel decision 2026-12-15 @ 70b3d42 (tier: Full, type: Default)

Item: Q76. Risk class: tenancy. Run: run. Chair: Opus. Deviation: the one cross round was folded into the blind pass (each seat answered the strongest objection to its own top option). No separate cross round was held.

**Verdict line: O2 amended. The page's own render stamps its business id, every write sends it, and `requireRole` refuses any id that is not the open business (missing or forged ids included). No client tab-sync dialog. Q82 is bundled. Owner boxes: 0.**

## Options and scores (Default weights 25/25/20/15/15; tenancy has no row)
| Option | Architect | Bug | User | Business | Red | Weighted (of 4) |
|---|---|---|---|---|---|---|
| O0 do nothing | 0 | 0 | 0 | 0 | 0 | VETO (all) |
| O1 client dialog only | 1 | 1 | 3 | 2 | 1 | 1.55, VETO (A, B, U: (c) race and (d) cookie fallback still write) |
| **O2 server guard** | 3 | 3 | 2 | 4 | 3 | **2.95** |
| O3 both | 2 | 3 | 4 | 2 | 2 | 2.65 |

Sensitivity: the Bug-heavy Money row (20/40/15/10/15) gives O2 2.95 and O3 2.70, so the Default row stands. Ponytail settles the Bug-seat tie: the dialog adds no safety once the stamp is per page.

## The rule
1. **Source.** Each `src/app/(app)/**/page.tsx` already calls `requireMembership()`. It wraps its returned content in a new client `<TenantStamp id={active.tenantId}>` (`src/components/app-shell/tenant-stamp.tsx`), so the id and the data come from the same render. Layouts are not used, because App Router keeps them mounted across soft navigation (Next 16.5.1, cacheComponents, and the nested settings layouts too). That is Red's A-B-A hole. Inside, TenantStamp renders `<Ctx.Provider value={id}><Fragment key={id}>{children}</Fragment></Ctx.Provider>`. When `router.refresh()` (ScreenRefresh, or a refresh after a failure) re-renders the page into another business, the page's client tree remounts, so no form drawn for business 1 survives under business 2's id (Bug amendment). `useTenantStamp()` returns `""` outside a stamp, so an unwrapped page fails closed.
2. **Travel.** Each client caller adds `tenantId: useTenantStamp()` to its action input. Each action input type gains a required `tenantId: string`, so a missed client caller fails typecheck. The bell is in the sidebar, outside any page. Its stamp comes from its own data: `loadBellData` adds `tenantId: ctx.active.tenantId` to its 200 body, and `use-bell` passes that id to `markRead`/`markAllRead`. Billing `post()` sends the header `x-tenant-id`.
3. **Check.** `requireRole(allowed, expectedTenantId: string | null)` takes a REQUIRED second parameter and runs `if (expectedTenantId !== ctx.active.tenantId) throw new AuthorizationError("stale_tenant")`. This runs after the unauthenticated and no_membership checks and before the role check, so a stale page is never reported as "forbidden". Strict equality covers a missing value (null, "", undefined), a forged id and a stale id in one compare. The sent id is ONLY compared. Every `p_tenant_id`, `beginConnect` call and query still takes `ctx.active.tenantId`. The ~11 module helpers pass it on: calls `:24/:71`, feedback `:23`, customers `run :96`, notifications `run :37`, pause `:32`, receptionist `member :21`, scheduling `tenantFor :64`, connect `:22`, settings `:38`, team `ownerTenant :42`. `customerForVisit` (appointments/actions.ts:98) moves from `requireMembership` to `requireRole(ANY, input.tenantId)`. Billing checkout/portal call `requireRole(["owner"], request.headers.get("x-tenant-id"))`.
4. **Mismatch or missing id.** Actions return their module's failure shape with a NEW code `stale_tenant` (not "stale", because team-screen.tsx:56 refreshes on "stale"). Each helper maps `e.reason === "stale_tenant"` before its generic AuthorizationError→forbidden mapping. Billing routes answer 409 `{error:"stale_tenant"}` before any Stripe call. The client shows the sentence, keeps whatever was typed, and does NOT call `router.refresh()` on this code.
5. **The sentence.** One constant, `STALE_TENANT_TEXT` in `src/modules/tenancy/model.ts`: **"Not saved. You switched business in another tab, so this page is out of date. Reload this page to continue."** It includes no business name: the header already shows it, and interpolating it would touch every message map. The sentence makes no promise.
6. **Left out, each with a reason.** These callers use the renamed old function `requireRoleNoPageCheck(allowed)`, and an allow-list test pins it to exactly these files:
   - `bell.ts` (GET read of a business the person belongs to)
   - `api/exports/calls`, `api/exports/customers` (GET downloads, reads)
   - `api/integrations/google/start` (its `staffId` names a row, and `beginConnect` returns not_found for another business's staff)
   - `recording-actions.ts:21` (read, `.eq` tenant on the call id)
   - `customers/actions.ts:297 findCustomers` and `scheduling/actions.ts:245 countBookedVisits` (reads)
   - `measurement/actions.ts:23` (aggregate counters with no ids and no text, fire and forget, 5 callers)

   `freeTimes`/`customerChoices` stay on `requireMembership` (reads). `switchTenant` is the switch itself. Platform actions do not use the cookie. Delete the unused `setFollowUpStatus` form action (calls/actions.ts:48; no caller).
7. **Client tab-sync (O1 dialog): OUT.** The server line plus per-page stamp closes (a) through (e). The dialog becomes a board item, raised only if a multi-business owner asks (`rf.mjs item new`), never a code comment.
8. **Q82 bundled** (same PR, the switcher is already touched): add `shrink` to the switcher Button className (tenant-switcher.tsx:53; the shadcn base has `shrink-0`). The header span (layout.tsx:41) is unchanged unless the 360px test still overflows. If it does, hide that visible span below `sm` while the switcher renders (the sr-only copy stays).

## Failing tests (each red on 70b3d42 on a VALUE, never on a compile error; vitest does not typecheck)
Unit/integration (`tests/integration/tenancy-stale-tab.test.ts`, the real `requireRole` with mocked cookies as in settings.test.ts):
- "requireRole refuses a page stamp that is not the open business": today it returns ctx, and it must throw `stale_tenant`.
- "missing stamp refuses": null, "" and undefined each throw `stale_tenant`. Today each returns ctx.
- "forged stamp of a business the user does not belong to refuses" (cookie = a member business, stamp = a non-member uuid): today it returns ctx, and it must throw `stale_tenant`. The same test asserts that a forged COOKIE (non-member id) plus a stamp of the fallback business passes, which proves the guard narrows and never widens.
- "single-business user: matching stamp passes, blank stamp refuses": today the blank stamp passes, and it must throw.
- `tests/unit/ci-guards.test.ts` "requireRoleNoPageCheck is used only by the 8 allowed files, and no p_tenant_id / beginConnect tenantId reads the input tenantId": today 0 files match, and the test expects exactly 8.
- Billing route: "POST /api/billing/checkout without x-tenant-id answers 409 and calls no Stripe": today it reaches Stripe (fake).

E2E (`tests/e2e/stale-tab.spec.ts`, two pages in ONE context, the synthetic Demo Roofing and Other Plumbing world). Each step proves the action succeeds first (L-086), and Other's global row count is unchanged (L-008):
- "price draft from a stale tab is refused and the typed text stays": today a pricing_rules row is created in Other Plumbing and the page says "Saved as a draft". After the fix: the sentence shows, the price inputs keep $300-$500, no refresh happens, and Other's count is unchanged.
- "hours from a stale tab are refused": today Other gets Demo's week. After the fix: refused, and Other's business_hours are unchanged.
- "team invite from a stale tab is refused": today an invitation row is created in Other and an email is queued. After the fix: refused, and the invitations and outbox counts are unchanged.
- "A-B-A soft navigation cannot write one business's hours into the other": A on Demo, B switches to Other, A clicks Scheduling in the sidebar (soft nav), B switches back to Demo, A saves hours. Today Other's week is written into Demo. After the fix: refused. This test must also fail on a layout-only stamp.
- "a refresh into another business remounts the open form" (Bug): A opens a /customers edit dialog, B switches, A becomes visible (ScreenRefresh), and the dialog is gone. Today a save writes into Other.
- "single-business owner saves price, hours and invite unchanged": this guard is green today and stays green. Its red twin is the blank-stamp unit test above.
- Q82 "two businesses at 360px: no horizontal scroll and the bottom nav is visible": today innerWidth is 417 and the nav sits off-screen.

## Builder brief
role: builder
Item Q76, decision `.claude/worktrees/rec-f/factory/briefs/2026-12-15-r2-stale-tab/decision.md`. Run it through bug-pipeline (tenancy, HIGH risk). No migration. Work from hunt2 main 70b3d42 or newer.
1. Write every Failing test first and record red on main (command, exit code, sha).
2. `src/modules/tenancy/context.ts`: rename the old function to `requireRoleNoPageCheck`. The new `requireRole(allowed, expectedTenantId)` makes the compare described in rule 3. Add `"stale_tenant"` to the AuthorizationError reason. Put `STALE_TENANT_TEXT` in `model.ts`.
3. Create `src/components/app-shell/tenant-stamp.tsx` (provider + keyed Fragment + `useTenantStamp`). Wrap the content of each `(app)` page.
4. Move the 8 left-out callers to `requireRoleNoPageCheck`. Fix every other typecheck error by passing `input.tenantId` through the ~11 helpers and `customerForVisit`. Map `stale_tenant` before forbidden. Delete `setFollowUpStatus`.
5. Client callers (about 20 components plus the bell via its payload, and billing via the header): send the stamp, show the sentence, and never refresh on `stale_tenant`.
6. Billing checkout/portal routes: header compare, 409. Q82: `shrink` on the switcher button.
7. Green: typecheck, unit, integration, e2e (stale-tab, team, settings-*, billing, notifications, appointments, customers, today), plus a 360px screenshot with two businesses.
8. Same PR: update the code-map rows for context.ts, tenant-stamp and the switcher, and add a lesson entry ("a stamp must come from the same render as the data it guards; layouts outlive soft navigation"). Smallest complete diff, about 350-450 lines.

## Open risks
- A later action cannot compile without the id or a visible `requireRoleNoPageCheck` (the allow-list test catches it). Residual risk: a reviewer allow-lists a write.
- Pages that refresh themselves (/, /calls, /customers, /appointments) drop typed text when the business changed in another tab (keyed remount). The trade is forced: keeping the form keeps a business-1 form under the business-2 stamp. It only happens after a switch.
- `record_signal` counters can still count into the cookie business from a stale tab. Analytics noise only, with no ids or text.
- Old client bundles after deploy send no stamp, so their saves are refused (fail closed). Expect a short spike of the sentence right after deploy.
- For case (d) (cookie lost, no switch) the sentence is slightly off, but Reload is still the right step.
- Multi-tab e2e flakes (L-050/L-049): wait for hydration before the first click.

## Owner test
Money: no (no price or plan change; billing only refuses a stale tab). Customer-facing text: yes, one new dashboard sentence, but it promises nothing, so no box. Customer data: no (it prevents wrong writes and needs no migration). Irreversible: no (code only, one revert). Against an owner ruling: no (it follows Ponytail-everywhere and the 2026-12-14 answers). Taste: dropping the dialog is a reversible code shape choice that the panel can make. **Owner boxes: 0.**

## Dissent
- User advocate: wants the O3 dialog so the stale state is caught before typing. Recorded. It becomes a board item if two-business owners report it.
- Business: wanted the business name in the sentence. Declined: the header shows it.
