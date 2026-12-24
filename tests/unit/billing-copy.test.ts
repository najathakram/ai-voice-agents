import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  OWNER_COPY_KEYS,
  alertsLine,
  billingActionError,
  formatDay,
  meterLine,
  minuteDefinition,
  overageItemDescription,
  overageLine,
  planTerms,
  refundCopy,
  resetLine,
  roundingRule,
  stateCopy,
  type RefundCopyInput,
} from "@/modules/billing/copy";
import { formatCents } from "@/modules/billing/money";
import { REFUND_STATES, type BillingState } from "@/modules/billing/types";

// Typed as a record so a new state added to BillingState fails the build here until its wording is tested.
const STATE_TABLE: Record<BillingState, true> = {
  none: true, incomplete: true, trial: true, active: true, collection_paused: true, ending: true, grace: true, lapsed: true,
};
const BILLING_STATES = Object.keys(STATE_TABLE) as BillingState[];

const TZ = "America/New_York";
// Test-only figures. The real ones come from the billing_plans row and the recorded invoice.
const base: RefundCopyInput = {
  state: "eligible",
  timeZone: TZ,
  now: new Date("2026-12-10T00:00:00.000Z"),
  windowEndsAt: "2026-12-15T15:00:00.000Z",
  setupFeeCents: 29_950,
  refundCents: 31_450,
  firstCallAt: "2026-12-08T15:00:00.000Z",
  movedAt: "2026-12-20T15:00:00.000Z",
  cancelAfterRefund: false,
  supportContact: null,
};
const copy = (state: RefundCopyInput["state"], over: Partial<RefundCopyInput> = {}) => refundCopy({ ...base, state, ...over });
const text = (c: ReturnType<typeof refundCopy>) => (c ? `${c.summary} ${c.detail ?? ""}` : "");

const everySentence = (): string[] => {
  const plan = { allowanceMinutes: 1000, monthlyCents: 12_300, overageCentsPerMinute: 10, overageMode: "review" as const };
  const out: string[] = [
    minuteDefinition(),
    roundingRule("period_ceil"),
    roundingRule("per_call_ceil"),
    alertsLine([80, 100]) ?? "",
    planTerms(plan),
    planTerms({ ...plan, overageMode: "off" }),
    overageLine(plan, 3) ?? "",
    overageLine({ overageMode: "off" }, 1) ?? "",
    meterLine(10, 1000),
    resetLine("2027-01-01T00:00:00Z", TZ),
    overageItemDescription({ overageMinutes: 2, periodStartIso: "2026-12-01T00:00:00Z", periodEndIso: "2026-12-31T00:00:00Z" }),
    ...["not_configured", "price_mismatch", "already_subscribed", "no_customer", "forbidden", "x"].map(billingActionError),
  ];
  for (const state of BILLING_STATES) {
    const c = stateCopy({ state, timeZone: TZ, periodEndIso: "2027-01-01T00:00:00Z", graceEndIso: "2026-12-28T00:00:00Z", monthlyCents: 12_300, setupCents: 45_600 });
    out.push(c.title, c.body);
  }
  for (const state of REFUND_STATES) out.push(text(copy(state)));
  out.push(text(copy("canceled", { supportContact: "help@example.test" })));
  return out;
};

