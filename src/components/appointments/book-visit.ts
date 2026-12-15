import type { VisitActionResult } from "@/modules/scheduling/result";
import { bookedToast, failedToast, NOT_BOOKED_YET } from "./words";

export interface BookActions {
  hold: (input: { contactId: string; staffId: string; appointmentTypeId: string; startsAt: string; siteAddress?: string | null; notes?: string | null }) => Promise<VisitActionResult>;
  confirm: (id: string) => Promise<VisitActionResult>;
  cancel: (id: string) => Promise<VisitActionResult>;
}

/**
 * Hold, then confirm. Like the voice booking, a calendar that did not answer keeps the waiting visit (the job
 * finishes it) and says it is not booked. Only a real refusal gives the hold back; if that fails too, say so.
 * `ok` means the visit exists (the dialog may close), not that it is booked: read the toast.
 */
export async function bookVisit(a: BookActions, input: Parameters<BookActions["hold"]>[0], timeZone: string, staffName?: string): Promise<{ ok: boolean; toast: string }> {
  const held = await a.hold(input);
  if (!held.ok) return { ok: false, toast: failedToast("book", held.code, staffName) };
  const done = await a.confirm(held.id);
  if (done.ok) return { ok: true, toast: bookedToast(done, timeZone) };
  if (done.code === "calendar_unavailable") return { ok: true, toast: NOT_BOOKED_YET };
  // A thrown confirm is unknown, not a refusal: the server may already have booked it.
  if (done.code === "failed") return { ok: false, toast: "We could not tell if the visit was booked; check the calendar." };
  const gone = await a.cancel(held.id);
  return { ok: false, toast: gone.ok ? failedToast("book", done.code, staffName) : "The visit may still be held; check the calendar." };
}
