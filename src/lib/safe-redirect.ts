/**
 * Returns a same-origin relative path safe to pass to redirect(), or the fallback.
 * Rejects absolute URLs, protocol-relative ("//evil"), backslash tricks ("/\\evil")
 * and anything that does not start with a single "/".
 */
export function safeRedirectPath(
  candidate: string | null | undefined,
  fallback = "/",
): string {
  if (!candidate) return fallback;
  if (!candidate.startsWith("/")) return fallback;
  if (candidate.startsWith("//") || candidate.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\\]/.test(candidate)) return fallback;
  try {
    const base = "http://local.invalid";
    const url = new URL(candidate, base);
    if (url.origin !== base) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}
