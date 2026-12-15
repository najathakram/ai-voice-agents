import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { present } from "@/components/appointments/present";
import {
  bookedToast,
  cardWords,
  EMPTY,
  eventAccessibleName,
  failedToast,
  movedToast,
  needsALookLabel,
  reasonFor,
  refusedToast,
  revokedBannerText,
  SCREEN,
  setupMissing,
  spanLabel,
  undoneToast,
  numberSavedAs,
  undoRefusedToast,
  whenLabel,
} from "@/components/appointments/words";
import type { VisitOk } from "@/modules/scheduling/book";
import { type CalendarLeftover, type CalendarProblem, SCHEDULE_ERRORS } from "@/modules/scheduling/types";

const NY = "America/New_York";
const T10 = "2027-12-07T15:00:00Z"; // Tue Dec 7 10:00 AM in New York
const T11 = "2027-12-07T16:00:00Z";
const T12 = "2027-12-07T17:00:00Z";

const ok = (over: Partial<VisitOk>): VisitOk => ({
  ok: true,
  id: "v1",
  status: "confirmed",
  staffId: "s1",
  startsAt: T11,
  endsAt: T12,
  holdExpiresAt: null,
  pending: false,
  stale: false,
  calendar: "synced",
  replayed: false,
  ...over,
});

describe("dates", () => {
  it("whenLabel uses the app style in the tenant zone", () => {
    expect(whenLabel(T11, NY)).toBe("Tue, Dec 7, 11:00 AM");
  });
  it("spanLabel shares the meridiem", () => {
    expect(spanLabel(T10, T11, NY)).toBe("Tue, Dec 7, 10:00 to 11:00 AM");
    expect(spanLabel("2027-12-07T16:30:00Z", "2027-12-07T18:00:00Z", NY)).toBe("Tue, Dec 7, 11:30 AM to 1:00 PM");
  });
});

describe("reasonFor", () => {
  it.each(SCHEDULE_ERRORS)("%s has a reason", (code) => {
    const r = reasonFor(code, "Alice");
    expect(r.length).toBeGreaterThan(5);
    expect(r.endsWith(".")).toBe(true);
  });
  it("the named reasons", () => {
    expect(reasonFor("slot_taken")).toBe("That time was just taken.");
    expect(reasonFor("outside_hours")).toBe("That time is outside opening hours.");
    expect(reasonFor("closed_day")).toBe("The business is closed that day.");
    expect(reasonFor("in_past")).toBe("That time has already passed.");
    expect(reasonFor("too_soon")).toBe("That is too soon to book.");
    expect(reasonFor("too_far")).toBe("That is too far ahead to book.");
    expect(reasonFor("staff_unavailable", "Alice")).toBe("Alice is not available then.");
    expect(reasonFor("invalid_state")).toBe("This visit can no longer be moved.");
    expect(reasonFor("changed")).toBe("Someone changed this visit. The calendar now shows the latest.");
    expect(reasonFor("busy")).toBe("The calendar is busy. Try again in a moment.");
    expect(reasonFor("calendar_unavailable")).toBe("Google Calendar did not answer. Try again in a few minutes.");
    expect(reasonFor("calendar_failed")).toBe("Google Calendar did not answer. Try again in a few minutes.");
    expect(reasonFor("forbidden")).toBe("You do not have permission to move visits.");
    expect(reasonFor("not_found")).toBe("This visit no longer exists.");
  });
  it("other codes share one sentence", () => {
    for (const c of ["invalid", "hold_expired", "too_early", "has_future_visits", "user_in_use", "failed"] as const) {
      expect(reasonFor(c)).toBe("Could not move the visit.");
    }
  });
  it("staff_unavailable without a name still reads well", () => {
    expect(reasonFor("staff_unavailable")).toMatch(/is not available then\.$/);
  });
});

describe("toasts by result kind", () => {
  it("synced or none says Moved to", () => {
    expect(movedToast(ok({ calendar: "synced" }), NY)).toBe("Moved to Tue, Dec 7, 11:00 AM.");
    expect(movedToast(ok({ calendar: "none" }), NY)).toBe("Moved to Tue, Dec 7, 11:00 AM.");
  });
  it("syncing or pending says the new time is saved", () => {
    expect(movedToast(ok({ calendar: "syncing", pending: true }), NY)).toBe("New time saved. Updating Google Calendar.");
    expect(movedToast(ok({ status: "pending_external", calendar: "none", pending: true }), NY)).toBe("New time saved. Updating Google Calendar.");
  });
  it("needs_person says open the visit", () => {
    expect(movedToast(ok({ calendar: "needs_person", stale: true }), NY)).toBe("New time saved. Google Calendar needs you: open the visit.");
  });
  it("undo", () => {
    expect(undoneToast(ok({ startsAt: T10, endsAt: T11 }), NY)).toBe("Moved back to Tue, Dec 7, 10:00 AM.");
    expect(undoneToast(ok({ calendar: "syncing", pending: true }), NY)).toBe("New time saved. Updating Google Calendar.");
    expect(undoneToast(ok({ calendar: "needs_person", stale: true }), NY)).toBe("New time saved. Google Calendar needs you: open the visit.");
  });
  it("undo refused and move refused", () => {
    expect(undoRefusedToast("slot_taken")).toBe("Could not undo. That time was just taken.");
    expect(refusedToast("slot_taken", T10, NY)).toBe("That time was just taken. The visit is back at Tue, Dec 7, 10:00 AM.");
    expect(refusedToast("staff_unavailable", T10, NY, "Alice")).toBe("Alice is not available then. The visit is back at Tue, Dec 7, 10:00 AM.");
  });
  it("a changed, missing or closed visit is not said to be back", () => {
    for (const code of ["changed", "not_found", "invalid_state"] as const) {
      const text = refusedToast(code, T10, NY);
      expect(text).toBe(reasonFor(code));
      expect(text).not.toContain("is back at");
    }
  });
});

