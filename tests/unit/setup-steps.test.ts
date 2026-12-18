import { describe, expect, it } from "vitest";
import { setupView } from "@/modules/setup/steps";

const plan = { setupCents: 59900, monthlyCents: 29900, allowanceMinutes: 1000 };
const pay = (v: ReturnType<typeof setupView>) => v.steps[4]!;

describe("setupView", () => {
  it("has the intro and the five steps in order, with no done marks", () => {
    const v = setupView({ billingState: "none", role: "owner", plan });
    expect(v.intro).toBe("Set up oiee in five steps. You pay nothing until you go live.");
    expect(v.steps.map((s) => s.title)).toEqual(["Your business", "What callers hear", "Your calendar", "Your oiee number", "Go live"]);
    expect(v.steps.some((s) => "done" in s)).toBe(false);
  });

  it("steps 1-3 link to the settings pages", () => {
    const v = setupView({ billingState: "none", role: "owner", plan });
    expect(v.steps[0]!.links.map((l) => l.href)).toEqual(["/settings/business", "/settings/scheduling"]);
    expect(v.steps[1]!.links.map((l) => l.href)).toEqual(["/settings/receptionist"]);
    expect(v.steps[3]!.links.map((l) => l.href)).toEqual(["/settings/forwarding"]);
  });

  it("none + owner: price from the plan, the agreement line, and a Go live link to /billing", () => {
    const s = pay(setupView({ billingState: "none", role: "owner", plan }));
    expect(s.body).toBe("When you're ready, pay $898. That's the $599 one-time setup and your first $299 month with 1,000 minutes.");
    expect(s.agreement).toBe(true);
    expect(s.links).toEqual([{ label: "Go live", href: "/billing" }]);
  });

  it("none + manager or staff: 'Only an owner can pay.' and no link", () => {
    for (const role of ["manager", "staff"] as const) {
      const s = pay(setupView({ billingState: "none", role, plan }));
      expect(s.body).toBe("Only an owner can pay.");
      expect(s.agreement).toBe(false);
      expect(s.links).toEqual([]);
    }
  });

  // Paid at least once: active, ending (countsAsPaying), and grace and collection_paused (first payment made).
  it.each(["active", "ending", "grace", "collection_paused"] as const)("%s (paid at least once) shows the paid text and no Pay link", (billingState) => {
    for (const role of ["owner", "manager"] as const) {
      const s = pay(setupView({ billingState, role, plan }));
      expect(s.body).toContain("Thank you, we have your payment.");
      expect(s.agreement).toBe(false);
      expect(s.links.map((l) => l.href)).toEqual(["/settings/receptionist", "/settings/forwarding"]);
      expect(s.links.some((l) => l.href === "/billing")).toBe(false);
    }
  });

  it.each(["incomplete"] as const)("%s (not paying) shows the same text as none, for each role", (billingState) => {
    for (const role of ["owner", "manager", "staff"] as const) {
      expect(pay(setupView({ billingState, role, plan }))).toEqual(pay(setupView({ billingState: "none", role, plan })));
    }
    expect(pay(setupView({ billingState, role: "owner", plan })).body).not.toContain("Thank you");
  });

  it("lapsed: the owner is sent to Billing with no amount named (checkout may drop the setup fee); others as none", () => {
    const s = pay(setupView({ billingState: "lapsed", role: "owner", plan }));
    expect(s.body).toBe("Your payments stopped. Billing shows how to start again.");
    expect(s.links.map((l) => l.href)).toEqual(["/billing"]);
    for (const role of ["manager", "staff"] as const) {
      expect(pay(setupView({ billingState: "lapsed", role, plan }))).toEqual(pay(setupView({ billingState: "none", role, plan })));
    }
  });

  it("a $0 setup fee is not named: the owner is told the monthly price only", () => {
    const s = pay(setupView({ billingState: "none", role: "owner", plan: { ...plan, setupCents: 0 } }));
    expect(s.body).toBe("When you're ready, pay $299. That's your first $299 month with 1,000 minutes.");
    expect(s.body).not.toContain("$0");
  });
});
