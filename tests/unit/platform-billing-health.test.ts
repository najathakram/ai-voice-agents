import { describe, expect, it } from "vitest";
import { billingHealthLines, parseBillingHealth, type BillingHealth } from "@/modules/platform/billing-health";

const SET = { alerts: true, stripe: true };
const NOW = Date.parse("2026-12-13T09:10:00.000Z");
const ok = (at: string) => ({ last_run_at: at, last_result: "ok" });
const well: BillingHealth = {
  ok: true,
  undelivered: 0,
  refunds_waiting: 0,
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
    expect(billingHealthLines(well, SET, NOW)).toEqual({ quiet: true, lines: ["No billing alerts are waiting, and both billing jobs ended well."] });
  });

  it("undelivered alerts are counted in plain words, and a missing alert address is said without any address", () => {
    const r = billingHealthLines({ ...well, undelivered: 3 }, { ...SET, alerts: false }, NOW);
    expect(r.quiet).toBe(false);
    expect(r.lines.slice(0, 2)).toEqual([
      "3 billing alerts have not been sent.",
      "The alert address, email key or sender address is not set, so billing alerts cannot be emailed. Set them in hosting.",
    ]);
    expect(billingHealthLines({ ...well, undelivered: 1 }, SET, NOW).lines[0]).toBe("1 billing alert has not been sent.");
  });

  it("refunds that need a decision are a line on their own, and never quiet (Q51)", () => {
    const two = billingHealthLines({ ...well, refunds_waiting: 2 }, SET, NOW);
    expect(two.quiet).toBe(false);
    expect(two.lines[0]).toBe("2 refunds need a decision.");
    expect(billingHealthLines({ ...well, refunds_waiting: 1 }, SET, NOW).lines[0]).toBe("1 refund needs a decision.");
  });

  it("a missing alert address is not quiet even with nothing waiting", () => {
    const r = billingHealthLines(well, { ...SET, alerts: false }, NOW);
    expect(r.quiet).toBe(false);
    expect(r.lines[0]).toMatch(/not set/);
  });

  it("with Stripe not set up it is never quiet, even on an older ok heartbeat, and the reason is a line of its own", () => {
    const r = billingHealthLines(well, { ...SET, stripe: false }, NOW);
    expect(r.quiet).toBe(false);
    expect(r.lines[0]).toBe("Stripe is not set up here, so the billing jobs skip their Stripe work. Set the Stripe key in hosting.");
    expect(r.lines).toHaveLength(3);
  });

  it("each job says when it ran and how it ended: well, with problems, never, or stopped", () => {
    const r = billingHealthLines(
      { ...well, billing_job: { last_run_at: "2026-12-13T09:05:00.000Z", last_result: "errors:2" }, reconcile_job: null },
      SET,
      NOW,
    );
    expect(r.quiet).toBe(false);
    expect(r.lines).toEqual([
      "The billing job last ran Dec 13, 9:05 AM UTC and ended with problems.",
      "The Stripe reconcile job has not run yet.",
    ]);
    const stale = billingHealthLines({ ...well, billing_job: ok("2026-12-12T09:05:00.000Z") }, SET, NOW);
    expect(stale.lines[0]).toBe("The billing job last ran Dec 12, 9:05 AM UTC. It should run every 15 minutes, so it may have stopped.");
    expect(stale.lines[1]).toBe("The Stripe reconcile job last ran Dec 13, 8:37 AM UTC and ended well.");
  });

  it("a job that skipped for want of Stripe says so, not that it ended with problems (Q153)", () => {
    const off = (at: string) => ({ last_run_at: at, last_result: "not_configured" });
    const r = billingHealthLines({ ...well, billing_job: off("2026-12-13T09:05:00.000Z"), reconcile_job: off("2026-12-13T08:37:00.000Z") }, SET, NOW);
    expect(r.quiet).toBe(false);
    expect(r.lines).toEqual([
      "The billing job last ran Dec 13, 9:05 AM UTC and skipped its Stripe work because Stripe was not set up.",
      "The Stripe reconcile job last ran Dec 13, 8:37 AM UTC and skipped its Stripe work because Stripe was not set up.",
    ]);
  });

  it("a reconcile heartbeat of partial (a mail failed) is not well", () => {
    const r = billingHealthLines({ ...well, reconcile_job: { last_run_at: "2026-12-13T08:37:00.000Z", last_result: "partial" } }, SET, NOW);
    expect(r.quiet).toBe(false);
    expect(r.lines[1]).toBe("The Stripe reconcile job last ran Dec 13, 8:37 AM UTC and ended with problems.");
  });
});