describe("Booked is never said for a visit that is not booked", () => {
  it("no toast, label or name says Booked for syncing or needs_person", () => {
    const syncing = present({ status: "confirmed", calendar: "syncing", startsAt: T11 }, new Date("2027-12-01T00:00:00Z"));
    const needs = present({ status: "confirmed", calendar: "needs_person", startsAt: T11 }, new Date("2027-12-01T00:00:00Z"));
    const a = { startsAt: T10, endsAt: T11, typeName: "Estimate", customerName: "Pat Lee", staffName: "Alice" };
    for (const p of [syncing, needs]) {
      expect(p.label).not.toMatch(/booked/i);
      expect(eventAccessibleName(a, p, NY)).not.toMatch(/booked/i);
    }
    expect(movedToast(ok({ calendar: "syncing", pending: true }), NY)).not.toMatch(/booked/i);
    expect(movedToast(ok({ calendar: "needs_person", stale: true }), NY)).not.toMatch(/booked/i);
    expect(undoneToast(ok({ calendar: "syncing", pending: true }), NY)).not.toMatch(/booked/i);
    expect(undoneToast(ok({ calendar: "needs_person", stale: true }), NY)).not.toMatch(/booked/i);
  });
});

const leftover = (problem: CalendarProblem, over: Partial<CalendarLeftover> = {}): CalendarLeftover => ({
  appointmentId: "v1",
  startsAt: T10,
  staffId: "s1",
  staffName: "Alice",
  accountEmail: null,
  problem,
  seenStartsAt: null,
  seenEndsAt: null,
  ...over,
});

describe("cardWords per problem", () => {
  it("edited_in_google", () => {
    const c = cardWords(leftover("edited_in_google", { seenStartsAt: T11, seenEndsAt: T12 }), NY);
    expect(c.text).toBe("Alice moved this visit from Tue, Dec 7, 10:00 AM to 11:00 AM in Google Calendar.");
    expect(c.note).toBe("If nobody answers, we put it back 60 minutes before the visit.");
    expect(c.actions).toEqual([
      { kind: "use_seen", label: "Use 11:00 AM", startsAt: T11 },
      { kind: "put_back", label: "Put it back" },
    ]);
  });
  it("edited_in_google without seen times offers only Put it back", () => {
    const c = cardWords(leftover("edited_in_google"), NY);
    expect(c.actions.map((a) => a.kind)).toEqual(["put_back"]);
  });
  it("removed_in_google", () => {
    const c = cardWords(leftover("removed_in_google"), NY);
    expect(c.text).toBe("Alice removed this visit from Google Calendar.");
    expect(c.actions).toEqual([
      { kind: "put_back", label: "Put it back" },
      { kind: "cancel", label: "Cancel the visit" },
      { kind: "keep", label: "Keep, not on Google" },
    ]);
  });
  it("stale", () => {
    const c = cardWords(leftover("stale"), NY);
    expect(c.text).toBe("Google Calendar has not caught up with this visit for 30 minutes.");
    expect(c.actions).toEqual([
      { kind: "put_back", label: "Try again" },
      { kind: "keep", label: "Keep, not on Google" },
    ]);
  });
  it("refused", () => {
    const c = cardWords(leftover("refused"), NY);
    expect(c.text).toBe("Google Calendar would not take more changes to this visit.");
    expect(c.actions).toEqual([
      { kind: "keep", label: "Keep, not on Google" },
      { kind: "cancel", label: "Cancel the visit" },
    ]);
  });
  it("duplicate", () => {
    const c = cardWords(leftover("duplicate"), NY);
    expect(c.text).toBe("This visit shows twice on Alice's Google Calendar. Delete one copy there.");
    expect(c.actions).toEqual([{ kind: "keep", label: "Keep, not on Google" }]);
  });
});

