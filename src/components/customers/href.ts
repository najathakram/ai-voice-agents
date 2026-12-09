export type CustomerFilter = "needs" | "all";

export const DEFAULT_FILTER: CustomerFilter = "needs";

export function parseFilter(raw: string | string[] | undefined): CustomerFilter {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v === "all" || v === "needs" ? v : DEFAULT_FILTER;
}

/** The one URL builder for Customers. Defaults (filter=needs, empty q, no customer) are omitted. A job (`j`) only goes with a customer. */
export function customersHref(p: { filter?: CustomerFilter; q?: string; c?: string | null; j?: string | null }): string {
  const sp = new URLSearchParams();
  if (p.filter && p.filter !== DEFAULT_FILTER) sp.set("filter", p.filter);
  if (p.q && p.q.trim() !== "") sp.set("q", p.q);
  if (p.c) sp.set("c", p.c);
  if (p.c && p.j) sp.set("j", p.j);
  const s = sp.toString();
  return s ? `/customers?${s}` : "/customers";
}
