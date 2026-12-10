import type { TodayTab } from "@/modules/calls/queries";

export const DEFAULT_TAB: TodayTab = "needs";

export function parseTab(raw: string | string[] | undefined): TodayTab {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v === "handled" || v === "all" || v === "needs" ? v : DEFAULT_TAB;
}

/** The one URL builder for Today. Defaults (tab=needs, empty q, no call) are omitted. `pane` pins the desktop pane (never the phone detail view). */
export function todayHref(p: { tab?: TodayTab; q?: string; call?: string | null; pane?: string | null }): string {
  const sp = new URLSearchParams();
  if (p.tab && p.tab !== DEFAULT_TAB) sp.set("tab", p.tab);
  if (p.q && p.q.trim() !== "") sp.set("q", p.q);
  if (p.call) sp.set("call", p.call);
  else if (p.pane) sp.set("pane", p.pane);
  const s = sp.toString();
  return s ? `/?${s}` : "/";
}
