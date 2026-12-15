import { formatPhone } from "@/lib/format";
import { desiredFor, observedMatches } from "./desired";
import type { PauseState, PauseView, RoutingRow } from "./types";

/**
 * The ONLY place the words about pause are chosen. The Today banner and the Pause section both call `pauseView`, so
 * they can never disagree, and the sentence "Calls go to your voicemail" exists once, in the one state where the
 * provider was read recently and matches what should be true (red-team F2). Pure: no I/O, no clock of its own.
 */

/** A reading older than this is not "now" any more; a problem older than this is shown as a problem. */
export const FRESH_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Said instead of "answering calls" while the business has no oiee number; the Call forwarding screen reads the same fact. */
export const NO_NUMBER_DETAIL = "No oiee number is connected to your business yet. oiee staff connect it for you.";

export const NOT_CONNECTED_DETAIL = "Call routing is not connected, so your receptionist still answers calls.";

/** False while no provider lever exists (no reading yet, or the adapter says not connected): nothing saved is active. */
export function routingIsActive(routing: RoutingRow | null): routing is RoutingRow {
  return routing !== null && routing.adapterStatus !== "not_connected";
}

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/** "12:00 am" in the zone (lower case am and pm, as the product copy writes them). */
export function clockLabel(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("hour")}:${get("minute")} ${get("dayPeriod").toLowerCase()}`;
}

/** "Dec 27 at 12:00 am" in the zone. */
export function whenLabel(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("month")} ${get("day")} at ${clockLabel(iso, timeZone)}`;
}

/** The calendar date ("2026-12-27") a moment falls on in the zone. */
export function localDate(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** "Dec 27" for a plain date string, whatever the reader's own zone. */
export function dayLabel(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(
    new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))),
  );
}

/** The day after a plain date string ("2026-12-26" -> "2026-12-27"). */
export function nextDay(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1)).toISOString().slice(0, 10);
}

/** "from Dec 24 at 12:00 am until Dec 27 at 12:00 am": the exact local times of a scheduled pause. */
export function scheduleWindowLabel(firstDay: string, lastDay: string): string {
  return `from ${dayLabel(firstDay)} at 12:00 am until ${dayLabel(nextDay(lastDay))} at 12:00 am`;
}

export function pauseView(state: PauseState, routing: RoutingRow | null, now: Date | string | number, numberConnected = true, published = true): PauseView {
  const nowMs = typeof now === "number" ? now : now instanceof Date ? now.getTime() : (ms(now) ?? Date.now());
  const tz = state.timezone;
  const { desired, blocked } = desiredFor(state);
  // With no number, a saved pause cannot be doing anything: say that, not that calls are still answered.
  const noNumber = (otherwise: string) => (numberConnected ? otherwise : NO_NUMBER_DETAIL);

  if (state.paused) {
    if (blocked) {
      return {
        key: "could_not",
        title: "Could not pause",
        detail: noNumber("Your receptionist still answers calls. Add a voicemail number in Business settings so calls have somewhere to go."),
        tone: "warning",
        tryAgain: false,
      };
    }
    if (!routingIsActive(routing)) {
      return { key: "not_active", title: "Pause saved, not active yet", detail: noNumber(NOT_CONNECTED_DETAIL), tone: "warning", tryAgain: false };
    }

    const observedAtMs = ms(routing.observedAt);
    const fresh = routing.adapterStatus === "observed" && observedAtMs !== null && nowMs - observedAtMs <= FRESH_MS;
    if (fresh && observedMatches({ paused: routing.observedPaused, forwardTo: routing.observedForwardTo }, desired)) {
      const until = state.until ? `Back on ${whenLabel(state.until, tz)}.` : "Until you resume.";
      return {
        key: "paused",
        title: "Paused",
        detail: `Calls go to your voicemail at ${formatPhone(state.voicemailNumber)}. ${until}`,
        tone: "paused",
        tryAgain: false,
      };
    }

    // Not confirmed. The clock starts when the problem began: the first tick that saw a difference or could not
    // read, or (when the last reading matched) the moment that reading went stale; never before the pause itself.
    const staleFrom = routing.adapterStatus === "observed" && observedAtMs !== null && !fresh ? observedAtMs + FRESH_MS : null;
    const startedAt = Math.max(ms(state.since) ?? 0, ms(routing.mismatchSince) ?? staleFrom ?? 0);
    if (startedAt > 0 && nowMs - startedAt > FRESH_MS) {
      return {
        key: "could_not",
        title: "Could not pause",
        detail: noNumber("Your receptionist is still answering calls. We keep trying."),
        tone: "warning",
        tryAgain: true,
      };
    }
    return {
      key: "pausing",
      title: "Pausing",
      detail: "Your receptionist is being told to stop answering. This can take a minute.",
      tone: "progress",
      tryAgain: false,
    };
  }

  // Not paused: is the provider still holding a pause?
  if (routing && routing.adapterStatus !== "not_connected" && routing.observedPaused === true) {
    const observedAtMs = ms(routing.observedAt);
    const stale = routing.adapterStatus !== "observed" || observedAtMs === null || nowMs - observedAtMs > FRESH_MS;
    const since = ms(routing.mismatchSince);
    const slow = stale || (since !== null && nowMs - since > FRESH_MS);
    return {
      key: "resuming",
      title: "Resuming",
      detail: slow ? "This is taking longer than expected. We keep trying." : "Your receptionist will answer calls again in a moment.",
      tone: "progress",
      tryAgain: slow,
    };
  }

  const next = state.next;
  const startMs = next ? ms(next.startsAt) : null;
  if (next && startMs !== null && startMs > nowMs && startMs - nowMs <= DAY_MS) {
    const sameDay = localDate(next.startsAt, next.timezone) === localDate(new Date(nowMs).toISOString(), next.timezone);
    const when = `${sameDay ? "today" : "tomorrow"} at ${clockLabel(next.startsAt, next.timezone)}`;
    if (!routingIsActive(routing)) {
      // Saved, but nothing can act on it yet: never promise a pause.
      return { key: "upcoming", title: `Pause scheduled for ${when}, not active yet`, detail: noNumber(NOT_CONNECTED_DETAIL), tone: "neutral", tryAgain: false };
    }
    return {
      key: "upcoming",
      title: `Pauses ${when}`,
      detail: `Your receptionist answers again on ${whenLabel(next.endsAt, next.timezone)}.`,
      tone: "neutral",
      tryAgain: false,
    };
  }

  if (!numberConnected) return { key: "answering", title: "Your receptionist is not connected yet", detail: NO_NUMBER_DETAIL, tone: "neutral", tryAgain: false };
  // A connected number with nothing published plays only the holding message.
  if (!published) return { key: "answering", title: "Your receptionist is not live yet", detail: "Your number is connected, but nothing is published yet. Publish from Settings, Receptionist.", tone: "neutral", tryAgain: false };
  return { key: "answering", title: "Your receptionist is answering calls", detail: null, tone: "neutral", tryAgain: false };
}
