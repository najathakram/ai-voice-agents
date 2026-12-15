import { describe, expect, it } from "vitest";
import { desiredFor, observedMatches } from "@/modules/pause/desired";
import {
  FRESH_MS,
  NOT_CONNECTED_DETAIL,
  NO_NUMBER_DETAIL,
  clockLabel,
  dayLabel,
  localDate,
  nextDay,
  pauseView,
  scheduleWindowLabel,
  whenLabel,
} from "@/modules/pause/present";
import { addDays, confirmLine, validateSchedule } from "@/modules/pause/schedule";
import type { PauseState, RoutingRow } from "@/modules/pause/types";

// Synthetic number (555-01xx) and a fixed clock: 10:00 am in New York on Friday 2026-12-11.
const NOW = "2026-12-11T15:00:00.000Z";
const NOW_MS = Date.parse(NOW);
const VM = "+15550100123";
const minutesAgo = (m: number) => new Date(NOW_MS - m * 60_000).toISOString();

function state(over: Partial<PauseState> = {}): PauseState {
  return {
    paused: true,
    kind: "manual",
    until: null,
    pauseId: "p1",
    since: minutesAgo(1),
    voicemailNumber: VM,
    timezone: "America/New_York",
    next: null,
    ...over,
  };
}

function routing(over: Partial<RoutingRow> = {}): RoutingRow {
  return {
    adapterStatus: "observed",
    observedPaused: true,
    observedForwardTo: VM,
    observedAt: minutesAgo(1),
    lastApplyAt: null,
    lastErrorCode: null,
    attempts: 0,
    mismatchSince: null,
    ...over,
  };
}

const VOICEMAIL_WORDS = /calls go to your voicemail/i;
const text = (v: { title: string; detail: string | null }) => `${v.title} ${v.detail ?? ""}`;

