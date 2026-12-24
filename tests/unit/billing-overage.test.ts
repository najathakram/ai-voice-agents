import { describe, expect, it } from "vitest";
import { StripeApiError, type StripeInvoice, type StripeInvoiceItem } from "@/integrations/stripe/billing";
import { createStrictStripeFake } from "@/integrations/stripe/fake";
import { createRecordingNotifier } from "@/modules/billing/notifier";
import {
  closeDuePeriods,
  createOverageItems,
  emptyOverageSummary,
  followOverageInvoices,
  runOverage,
  sweepEndedSubscriptions,
  type OverageDeps,
  type OveragePeriod,
  type OverageStore,
} from "@/modules/billing/overage";
import { parsePlanRow } from "@/modules/billing/plan";
import type { OverageState } from "@/modules/billing/types";

// Test-only figures. The real ones live in the billing_plans row.
function plan(overrides: Record<string, unknown> = {}) {
  return parsePlanRow({
    code: "test_plan",
    currency: "usd",
    monthly_price_id: "price_monthly1",
    setup_price_id: "price_setup1",
    portal_configuration_id: null,
    monthly_cents: 12_300,
    setup_cents: 45_600,
    allowance_minutes: 100,
    overage_cents_per_minute: 10,
    alert_thresholds: [80, 100],
    grace_days: 7,
    rounding: "period_ceil",
    min_real_call_seconds: 10,
    refund_window_hours: 336,
    settle_hours: 2,
    refund_mode: "approve",
    auto_approve_after_hours: 72,
    overage_mode: "auto",
    cancel_after_refund: false,
    second_setup_fee: false,
    excluded_dispositions: [],
    ...overrides,
  });
}

const T1 = "11111111-1111-4111-8111-111111111111";
const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const P2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NOW = new Date("2027-01-05T12:00:00Z");

function period(over: Partial<OveragePeriod> = {}): OveragePeriod {
  return {
    id: P1,
    tenantId: T1,
    periodStart: "2026-12-01T00:00:00Z",
    periodEnd: "2026-12-31T00:00:00Z",
    usedSeconds: 6_061, // 102 minutes against a 100 minute allowance: 2 over, 20 cents
    allowanceMinutes: 100,
    overageCentsPerMinute: 10,
    overageMinutes: null,
    overageCents: null,
    overageState: "open",
    stripeInvoiceItemId: null,
    stripeInvoiceId: null,
    stripeCustomerId: "cus_one",
    stripeSubscriptionId: "sub_one",
    subscriptionStatus: "active",
    ...over,
  };
}

/** An in-memory store with the same compare-and-set behaviour as the SQL transitions. */
function makeStore(periods: OveragePeriod[], opts: { failTransitionOnce?: boolean; mode?: "off" | "review" | "auto" } = {}) {
  const closes: Array<{ periodId: string; minutes: number; cents: number; next: string }> = [];
  const sentNext: unknown[] = [];
  const transitions: Array<{ periodId: string; from: OverageState; to: OverageState; ids?: unknown }> = [];
  let failNext = opts.failTransitionOnce ?? false;
  const store: OverageStore = {
    listClosable: async () => periods.filter((p) => p.overageState === "open"),
    listInStates: async (states) => periods.filter((p) => states.includes(p.overageState)),
    // The SQL's rule, in memory: nothing to charge or the switch off -> not_charged; review -> awaiting_approval; auto ->
    // billing, except a finished subscription goes to a person. The mode is the PERIOD's plan, not the one the job holds.
    closePeriod: async (_t, periodId, minutes, cents, ...extra) => {
      sentNext.push(...extra);
      const p = periods.find((x) => x.id === periodId);
      if (!p || p.overageState !== "open") return { closed: false, state: null };
      const mode = opts.mode ?? "auto";
      const terminal = p.subscriptionStatus !== null && ["canceled", "incomplete_expired"].includes(p.subscriptionStatus);
      const next: OverageState =
        cents <= 0 || mode === "off" ? "not_charged" : mode === "review" || terminal ? "awaiting_approval" : "billing";
      closes.push({ periodId, minutes, cents, next });
      p.overageMinutes = minutes;
      p.overageCents = cents;
      p.overageState = next;
      return { closed: true, state: next };
    },
    transition: async (periodId, from, to, ids) => {
      if (failNext) {
        failNext = false;
        throw new Error("crash after the Stripe call");
      }
      const p = periods.find((x) => x.id === periodId);
      if (!p || p.overageState !== from) return false;
      transitions.push({ periodId, from, to, ids });
      p.overageState = to;
      if (ids?.invoiceItemId) p.stripeInvoiceItemId = ids.invoiceItemId;
      if (ids?.invoiceId) p.stripeInvoiceId = ids.invoiceId;
      return true;
    },
  };
  return { store, closes, transitions, periods, sentNext };
}

