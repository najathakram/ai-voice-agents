# ADR-003: Today queue and motion

Status: Accepted (2026-12-09). Extends ADR-002 and docs/24-dashboard-design-system.md.

## Context
The owner opens the dashboard to answer one question: who do I need to deal with right now? The old Home page showed two counts and a recent list, the follow-up flag was three clicks deep, and failed calls and hang-ups were silent. Slice 1 of the dashboard redesign turns Home into a work queue.

## Decision
- **Triage rule.** A call needs the owner when `needReason(call)` is not null (`src/modules/calls/triage.ts`). A manual flag wins over everything; `done` clears; a call still in progress is left alone; a failed call always needs a look; otherwise the disposition decides (callback requested, lead captured, hung up, not sorted yet). Until the receptionist classifies calls reliably, every unsorted call needs a look, and failed calls and hang-ups are never silent. Two PostgREST filter strings sit beside the rule and an integration test proves they select exactly the same rows as `needsOwner()` and `isHandled()` across all 72 status, disposition and follow-up combinations.
- **Nav label "Today".** docs/24 calls the first screen "Home". The page is now a queue, so the label, the tab title and the headline say "Today". docs/24 is not rewritten in this slice.
- **Motion.** GSAP core 3.15.1 plus `@gsap/react` 2.1.2, bundled with the app (no CDN, no extra requests). Chosen because list collapse, tab indicator, toast timer and detail swap must be interruptible and sequenced; CSS alone cannot retarget a running tween. Reduced motion is honoured at call time (`prefers-reduced-motion`): every tween is skipped or set instantly, and nothing waits for an animation to finish. License: GSAP Standard License (no charge).
- **One write path.** Status changes go through `setFollowUp`, which delegates to the existing audited `set_follow_up_status` RPC. Undo and Reopen use the same path, so every change stays in the audit log.
- **Server-formatted text.** Phone numbers and times are formatted on the server in the tenant time zone and passed to client components as strings, so hydration cannot mismatch. Nothing about calls is kept in `localStorage` or `sessionStorage`.

## Left out of slice 1
Caller names, urgency, key fields, customers, appointments, notifications, a waveform player, swipe gestures, PWA caching of call data and dark mode. No schema, RLS or `supabase/` change.

## Verification
- `tests/unit/triage.test.ts`: the rule table. `tests/integration/today-queue.test.ts`: filters equal the rule over all 72 combinations.
- `tests/e2e/today.spec.ts`: done, undo, handled and reopen flow; search across tabs; detail on desktop and mobile; withheld caller; tenant isolation; reduced motion; axe with no serious or critical violations.
- `tests/e2e/screenshots.spec.ts`: no horizontal overflow at 360, 390, 430, 768, 1280 and 1440 px on Today, Today with a call open, Calls and Call detail; `CAPTURE_EVIDENCE=1` writes `factory/evidence/screenshots/B02/`.

## Consequences
- **First call opens by itself on desktop.** With no call chosen, the newest call in the list is shown in the side pane, so its transcript loads and, when a recording exists, a 5 minute link is signed with the member's own session on every visit. Storage policy re-checks membership when the link is made. Accepted for slice 1; if recordings become common, make the player ask for the link on first play.
- **Handled shows 7 days.** A call older than 7 days that is marked done leaves "Needs you" and is found under All calls, not under Handled.
- **One live region.** The toast wrapper is the only `role="status"` on Today and is always mounted, so screen readers announce "Marked done.", "Put back." and a failed save.
- The triage rule lives in one file; changing it means changing the two filter strings and re-running the integration test.
- GSAP is a new runtime dependency to keep current; it is exact-pinned.