describe("refund wording by state (Q51 words)", () => {
  const review = (day = formatDay(base.windowEndsAt, TZ)) =>
    `Your 14 days ended on ${day}. A person is checking your setup fee refund. We will email you the result. `;

  it("proposed, approved and failed read the same: a person is checking, no amount, no refund date", () => {
    const sentences = (["proposed", "approved", "failed"] as const).map((s) => text(copy(s)));
    expect(new Set(sentences).size).toBe(1);
    expect(sentences[0]).toBe(review());
  });

  it("no state before submitted shows a dollar figure", () => {
    for (const state of ["eligible", "proposed", "approved", "failed", "held", "canceled", "ended_live"] as const) {
      expect(text(copy(state))).not.toMatch(/\$|\d+\.\d\d/);
    }
  });

  it("submitted and succeeded show the recorded amount, and succeeded the date", () => {
    expect(text(copy("submitted"))).toBe(`We sent a ${formatCents(31_450)} refund on ${formatDay(base.movedAt!, TZ)}. Your bank shows it when it clears. `);
    const done = copy("succeeded")!;
    expect(done.summary).toBe(`We refunded your ${formatCents(31_450)} setup fee on ${formatDay(base.movedAt!, TZ)}.`);
    expect(done.detail).toContain("Your monthly plan keeps running.");
  });

  it("the amount is the one passed in, so a different recorded amount changes the text", () => {
    expect(copy("succeeded", { refundCents: 100 })!.summary).toContain("$1.00");
  });

  it("after a refund that cancels the plan, it does not say the plan keeps running", () => {
    expect(copy("succeeded", { cancelAfterRefund: true })!.detail).not.toContain("keeps running");
  });

  it("eligible: a refund in full by the window end, no figure, and a real call before payment counts", () => {
    expect(copy("eligible")!.summary).toBe(`If we do not answer a real customer call for you by ${formatDay(base.windowEndsAt, TZ)}, we refund your setup fee in full.`);
    expect(copy("eligible", { setupFeeCents: null })!.summary).toBe(copy("eligible")!.summary);
    expect(copy("eligible")!.detail).toBe(
      "Test calls from you or your team do not count. A real customer call before you paid does count. A person checks before we decide.",
    );
  });

  it("eligible with the window already over reads like a review, never 'by {past date}' (the job has not run yet)", () => {
    expect(text(copy("eligible", { now: new Date("2026-12-15T15:00:00.000Z") }))).toBe(review());
    expect(text(copy("eligible", { now: new Date("2026-12-15T14:59:59.999Z") }))).toContain("If we do not answer a real customer call for you by");
  });

  it("ended_live names the call date and how to ask for a second look, and never claims a date it does not have", () => {
    const c = copy("ended_live", { supportContact: "help@example.test" })!;
    expect(c.summary).toBe(`We answered a real customer call for you on ${formatDay(base.firstCallAt!, TZ)}, so the setup fee refund no longer applies.`);
    expect(c.detail).toBe("Was it a test call? Contact us at help@example.test and we will check again.");
    expect(copy("ended_live", { firstCallAt: null })!.summary).not.toMatch(/ on |undefined|null/);
    expect(copy("ended_live")!.detail).toBe("Was it a test call? Contact us and we will check again.");
  });

  it("a closed refund says it was closed and sent no new refund, never 'not approved', with or without a contact", () => {
    expect(copy("canceled")!.summary).toBe("We closed your setup fee refund and did not send a new refund.");
    expect(copy("canceled")!.detail).toBe("Questions? Contact us.");
    expect(copy("canceled", { supportContact: "help@example.test" })!.detail).toBe("Questions? Contact us at help@example.test.");
    for (const state of REFUND_STATES) expect(text(copy(state)), state).not.toMatch(/not approved/i);
  });

  it("a held refund says a person is checking and promises the result by email", () => {
    expect(text(copy("held"))).toBe("Our team needs to check your setup fee refund. You do not need to do anything. We will email you the result. ");
  });

  it("held because no setup line was found and nothing is recorded to refund: no refund is mentioned", () => {
    expect(text(copy("held", { holdReason: "setup_line_missing", refundCents: 0 }))).toBe("Our team is checking your setup fee. You don't need to do anything. ");
    for (const over of [{ holdReason: "setup_line_missing", refundCents: 100 }, { holdReason: "setup_mismatch", refundCents: 0 }, { holdReason: null, refundCents: 0 }]) {
      expect(text(copy("held", over)), JSON.stringify(over)).toContain("Our team needs to check your setup fee refund.");
    }
  });

  it("no setup fee paid: nothing to show", () => {
    expect(copy("not_offered")).toBeNull();
  });

  it("every refund state has wording (or is deliberately silent)", () => {
    for (const state of REFUND_STATES) {
      const c = copy(state);
      if (state === "not_offered") expect(c).toBeNull();
      else expect(c?.summary.length ?? 0).toBeGreaterThan(10);
    }
  });
});

describe("plan state wording", () => {
  const input = { timeZone: TZ, periodEndIso: "2027-01-01T15:00:00Z", graceEndIso: "2026-12-28T15:00:00Z", monthlyCents: 12_300, setupCents: 45_600 };
  it("grace names the last day with service, from the grace end it is given", () => {
    const c = stateCopy({ ...input, state: "grace" });
    expect(c.title).toBe("Your last payment did not go through");
    expect(c.body).toBe(`Update your card by ${formatDay(input.graceEndIso, TZ)}.`);
  });
  it("none states the price from the plan row, and drops the setup line when the fee is 0", () => {
    expect(stateCopy({ ...input, state: "none" }).body).toBe(
      "Your plan is $123.00 a month plus a one time $456.00 setup fee. Setup fee refunded in full if we do not answer a real customer call for you within 14 days of payment. If we already answered one before you pay, the refund does not apply.",
    );
    expect(stateCopy({ ...input, state: "none", setupCents: 0 }).body).toBe("Your plan is $123.00 a month.");
  });
  it("incomplete says the payment did not finish", () => {
    expect(stateCopy({ ...input, state: "incomplete" }).title).toBe("Your payment did not finish");
    expect(stateCopy({ ...input, state: "trial" }).title).toBe("Your trial is running");
    expect(stateCopy({ ...input, state: "trial" }).body).not.toContain("did not finish");
    const ending = stateCopy({ ...input, state: "trial", cancelAtPeriodEnd: true });
    expect(ending.title).toBe("Your trial is ending");
    expect(ending.body).toContain("You will not be charged");
  });
  it("every state has a title and a body", () => {
    for (const state of BILLING_STATES) {
      const c = stateCopy({ ...input, state });
      expect(c.title.length).toBeGreaterThan(3);
      expect(c.body.length).toBeGreaterThan(10);
    }
  });
});