function item(over: Partial<StripeInvoiceItem> = {}): StripeInvoiceItem {
  return { id: "ii_one", customerId: "cus_one", amountCents: 20, currency: "usd", invoiceId: null, metadata: { period_id: P1 }, ...over };
}
function invoice(status: string): StripeInvoice {
  return {
    id: "in_one", customerId: "cus_one", subscriptionId: "sub_one", status, billingReason: "subscription_cycle", currency: "usd",
    amountPaidCents: 0, paidAt: null, lines: [], payments: null,
  };
}

function deps(
  store: OverageStore,
  stripe: OverageDeps["stripe"],
  planOver: Record<string, unknown> = {},
): OverageDeps & { notifier: ReturnType<typeof createRecordingNotifier> } {
  return { store, stripe, plan: plan(planOver), notifier: createRecordingNotifier(), now: NOW };
}

describe("closing a period acts on overage_mode", () => {
  it.each([
    ["off", "not_charged"],
    ["review", "awaiting_approval"],
    ["auto", "billing"],
  ] as const)("%s closes into %s with the figures from money.ts", async (mode, expected) => {
    const s = makeStore([period()], { mode });
    const summary = emptyOverageSummary();
    await closeDuePeriods(deps(s.store, null, { overage_mode: mode }), summary);
    expect(s.closes).toEqual([{ periodId: P1, minutes: 2, cents: 20, next: expected }]);
    expect(summary.closed).toBe(1);
    // The summary follows the state the SQL answered, one counter per state.
    expect([summary.notCharged, summary.awaitingApproval, summary.billing]).toEqual(
      [expected === "not_charged" ? 1 : 0, expected === "awaiting_approval" ? 1 : 0, expected === "billing" ? 1 : 0],
    );
  });

  it("sends no target state and no settle time: the period's own plan decides, so a plan switch never sticks a period (m1)", async () => {
    const s = makeStore([period()], { mode: "review" });
    // The job holds a plan whose mode is auto and whose settle time is huge; the period's plan said review.
    const summary = emptyOverageSummary();
    await closeDuePeriods(deps(s.store, null, { overage_mode: "auto", settle_hours: 9999 }), summary);
    expect(s.sentNext).toEqual([]);
    expect(s.closes[0]?.next).toBe("awaiting_approval");
    expect(summary.awaitingApproval).toBe(1);
    expect(summary.billing).toBe(0);
  });

  it("a period that has not settled is asked again next run: not counted, not an error", async () => {
    const s = makeStore([period()]);
    s.store.closePeriod = async () => ({ closed: false, state: null });
    const summary = emptyOverageSummary();
    await closeDuePeriods(deps(s.store, null), summary);
    expect(summary.closed).toBe(0);
    expect(summary.errors).toBe(0);
  });

  it("uses the allowance and rate snapshotted on the period, not today's plan row", async () => {
    const s = makeStore([period({ allowanceMinutes: 100, overageCentsPerMinute: 10 })]);
    await closeDuePeriods(deps(s.store, null, { allowance_minutes: 5000, overage_cents_per_minute: 99 }), emptyOverageSummary());
    expect(s.closes[0]).toMatchObject({ minutes: 2, cents: 20 });
  });

  it("overage is never below zero: under the allowance closes at 0 and is not charged, even in auto", async () => {
    const s = makeStore([period({ usedSeconds: 3_000 })]);
    await closeDuePeriods(deps(s.store, null), emptyOverageSummary());
    expect(s.closes).toEqual([{ periodId: P1, minutes: 0, cents: 0, next: "not_charged" }]);
  });

  it("a period whose adjustments made the total negative closes at 0", async () => {
    const s = makeStore([period({ usedSeconds: -500 })]);
    await closeDuePeriods(deps(s.store, null), emptyOverageSummary());
    expect(s.closes).toEqual([{ periodId: P1, minutes: 0, cents: 0, next: "not_charged" }]);
  });

  it("per-minute rounding: 6,000 seconds is exactly 100 minutes, 0 over; 6,001 is 101, 1 over", async () => {
    const a = makeStore([period({ usedSeconds: 6_000 })]);
    await closeDuePeriods(deps(a.store, null), emptyOverageSummary());
    expect(a.closes[0]).toMatchObject({ minutes: 0, cents: 0 });
    const b = makeStore([period({ usedSeconds: 6_001 })]);
    await closeDuePeriods(deps(b.store, null), emptyOverageSummary());
    expect(b.closes[0]).toMatchObject({ minutes: 1, cents: 10 });
  });

  it("a finished subscription is never charged automatically: auto becomes awaiting_approval", async () => {
    const s = makeStore([period({ subscriptionStatus: "canceled" })]);
    await closeDuePeriods(deps(s.store, null), emptyOverageSummary());
    expect(s.closes[0]?.next).toBe("awaiting_approval");
  });

  it("closing needs no Stripe", async () => {
    const s = makeStore([period()]);
    const out = await runOverage(deps(s.store, null));
    expect(out.closed).toBe(1);
    expect(out.skippedNoStripe).toBe(true);
  });
});

