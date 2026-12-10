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

/** The reason of the most urgent open call (null entries are calls that need nobody). */
export function mostUrgentReason(reasons: readonly (NeedReason | null)[]): NeedReason | null {
  let best: NeedReason | null = null;
  for (const r of reasons) {
    if (r === null) continue;
    if (best === null || NEED_URGENCY.indexOf(r) < NEED_URGENCY.indexOf(best)) best = r;
  }
  return best;
}