describe("banner, empty and screen words", () => {
  it("revoked banner", () => {
    expect(revokedBannerText(1, "Alice")).toBe("1 upcoming visit is not on Alice's Google Calendar. Google Calendar access was withdrawn.");
    expect(revokedBannerText(3, "Alice")).toBe("3 upcoming visits are not on Alice's Google Calendar. Google Calendar access was withdrawn.");
  });
  it("empty words", () => {
    expect(EMPTY.week).toBe("No visits this week.");
    expect(EMPTY.day).toBe("No visits on this day.");
    expect(EMPTY.month).toBe("No visits this month.");
    expect(EMPTY.noSetupManager).toBe("No one is set up to do visits yet.");
    expect(EMPTY.openItems).toBe("Nothing needs a look.");
  });
  it("screen keys the UI needs", () => {
    for (const k of [
      "loading", "loadError", "tryAgain", "truncated", "today", "previousWeek", "nextWeek", "previousDay", "nextDay", "previousMonth", "nextMonth",
      "viewDay", "viewWeek", "viewMonth", "viewList", "moveButton", "moveHere", "cancel", "moveDialogTitle", "pickDate", "noFreeTimes",
      "googleDidNotAnswerSlots", "moving", "undo", "needsALook", "staffAsk", "keepVisit", "cancelVisit", "close", "notOnGoogle", "onGoogle",
    ]) {
      expect(typeof SCREEN[k], k).toBe("string");
      expect(SCREEN[k]!.length, k).toBeGreaterThan(0);
    }
    expect(SCREEN.truncated).toBe("Showing the first 500 visits. Pick a shorter range to see the rest.");
    expect(SCREEN.loadError).toBe("Could not load visits.");
    expect(SCREEN.googleDidNotAnswerSlots).toBe("Google Calendar did not answer, so busy times there are not shown.");
    expect(needsALookLabel(3)).toBe("Needs a look (3)");
  });
});

describe("eventAccessibleName", () => {
  it("names time, type, customer, person, label and line", () => {
    const p = present({ status: "confirmed", calendar: "syncing", startsAt: T10 }, new Date("2027-12-01T00:00:00Z"));
    expect(eventAccessibleName({ startsAt: T10, endsAt: T11, typeName: "Estimate", customerName: "Pat Lee", staffName: "Alice" }, p, NY)).toBe(
      "Tue, Dec 7, 10:00 to 11:00 AM, Estimate, Pat Lee, with Alice, Not confirmed yet, Updating Google Calendar",
    );
  });
});

describe("no en or em dash anywhere under src/components/appointments", () => {
  const root = "src/components/appointments";
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : [p];
    });
  it("scans every file at run time", () => {
    const all = files(root);
    expect(all.length).toBeGreaterThan(0);
    for (const f of all) expect(readFileSync(f, "utf8").match(/[\u2013\u2014]/g), f).toBeNull();
  });
});

describe("P53 visit action words", () => {
  const base: VisitOk = { ok: true, id: "v", status: "confirmed", staffId: "s", startsAt: T10, endsAt: T11, holdExpiresAt: null, pending: false, stale: false, calendar: "none", replayed: false };
  it("says Booked only for a confirmed visit the calendar has or does not use", () => {
    expect(bookedToast(base, NY)).toMatch(/^Booked for /);
    expect(bookedToast({ ...base, calendar: "synced" }, NY)).toMatch(/^Booked for /);
  });
  it("never says Booked for a pending, syncing, held or stale visit", () => {
    for (const r of [{ ...base, status: "pending_external" as const }, { ...base, calendar: "syncing" as const }, { ...base, pending: true }, { ...base, status: "held" as const }, { ...base, stale: true }, { ...base, calendar: "needs_person" as const }]) {
      expect(bookedToast(r, NY)).not.toMatch(/Booked/);
    }
  });
  it("a failed No show is not called a failed Done, and a refused undo never talks about moving", () => {
    expect(failedToast("noShow", "failed")).toBe("Could not mark the visit no show.");
    expect(failedToast("finish", "failed")).toBe("Could not mark the visit done.");
    for (const code of SCHEDULE_ERRORS) expect(undoRefusedToast(code, "Alice"), code).not.toMatch(/move/i);
    expect(undoRefusedToast("invalid_state")).toBe("Could not undo.");
  });
  it("asks about a number saved under a name, or under none", () => {
    expect(numberSavedAs("Wanda W")).toBe("That number is saved as Wanda W. Book for Wanda W?");
    expect(numberSavedAs(null)).not.toMatch(/null|saved as/);
  });
  it("gives every code a sentence that does not talk about moving", () => {
    for (const what of ["cancel", "finish", "noShow", "book"] as const) for (const code of SCHEDULE_ERRORS) expect(failedToast(what, code, "Alice"), `${what} ${code}`).not.toMatch(/move/i);
  });
});

describe("setupMissing (an unfinished setup says what is missing)", () => {
  it("names the visit type, the person, or both", () => {
    expect(setupMissing("owner", true, false)).toEqual({ text: "No visit type is set up yet.", link: true });
    expect(setupMissing("manager", false, true)).toEqual({ text: "No one is set up to do visits yet.", link: true });
    expect(setupMissing("owner", false, false)).toEqual({ text: "No one is set up to do visits yet, and there is no visit type.", link: true });
  });
  it("tells staff in plain words and offers no link", () => {
    expect(setupMissing("staff", true, false)).toEqual({ text: "No visit type is set up yet. Ask an owner or manager to add one.", link: false });
    expect(setupMissing("staff", false, false).link).toBe(false);
  });
});
