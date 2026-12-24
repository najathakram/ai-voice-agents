/**
 * The one HTML escaper for server built email bodies.
 * Any dynamic value interpolated into email HTML goes through `escapeHtml`.
 * Copied from RouteFlow apps/api/src/common/html-escape.ts (escapeHtml; the Nest logger,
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