describe("what S5 can truthfully say", () => {
  const input = { timeZone: TZ, periodEndIso: "2027-01-01T15:00:00Z", graceEndIso: "2026-12-28T15:00:00Z", monthlyCents: 12_300, setupCents: 45_600 };
  it("the minute definition says nothing about test calls: nothing in S5 can tell one apart (review major 6)", () => {
    expect(minuteDefinition()).not.toMatch(/test/i);
    expect(minuteDefinition()).toBe(
      "A minute counts while our receptionist is on a completed call for you, from answer to hang up, including after it transfers a caller to you. Calls before your plan started do not count.",
    );
  });
  it("grace and ending never say the receptionist stops, keeps answering or keeps running: S5 changes no routing (m4)", () => {
    for (const state of ["grace", "ending", "lapsed", "collection_paused"] as const) {
      for (const graceEndIso of [input.graceEndIso, null]) {
        const c = stateCopy({ ...input, graceEndIso, state });
        expect(`${c.title} ${c.body}`, state).not.toMatch(/stops? answering|keeps? answering|keeps? running|switch(ed)? off|turned off/i);
      }
    }
  });
  it("only the states that wait for a person promise an email result; the rest leave the channel to the owner", () => {
    const promises = new Set(["proposed", "approved", "failed", "held"]);
    for (const state of REFUND_STATES) if (!promises.has(state)) expect(text(copy(state)), state).not.toMatch(/e-?mail/i);
  });
  it("grace without an end date still reads whole", () => {
    expect(stateCopy({ ...input, graceEndIso: null, state: "grace" }).body).toBe("Update your card as soon as you can.");
  });
  it("the alerts line never says email: the channel is the owner's choice (m5)", () => {
    expect(alertsLine([80, 100])).not.toMatch(/e-?mail/i);
  });
});

describe("the meter wording", () => {
  it("matches the decision: {used} of {allowance} minutes used this billing period", () => {
    expect(meterLine(812, 1000)).toBe("812 of 1000 minutes used this billing period");
  });
  it("plan terms come from the plan row: extra minutes are not charged while overage is off", () => {
    const plan = { allowanceMinutes: 1000, monthlyCents: 12_300, overageCentsPerMinute: 10, overageMode: "off" as const };
    expect(planTerms(plan)).toContain("not charged");
    expect(planTerms(plan)).not.toContain("$0.10");
    expect(planTerms({ ...plan, overageMode: "auto" })).toBe(
      "Your plan includes 1000 receptionist minutes a month for $123.00. Each extra minute is $0.10.",
    );
  });
  it("the alert line follows the plan's thresholds", () => {
    expect(alertsLine([80, 100])).toBe("We let you know at 80% and 100% of your minutes. Your receptionist keeps answering after 100%.");
    expect(alertsLine([50, 90, 100])).toBe("We let you know at 50%, 90% and 100% of your minutes. Your receptionist keeps answering after 100%.");
    expect(alertsLine([])).toBeNull();
  });
  it("the rounding sentence follows the plan's rounding", () => {
    expect(roundingRule("period_ceil")).toContain("whole month");
    expect(roundingRule("per_call_ceil")).toContain("each call");
  });
});

describe("house rules for shipped copy", () => {
  it("no dashes, no 'automatic', no placeholder leaks, in any sentence", () => {
    for (const s of everySentence()) {
      expect(s, s).not.toMatch(/[–—]/);
      expect(s, s).not.toMatch(/automatic/i);
      expect(s, s).not.toMatch(/undefined|null|NaN|\{|\}/);
    }
  });

  it("no hard-coded dollar amount in the copy source (every figure comes in as an argument)", () => {
    const source = readFileSync("src/modules/billing/copy.ts", "utf8");
    expect(source).not.toMatch(/\$\d/);
    expect(source).not.toMatch(/[–—]/);
  });

  it("every `// OWNER <key>` marker is listed, and every listed key has a marker", () => {
    const source = readFileSync("src/modules/billing/copy.ts", "utf8");
    const marked = [...source.matchAll(/^\/\/ OWNER (\w+)$/gm)].map((m) => m[1]!).sort();
    expect([...OWNER_COPY_KEYS].sort()).toEqual(marked);
    // And the marker sits right above a function of that name.
    for (const key of marked) expect(source).toMatch(new RegExp(`// OWNER ${key}\\n(export )?function ${key}\\(`));
  });

  it("the product name is oiee where a name appears", () => {
    expect(overageItemDescription({ overageMinutes: 1, periodStartIso: "2026-12-01T00:00:00Z", periodEndIso: "2026-12-31T00:00:00Z" })).toMatch(/^oiee /);
  });
});
