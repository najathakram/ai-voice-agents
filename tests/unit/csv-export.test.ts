import { readFileSync } from "node:fs";
import Papa from "papaparse";
import { describe, expect, it } from "vitest";
import { callsCsvFileName, callsCsvHeader, callsToCsv, csvPhone, csvTime, customersToCsv } from "@/lib/csv";
import type { CallListItem } from "@/modules/calls/queries";

const call = (over: Partial<CallListItem> = {}): CallListItem => ({
  id: "c0000000-0000-4000-8000-000000000001",
  callerE164: "+15550100100",
  callerWithheld: false,
  startedAt: "2026-12-09T01:18:00.000Z",
  sortAt: "2026-12-09T01:18:00.000Z",
  durationSeconds: 75,
  status: "completed",
  disposition: "lead_captured",
  followUpStatus: "none",
  urgency: "normal",
  summary: null,
  hasFullSnapshot: true,
  ...over,
});
const cells = (csv: string) => Papa.parse<string[]>(csv, { skipEmptyLines: true }).data;

describe("customers CSV", () => {
  it("escapes a formula cell that holds a line break (papaparse's own pattern stops at the first newline)", () => {
    const item = (name: string) => ({ id: "x", name, phoneE164: null, email: null, address: null, lastActivityAt: "2026-12-09T01:18:00.000Z", current: null });
    const rows = cells(customersToCsv([item('=HYPERLINK("http://example.test","a")\nsecond line'), item("+1\r\nx"), item("Plain\n=not a formula")], "America/New_York"));
    expect(rows[1]?.[0]).toBe('\'=HYPERLINK("http://example.test","a")\nsecond line');
    expect(rows[2]?.[0]).toBe("'+1\r\nx");
    expect(rows[3]?.[0]).toBe("Plain\n=not a formula");
  });
});

describe("calls CSV", () => {
  it("formula cells are escaped and phones are not mangled", () => {
    const csv = callsToCsv(
      [
        call({ callerE164: '=HYPERLINK("http://example.test","click")' }),
        call({ callerE164: "+15550100100" }),
        call({ callerE164: "+442079460958" }),
        call({ callerE164: null, callerWithheld: true }),
        call({ callerE164: "@SUM(1+1)" }),
        call({ callerE164: "-2+3" }),
        call({ callerE164: "\t=1+1" }),
      ],
      "America/New_York",
    );
    const rows = cells(csv);
    expect(rows[1]?.[1]).toBe(`'=HYPERLINK("http://example.test","click")`);
    expect(rows[2]?.[1]).toBe("(555) 010-0100");
    expect(rows[3]?.[1]).toBe("(+44) 20 7946 0958");
    expect(rows[4]?.[1]).toBe("Caller ID withheld");
    expect(rows[5]?.[1]).toBe("'@SUM(1+1)");
    expect(rows[6]?.[1]).toBe("'-2+3");
    expect(rows[7]?.[1]).toBe("'\t=1+1");
    // No cell of ours starts with a plus or an equals sign unescaped.
    for (const row of rows.slice(1)) for (const cell of row) expect(cell).not.toMatch(/^[=+\-@]/);
  });

  it("phones are formatted on the server: the screen's words, never a leading plus", () => {
    expect(csvPhone("+15550100100", false)).toBe("(555) 010-0100");
    expect(csvPhone("+442079460958", false)).toBe("(+44) 20 7946 0958");
    expect(csvPhone("+999", false)).toBe("999");
    expect(csvPhone("+-(=1", false)).toBe("1");
    expect(csvPhone(null, false)).toBe("Unknown number");
    expect(csvPhone("+15550100100", true)).toBe("Caller ID withheld");
  });

  it("times are in the business's zone, with the zone in the header, across daylight saving", () => {
    expect(callsCsvHeader("America/New_York")[0]).toBe("Call time (America/New_York)");
    expect(csvTime("2026-12-09T01:18:00.000Z", "America/New_York")).toBe("2026-12-08 20:18");
    expect(csvTime("2027-03-14T06:30:00.000Z", "America/New_York")).toBe("2027-03-14 01:30");
    expect(csvTime("2027-03-14T07:30:00.000Z", "America/New_York")).toBe("2027-03-14 03:30");
    expect(csvTime("2026-12-09T01:18:00.000Z", "America/Los_Angeles")).toBe("2026-12-08 17:18");
    expect(csvTime("2026-12-09T00:05:00.000Z", "UTC")).toBe("2026-12-09 00:05");
    expect(csvTime(null, "UTC")).toBe("");
    expect(callsCsvFileName(Date.parse("2026-12-11T03:00:00Z"), "America/New_York")).toBe("calls-2026-12-10.csv");
    const rows = cells(callsToCsv([call()], "America/New_York"));
    expect(rows[0]).toEqual(["Call time (America/New_York)", "Caller", "Outcome", "Status", "Follow-up", "Duration (seconds)"]);
    expect(rows[1]).toEqual(["2026-12-08 20:18", "(555) 010-0100", "Lead", "Finished", "", "75"]);
  });

  it("holds no transcript, recording or summary text", () => {
    const csv = callsToCsv([call({ summary: "SYNTHETIC-SUMMARY-WORDS the caller asked about a roof" })], "America/New_York");
    expect(csv).not.toContain("SYNTHETIC-SUMMARY-WORDS");
    expect(csv.toLowerCase()).not.toMatch(/transcript|recording|summary/);
  });

  it("writes one row per call plus the header, and a header alone for no calls", () => {
    expect(cells(callsToCsv([call(), call(), call()], "UTC"))).toHaveLength(4);
    expect(cells(callsToCsv([], "UTC"))).toHaveLength(1);
  });

  it("uses papaparse exactly 5.7.1", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies: Record<string, string> };
    expect(pkg.dependencies.papaparse).toBe("5.7.1");
    const installed = JSON.parse(readFileSync("node_modules/papaparse/package.json", "utf8")) as { version: string };
    expect(installed.version).toBe("5.7.1");
  });
});
