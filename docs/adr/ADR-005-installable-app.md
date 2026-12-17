# ADR-005: Installable app (PWA)

Status: Accepted (2026-12-11). Slice S8. Extends ADR-002.

## Context
The owner wants oiee on a phone home screen. Requirements: SRS-20 (manifest, icons, no sensitive offline cache), SRS-13 and docs/14 (no PII offline), `.claude/rules/ui-quality.md` (do not cache PII in a PWA). The tagline is "On it, every inquiry."

## Decision
- **Manifest** from Next.js `src/app/manifest.ts`; name and short name "oiee". Install icons are the oiee Pickup mark (white ring and sky arc on a brand-blue `#1C59D8` tile; `public/icons/favicon.svg` is the same mark enlarged for the browser tab); PNGs are rendered from the SVGs by `scripts/render-icons.mjs` with the installed Playwright and committed.
- **Service worker** `public/sw.js`, hand written, no package (`@serwist/next` and `next-pwa` rejected; P61 added `push` and `notificationclick` handlers to the same file, and `web-push` is used on the server only, see ADR-007). It caches only `/_next/static/`, `/icons/`, `/manifest.webmanifest` and the precached `/offline`. Navigations are network only and never stored; the offline page answers when the network fails. Non-GET, cross-origin (Supabase), `/api/`, `/auth/`, `/_next/image` and RSC requests are left to the browser. No IndexedDB, localStorage or Cache API entry holds account data, so sign-out needs no cache clearing.
- **Rollback**: replace `sw.js` with a worker that unregisters itself and deletes `static-v1` (recipe in the file header).
- **Registration** in production only, after load, scope `/`, `updateViaCache: "none"`. `/sw.js` is served `no-cache` and is public in `route-access.ts` with `/offline`. CSP gains `worker-src 'self'` and `manifest-src 'self'`.
- **Install** is one sidebar item "Install app", never a popup: browser prompt on Chrome and Edge, a steps dialog on iPhone and iPad Safari, hidden when installed or unsupported. The browser event is captured in a module store (`install-store.ts`) started at load and by `PwaClient` in the root layout, because on phones the sidebar sheet is not mounted when Chrome fires it. An event prompts once: after any answer the item hides and returns only with a new `beforeinstallprompt`.
- **Cache rules**: a response is stored only when it is status 200, not redirected and type basic; a failed write never fails the request; trimming (200 entries, oldest first) never evicts the precached files.
- **Offline bar** (`offline-bar.tsx`, a polite live region with no role, so page toasts stay the only `role=status`) is rendered inside `SidebarInset` above the header in `(app)/layout.tsx`, so it shares the content column and the fixed sidebar never covers it. It is not shown on sign-in pages.

## Consequences
Offline the owner sees an explanation and no data. Updating the worker needs no cache migration beyond renaming `static-v1`. Real icons need only new SVGs and one script run.
