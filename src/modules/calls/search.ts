/**
 * The Calls search box (A5). Pure and client-safe. A search is by number (3 or more digits) and/or by the caller's
 * name (3 or more letters). Anything shorter is "too short": the page says so and does not show the whole list as if
 * it were a result.
 */
export const SEARCH_TOO_SHORT = "Type at least 3 digits or letters";
export const SEARCH_MAX = 30;

export type CallSearch =
  | { kind: "none" }
  | { kind: "short" }
  | { kind: "search"; /** What the person typed, for the results header. */ shown: string; digits: string | null; text: string | null };

export function parseCallSearch(raw: string | null | undefined): CallSearch {
  const shown = (raw ?? "").trim().slice(0, SEARCH_MAX);
  if (!shown) return { kind: "none" };
  const digits = shown.replace(/\D/g, "").slice(0, 15);
  // Only characters a name can hold reach the filter: no commas, brackets, wildcards or percent signs.
  const text = shown.replace(/[^\p{L}\p{N} '\u2019.-]/gu, "").replace(/\s+/g, " ").trim();
  const letters = (shown.match(/\p{L}/gu) ?? []).length;
  const byNumber = digits.length >= 3;
  const byName = letters >= 3 && text.length > 0;
  if (!byNumber && !byName) return { kind: "short" };
  return { kind: "search", shown, digits: byNumber ? digits : null, text: byName ? text : null };
}
