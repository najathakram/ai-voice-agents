/**
 * The stored service key of a price rule: the label as a lowercase slug (at most 40 characters of a-z, 0-9 and dashes).
 * It is only a database key now: the pricing tool finds a service by its NAME (`nameKey`), never by this slug.
 * Empty when nothing is left (a caller falls back to "service").
 */
export function serviceKeyOf(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

/** A service name as the tool compares it: one Unicode form, lowercase, letters, numbers and marks of any script kept, every other run one space, never cut. */
export function nameKey(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
}

/**
 * The key for a NEW price rule: the slug of its label, made unique when the slug is already used by a rule with another
 * label (compared as written: nameKey drops symbols) in this business, so approving one service never retires another. A rule with the same name reuses the key.
 */
export function uniqueServiceKey(label: string, existing: readonly { service_key: string; label: string }[]): string {
  const base = serviceKeyOf(label) || "service";
  const taken = (key: string) => existing.some((r) => r.service_key === key && r.label.trim().toLowerCase() !== label.trim().toLowerCase());
  let key = base;
  for (let n = 2; taken(key); n += 1) {
    const suffix = `-${n}`;
    key = base.slice(0, 40 - suffix.length).replace(/-+$/, "") + suffix;
  }
  return key;
}
