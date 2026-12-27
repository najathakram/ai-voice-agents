/**
 * One Today card per caller. Pure and client-safe (no server-only). Calls with a withheld or missing number are
 * never grouped: nothing says they are the same person.
 */
import { NEED_URGENCY, type NeedReason } from "./triage";

export interface Groupable {
  id: string;
  callerE164: string | null;
  callerWithheld: boolean;
}

/** The normalised number (digits only) a call is grouped by, or null when it must stand alone. */
export function callerKey(call: Groupable): string | null {
  if (call.callerWithheld || !call.callerE164) return null;
  const digits = call.callerE164.replace(/\D/g, "");
  return digits === "" ? null : digits;
}

/** Groups rows (newest first) by caller. Groups are ordered by their newest call; calls inside keep their order. */
export function groupByCaller<T extends Groupable>(rows: readonly T[]): T[][] {
  const groups: T[][] = [];
  const byKey = new Map<string, T[]>();
  for (const row of rows) {
    const key = callerKey(row);
    const existing = key === null ? undefined : byKey.get(key);
    if (existing) {
      existing.push(row);
      continue;
    }
    const group = [row];
    groups.push(group);
    if (key !== null) byKey.set(key, group);
  }
  return groups;
}

export function countCallers(rows: readonly Groupable[]): number {
  return groupByCaller(rows).length;
}

/** Cards whose reason is `urgent` first; every other order is kept (a stable partition). Handled calls never carry the reason. */
export function urgentFirst<T extends { reason: NeedReason | null }>(items: readonly T[]): T[] {
  return [...items.filter((i) => i.reason === "urgent"), ...items.filter((i) => i.reason !== "urgent")];
}

/** The reason of the most urgent open call (null entries are calls that need nobody). */
export function mostUrgentReason(reasons: readonly (NeedReason | null)[]): NeedReason | null {
  let best: NeedReason | null = null;
  for (const r of reasons) {
    if (r === null) continue;
    if (best === null || NEED_URGENCY.indexOf(r) < NEED_URGENCY.indexOf(best)) best = r;
  }
  return best;
}

/**
 * The reason the Today pane gives for the call it shows: the caller's most urgent reason, the same one the card
 * shows (T1). `from` is the clock time of the call it comes from, or null when it is the shown call's own.
 */
export function paneReason(
  own: NeedReason | null,
  others: readonly { reason: NeedReason; clock: string }[],
): { reason: NeedReason | null; from: string | null } {
  let best: { reason: NeedReason | null; from: string | null } = { reason: own, from: null };
  for (const o of others) {
    if (best.reason === null || NEED_URGENCY.indexOf(o.reason) < NEED_URGENCY.indexOf(best.reason)) {
      best = { reason: o.reason, from: o.clock };
    }
  }
  return best;
}

/** What the caller asked for on a call-back request: the number to ring (E.164) and the best time, in their words. */
export interface CallbackRequest {
  number: string | null;
  bestTime: string | null;
  /** Why they want the call: the caller's words, so untrusted. */
  reason?: string | null;
}

/** What the screens add for a request: its number only when it is not the one they called from, and the best time. Null when neither. */
export function shownCallback(request: CallbackRequest | null | undefined, callerE164: string | null): CallbackRequest | null {
  if (!request) return null;
  const number = request.number === callerE164 ? null : request.number;
  return number || request.bestTime ? { number, bestTime: request.bestTime } : null;
}
