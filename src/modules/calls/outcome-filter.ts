/**
 * The Calls outcome filter (docs/06 "filter by outcome", M4). Pure and client-safe. Each chip is the plain word
 * for ONE disposition, except "Needs you", which is the triage rule itself (triage.ts), so the list and the
 * Today count can never disagree. The URL carries `outcome=`.
 */
export const OUTCOME_FILTERS = [
  { value: "all", label: "All calls" },
  { value: "needs", label: "Needs you" },
  { value: "booked", label: "Booked" },
  { value: "booking_pending", label: "Waiting on a booking" },
  { value: "lead_captured", label: "Lead" },
  { value: "callback_requested", label: "Call back" },
  { value: "transferred", label: "Transferred", help: "We passed the call to you. We cannot see whether it was answered." },
  { value: "info_only", label: "Questions only" },
  { value: "abandoned", label: "Hung up" },
  { value: "spam", label: "Spam" },
  { value: "unknown", label: "Not sorted yet" },
] as const satisfies readonly { value: string; label: string; help?: string }[];

export type OutcomeFilter = (typeof OUTCOME_FILTERS)[number]["value"];

export function outcomeLabel(outcome: OutcomeFilter): string {
  return OUTCOME_FILTERS.find((f) => f.value === outcome)?.label ?? "All calls";
}

export function outcomeHelp(outcome: OutcomeFilter): string | null {
  const f = OUTCOME_FILTERS.find((x) => x.value === outcome);
  return f && "help" in f ? f.help : null;
}

/** Reads the URL. Unknown values mean "all"; the old `needs=1` and `followUp=needs_action` links still mean "needs". */
export function parseOutcome(sp: { outcome?: string | string[]; needs?: string | string[]; followUp?: string | string[] }): OutcomeFilter {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const raw = one(sp.outcome);
  const hit = OUTCOME_FILTERS.find((f) => f.value === raw);
  if (hit) return hit.value;
  if (one(sp.needs) === "1" || one(sp.followUp) === "needs_action") return "needs";
  return "all";
}

export function outcomeHref(outcome: OutcomeFilter, q: string, cursor?: string | null): string {
  const p = new URLSearchParams();
  if (outcome !== "all") p.set("outcome", outcome);
  if (q) p.set("q", q);
  if (cursor) p.set("cursor", cursor);
  const qs = p.toString();
  return qs ? `/calls?${qs}` : "/calls";
}