describe("creating the one invoice item", () => {
  it("auto: one item keyed overage:<period id> with the same id in metadata, then the ids are recorded", async () => {
    const s = makeStore([period({ overageState: "billing", overageMinutes: 2, overageCents: 20 })]);
    const fake = createStrictStripeFake({
      invoiceItems: { list: async () => [], create: async () => item({ id: "ii_new" }) },
    });
    const summary = emptyOverageSummary();
    await createOverageItems(deps(s.store, fake.stripe), summary);
    expect(fake.callsOf("invoiceItems.create")).toHaveLength(1);
    const [params, key] = fake.callsOf("invoiceItems.create")[0]!.args as [Record<string, unknown>, { idempotencyKey: string }];
    expect(key).toEqual({ idempotencyKey: `overage:${P1}` });
    expect(params).toMatchObject({
      customerId: "cus_one",
      subscriptionId: "sub_one",
      amountCents: 20,
      currency: "usd",
      metadata: { period_id: P1, tenant_id: T1 },
    });
    expect(String(params.description)).not.toMatch(/\$|\d+\.\d\d/);
    expect(s.transitions).toEqual([{ periodId: P1, from: "billing", to: "billing", ids: { invoiceItemId: "ii_new", invoiceId: null } }]);
    expect(summary.itemsCreated).toBe(1);
  });

  it("an existing item with metadata period_id is adopted: create calls 2 -> 1 across a crash and a second run", async () => {
    const s = makeStore([period({ overageState: "billing", overageMinutes: 2, overageCents: 20 })], { failTransitionOnce: true });
    const stripeItems: StripeInvoiceItem[] = [];
    const fake = createStrictStripeFake({
      invoiceItems: {
        list: async () => [...stripeItems],
        create: async (params: { amountCents: number; metadata: Record<string, string> }) => {
          const made = item({ id: "ii_made", amountCents: params.amountCents, metadata: params.metadata });
          stripeItems.push(made);
          return made;
        },
      },
    });
    const d = deps(s.store, fake.stripe);
    const first = emptyOverageSummary();
    await createOverageItems(d, first); // creates, then the database write "crashes"
    expect(first.errors).toBe(1);
    const second = emptyOverageSummary();
    await createOverageItems(d, second); // looks first, finds ours, adopts
    expect(fake.callsOf("invoiceItems.create")).toHaveLength(1);
    expect(second.itemsAdopted).toBe(1);
    expect(s.periods[0]?.stripeInvoiceItemId).toBe("ii_made");
  });

  it("an item that already sits on an invoice is still ours: adopted with its invoice id, never created again", async () => {
    const s = makeStore([period({ overageState: "billing", overageMinutes: 2, overageCents: 20 })]);
    const fake = createStrictStripeFake({ invoiceItems: { list: async () => [item({ invoiceId: "in_one" })] } });
    await createOverageItems(deps(s.store, fake.stripe), emptyOverageSummary());
    expect(fake.callsOf("invoiceItems.create")).toHaveLength(0);
    expect(fake.callsOf("invoiceItems.list")[0]?.args[0]).toEqual({ customerId: "cus_one" }); // not "pending only"
    expect(s.transitions[0]?.ids).toEqual({ invoiceItemId: "ii_one", invoiceId: "in_one" });
  });

  it("an adopted item whose amount differs from our ledger goes to a person, not to the customer", async () => {
    const s = makeStore([period({ overageState: "billing", overageMinutes: 2, overageCents: 20 })]);
    const fake = createStrictStripeFake({ invoiceItems: { list: async () => [item({ amountCents: 9_999 })] } });
    const summary = emptyOverageSummary();
    await createOverageItems(deps(s.store, fake.stripe), summary);
    expect(fake.callsOf("invoiceItems.create")).toHaveLength(0);
    expect(s.periods[0]?.overageState).toBe("final_review");
    expect(summary.finalReview).toBe(1);
  });

  it("with overage_mode off nothing is sent to Stripe at all", async () => {
    const s = makeStore([period({ overageState: "billing", overageMinutes: 2, overageCents: 20 })]);
    const fake = createStrictStripeFake();
    await createOverageItems(deps(s.store, fake.stripe, { overage_mode: "off" }), emptyOverageSummary());
    expect(fake.calls).toHaveLength(0);
  });

  it("a period that already has an item id is not created again", async () => {
    const s = makeStore([period({ overageState: "billing", overageCents: 20, stripeInvoiceItemId: "ii_one" })]);
    const fake = createStrictStripeFake();
    await createOverageItems(deps(s.store, fake.stripe), emptyOverageSummary());
    expect(fake.calls).toHaveLength(0);
  });

  it("a Stripe failure on one period is counted and the next period still runs", async () => {
    const s = makeStore([
      period({ overageState: "billing", overageMinutes: 2, overageCents: 20, stripeCustomerId: "cus_bad" }),
      period({ id: P2, overageState: "billing", overageMinutes: 2, overageCents: 20, stripeCustomerId: "cus_ok" }),
    ]);
    const fake = createStrictStripeFake({
      invoiceItems: {
        list: async ({ customerId }: { customerId: string }) => {
          if (customerId === "cus_bad") throw new StripeApiError("rate_limit", 429);
          return [];
        },
        create: async () => item({ id: "ii_two", metadata: { period_id: P2 } }),
      },
    });
    const summary = emptyOverageSummary();
    await createOverageItems(deps(s.store, fake.stripe), summary);
    expect(summary.errors).toBe(1);
    expect(summary.itemsCreated).toBe(1);
  });
});

