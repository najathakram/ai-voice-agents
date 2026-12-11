/**
 * The Calls outcome filter (docs/06 "filter by outcome", M4). Pure and client-safe. Each chip is the plain word
 * for ONE disposition, except "Needs you", which is the triage rule itself (triage.ts), so the list and the
 * Today count can never disagree. "Done" is the handled rule (triage.ts) the same way. The URL carries `outcome=`,
 * and `since=7d` (the only value) narrows any outcome to the last 7 days, which is how the Last 7 days strip links in.
 */
import { timeZoneLabel } from "@/lib/format";

export const OUTCOME_FILTERS = [
  { value: "all", label: "All calls" },
  { value: "needs", label: "Needs you" },
  { value: "done", label: "Done" },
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

/** The only window a list can be narrowed to. Anything else in the URL is ignored. */
export type Since = "7d";
export const SINCE_7D_MS = 7 * 24 * 3600 * 1000;

export function parseSince(sp: { since?: string | string[] }): Since | null {
  const raw = Array.isArray(sp.since) ? sp.since[0] : sp.since;
  return raw === "7d" ? "7d" : null;
}

/** One clock reading, taken once per page so the strip, its window line and the list behind each link agree. */
export function clockNow(): number {
  return Date.now();
}

/** The first moment of the window: the strip and the list both cut here, from the same clock reading. */
export function sinceCutoff(now: number): string {
  return new Date(now - SINCE_7D_MS).toISOString();
}

/** The zone in plain sentence case ("Eastern time"), the one wording the strip and the export dialog share. */
export function zoneWords(timeZone: string): string {
  return timeZoneLabel(timeZone).replace(/ Time$/, " time");
}

/** "Dec 4 to Dec 11, Eastern time." The dates are the business's own days. */
export function windowLine(now: number, timeZone: string): string {
  const day = new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" });
  const zone = zoneWords(timeZone);
  return `${day.format(new Date(now - SINCE_7D_MS))} to ${day.format(new Date(now))}, ${zone}.`;
}

export function outcomeHref(outcome: OutcomeFilter, q: string, cursor?: string | null, since?: Since | null): string {
  const p = new URLSearchParams();
  if (outcome !== "all") p.set("outcome", outcome);
  if (since) p.set("since", since);
  if (q) p.set("q", q);
  if (cursor) p.set("cursor", cursor);
  const qs = p.toString();
  return qs ? `/calls?${qs}` : "/calls";
}
