/**
 * Returns a same-origin relative path safe to pass to redirect(), or the fallback.
 * Rejects absolute URLs, protocol-relative ("//evil"), backslash tricks ("/\\evil")
 * and anything that does not start with a single "/". Dot segments (raw or percent-encoded) are
 * rejected outright, and the NORMALIZED result is checked again, because WHATWG URL parsing
 * turns "/.//evil.com" into "//evil.com" (lesson L-009).
 */
export function safeRedirectPath(
  candidate: string | null | undefined,
  fallback = "/",
): string {
  if (!candidate) return fallback;
  if (!candidate.startsWith("/")) return fallback;
  if (candidate.startsWith("//") || candidate.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\\]/.test(candidate)) return fallback;
  // "." / ".." segments, raw or percent-encoded, are never needed in an app redirect.
  if (/(^|\/)(\.|%2e){1,2}(\/|\?|#|$)/i.test(candidate)) return fallback;
  try {
    const base = "http://local.invalid";
    const url = new URL(candidate, base);
    if (url.origin !== base) return fallback;
    const path = `${url.pathname}${url.search}${url.hash}`;
    if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return fallback;
    return path;
  } catch {
    return fallback;
  }
}
