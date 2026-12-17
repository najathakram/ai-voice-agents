/*
 * Static-only service worker. It caches build assets, icons and the offline page, and nothing else:
 * no page, no API answer, no account data. Navigations are never stored.
 * Rollback: replace this whole file with
 *   self.addEventListener("install", () => self.skipWaiting());
 *   self.addEventListener("activate", (e) => e.waitUntil(
 *     caches.delete("static-v1").then(() => self.registration.unregister())));
 */
const CACHE = "static-v1";
const PRECACHE = ["/offline", "/manifest.webmanifest", "/icons/icon-192.png"];
const MAX_ENTRIES = 200;

function policyFor(request) {
  if (request.method !== "GET") return "pass";
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return "pass";
  const path = url.pathname;
  if (path.startsWith("/api/") || path.startsWith("/auth/") || path.startsWith("/_next/image")) return "pass";
  if (url.searchParams.has("_rsc") || request.headers.get("RSC")) return "pass";
  if (request.mode === "navigate") return "navigate";
  if (path.startsWith("/_next/static/") || path.startsWith("/icons/") || path === "/manifest.webmanifest") return "static";
  return "pass";
}

function handleNavigate(request) {
  return fetch(request).catch(() => caches.match("/offline").then((hit) => hit || Response.error()));
}

function cacheable(response) {
  return response.status === 200 && !response.redirected && response.type === "basic";
}

function handleStatic(request) {
  return caches.open(CACHE).then((cache) =>
    cache.match(request).then((hit) => {
      if (hit) return hit;
      return fetch(request).then((response) => {
        if (!cacheable(response)) return response;
        // A failed write (quota, eviction) must never fail the request: answer with the network response.
        return cache
          .put(request, response.clone())
          .then(() => trim(cache))
          .catch(() => {})
          .then(() => response);
      });
    }),
  );
}

// Oldest first, but the precached files are never candidates: install does not run again for an unchanged worker.
function trim(cache) {
  return cache.keys().then((keys) => {
    const evictable = keys.filter((k) => !PRECACHE.includes(new URL(k.url).pathname));
    return Promise.all(evictable.slice(0, Math.max(0, evictable.length - MAX_ENTRIES)).map((k) => cache.delete(k)));
  });
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const policy = policyFor(event.request);
  if (policy === "navigate") event.respondWith(handleNavigate(event.request));
  else if (policy === "static") event.respondWith(handleStatic(event.request));
});

// Push (P61). The payload is the alert line and the business name (and, only on a device whose owner chose it, the caller);
// nothing from it is cached or logged. The worker always shows something: a push with no visible effect is revoked by the browser.
self.addEventListener("push", (event) => {
  let p = {};
  try {
    p = event.data ? event.data.json() : {};
  } catch {
    p = {};
  }
  if (!p || typeof p !== "object") p = {};
  event.waitUntil(
    self.registration.showNotification(typeof p.title === "string" && p.title ? p.title : "oiee", {
      body: typeof p.body === "string" ? p.body : "",
      tag: typeof p.tag === "string" ? p.tag : undefined,
      icon: "/icons/icon-192.png",
      data: { url: typeof p.url === "string" ? p.url : "/" },
    }),
  );
});

// A tap opens the alert's address when it is on this site, and the app otherwise.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  let target = self.location.origin + "/";
  try {
    const raw = event.notification.data && event.notification.data.url;
    if (typeof raw === "string") {
      const u = new URL(raw, self.location.origin);
      if (u.origin === self.location.origin) target = u.href;
    }
  } catch {
    // an address that does not parse opens the app
  }
  event.waitUntil(self.clients.openWindow(target));
});