describe("pauseView: one row per state", () => {
  it("answering: nothing paused, nothing soon", () => {
    const v = pauseView(state({ paused: false, kind: null, since: null, pauseId: null }), null, NOW);
    expect(v.key).toBe("answering");
    expect(v.title).toBe("Your receptionist is answering calls");
  });

  it("upcoming: with a working provider lever, a pause starting within 24 hours says tomorrow at the local time", () => {
    const next = { id: "n1", firstDay: "2026-12-12", lastDay: "2026-12-12", startsAt: "2026-12-12T05:00:00.000Z", endsAt: "2026-12-13T05:00:00.000Z", timezone: "America/New_York" };
    const v = pauseView(state({ paused: false, kind: null, since: null, pauseId: null, next }), routing({ observedPaused: false, observedForwardTo: null }), NOW);
    expect(v.key).toBe("upcoming");
    expect(v.title).toBe("Pauses tomorrow at 12:00 am");
    expect(v.detail).toBe("Your receptionist answers again on Dec 13 at 12:00 am.");
  });

  it("upcoming while call routing is not connected says it is saved and not active yet, with no promise", () => {
    const next = { id: "n1", firstDay: "2026-12-12", lastDay: "2026-12-12", startsAt: "2026-12-12T05:00:00.000Z", endsAt: "2026-12-13T05:00:00.000Z", timezone: "America/New_York" };
    const s = state({ paused: false, kind: null, since: null, pauseId: null, next });
    for (const r of [null, routing({ adapterStatus: "not_connected", observedPaused: null, observedForwardTo: null, observedAt: null })]) {
      const v = pauseView(s, r, NOW);
      expect(v.key).toBe("upcoming");
      expect(v.title).toBe("Pause scheduled for tomorrow at 12:00 am, not active yet");
      expect(v.detail).toBe("Call routing is not connected, so your receptionist still answers calls.");
      expect(text(v)).not.toMatch(/pauses tomorrow|answers again/i);
    }
  });

  it("a pause more than 24 hours away is not mentioned", () => {
    const next = { id: "n1", firstDay: "2026-12-14", lastDay: "2026-12-14", startsAt: "2026-12-14T05:00:00.000Z", endsAt: "2026-12-15T05:00:00.000Z", timezone: "America/New_York" };
    expect(pauseView(state({ paused: false, kind: null, next }), null, NOW).key).toBe("answering");
  });

  it("paused: observed, fresh and matching is the one state that says calls go to voicemail", () => {
    const v = pauseView(state(), routing(), NOW);
    expect(v.key).toBe("paused");
    expect(v.title).toBe("Paused");
    expect(v.detail).toBe("Calls go to your voicemail at (555) 010-0123. Until you resume.");
  });

  it("paused by a schedule says when the receptionist answers again, in the business's zone", () => {
    const v = pauseView(state({ kind: "scheduled", until: "2026-12-27T05:00:00.000Z" }), routing(), NOW);
    expect(v.key).toBe("paused");
    expect(v.detail).toBe("Calls go to your voicemail at (555) 010-0123. Back on Dec 27 at 12:00 am.");
  });

  it("not active yet: routing is not connected (no row, or the adapter says so)", () => {
    for (const r of [null, routing({ adapterStatus: "not_connected", observedPaused: null, observedForwardTo: null, observedAt: null })]) {
      const v = pauseView(state(), r, NOW);
      expect(v.key).toBe("not_active");
      expect(v.title).toBe("Pause saved, not active yet");
      expect(v.detail).toBe(NOT_CONNECTED_DETAIL);
      expect(v.detail).toBe("Call routing is not connected, so your receptionist still answers calls.");
    }
  });

  it("pausing: the provider still answers, seen recently, and the pause is new", () => {
    const v = pauseView(state(), routing({ observedPaused: false, observedForwardTo: null }), NOW);
    expect(v.key).toBe("pausing");
    expect(v.tryAgain).toBe(false);
  });

  it("could not pause: still different after 5 minutes, with Try again", () => {
    const v = pauseView(
      state({ since: minutesAgo(30) }),
      routing({ observedPaused: false, observedForwardTo: null, mismatchSince: minutesAgo(6), attempts: 6, lastErrorCode: "provider_rejected" }),
      NOW,
    );
    expect(v.key).toBe("could_not");
    expect(v.title).toBe("Could not pause");
    expect(v.detail).toContain("still answering calls");
    expect(v.tryAgain).toBe(true);
  });

  it("an unreadable provider is pausing for 5 minutes, then could not pause", () => {
    const unknown = (mismatch: number) => routing({ adapterStatus: "unknown", mismatchSince: minutesAgo(mismatch), observedAt: minutesAgo(mismatch) });
    expect(pauseView(state({ since: minutesAgo(20) }), unknown(2), NOW).key).toBe("pausing");
    expect(pauseView(state({ since: minutesAgo(20) }), unknown(7), NOW).key).toBe("could_not");
  });

  it("a reading that has gone stale is not trusted as now", () => {
    // Matched 6 minutes ago: stale for 1 minute, so not paused-and-confirmed, but not yet a problem either.
    expect(pauseView(state({ since: minutesAgo(60) }), routing({ observedAt: minutesAgo(6) }), NOW).key).toBe("pausing");
    // Matched 20 minutes ago and nothing since: could not pause.
    expect(pauseView(state({ since: minutesAgo(60) }), routing({ observedAt: minutesAgo(20) }), NOW).key).toBe("could_not");
  });

  it("freshness is inclusive at exactly 5 minutes", () => {
    expect(pauseView(state(), routing({ observedAt: new Date(NOW_MS - FRESH_MS).toISOString() }), NOW).key).toBe("paused");
    expect(pauseView(state(), routing({ observedAt: new Date(NOW_MS - FRESH_MS - 1).toISOString() }), NOW).key).not.toBe("paused");
  });

  it("a changed voicemail number is not matching until the provider has it", () => {
    const v = pauseView(state({ voicemailNumber: "+15550100122" }), routing({ observedForwardTo: VM }), NOW);
    expect(v.key).toBe("pausing");
    expect(text(v)).not.toMatch(VOICEMAIL_WORDS);
  });

  it("resuming: the provider still holds a pause the business no longer wants", () => {
    const v = pauseView(state({ paused: false, kind: null, since: null, pauseId: null }), routing(), NOW);
    expect(v.key).toBe("resuming");
    expect(v.tryAgain).toBe(false);
    const slow = pauseView(state({ paused: false, kind: null, since: null, pauseId: null }), routing({ mismatchSince: minutesAgo(9) }), NOW);
    expect(slow.key).toBe("resuming");
    expect(slow.tryAgain).toBe(true);
  });

  it("paused with no voicemail number can never be applied: could not pause, with what to fix", () => {
    const v = pauseView(state({ voicemailNumber: null }), routing(), NOW);
    expect(v.key).toBe("could_not");
    expect(v.detail).toContain("voicemail number");
    expect(v.tryAgain).toBe(false);
  });
});

