/**
 * The one HTML escaper for server built email bodies, plus the scheme guard for links in them.
 * Any dynamic value interpolated into email HTML goes through `escapeHtml`.
 * Copied from RouteFlow apps/api/src/common/html-escape.ts (escapeHtml and safeLinkHref; the Nest logger,
 * refusal counter and link base env check were left out); see factory/reuse-register.csv.
 */
export function escapeHtml(value: string | number): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Only an absolute http or https URL may become a clickable link, so a tenant or caller supplied value can
 * never carry `javascript:` or `data:`. Returns the URL unchanged, or null (never throws, so a bad link
 * cannot fail a whole message). The caller then renders plain text.
 */
export function safeLinkHref(url: string): string | null {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "https:" || protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}
