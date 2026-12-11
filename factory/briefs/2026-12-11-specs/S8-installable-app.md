# S8 Installable app (PWA) (TASKS S6-9, CURRENT.md slice S8): builder spec

Requirements: SRS-20 "Manifest/icons; no sensitive offline cache", SRS-13 "no PII offline", docs/14 "Cache only static
assets, no authenticated API or PII offline", `.claude/rules/ui-quality.md` "Do not cache PII in PWA". Reuse ruling
(`M-measurement.md` S8, `reuse-audit.md` G): Next.js built-in `app/manifest.ts` plus a small hand-written static-only
service worker. No package (`@serwist/next` and `next-pwa` rejected; `web-push` excluded by owner decision, so no push).

## Manifest and icons
- `src/app/manifest.ts` (served at `/manifest.webmanifest`, already public in `route-access.ts`): `id "/"`, `name` and
  `short_name` "Receptionist", `description` "Your calls, visits and customers.", `start_url "/"`, `scope "/"`,
  `display "standalone"`, `background_color` and `theme_color` `#f7f8fa` (matches `viewport.themeColor`), icons
  `/icons/icon-192.png` 192, `/icons/icon-512.png` 512, `/icons/icon-maskable-512.png` 512 `purpose "maskable"`.
- Art (placeholder until the owner gives a brand): `public/icons/icon.svg`, rounded square `#3155c8` (the `--primary`
  token) with a white phone handset glyph from lucide (ISC; note it in the ADR). Maskable variant keeps the glyph in the
  centre 80 %. `scripts/render-icons.mjs` renders the PNGs from the SVG with the installed Playwright (no new
  dependency); the PNGs are committed. Root layout metadata adds `icons.apple` `/icons/apple-touch-icon.png` (180) and
  `appleWebApp: { capable: true, title: "Receptionist", statusBarStyle: "default" }`.

## Service worker `public/sw.js` (plain script, about 60 lines, no build step)
- One cache `static-v1`. Install precaches exactly `/offline`, `/manifest.webmanifest`, `/icons/icon-192.png`, then
  `skipWaiting`. Activate deletes every other cache and calls `clients.claim`.
- One pure `policyFor(request)` decides, and the fetch handler only acts on its answer:
  - `"static"` (cache first, then network, then store; trim to 200 entries): same-origin GET under `/_next/static/`
    (hashed JS, CSS, self-hosted fonts), `/icons/`, `/manifest.webmanifest`.
  - `"navigate"`: `request.mode === "navigate"`: network only; on network failure answer the cached `/offline`.
    A navigation response is **never** stored.
  - `"pass"` (no `respondWith`, browser default): everything else, explicitly including any non-GET (server actions),
    any cross-origin request (Supabase API, auth, storage and recordings), `/api/`, `/auth/`, `/_next/image`, requests
    with an `_rsc` query or an `RSC` header, and same-origin fetches of app pages.
- Never: IndexedDB, localStorage or Cache API entries holding call, customer, visit, transcript or recording data.
  Sign-out needs no cache clearing because no cache holds account data; a test proves it.
- Rollback: replace the body with one that unregisters itself and deletes `static-v1` (write it as a comment at the top).
- Registration: `src/components/pwa/pwa-client.tsx` in the root layout: only when `process.env.NODE_ENV === "production"`
  and `"serviceWorker" in navigator`, after `load`, `register("/sw.js", { scope: "/", updateViaCache: "none" })`. CI E2E
  runs `next start`, so the worker is live there.
- Headers (`next.config.ts`): `/sw.js` gets `Cache-Control: no-cache, no-store, must-revalidate` and
  `Content-Type: application/javascript; charset=utf-8`; CSP adds `worker-src 'self'` and `manifest-src 'self'`.
  `route-access.ts` adds `/sw.js` and `/offline` to `PUBLIC_EXACT` (the proxy matcher does not skip `.js`; a sign-in
  redirect would break worker updates).

## Offline
- `src/app/offline/page.tsx`: static, outside `(app)`, imports no session or Supabase code, readable without its CSS
  (small inline style). Words: heading "You are offline"; text "Calls, visits and customers need an internet
  connection. Nothing from your account is saved on this device."; link "Try again" (`href="/"`, works without script).
