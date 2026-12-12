import { describe, expect, it } from "vitest";
import {
  RATIO_MIN_CASES,
  SUPPRESSED_TEXT,
  addDays,
  formatCell,
  groupMetrics,
  notMeasuredText,
  parsePilotAnswer,
  parseWeekParam,
  weekLabel,
  weekOptions,
  type PilotMetric,
} from "@/modules/platform/pilot";

const metric = (over: Partial<PilotMetric> = {}): PilotMetric => ({
  key: "calls_answered",
  uc: "UC01",
  kind: "success",
  label: "Calls answered",
  definition: "Calls that finished and were not spam.",
  window: "week",
  shape: "ratio",
  suppressed: false,
  value: 5,
  n: 7,
  ...over,
});

const report = (over: Record<string, unknown> = {}) => ({
  ok: true,
  tenant: { id: "11111111-1111-4111-8111-1111111111a1", name: "Alpha Roofing (synthetic)", timezone: "America/New_York", status: "active" },
  week: { start: "2026-12-07", end: "2026-12-13", current_start: "2026-12-14", today: "2026-12-15" },
  metrics: [metric()],
  not_measured: [{ key: "knowledge_answered", uc: "UC02", label: "Answers given from approved facts", needs: "S3" }],
  ...over,
});

describe("formatCell: counts under 20 cases, percentages from 20", () => {
  it("shows a plain count as the number", () => {
    expect(formatCell(metric({ shape: "count", value: 12, n: null }))).toEqual({ text: "12", detail: null });
  });
  it("shows a ratio under 20 cases as a count, never a percentage", () => {
    expect(formatCell(metric({ value: 3, n: 7 }))).toEqual({ text: "3 of 7", detail: null });
    expect(formatCell(metric({ value: 19, n: 19 }))).toEqual({ text: "19 of 19", detail: null });
  });
  it("switches to a percentage at exactly 20 cases and keeps the counts underneath", () => {
    expect(RATIO_MIN_CASES).toBe(20);
    expect(formatCell(metric({ value: 5, n: 20 }))).toEqual({ text: "25%", detail: "5 of 20" });
    expect(formatCell(metric({ value: 13, n: 30 }))).toEqual({ text: "43%", detail: "13 of 30" });
  });
  it("says there were no cases instead of 0 of 0 or a divide by zero", () => {
    expect(formatCell(metric({ value: 0, n: 0 }))).toEqual({ text: "No cases", detail: null });
  });
  it("shows a suppressed cell as the one hidden sentence and nothing else", () => {
    expect(formatCell(metric({ suppressed: true, value: null, n: null }))).toEqual({ text: SUPPRESSED_TEXT, detail: null });
    expect(SUPPRESSED_TEXT).toBe("Hidden so no one person's answers can be worked out.");
  });
  it("never prints a number for a suppressed cell even if one were passed", () => {
    expect(formatCell(metric({ suppressed: true, value: 4, n: 9 })).text).toBe(SUPPRESSED_TEXT);
  });
});

describe("parsePilotAnswer", () => {
  it("parses a report and renames the week keys", () => {
    const a = parsePilotAnswer(report());
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(a.report.week).toEqual({ start: "2026-12-07", end: "2026-12-13", currentStart: "2026-12-14", today: "2026-12-15" });
    expect(a.report.metrics[0]?.label).toBe("Calls answered");
    expect(a.report.notMeasured[0]).toMatchObject({ key: "knowledge_answered", needs: "S3" });
  });
  it("maps the two database errors and treats anything else as failed", () => {
    expect(parsePilotAnswer({ error: "not_found" })).toEqual({ ok: false, code: "not_found" });
    expect(parsePilotAnswer({ error: "invalid" })).toEqual({ ok: false, code: "invalid" });
    expect(parsePilotAnswer({ error: "boom" })).toEqual({ ok: false, code: "failed" });
    expect(parsePilotAnswer(null)).toEqual({ ok: false, code: "failed" });
    expect(parsePilotAnswer(report({ week: { start: "next monday", end: "x", current_start: "x", today: "x" } }))).toEqual({ ok: false, code: "failed" });
  });
  it("refuses a cell that is not suppressed and has no number, or is suppressed and has one", () => {
    expect(parsePilotAnswer(report({ metrics: [metric({ value: null })] })).ok).toBe(false);
    expect(parsePilotAnswer(report({ metrics: [metric({ suppressed: true, value: 4, n: 9 })] })).ok).toBe(false);
    expect(parsePilotAnswer(report({ metrics: [metric({ shape: "count", value: 4, n: null })] })).ok).toBe(true);
  });
  it("drops any key it does not know, so a user id could never reach the page", () => {
    const withLeak = report({ metrics: [{ ...metric(), user_id: "aa000000-0000-4000-8000-0000000000a1" }] });
    const a = parsePilotAnswer(withLeak);
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(JSON.stringify(a.report)).not.toContain("user_id");
    expect(JSON.stringify(a.report)).not.toContain("aa000000");
  });
});

describe("groupMetrics and the not measured words", () => {
  it("groups by kind in a fixed order, keeps order inside a group and drops empty groups", () => {
    const groups = groupMetrics([
      metric({ key: "b", kind: "counter" }),
      metric({ key: "a", kind: "success" }),
      metric({ key: "c", kind: "counter" }),
    ]);
    expect(groups.map((g) => g.id)).toEqual(["results", "watch"]);
    expect(groups[1]?.metrics.map((m) => m.key)).toEqual(["b", "c"]);
  });
  it("spells out what a missing metric needs", () => {
    expect(notMeasuredText("S3")).toBe("Not measured yet (needs S3)");
    expect(notMeasuredText("a new record")).toBe("Not measured yet (needs a new record)");
  });
});

describe("weeks", () => {
  it("accepts only a real Monday", () => {
    expect(parseWeekParam("2026-12-07")).toBe("2026-12-07");
    expect(parseWeekParam("2026-12-08")).toBeNull();
    expect(parseWeekParam("2026-02-30")).toBeNull();
    expect(parseWeekParam("12/07/2026")).toBeNull();
    expect(parseWeekParam(undefined)).toBeNull();
    expect(parseWeekParam(["2026-12-07"])).toBeNull();
  });
  it("adds days across month and year ends", () => {
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(addDays("2026-03-02", -7)).toBe("2026-02-23");
  });
  it("labels a week, with the year on both dates only when it crosses a year", () => {
    expect(weekLabel("2026-12-07", "2026-12-13")).toBe("Dec 7 to Dec 13, 2026");
    expect(weekLabel("2026-12-28", "2027-01-03")).toBe("Dec 28, 2026 to Jan 3, 2027");
  });
  it("lists the current week then the weeks before it, newest first", () => {
    const o = weekOptions("2026-12-14", 3);
    expect(o.map((w) => w.start)).toEqual(["2026-12-14", "2026-12-07", "2026-11-30"]);
    expect(o.map((w) => w.isCurrent)).toEqual([true, false, false]);
    expect(o[1]?.label).toBe("Dec 7 to Dec 13, 2026");
  });
});

describe("shipped copy", () => {
  it("has no en or em dashes", () => {
    const text = [SUPPRESSED_TEXT, notMeasuredText("S3"), weekLabel("2026-12-07", "2026-12-13")].join(" ");
    expect(text).not.toMatch(/[–—]/);
  });
});
