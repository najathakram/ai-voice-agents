import { describe, expect, it, vi } from "vitest";
import { bookVisit } from "@/components/appointments/book-visit";
import type { VisitOk } from "@/modules/scheduling/book";
import type { VisitActionResult } from "@/modules/scheduling/result";

const input = { contactId: "c", staffId: "s", appointmentTypeId: "t", startsAt: "2027-12-07T15:00:00Z" };
const held: VisitOk = { ok: true, id: "v", status: "held", staffId: "s", startsAt: input.startsAt, endsAt: "2027-12-07T16:00:00Z", holdExpiresAt: null, pending: false, stale: false, calendar: "none", replayed: false };
const fake = (confirm: VisitActionResult, cancel: VisitActionResult = { ...held, status: "cancelled" }) => ({
  hold: vi.fn(async () => held as VisitActionResult),
  confirm: vi.fn(async () => confirm),
  cancel: vi.fn(async () => cancel),
});

describe("bookVisit", () => {
  it("says Booked for a confirmed visit and cancels nothing", async () => {
    const a = fake({ ...held, status: "confirmed" });
    const r = await bookVisit(a, input, "America/New_York", "Alice");
    expect(r.ok).toBe(true);
    expect(r.toast).toMatch(/^Booked for /);
    expect(a.cancel).not.toHaveBeenCalled();
  });
  it("keeps the waiting visit when the calendar did not answer, and never says Booked", async () => {
    const a = fake({ ok: false, code: "calendar_unavailable" });
    const r = await bookVisit(a, input, "America/New_York", "Alice");
    expect(r.ok).toBe(true);
    expect(r.toast).toBe("Visit saved. It is not booked until Google Calendar has it.");
    expect(a.cancel).not.toHaveBeenCalled();
  });
  it("cancels the hold when confirm is refused", async () => {
    const a = fake({ ok: false, code: "slot_taken" });
    const r = await bookVisit(a, input, "America/New_York", "Alice");
    expect(r).toMatchObject({ ok: false, toast: "That time was just taken." });
    expect(a.cancel).toHaveBeenCalledWith("v");
  });
  it("says the visit may still be held when the cancel also fails", async () => {
    const a = fake({ ok: false, code: "slot_taken" }, { ok: false, code: "failed" });
    const r = await bookVisit(a, input, "America/New_York", "Alice");
    expect(r).toMatchObject({ ok: false, toast: "The visit may still be held; check the calendar." });
  });
  it("does not cancel when confirm threw (the server may have booked it)", async () => {
    const a = fake({ ok: false, code: "failed" });
    const r = await bookVisit(a, input, "America/New_York", "Alice");
    expect(r).toMatchObject({ ok: false, toast: "We could not tell if the visit was booked; check the calendar." });
    expect(a.cancel).not.toHaveBeenCalled();
  });
  it("stops at a refused hold", async () => {
    const a = fake({ ...held, status: "confirmed" });
    a.hold.mockResolvedValueOnce({ ok: false, code: "outside_hours" });
    expect((await bookVisit(a, input, "America/New_York", "Alice")).ok).toBe(false);
    expect(a.confirm).not.toHaveBeenCalled();
  });
});
