/**
 * Paths reachable without a user session. Everything else redirects to sign-in.
 * Webhook routes authenticate by provider signature, job routes by bearer secret and tool routes by a per-agent
 * bearer key, never by session.
 * The proxy is a convenience redirect only: every page, action and route
 * handler still performs its own server-side membership check.
 *

 * "/sw.js" and "/offline" are public because a sign-in redirect would break worker updates and the offline page.
 *
 * Prefixes end in "/" so "/api/health" never matches "/api/healthz-admin".
 */
const PUBLIC_EXACT = new Set(["/api/health", "/manifest.webmanifest", "/robots.txt", "/sw.js", "/offline"]);
const PUBLIC_PREFIXES = ["/auth/", "/api/webhooks/", "/api/jobs/", "/api/tools/"] as const;

export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  return PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * Pages that answer "not found" to anyone who may not use them (never a page that refuses): Billing is for the owner of the open
 * business, the /admin console for a platform admin. The page checks again, but its answer is streamed after a 200 has gone out;
 * the proxy decides first, so the status code is a real 404 and the title is the neutral one.
 */
export type Gate = "owner" | "platform_admin";

export function gateFor(pathname: string): Gate | null {
  if (pathname === "/billing" || pathname.startsWith("/billing/")) return "owner";
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return "platform_admin";
  return null;
}

/** A path no route serves: rewriting to it makes Next answer 404 with the app's own not-found page. */
export const GATE_NOT_FOUND_PATH = "/_gate-not-found";