describe("pauseView never says voicemail unless observed matches desired", () => {
  it("across every combination of state and routing", () => {
    const states: PauseState[] = [
      state({ paused: false, kind: null, since: null, pauseId: null }),
      state(),
      state({ kind: "scheduled", until: "2026-12-27T05:00:00.000Z" }),
      state({ voicemailNumber: null }),
      state({ since: minutesAgo(90) }),
    ];
    const routings: Array<RoutingRow | null> = [null];
    for (const adapterStatus of ["not_connected", "observed", "unknown"] as const) {
      for (const observedPaused of [null, true, false]) {
        for (const observedForwardTo of [null, VM, "+15550100999"]) {
          for (const age of [0, 4, 6, 40]) {
            for (const mismatch of [null, 2, 9]) {
              routings.push(
                routing({
                  adapterStatus,
                  observedPaused,
                  observedForwardTo,
                  observedAt: adapterStatus === "not_connected" ? null : minutesAgo(age),
                  mismatchSince: mismatch === null ? null : minutesAgo(mismatch),
                }),
              );
            }
          }
        }
      }
    }
    let said = 0;
    for (const s of states) {
      for (const r of routings) {
        const v = pauseView(s, r, NOW);
        const says = VOICEMAIL_WORDS.test(text(v));
        if (says) {
          said += 1;
          const { desired } = desiredFor(s);
          expect(v.key).toBe("paused");
          expect(s.paused).toBe(true);
          expect(r?.adapterStatus).toBe("observed");
          expect(NOW_MS - Date.parse(r!.observedAt!)).toBeLessThanOrEqual(FRESH_MS);
          expect(observedMatches({ paused: r!.observedPaused, forwardTo: r!.observedForwardTo }, desired)).toBe(true);
        }
        if (v.key === "paused") expect(says).toBe(true);
      }
    }
    expect(said).toBeGreaterThan(0);
  });

  it("the not-connected state never claims a pause is working", () => {
    const v = pauseView(state(), null, NOW);
    expect(text(v)).not.toMatch(VOICEMAIL_WORDS);
    expect(text(v)).toContain("not active yet");
  });
});

describe("desired and observed", () => {
  it("paused with a number forwards to it; otherwise nothing is forwarded", () => {
    expect(desiredFor({ paused: true, voicemailNumber: VM })).toEqual({ desired: { paused: true, forwardTo: VM }, blocked: null });
    expect(desiredFor({ paused: false, voicemailNumber: VM })).toEqual({ desired: { paused: false, forwardTo: null }, blocked: null });
    expect(desiredFor({ paused: true, voicemailNumber: null })).toEqual({ desired: { paused: false, forwardTo: null }, blocked: "needs_voicemail_number" });
  });

  it("the forward number matters only while paused", () => {
    expect(observedMatches({ paused: false, forwardTo: VM }, { paused: false, forwardTo: null })).toBe(true);
    expect(observedMatches({ paused: true, forwardTo: VM }, { paused: true, forwardTo: VM })).toBe(true);
    expect(observedMatches({ paused: true, forwardTo: "+15550100999" }, { paused: true, forwardTo: VM })).toBe(false);
    expect(observedMatches({ paused: false, forwardTo: null }, { paused: true, forwardTo: VM })).toBe(false);
    expect(observedMatches({ paused: null, forwardTo: null }, { paused: false, forwardTo: null })).toBe(false);
  });
});

describe("time and day words", () => {
  it("shows local clock times in the business's zone, in lower case", () => {
    expect(clockLabel("2026-12-12T05:00:00.000Z", "America/New_York")).toBe("12:00 am");
    expect(clockLabel("2026-12-12T08:00:00.000Z", "America/Los_Angeles")).toBe("12:00 am");
    expect(clockLabel("2026-12-12T20:30:00.000Z", "America/New_York")).toBe("3:30 pm");
    expect(whenLabel("2026-12-27T05:00:00.000Z", "America/New_York")).toBe("Dec 27 at 12:00 am");
  });

  it("across the March change the midnight start moves by an hour in UTC but not on the clock", () => {
    // 2027-03-14 00:00 EST is 05:00Z; 2027-03-16 00:00 EDT is 04:00Z (decision test: local midnight across DST).
    expect(clockLabel("2027-03-14T05:00:00.000Z", "America/New_York")).toBe("12:00 am");
    expect(clockLabel("2027-03-16T04:00:00.000Z", "America/New_York")).toBe("12:00 am");
  });

  it("plain day strings do not move with the reader's zone", () => {
    expect(dayLabel("2026-12-24")).toBe("Dec 24");
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
    expect(nextDay("2027-02-28")).toBe("2027-03-01");
    expect(addDays("2026-12-11", 365)).toBe("2027-12-11");
    expect(localDate("2026-12-12T04:30:00.000Z", "America/New_York")).toBe("2026-12-11");
  });

  it("describes a scheduled pause with exact local times", () => {
    expect(scheduleWindowLabel("2026-12-24", "2026-12-26")).toBe("from Dec 24 at 12:00 am until Dec 27 at 12:00 am");
    expect(confirmLine("2026-12-24", "2026-12-26", "Eastern Time", true)).toBe(
      "Your receptionist stops answering on Dec 24 at 12:00 am and answers again on Dec 27 at 12:00 am (Eastern Time).",
    );
    expect(confirmLine("2026-12-24", "2026-12-24", "Eastern Time", true)).toContain("answers again on Dec 25 at 12:00 am");
    expect(confirmLine("2026-12-24", "2026-12-26", "Eastern Time", false)).toBe(
      "Your receptionist stops answering on Dec 24 at 12:00 am and answers again on Dec 27 at 12:00 am (Eastern Time). It is saved but not active until call routing is connected.",
    );
  });
});

