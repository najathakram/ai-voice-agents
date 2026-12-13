/** D01 (S9): the release check's reads against the LOCAL stack. Read-only: it never writes billing_plans or heartbeats. */
import { describe, expect, it } from "vitest";
import { gather, JOB_INTERVALS } from "../../scripts/release-check.mjs";
import { serviceClient } from "../support/local-db";

describe("release-check gather", () => {
  it("reads the seeded plan, the alerts, both heartbeat scopes and the two board facts", async () => {
    const facts = await gather(serviceClient(), process.cwd());
    expect(facts.plans.filter((p) => p.active)).toEqual([expect.objectContaining({ code: "standard", refund_mode: "approve", overage_mode: "off" })]);
    expect(facts.undelivered).toEqual(expect.any(Object));
    expect(Object.keys(facts.heartbeats).sort()).toEqual(Object.keys(JOB_INTERVALS).sort());
    // Turns into "billing rows > 0" once every billing row is verified.
    expect(facts.unverifiedBilling).toBeGreaterThan(0);
    expect(facts.s5f3).toMatch(/^[A-Z_]+/);
  });
});