describe("following the item's invoice", () => {
  const billingPeriod = () => period({ overageState: "billing", overageCents: 20, overageMinutes: 2, stripeInvoiceItemId: "ii_one", stripeInvoiceId: "in_one" });

  it("paid -> billed", async () => {
    const s = makeStore([billingPeriod()]);
    const fake = createStrictStripeFake({ invoices: { retrieve: async () => invoice("paid") } });
    const summary = emptyOverageSummary();
    await followOverageInvoices(deps(s.store, fake.stripe), summary);
    expect(s.periods[0]?.overageState).toBe("billed");
    expect(summary.billed).toBe(1);
  });

  it.each(["void", "uncollectible"])("%s -> void plus an alert", async (status) => {
    const s = makeStore([billingPeriod()]);
    const fake = createStrictStripeFake({ invoices: { retrieve: async () => invoice(status) } });
    const d = deps(s.store, fake.stripe);
    await followOverageInvoices(d, emptyOverageSummary());
    expect(s.periods[0]?.overageState).toBe("void");
    expect(d.notifier.sent).toEqual([
      { kind: "overage_not_billed", tenantId: T1, subjectId: P1, dedupeKey: `overage_not_billed:${P1}` },
    ]);
  });

  it("an alert that fails to save leaves the period in billing, so the next run tells again (Q100)", async () => {
    const s = makeStore([billingPeriod()]);
    const fake = createStrictStripeFake({ invoices: { retrieve: async () => invoice("void") } });
    const d = { ...deps(s.store, fake.stripe), notifier: createRecordingNotifier("not_stored") };
    const summary = emptyOverageSummary();
    await followOverageInvoices(d, summary);
    expect(s.periods[0]?.overageState).toBe("billing");
    expect(summary.errors).toBe(1);
  });

  it.each(["draft", "open"])("a %s invoice waits", async (status) => {
    const s = makeStore([billingPeriod()]);
    const fake = createStrictStripeFake({ invoices: { retrieve: async () => invoice(status) } });
    await followOverageInvoices(deps(s.store, fake.stripe), emptyOverageSummary());
    expect(s.periods[0]?.overageState).toBe("billing");
  });

  it("an item not yet on any invoice waits; once it is on one, the invoice id is recorded", async () => {
    const pending = period({ overageState: "billing", overageCents: 20, stripeInvoiceItemId: "ii_one" });
    const s = makeStore([pending]);
    const fake = createStrictStripeFake({
      invoiceItems: { list: async () => [item()] },
      invoices: { retrieve: async () => invoice("open") },
    });
    await followOverageInvoices(deps(s.store, fake.stripe), emptyOverageSummary());
    expect(s.transitions).toHaveLength(0);
    const attached = makeStore([period({ overageState: "billing", overageCents: 20, stripeInvoiceItemId: "ii_one" })]);
    const fake2 = createStrictStripeFake({
      invoiceItems: { list: async () => [item({ invoiceId: "in_one" })] },
      invoices: { retrieve: async () => invoice("open") },
    });
    await followOverageInvoices(deps(attached.store, fake2.stripe), emptyOverageSummary());
    expect(attached.periods[0]?.stripeInvoiceId).toBe("in_one");
  });

  it("an item that vanished from Stripe unattached goes to a person", async () => {
    const s = makeStore([period({ overageState: "billing", overageCents: 20, stripeInvoiceItemId: "ii_one" })]);
    const fake = createStrictStripeFake({ invoiceItems: { list: async () => [] } });
    await followOverageInvoices(deps(s.store, fake.stripe), emptyOverageSummary());
    expect(s.periods[0]?.overageState).toBe("final_review");
  });
});

