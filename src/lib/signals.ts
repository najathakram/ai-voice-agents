import { recordSignalAction } from "@/modules/measurement/actions";
import type { Signal, SignalAction, SignalArea } from "@/modules/measurement/signals";

/**
 * Fire and forget: tells the business's own aggregate counters that an Undo was used or refused, or that a save
 * failed. Never awaited, never blocks or changes the screen, swallows every error. No ids, no text (docs/26).
 */
export function recordSignal(signal: Signal, area: SignalArea, action: SignalAction): void {
  try {
    void recordSignalAction({ signal, area, action }).catch(() => undefined);
  } catch {
    // ignore
  }
}
