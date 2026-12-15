/**
 * The stored service key of a price rule: the label as a lowercase slug (at most 40 characters of a-z, 0-9 and dashes).
 * The owner's screen makes it from the label; the pricing tool makes it from what the caller said, so both agree.
 * Empty when nothing is left (the caller of a rule save falls back to "service"; the tool finds nothing).
 */
export function serviceKeyOf(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}