describe("a finished subscription", () => {
  it("deletes our unattached pending item and moves the period to final_review", async () => {
    const s = makeStore([period({ overageState: "billing", overageCents: 20, stripeInvoiceItemId: "ii_one", subscriptionStatus: "canceled" })]);
    const fake = createStrictStripeFake({
      invoiceItems: { list: async () => [item(), item({ id: "ii_other", metadata: { period_id: P2 } })], delete: async () => undefined },
    });
    const summary = emptyOverageSummary();
    await sweepEndedSubscriptions(deps(s.store, fake.stripe), summary);
    expect(fake.callsOf("invoiceItems.delete").map((c) => c.args[0])).toEqual(["ii_one"]);
    expect(s.periods[0]?.overageState).toBe("final_review");
  });

  it("an item already on an invoice is left to the invoice", async () => {
    const s = makeStore([period({ overageState: "billing", overageCents: 20, stripeInvoiceItemId: "ii_one", subscriptionStatus: "canceled" })]);
    const fake = createStrictStripeFake({ invoiceItems: { list: async () => [item({ invoiceId: "in_one" })] } });
    await sweepEndedSubscriptions(deps(s.store, fake.stripe), emptyOverageSummary());
    expect(fake.callsOf("invoiceItems.delete")).toHaveLength(0);
    expect(s.periods[0]?.overageState).toBe("billing");
  });

  it("an active subscription is untouched", async () => {
    const s = makeStore([period({ overageState: "awaiting_approval", overageCents: 20 })]);
    const fake = createStrictStripeFake();
    await sweepEndedSubscriptions(deps(s.store, fake.stripe), emptyOverageSummary());
    expect(fake.calls).toHaveLength(0);
    expect(s.periods[0]?.overageState).toBe("awaiting_approval");
  });

  it("a period closed in auto mode on a canceled subscription ends the same run in final_review, with no charge", async () => {
    const s = makeStore([period({ subscriptionStatus: "canceled" })]);
    const fake = createStrictStripeFake({ invoiceItems: { list: async () => [], delete: async () => undefined } });
    const out = await runOverage(deps(s.store, fake.stripe));
    expect(out.finalReview).toBe(1);
    expect(fake.callsOf("invoiceItems.create")).toHaveLength(0);
    expect(s.periods[0]?.overageState).toBe("final_review");
  });
});
