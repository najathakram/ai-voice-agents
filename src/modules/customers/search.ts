/** Customer search text and wording. Pure and client-safe (no server-only). */

/**
 * Turns typed search text into the `or=` clauses: name (case-insensitive) and 3 or more phone digits.
 * Apostrophes stay (O'Brien is found by "o'brien"); a curly one is read as a straight one. PostgREST reserved
 * characters and LIKE wildcards are dropped from the name part.
 */
export function searchClauses(q: string): string | null {
  const digits = q.replace(/\D/g, "").slice(0, 15);
  const term = q.replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[,()*%_\\":]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  const clauses: string[] = [];
  if (/\p{L}/u.test(term) || digits.length < 3) {
    if (term) clauses.push(`name.ilike.*${term}*`);
  }
  if (digits.length >= 3) clauses.push(`phone_e164.like.*${digits}*`, `other_phones.like.*${digits}*`);
  return clauses.length ? clauses.join(",") : null;
}

/** The line above search results: how many customers, and what was searched. */
export function searchSummary(count: number, truncated: boolean, q: string): string {
  const what = q.trim();
  const noun = count === 1 && !truncated ? "customer" : "customers";
  return `${truncated ? "More than 50" : count} ${noun} matching "${what}"`;
}
