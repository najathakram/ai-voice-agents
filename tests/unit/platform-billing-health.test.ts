import { describe, expect, it } from "vitest";
import { billingHealthLines, parseBillingHealth, type BillingHealth } from "@/modules/platform/billing-health";

const NOW = Date.parse("2026-12-13T09:10:00.000Z");
const ok = (at: string) => ({ last_run_at: at, last_result: "ok" });
const well: BillingHealth = {
  ok: true,
  undelivered: 0,
  billing_job: ok("2026-12-13T09:05:00.000Z"),
  reconcile_job: ok("2026-12-13T08:37:00.000Z"),
};

describe("parseBillingHealth", () => {
  it("accepts the database answer and nothing else", () => {
    expect(parseBillingHealth(well)).toEqual(well);
    expect(parseBillingHealth({ ...well, billing_job: null })?.billing_job).toBeNull();
    expect(parseBillingHealth({ error: "not_found" })).toBeNull();
    expect(parseBillingHealth({ ...well, undelivered: -1 })).toBeNull();
    expect(parseBillingHealth(null)).toBeNull();
  });
});

describe("billingHealthLines", () => {
  it("nothing waiting, both jobs well, alerts configured: one quiet line", () => {
    expect(billingHealthLines(well, true, NOW)).toEqual({ quiet: true, lines: ["No billing alerts are waiting, and both billing jobs ended well."] });
  });

  it("undelivered alerts are counted in plain words, and a missing alert address is said without any address", () => {
    const r = billingHealthLines({ ...well, undelivered: 3 }, false, NOW);
    expect(r.quiet).toBe(false);
    expect(r.lines.slice(0, 2)).toEqual([
      "3 billing alerts have not been sent.",
      "The alert address or the email key is not set, so billing alerts cannot be emailed. Set them in hosting.",
    ]);
    expect(billingHealthLines({ ...well, undelivered: 1 }, true, NOW).lines[0]).toBe("1 billing alert has not been sent.");
  });

  it("a missing alert address is not quiet even with nothing waiting", () => {
    const r = billingHealthLines(well, false, NOW);
    expect(r.quiet).toBe(false);
    expect(r.lines[0]).toMatch(/not set/);
  });

  it("each job says when it ran and how it ended: well, with problems, never, or stopped", () => {
    const r = billingHealthLines(
      { ...well, billing_job: { last_run_at: "2026-12-13T09:05:00.000Z", last_result: "errors:2" }, reconcile_job: null },
      true,
      NOW,
    );
    expect(r.quiet).toBe(false);
    expect(r.lines).toEqual([
      "The billing job last ran Dec 13, 9:05 AM UTC and ended with problems.",
      "The Stripe reconcile job has not run yet.",
    ]);
    const stale = billingHealthLines({ ...well, billing_job: ok("2026-12-12T09:05:00.000Z") }, true, NOW);
    expect(stale.lines[0]).toBe("The billing job last ran Dec 12, 9:05 AM UTC. It should run every 15 minutes, so it may have stopped.");
    expect(stale.lines[1]).toBe("The Stripe reconcile job last ran Dec 13, 8:37 AM UTC and ended well.");
  });

  it("a reconcile heartbeat of partial (a mail failed) is not well", () => {
    const r = billingHealthLines({ ...well, reconcile_job: { last_run_at: "2026-12-13T08:37:00.000Z", last_result: "partial" } }, true, NOW);
    expect(r.quiet).toBe(false);
    expect(r.lines[1]).toBe("The Stripe reconcile job last ran Dec 13, 8:37 AM UTC and ended with problems.");
  });
});
