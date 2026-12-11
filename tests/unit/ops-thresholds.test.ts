import { describe, expect, it } from "vitest";
import {
  BAD_EVALUATIONS_TO_DELAY,
  DELAYED_NOTE_TEXT,
  GOOD_EVALUATIONS_TO_CLEAR,
  LAG_MIN_SAMPLES,
  LAG_P95_BAD_SECONDS,
  OLDEST_DUE_BAD_SECONDS,
  detailsStillComing,
} from "@/modules/ops/thresholds";

/** The status rules run in SQL and are tested in pgTAP 022 (boundaries and hysteresis). This pins the documented numbers. */
describe("documented numbers", () => {
  it("match the ruled thresholds", () => {
    expect(OLDEST_DUE_BAD_SECONDS).toBe(300);
    expect(LAG_P95_BAD_SECONDS).toBe(180);
    expect(LAG_MIN_SAMPLES).toBe(5);
    expect(BAD_EVALUATIONS_TO_DELAY).toBe(2);
    expect(GOOD_EVALUATIONS_TO_CLEAR).toBe(2);
  });
});

describe("Details still coming", () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();

  it("59 minutes: absent; 60 minutes and more: present", () => {
    expect(detailsStillComing({ hasFullSnapshot: false, sortAt: ago(59) }, now)).toBe(false);
    expect(detailsStillComing({ hasFullSnapshot: false, sortAt: ago(60) }, now)).toBe(true);
    expect(detailsStillComing({ hasFullSnapshot: false, sortAt: ago(180) }, now)).toBe(true);
  });

  it("a call with its full details never says it", () => {
    expect(detailsStillComing({ hasFullSnapshot: true, sortAt: ago(600) }, now)).toBe(false);
  });

  it("an unreadable time says nothing", () => {
    expect(detailsStillComing({ hasFullSnapshot: false, sortAt: "nope" }, now)).toBe(false);
  });
});

describe("wording", () => {
  it("is the ruled sentence, with no dashes and no promise", () => {
    expect(DELAYED_NOTE_TEXT).toBe("New calls are taking longer than usual to show here.");
    expect(DELAYED_NOTE_TEXT).not.toMatch(/[–—]/);
  });
});
