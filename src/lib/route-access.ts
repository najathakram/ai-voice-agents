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
