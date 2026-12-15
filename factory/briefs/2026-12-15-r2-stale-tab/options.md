# Q76 options (Architect seat) - stale tab writes into the other business

What Next allows (sets the floor): a server action is a POST the framework builds; app code cannot add a header to it. Cookies are per origin and shared by every tab; sessionStorage is per tab but never sent. So a server can only learn "which business this page was drawn for" if the client passes it as an action argument (or a `.bind` argument, which is NOT encrypted, so client-controlled) or a form field/query/header on the route-handler fetches. A switch-counter cookie does not help: the page still has to send the counter back, which is the same wiring as sending the tenant id. Forgery is harmless in every option: the sent id is only compared for equality with the cookie-derived membership, never trusted as a tenant.

Only people with two or more usable businesses can hit this, and for them the layout already renders `TenantSwitcher` with `activeId` (layout.tsx:32-33).

## O0 - do nothing
- Owner of two businesses keeps writing prices, hours, invitations into the wrong business from an old tab (F1 BLOCKER, tenancy class). No diff. Not acceptable for a tenancy BLOCKER; listed for the record.

## O1 - smallest: client tab guard in the switcher (no server change)
- Where: `src/components/app-shell/tenant-switcher.tsx` only. On mount and after a successful switch write `localStorage["oiee.activeTenant"] = id`. Listen to the `storage` event plus `visibilitychange`/`focus`; when the stored id differs from `activeId`, open a blocking modal dialog (house `Dialog`, focus-trapped, not dismissible): "This page is for {business}. You switched to another business in another tab." with one button "Reload" (`location.reload()`; the tab then renders the new business). No auto-redirect, so typed text stays visible behind the dialog until the person chooses.
- Files: tenant-switcher.tsx (+~40 lines), one Playwright two-page spec (same context, switch in page B, assert dialog in A and that Save in A is unreachable), switcher unit/component test optional. Code-map row for the switcher.
- Diff: ~60-90 lines. Migration: none.
- Replaces later: stays as the UX layer even if O2 lands.
- Does NOT cover: (a) a tab asleep/frozen during the switch - covered on wake by `visibilitychange`/`focus` before any click lands; (b) side by side windows - `storage` fires at once in the other window, covered; (c) submit in the same second as the switch - a few-ms window between the cookie write and the storage event, NOT covered; (d) cookie lost/forged/expired or the open business suspended -> server silently falls back to the first business with no switcher event, NOT covered; (e) route handlers and the bell - only covered because the page behind the dialog cannot be clicked; a link opened in a new tab or a GET export from a stale tab's earlier-rendered URL still uses the cookie; (f) storage disabled/private mode quirks, NOT covered. Server stays unaware: no defence in depth for a tenancy-class item.

## O2 - server guard: the page's tenant id travels with every write
- Where: `requireRole(allowed, expectedTenantId?)` in context.ts throws `AuthorizationError("stale_tenant")` when given and different from `ctx.active.tenantId`. One client `TenantIdProvider` in `(app)/layout.tsx` (value `ctx.active.tenantId`, rendered for every member, not only multi-business) + `useTenantId()`; every client caller passes `tenantId` in its action input; each action module's zod input gains `tenantId: z.string().uuid()` and its error mapper maps `stale_tenant` to code `"stale"` with one shared sentence: "This page is for {business}. You switched to another business in another tab. Reload to continue." (business name from the provider, so the sentence is built client-side). Route handlers: billing checkout/portal and bell fetches send header `x-tenant-id`; exports links get `&tenant=`; google start gets a hidden input; each handler passes it to `requireRole`. Make the argument required (not optional) so a missed caller fails typecheck.
- Files: context.ts, model/errors, ~11 action modules, ~20 client components, `lib/signals.ts`, 6 route handlers, shared message file, layout. Tests: unit for requireRole mismatch; one per-module refusal test after a proof the same call succeeds (L-086), must fail on old code (L-066); one two-page e2e (L-050 flake care).
- Diff: ~400-600 lines across ~40 files. Migration: none (DB untouched; rpc still gets `p_tenant_id` from ctx).
- Replaces later: nothing; this is the end state. A later URL-scoped tenant (`/b/{id}/...`) would subsume it.
- Covers (a)(b)(c)(d)(e) all, including a forged/missing cookie fallback (mismatch -> refused) and reads via bell/exports. Does NOT cover: a page with no write that just shows the other business's data after a soft navigation (it re-renders correctly from the cookie, so no wrong write); the refusal is only seen after the person clicks Save, so typed text must stay (existing stale UIs already keep it).

## O3 - both: O1 now, O2 in the same PR or straight after
- O1 gives the early, calm dialog for the common case; O2 is the server line that makes a stale write impossible. Diff = O1 + O2. Ship order if split: O2 first (it is the safety), O1 as polish - shipping O1 alone first leaves (c)(d) open on a tenancy BLOCKER.

## Architect read (not a vote)
O1 is the smallest change but is client-only on a tenancy item, so it fails "server validation" (CLAUDE.md) and leaves (c)(d). O2 is the smallest option that is actually safe; its size is mechanical wiring (one argument per caller), not new design. O3 only if the panel wants the dialog UX too.

## Q82 rides along
Same switcher/layout edit: give the switcher button `shrink` (drop the fixed `max-w-[14rem]` below `sm`) and hide or truncate the "Times in {tz}" span below `sm` (layout.tsx:41), plus one 360px screenshot with two businesses in the O1/O2 e2e.
