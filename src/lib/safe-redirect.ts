export const MAX_REDIRECT_LENGTH = 512;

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
  if (candidate.length > MAX_REDIRECT_LENGTH) return fallback;
  if (!candidate.startsWith("/")) return fallback;
  if (candidate.startsWith("//") || candidate.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\\]/.test(candidate)) return fallback;
  // Never send someone back into the sign-in or error pages (a crafted link could show a false "no access").
  if (/^\/auth(\/|\?|#|$)/i.test(candidate)) return fallback;
  // An encoded slash or backslash in the path part is never needed ("/%2F%2Fevil"); in a query value it is fine.
  if (/%(2f|5c)/i.test((candidate.split(/[?#]/, 1)[0] ?? ""))) return fallback;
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

/** Sign-in URL that returns the person to `pathname + search` afterwards; plain sign-in for Today or anything unsafe. */
export function signInPathFor(pathname: string, search = ""): string {
  const target = safeRedirectPath(`${pathname}${search}`);
  return target === "/" ? "/auth/login" : `/auth/login?next=${encodeURIComponent(target)}`;
}
