# Q76 red team: attacks on O2 (server guard)

Base: hunt2 @70b3d42. Rule tested: the client-sent tenant id may only narrow what cookie+RLS allow.

## Can a forged id widen access? No (if built as specified)
- `ctx.active` is picked only from memberships read through the user's RLS client (context.ts:37-62); the cookie is a preference among those rows (model.ts:39-44). A sent id that is not a member business can never equal `ctx.active.tenantId`, so it can only produce a refusal.
- Condition: the sent id must be used ONLY in the equality check. If a builder passes `input.tenantId` to an rpc `p_tenant_id`, to `beginConnect(createServiceClient(), ...)` (google/start/route.ts:62) or to export queries, the guard becomes the hole. Guard: a test or grep that these take `ctx.active.tenantId`.

## Hole 1 (real): layout-scoped stamp goes stale on soft navigation
- Provider sits in `(app)/layout.tsx`; App Router does not re-render shared layouts on soft navigation (Next 16.5.1, cacheComponents on, no template.tsx).
- A-B-A: tab A on biz1 -> tab B switches to biz2 -> tab A clicks Scheduling (page renders biz2 hours from cookie, stamp still biz1; every save refused with the wrong business name) -> tab B switches back to biz1 -> tab A Save hours: stamp biz1 == cookie biz1, passes, biz2's week written into biz1.
- Fix: the stamp must come from the same render as the page data (page-level provider/key from `requireMembership`), plus one e2e that fails on the layout-only build.

## Hole 2: missing value must fail closed
- Route handlers read `x-tenant-id`/`?tenant=`/hidden field; `headers.get` returns null. `requireRole(roles, null)` must refuse, not skip. Old client bundles after deploy (no tenantId) then refuse via zod - acceptable, fail closed.

## Checked, no hole
- Google OAuth: tenant bound at start via server-stored nonce, callback does not re-read the cookie for tenant; switch mid-OAuth is harmless.
- Billing checkout/portal: owner only, tenant from ctx (checkout/route.ts:56); header mismatch -> refused before Stripe.
- Exports (GET): `&tenant=` is a uuid, not PII; stale bookmark refused. Cross-site GET cannot read the file.
- Bell: stale tab gets 403 and "keeps what it showed" (bell.ts:16-19) - safe, but stale counts linger; show the reload sentence.
- bfcache/back-forward: restores page and stamp together; server refuses if cookie moved.
- Old cookie/missing cookie after deploy: fallback to first-by-name (model.ts:42-44) now mismatches the stamp -> refused (O1 cannot catch this).
- Server components that write: none found in src/app/(app) or src/components (no .rpc/.insert/.update/.upsert).
- One-business users: stamp always equals; zero behaviour change.

## Flag (nobody needs)
- `setFollowUpStatus` form action (calls/actions.ts:48) has no caller: delete, do not wire.
- O1 dialog in O3: not needed for safety once Hole 1 is fixed.