describe("schedule form checks", () => {
  const today = "2026-12-11";
  it("accepts today as the first day and a 60 day pause", () => {
    expect(validateSchedule("2026-12-11", "2026-12-11", today)).toBeNull();
    expect(validateSchedule("2026-12-11", "2027-02-08", today)).toBeNull();
  });
  it("names what is wrong", () => {
    expect(validateSchedule("", "2026-12-12", today)?.field).toBe("first_day");
    expect(validateSchedule("2026-12-12", "", today)?.field).toBe("last_day");
    expect(validateSchedule("2026-12-10", "2026-12-12", today)?.field).toBe("first_day");
    expect(validateSchedule("2026-12-13", "2026-12-12", today)?.field).toBe("last_day");
    expect(validateSchedule("2026-12-11", "2027-02-09", today)?.message).toBe("A pause can last up to 60 days.");
    expect(validateSchedule("2027-12-12", "2027-12-13", today)?.field).toBe("first_day");
  });
});

describe("no number connected (Q75)", () => {
  const idle = state({ paused: false, kind: null, since: null, pauseId: null });
  it("does not say the receptionist is answering when no number is connected", () => {
    const v = pauseView(idle, null, NOW, false);
    expect(v.key).toBe("answering");
    expect(v.title).toBe("Your receptionist is not connected yet");
    expect(v.detail).toBe(NO_NUMBER_DETAIL);
    expect(pauseView(idle, null, NOW, true).title).toBe("Your receptionist is answering calls");
    expect(pauseView(idle, null, NOW).title).toBe("Your receptionist is answering calls");
  });
});

describe("no number connected, paused states (Q75)", () => {
  it("never say the receptionist answers calls when there is no number", () => {
    const saved = pauseView(state(), null, NOW, false);
    expect(saved.key).toBe("not_active");
    expect(saved.detail).toBe(NO_NUMBER_DETAIL);
    const stuck = pauseView(state({ since: minutesAgo(20) }), routing({ observedPaused: false, observedForwardTo: null, mismatchSince: minutesAgo(20) }), NOW, false);
    expect(stuck.key).toBe("could_not");
    expect(stuck.detail).toBe(NO_NUMBER_DETAIL);
    const next = { id: "n1", firstDay: "2026-12-11", lastDay: "2026-12-11", startsAt: "2026-12-11T20:00:00.000Z", endsAt: "2026-12-12T05:00:00.000Z", timezone: "America/New_York" };
    const up = pauseView(state({ paused: false, kind: null, since: null, pauseId: null, next }), null, NOW, false);
    expect(up.key).toBe("upcoming");
    expect(up.detail).toBe(NO_NUMBER_DETAIL);
    // The blocked state keeps its voicemail hint while a number is connected; with none it says that instead of "still answers".
    expect(pauseView(state({ voicemailNumber: null }), routing(), NOW, true).detail).toContain("Add a voicemail number");
    const blocked = pauseView(state({ voicemailNumber: null }), routing(), NOW, false);
    expect(blocked.detail).toBe(NO_NUMBER_DETAIL);
    expect(blocked.title).toBe("Could not pause");
  });
});

describe("nothing published yet", () => {
  const idle = state({ paused: false, kind: null, since: null, pauseId: null });
  it("a connected number with nothing published is not 'answering calls'", () => {
    const v = pauseView(idle, null, NOW, true, false);
    expect(v.title).toBe("Your receptionist is not live yet");
    expect(v.detail).toBe("Your number is connected, but nothing is published yet. Publish from Settings, Receptionist.");
    expect(v.key).toBe("answering");
    expect(pauseView(idle, null, NOW, true, true).title).toBe("Your receptionist is answering calls");
    expect(pauseView(idle, null, NOW).title).toBe("Your receptionist is answering calls");
  });
  it("no number wins over not published; a pause is unchanged", () => {
    expect(pauseView(idle, null, NOW, false, false).title).toBe("Your receptionist is not connected yet");
    expect(pauseView(state(), routing(), NOW, true, false).key).toBe("paused");
  });
});