- In the app, `pwa-client.tsx` shows a bar (`role=status`) on the `offline` event and hides it on `online`: "You are
  offline. Changes will not save until you reconnect." No action is queued for later.

## Install prompt
- Never a popup or banner on first visit, never on `/auth/*`. One entry "Install app" in the sidebar menu above
  "Sign out" (`user-menu.tsx`; on phones the sidebar opens as a sheet from the header). Pure `install-mode.ts`:
  `installMode({ hasPrompt, isStandalone, isIos })` -> `"prompt" | "ios-steps" | "hidden"`.
- Chrome and Edge (Android and desktop): on `beforeinstallprompt`, `preventDefault` and keep the event; the item
  appears; a click calls `prompt()` and awaits `userChoice`; on `appinstalled` the item goes. A dismissal keeps the item
  (the owner may choose later) but nothing ever reopens by itself.
- iPhone and iPad Safari (no event): the item opens a dialog, title "Install the app", text "In Safari, tap the Share
  button, then Add to Home Screen.", button "Got it".
- Hidden when running installed (`display-mode: standalone` or `navigator.standalone`) and in browsers with no install
  support (Firefox desktop): no dead control.

## Files the builder may touch (disjoint from P2)
New: `src/app/manifest.ts`, `src/app/offline/page.tsx`, `public/sw.js`, `public/icons/*`, `scripts/render-icons.mjs`,
`src/components/pwa/*` (`pwa-client.tsx`, `install-app.tsx`, `install-mode.ts`), `tests/unit/pwa-*.test.ts`,
`tests/e2e/pwa.spec.ts`, `docs/adr/ADR-<next>-installable-app.md`, `.claude/code-map/pwa.md`.
Edit: `src/app/layout.tsx`, `next.config.ts`, `src/lib/route-access.ts`, `tests/unit/route-access.test.ts`,
`src/components/app-shell/user-menu.tsx`. Not `package.json`, `nav.ts` or `globals.css` (P2 owns those). Lead updates
code-map `INDEX.md` and `_meta.json` at merge.

## Failing tests first (red now: files missing)
- `pwa-manifest.test.ts`: `manifest()` has the fields above; icons hold 192, 512 and one maskable; every icon `src`
  exists under `public/`.
- `pwa-sw-policy.test.ts`: load `public/sw.js` in `node:vm` with a fake `self`; `policyFor` gives `static` for
  `/_next/static/chunks/a.js` and `/icons/icon-192.png`; `navigate` for a navigation to `/customers/1`; `pass` for
  `/api/x`, `/auth/login`, `/_next/image?url=a`, `/calls?_rsc=1`, a request with `RSC: 1`, a POST, and
  `https://<supabase>/storage/v1/x`; the precache list is exactly the three paths; the navigate branch calls no `cache.put`.
- `pwa-install.test.ts`: every row of `installMode` (prompt, ios-steps, hidden when standalone or no support).
- `pwa-headers.test.ts`: `next.config.ts` `headers()` gives `/sw.js` no-cache and a CSP with `worker-src 'self'`.
- `route-access.test.ts`: `/sw.js` and `/offline` public; `/offline/x` and `/sw.json` not.
- E2E (CI): signed out, `/manifest.webmanifest` 200 JSON and `/sw.js` 200 with no-cache; signed in, visit `/`, `/calls`,
  a customer, then every cached URL in every cache matches only `/_next/static/`, `/icons/`, `/manifest.webmanifest`,
  `/offline`; `context.setOffline(true)`, open `/customers`: the offline words show and no seeded customer name is in
  the page; back online, "Try again" loads the app; offline bar words appear and go; a synthetic
  `beforeinstallprompt` shows "Install app" and a click calls `prompt`. Screenshots of the offline page, the bar and
  the iOS dialog at six widths to `factory/evidence/screenshots/S8-pwa/`.

## Gates and estimate
Local: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm check:docs`. CI runs E2E desktop and mobile; CI
green is the proof (Docker is down locally). Record command, exit code and commit. Independent of P26; can start now.
One Sonnet builder: manifest and icons 1 h, worker, headers and offline 1.5 h, install item 1 h, E2E and screenshots
1 h, buffer 0.5 h = **5 h**.
