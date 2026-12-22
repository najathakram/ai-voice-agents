import { describe, expect, it } from "vitest";
import { setupView, type SetupCalendar } from "@/modules/setup/steps";

const plan = { setupCents: 59900, monthlyCents: 29900, allowanceMinutes: 1000 };
const pay = (v: ReturnType<typeof setupView>) => v.steps[4]!;

describe("setupView", () => {
  it("has the intro and the five steps in order, none done when nothing is known", () => {
    const v = setupView({ billingState: "none", role: "owner", plan });
    expect(v.intro).toBe("Set up oiee in five steps. You pay nothing until you go live.");
    expect(v.steps.map((s) => s.title)).toEqual(["Your business", "What callers hear", "Your calendar", "Your oiee number", "Go live"]);
    expect(v.steps.map((s) => s.done)).toEqual([false, false, false, false, false]);
  });

  // X9: a step is done only when a fact says so, whatever the order.
  it("progress facts mark steps 1, 2 and 4 done, one by one", () => {
    const done = (progress: { hours: boolean; published: boolean; number: boolean }) => setupView({ billingState: "none", role: "owner", plan, progress }).steps.map((s) => s.done);
    expect(done({ hours: true, published: false, number: false })).toEqual([true, false, false, false, false]);
    expect(done({ hours: false, published: true, number: false })).toEqual([false, true, false, false, false]);
    expect(done({ hours: false, published: false, number: true })).toEqual([false, false, false, true, false]);
  });

  it("a connected calendar marks step 3 done; an error or no connection does not", () => {
    const base = { configured: true, staffId: "s-1" };
    const done = (connection: SetupCalendar["connection"]) =>
      setupView({ billingState: "none", role: "owner", plan, calendar: { ...base, connection } }).steps[2]!.done;
    expect(done({ status: "connected", accountEmail: "a@b.test", lastErrorCode: null })).toBe(true);
    expect(done({ status: "error", accountEmail: null, lastErrorCode: "missing_scope" })).toBe(false);
    expect(done(null)).toBe(false);
  });

  it("Go live is done once paid (including grace with a recorded first payment), never for none, trial or a failed first charge", () => {
    const done = (billingState: Parameters<typeof setupView>[0]["billingState"], firstPaymentRecorded: boolean) => pay(setupView({ billingState, role: "owner", plan, firstPaymentRecorded })).done;
    expect([done("active", true), done("ending", true), done("grace", true), done("collection_paused", true)]).toEqual([true, true, true, true]);
    expect([done("none", false), done("trial", false), done("grace", false), done("lapsed", false)]).toEqual([false, false, false, false]);
  });

  it("active or ending with no payment on record and no trial: says so, never thanks for a payment", () => {
    const body = "We don't see a current payment for your business. If you just paid, refresh this page in a few minutes. If you had a refund or have a question, write to hello@oiee.io.";
    for (const billingState of ["active", "ending"] as const) {
      for (const role of ["owner", "manager"] as const) {
        const step = pay(setupView({ billingState, role, plan: { ...plan, trialDays: 0 }, firstPaymentRecorded: false }));
        expect(step.body).toBe(body);
        expect(step.links).toEqual(role === "owner" ? [{ label: "Billing", href: "/billing" }] : []);
        expect([step.done, step.agreement]).toEqual([false, false]);
      }
      expect(pay(setupView({ billingState, role: "owner", plan, firstPaymentRecorded: true })).body).toContain("Thank you, we have your payment.");
      expect(pay(setupView({ billingState, role: "owner", plan: { ...plan, trialDays: 14 }, firstPaymentRecorded: false })).body).toContain("Your trial is running");
    }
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

  // Paid at least once: active, ending (countsAsPaying), and grace and collection_paused WITH a recorded first payment.
  it.each(["active", "ending", "grace", "collection_paused"] as const)("%s (paid at least once) shows the paid text and no Pay link", (billingState) => {
    for (const role of ["owner", "manager"] as const) {
      const s = pay(setupView({ billingState, role, plan, firstPaymentRecorded: true }));
      expect(s.body).toContain("Thank you, we have your payment.");
      expect(s.agreement).toBe(false);
      expect(s.links.map((l) => l.href)).toEqual(["/settings/receptionist", "/settings/forwarding"]);
      expect(s.links.some((l) => l.href === "/billing")).toBe(false);
    }
  });

  it.each(["grace", "collection_paused"] as const)("%s with no first payment shows the failed-charge text and the Billing link, never the paid text", (billingState) => {
    const s = pay(setupView({ billingState, role: "owner", plan, firstPaymentRecorded: false }));
    expect(s.body).not.toContain("Thank you");
    expect(s.body).toContain("did not go through");
    expect(s.links).toEqual([{ label: "Update your card", href: "/billing" }]);
  });

  it.each(["active", "ending"] as const)("[Q99] %s with no first payment recorded and trials on (a trial just ended) never shows the paid text", (billingState) => {
    const s = pay(setupView({ billingState, role: "owner", plan: { ...plan, trialDays: 7 }, firstPaymentRecorded: false }));
    expect(s.body).not.toContain("Thank you");
    expect(s.body).toContain("nothing has been charged yet");
    expect(s.links).toEqual([{ label: "Cancel or manage", href: "/billing" }]);
  });

  it.each(["active", "ending"] as const)("[Q99] %s with no payment row yet and trial_days 0 says no current payment, never the trial text", (billingState) => {
    for (const p of [plan, { ...plan, trialDays: 0 }]) {
      const s = pay(setupView({ billingState, role: "owner", plan: p, firstPaymentRecorded: false }));
      expect(s.body).toContain("We don't see a current payment");
      expect(s.body).not.toContain("trial");
    }
  });

  it("manager and staff get no Billing link in the trial and failed-charge texts (Billing is owner only)", () => {
    for (const role of ["manager", "staff"] as const) {
      for (const billingState of ["trial", "grace"] as const) {
        const s = pay(setupView({ billingState, role, plan, firstPaymentRecorded: false }));
        expect(s.links, `${role}/${billingState}`).toEqual([]);
        expect(s.body).toContain("Only an owner");
      }
    }
  });

  it("a trial owner sees the trial text and the Billing link to cancel, not the pay text", () => {
    for (const role of ["owner", "manager"] as const) {
      const s = pay(setupView({ billingState: "trial", role, plan }));
      expect(s.body).not.toContain("Thank you");
      expect(s.body).not.toContain("pay $898");
      expect(s.body).toContain("trial");
    }
    expect(pay(setupView({ billingState: "trial", role: "owner", plan })).links).toEqual([{ label: "Cancel or manage", href: "/billing" }]);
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

describe("Your calendar: done when anyone in the business has connected", () => {
  const base = { configured: true, connection: null, anyConnected: true };
  const step = (role: "owner" | "manager", calendar: SetupCalendar) => setupView({ billingState: "none", role, plan, calendar }).steps[2]!;

  it.each([null, "s-1"])("a manager (staff id %s) sees it done and is not told to ask an owner", (staffId) => {
    const s = step("manager", { ...base, staffId });
    expect(s.done).toBe(true);
    expect(s.body).toBe("Google Calendar is connected.");
    expect(s.connect).toBeUndefined();
  });

  it("an owner who has not connected their own keeps the prompt to", () => {
    const withPerson = step("owner", { ...base, staffId: "s-1" });
    expect(withPerson.done).toBe(true);
    expect(withPerson.connect).toEqual({ staffId: "s-1", label: "Connect Google Calendar" });
    expect(step("owner", { ...base, staffId: null }).body).toBe("Add yourself as a person in Scheduling, then connect your calendar here.");
  });

  it("with nobody connected a manager is still told to ask an owner", () => {
    const s = step("manager", { ...base, staffId: "s-1", anyConnected: false });
    expect([s.done, s.body]).toEqual([false, "Ask an owner to connect Google Calendar."]);
  });
});
