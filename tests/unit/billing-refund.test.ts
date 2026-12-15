import { describe, expect, it } from "vitest";
import { StripeApiError, type StripeCharge, type StripeRefund } from "@/integrations/stripe/billing";
import { createStrictStripeFake } from "@/integrations/stripe/fake";
import { createRecordingNotifier } from "@/modules/billing/notifier";
import { parsePlanRow } from "@/modules/billing/plan";
import {
  buildEvidence,
  emptyRefundSummary,
  inWindow,
  refundAlertKeys,
  refundIdempotencyKey,
  runRefundSteps,
  stepAnnounce,
  stepAutoApprove,
  stepEligible,
  stepSubmit,
  type CallFacts,
  type RefundDeps,
  type RefundRow,
  type RefundStore,
  type TransitionArgs,
} from "@/modules/billing/refund";
import type { FirstRealCall, RefundState } from "@/modules/billing/types";

// Test-only figures. The real ones live in the billing_plans row (setup 45,600 here, never refunded as such).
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
    overage_mode: "off",
    cancel_after_refund: false,
    second_setup_fee: false,
    excluded_dispositions: [],
    ...overrides,
  });
}

const T1 = "11111111-1111-4111-8111-111111111111";
const R1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PAID = "2026-12-01T10:00:00.000Z";
const WINDOW_END = "2026-12-15T10:00:00.000Z"; // 336 hours later
const SETTLED = new Date("2026-12-15T12:00:00.001Z"); // window end + 2 h settle, just past
// What the invoice recorded: a setup line after a discount (29,950) plus its tax (1,500). The plan row says 45,600.
const RECORDED = 29_950 + 1_500;

function row(over: Partial<RefundRow> = {}, pay: Partial<RefundRow["payment"]> = {}): RefundRow {
  return {
    id: R1,
    tenantId: T1,
    state: "approved",
    windowEndsAt: WINDOW_END,
    proposedAt: "2026-12-15T12:00:00.000Z",
    decidedAt: null,
    amountCents: RECORDED,
    amountSource: "setup_line",
    holdReason: null,
    stripeRefundId: null,
    updatedAt: "2026-12-16T00:00:00.000Z",
    payment: {
      paymentIntentId: "pi_one",
      chargeId: "ch_one",
      currency: "usd",
      setupLineCents: 29_950,
      setupTaxCents: 1_500,
      amountCapturedCents: 90_000,
      amountRefundedCents: 0,
      paidAt: PAID,
      disputed: false,
      ...pay,
    },
    ...over,
  };
}

function charge(over: Partial<StripeCharge> = {}): StripeCharge {
  return {
    id: "ch_one", amountCents: 90_000, amountCapturedCents: 90_000, amountRefundedCents: 0, currency: "usd",
    disputed: false, paymentIntentId: "pi_one", customerId: "cus_one", ...over,
  };
}
function refund(over: Partial<StripeRefund> = {}): StripeRefund {
  return {
    id: "re_one", status: "pending", amountCents: RECORDED, currency: "usd", chargeId: "ch_one", paymentIntentId: "pi_one",
    metadata: { refund_row_id: R1 }, failureReason: null, ...over,
  };
}

function makeStore(rows: RefundRow[], opts: { seam?: FirstRealCall; facts?: CallFacts } = {}) {
  const transitions: TransitionArgs[] = [];
  const store: RefundStore = {
    listRows: async (states: readonly RefundState[], options?: { updatedSince?: string }) => {
      const hit = rows.filter((r) => states.includes(r.state));
      if (!options?.updatedSince) return hit;
      // Like the database: only rows that moved since, newest first, and a page of 200 at most.
      return hit
        .filter((r) => Date.parse(r.updatedAt) >= Date.parse(options.updatedSince!))
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .slice(0, 200);
    },
    seam: async () => opts.seam ?? "unknown",
    callFacts: async () => opts.facts ?? { completedEver: 0, sample: [] },
    transition: async (a) => {
      const r = rows.find((x) => x.id === a.id);
      if (!r || r.state !== a.from) return false;
      transitions.push(a);
      r.state = a.to;
      if (a.holdReason) r.holdReason = a.holdReason;
      if (a.stripeRefundId) r.stripeRefundId = a.stripeRefundId;
      return true;
    },
  };
  return { store, transitions, rows };
}

function deps(store: RefundStore, stripe: RefundDeps["stripe"], now: Date, planOver: Record<string, unknown> = {}) {
  const notifier = createRecordingNotifier();
  const d: RefundDeps = { store, stripe, plan: plan(planOver), notifier, now };
  return { d, notifier };
}

describe("the window is half open", () => {
  it("a call at exactly window_ends_at is outside the window; one millisecond earlier is inside", () => {
    expect(inWindow(WINDOW_END, PAID, WINDOW_END)).toBe(false);
    expect(inWindow("2026-12-15T09:59:59.999Z", PAID, WINDOW_END)).toBe(true);
  });
  it("a call at exactly paid_at is inside, one millisecond before is not", () => {
    expect(inWindow(PAID, PAID, WINDOW_END)).toBe(true);
    expect(inWindow("2026-12-01T09:59:59.999Z", PAID, WINDOW_END)).toBe(false);
  });
  it("the evidence counts the boundary call as outside and a call before payment as history, not as in the window", () => {
    const facts: CallFacts = {
      completedEver: 3,
      sample: [
        { id: "c1", startedAt: "2026-11-20T10:00:00.000Z", durationSeconds: 120 }, // before payment
        { id: "c2", startedAt: "2026-12-10T10:00:00.000Z", durationSeconds: 5 }, // in the window, too short to be real
        { id: "c3", startedAt: WINDOW_END, durationSeconds: 300 }, // exactly at the end: outside
      ],
    };
    const e = buildEvidence(facts, { paidAt: PAID, windowEndsAt: WINDOW_END, minRealCallSeconds: 10 });
    expect(e).toMatchObject({
      completed_calls_ever: 3,
      first_completed_call_id: "c1",
      completed_calls_before_payment: 1,
      completed_calls_in_window: 1,
      long_calls_in_window: 0,
      first_call_in_window_id: "c2",
      sample_truncated: false,
    });
  });
  it("evidence says when the history was cut short, and holds ids and counts only", () => {
    const facts: CallFacts = { completedEver: 500, sample: [{ id: "c1", startedAt: PAID, durationSeconds: 60 }] };
    const e = buildEvidence(facts, { paidAt: PAID, windowEndsAt: WINDOW_END, minRealCallSeconds: 10 });
    expect(e.sample_truncated).toBe(true);
    expect(JSON.stringify(e)).not.toMatch(/\+1|caller|transcript/);
  });
});

describe("eligible rows", () => {
  it("never end by themselves, even when the seam says live: only a person names the real call (Q51 test 3)", async () => {
    const s = makeStore([row({ state: "eligible" })], { seam: "live" });
    const { d } = deps(s.store, null, new Date("2026-12-05T00:00:00Z"));
    const summary = emptyRefundSummary();
    for (let i = 0; i < 10; i++) await stepEligible(d, summary);
    expect(s.transitions).toHaveLength(0);
    expect(s.rows[0]!.state).toBe("eligible");
  });

  it("stay eligible while the window runs, and until the settle time after it is over", async () => {
    const s = makeStore([row({ state: "eligible" })], { seam: "unknown" });
    const early = deps(s.store, null, new Date("2026-12-10T00:00:00Z"));
    await stepEligible(early.d, emptyRefundSummary());
    const justBefore = deps(s.store, null, new Date("2026-12-15T11:59:59.999Z")); // window end + 2 h - 1 ms
    await stepEligible(justBefore.d, emptyRefundSummary());
    expect(s.transitions).toHaveLength(0);
  });

  it("become proposed after window end plus settle, with evidence from the whole call history", async () => {
    const facts: CallFacts = { completedEver: 1, sample: [{ id: "old", startedAt: "2026-11-01T10:00:00.000Z", durationSeconds: 90 }] };
    const s = makeStore([row({ state: "eligible" })], { seam: "unknown", facts });
    const { d } = deps(s.store, null, SETTLED);
    const summary = emptyRefundSummary();
    await stepEligible(d, summary);
    expect(s.transitions).toHaveLength(1);
    expect(s.transitions[0]).toMatchObject({ from: "eligible", to: "proposed" });
    expect(s.transitions[0]?.evidence).toMatchObject({ completed_calls_ever: 1, completed_calls_before_payment: 1, completed_calls_in_window: 0 });
    expect(summary.proposed).toBe(1);
  });

  it("the settle time comes from the plan row", async () => {
    const s = makeStore([row({ state: "eligible" })]);
    const { d } = deps(s.store, null, SETTLED, { settle_hours: 48 });
    await stepEligible(d, emptyRefundSummary());
    expect(s.transitions).toHaveLength(0);
  });
});

describe("automatic approval", () => {
  const proposed = () => row({ state: "proposed", proposedAt: "2026-12-15T12:00:00.000Z" });
  const later = new Date("2026-12-18T12:00:00.001Z"); // 72 h after proposed_at, just past

  it("unknown never auto-approves in auto mode (the row stays proposed)", async () => {
    const s = makeStore([proposed()], { seam: "unknown" });
    const { d } = deps(s.store, null, later, { refund_mode: "auto" });
    await stepAutoApprove(d, emptyRefundSummary());
    expect(s.transitions).toHaveLength(0);
    expect(s.rows[0]?.state).toBe("proposed");
  });

  it("a live receptionist is a person's call, never an automatic approval", async () => {
    const s = makeStore([proposed()], { seam: "live" });
    const { d } = deps(s.store, null, later, { refund_mode: "auto" });
    await stepAutoApprove(d, emptyRefundSummary());
    expect(s.transitions).toHaveLength(0);
  });

  it("none in auto mode after the wait approves", async () => {
    const s = makeStore([proposed()], { seam: "none" });
    const { d } = deps(s.store, null, later, { refund_mode: "auto" });
    const summary = emptyRefundSummary();
    await stepAutoApprove(d, summary);
    expect(s.transitions.map((t) => [t.from, t.to])).toEqual([["proposed", "approved"]]);
    expect(summary.autoApproved).toBe(1);
  });

  it("none in auto mode before the wait ends does not", async () => {
    const s = makeStore([proposed()], { seam: "none" });
    const { d } = deps(s.store, null, new Date("2026-12-18T11:59:59.999Z"), { refund_mode: "auto" });
    await stepAutoApprove(d, emptyRefundSummary());
    expect(s.transitions).toHaveLength(0);
  });

  it.each(["approve", "dry_run"])("%s mode never approves without a person", async (mode) => {
    const s = makeStore([proposed()], { seam: "none" });
    const { d } = deps(s.store, null, later, { refund_mode: mode });
    await stepAutoApprove(d, emptyRefundSummary());
    expect(s.transitions).toHaveLength(0);
  });
});

describe("submitting an approved refund", () => {
  it("the amount is the recorded setup line after discount plus tax, never the plan's setup fee", async () => {
    const s = makeStore([row()]);
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge() },
      refunds: { list: async () => [], create: async () => refund({ id: "re_new" }) },
    });
    const { d } = deps(s.store, fake.stripe, SETTLED);
    const summary = emptyRefundSummary();
    await stepSubmit(d, summary);
    expect(fake.callsOf("refunds.create")).toHaveLength(1);
    const [params, key] = fake.callsOf("refunds.create")[0]!.args as [Record<string, unknown>, { idempotencyKey: string }];
    expect(params).toEqual({
      paymentIntentId: "pi_one",
      amountCents: RECORDED,
      reason: "requested_by_customer",
      metadata: { refund_row_id: R1, tenant_id: T1 },
    });
    expect(params.amountCents).not.toBe(45_600);
    expect(key).toEqual({ idempotencyKey: `d4:${R1}:0` });
    expect(s.transitions).toEqual([{ id: R1, from: "approved", to: "submitted", stripeRefundId: "re_new" }]);
    expect(summary.submitted).toBe(1);
  });

  it("looks for a refund on the PaymentIntent before creating one", async () => {
    const s = makeStore([row()]);
    const order: string[] = [];
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge() },
      refunds: {
        list: async () => {
          order.push("list");
          return [];
        },
        create: async () => {
          order.push("create");
          return refund();
        },
      },
    });
    await stepSubmit(deps(s.store, fake.stripe, SETTLED).d, emptyRefundSummary());
    expect(order).toEqual(["list", "create"]);
  });

  it("an existing refund with our refund_row_id is adopted: refunds.create calls 2 -> 1 across a crash and a second run", async () => {
    const s = makeStore([row()]);
    const onStripe: StripeRefund[] = [];
    let failRecord = true;
    const store: RefundStore = {
      ...s.store,
      transition: async (a) => {
        if (failRecord) {
          failRecord = false;
          throw new Error("crash after the Stripe call");
        }
        return s.store.transition(a);
      },
    };
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge({ amountRefundedCents: onStripe.length > 0 ? RECORDED : 0 }) },
      refunds: {
        list: async () => [...onStripe],
        create: async (p: { amountCents: number; metadata: Record<string, string> }) => {
          const made = refund({ id: "re_made", amountCents: p.amountCents, metadata: p.metadata });
          onStripe.push(made);
          return made;
        },
      },
    });
    const d = deps(store, fake.stripe, SETTLED).d;
    const first = emptyRefundSummary();
    await stepSubmit(d, first);
    expect(first.errors).toBe(1);
    const second = emptyRefundSummary();
    await stepSubmit(d, second);
    expect(fake.callsOf("refunds.create")).toHaveLength(1);
    expect(second.adopted).toBe(1);
    expect(s.rows[0]).toMatchObject({ state: "submitted", stripeRefundId: "re_made" });
  });

  it("a failed refund with our row id is never adopted: the retry makes a new refund under a new key (review major 2)", async () => {
    // R1 failed (the card was closed), a person approved the row again. Stripe still lists R1 with our metadata.
    const s = makeStore([row()]);
    const onStripe: StripeRefund[] = [refund({ id: "re_r1", status: "failed", failureReason: "expired_or_canceled_card" })];
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge() }, // a failed refund is not counted in amount_refunded
      refunds: {
        list: async () => [...onStripe],
        create: async (p: { amountCents: number; metadata: Record<string, string> }) => {
          const made = refund({ id: "re_r2", status: "pending", amountCents: p.amountCents, metadata: p.metadata });
          onStripe.push(made);
          return made;
        },
      },
    });
    const d = deps(s.store, fake.stripe, SETTLED).d;
    await stepSubmit(d, emptyRefundSummary());
    expect(fake.callsOf("refunds.create")).toHaveLength(1);
    const [, key] = fake.callsOf("refunds.create")[0]!.args as [unknown, { idempotencyKey: string }];
    expect(key.idempotencyKey).toBe(`d4:${R1}:1`);
    expect(key.idempotencyKey).not.toBe(`d4:${R1}:0`);
    expect(s.transitions).toEqual([{ id: R1, from: "approved", to: "submitted", stripeRefundId: "re_r2" }]);
    expect(s.rows[0]?.stripeRefundId).toBe("re_r2");
  });

  it("the key changes after every failure: one more failed or canceled refund, one more number", async () => {
    expect(refundIdempotencyKey(R1, 0)).toBe(`d4:${R1}:0`);
    const s = makeStore([row()]);
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge() },
      refunds: {
        list: async () => [
          refund({ id: "re_a", status: "failed" }),
          refund({ id: "re_b", status: "canceled" }),
          refund({ id: "re_c", status: "failed", metadata: { refund_row_id: "someone-else" } }),
        ],
        create: async () => refund({ id: "re_d" }),
      },
    });
    await stepSubmit(deps(s.store, fake.stripe, SETTLED).d, emptyRefundSummary());
    const [, key] = fake.callsOf("refunds.create")[0]!.args as [unknown, { idempotencyKey: string }];
    expect(key.idempotencyKey).toBe(`d4:${R1}:2`);
  });

  it.each(["pending", "requires_action", "succeeded"])("a %s refund with our row id is still adopted", async (status) => {
    const s = makeStore([row()]);
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge() },
      refunds: { list: async () => [refund({ id: "re_live", status })] },
    });
    await stepSubmit(deps(s.store, fake.stripe, SETTLED).d, emptyRefundSummary());
    expect(fake.callsOf("refunds.create")).toHaveLength(0);
    expect(s.rows[0]).toMatchObject({ state: "submitted", stripeRefundId: "re_live" });
  });

  it("a refund that belongs to someone else's row is not adopted", async () => {
    const s = makeStore([row()]);
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge() },
      refunds: { list: async () => [refund({ id: "re_other", metadata: { refund_row_id: "someone-else" } })], create: async () => refund({ id: "re_mine" }) },
    });
    await stepSubmit(deps(s.store, fake.stripe, SETTLED).d, emptyRefundSummary());
    expect(fake.callsOf("refunds.create")).toHaveLength(1);
    expect(s.rows[0]?.stripeRefundId).toBe("re_mine");
  });

  it("amount_refunded > 0 holds the row and creates nothing", async () => {
    const s = makeStore([row()]);
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge({ amountRefundedCents: 100 }) },
      refunds: { list: async () => [] },
    });
    const { d, notifier } = deps(s.store, fake.stripe, SETTLED);
    await stepSubmit(d, emptyRefundSummary());
    expect(fake.callsOf("refunds.create")).toHaveLength(0);
    expect(s.transitions).toEqual([{ id: R1, from: "approved", to: "held", holdReason: "already_refunded" }]);
    // The hold itself says nothing: the announce step that follows tells people once per episode of the hold.
    expect(notifier.sent).toHaveLength(0);
    await stepAnnounce(d, emptyRefundSummary());
    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]).toMatchObject({ kind: "refund_failed", subjectId: R1 });
    expect(notifier.sent[0]?.dedupeKey).toMatch(new RegExp(`^refund_held:${R1}:already_refunded:`));
  });

  it("a row an admin released is sent for the admin's amount, with no setup line on file (review N1)", async () => {
    // Held as setup_line_missing, a platform admin released it with their own amount: 12,345.
    const s = makeStore([row({ amountCents: 12_345, amountSource: "admin" }, { setupLineCents: null, setupTaxCents: 0 })]);
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge() },
      refunds: { list: async () => [], create: async () => refund({ id: "re_admin", amountCents: 12_345 }) },
    });
    const summary = emptyRefundSummary();
    await stepSubmit(deps(s.store, fake.stripe, SETTLED).d, summary);
    expect(fake.callsOf("refunds.create")).toHaveLength(1);
    const [params] = fake.callsOf("refunds.create")[0]!.args as [{ amountCents: number }];
    expect(params.amountCents).toBe(12_345);
    expect(s.transitions).toEqual([{ id: R1, from: "approved", to: "submitted", stripeRefundId: "re_admin" }]);
    expect(summary.held).toBe(0);
  });

  it("an admin amount that does not match the recorded setup line is still sent: the invoice checks are not applied again", async () => {
    const s = makeStore([row({ amountCents: 5_000, amountSource: "admin" })]); // recorded line plus tax is 31,450
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge() },
      refunds: { list: async () => [], create: async () => refund({ id: "re_admin", amountCents: 5_000 }) },
    });
    await stepSubmit(deps(s.store, fake.stripe, SETTLED).d, emptyRefundSummary());
    const [params] = fake.callsOf("refunds.create")[0]!.args as [{ amountCents: number }];
    expect(params.amountCents).toBe(5_000);
  });

  it.each([
    ["a charge already refunded", { amountRefundedCents: 100 }, "already_refunded"],
    ["a disputed charge", { disputed: true }, "disputed"],
    ["an amount over what is left on the charge", { amountCapturedCents: 12_000 }, "amount_too_large"],
    ["another currency", { currency: "eur" }, "setup_mismatch"],
  ] as const)("an admin released row still holds on %s", async (_name, over, reason) => {
    const s = makeStore([row({ amountCents: 12_345, amountSource: "admin" }, { setupLineCents: null })]);
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge(over) },
      refunds: { list: async () => [] },
    });
    await stepSubmit(deps(s.store, fake.stripe, SETTLED).d, emptyRefundSummary());
    expect(fake.callsOf("refunds.create")).toHaveLength(0);
    expect(s.transitions[0]).toMatchObject({ to: "held", holdReason: reason });
  });

  it("a row from the invoice (setup_line) keeps the old checks: a missing setup line still holds", async () => {
    const s = makeStore([row({ amountSource: "setup_line" }, { setupLineCents: null })]);
    const fake = createStrictStripeFake({ charges: { retrieve: async () => charge() }, refunds: { list: async () => [] } });
    await stepSubmit(deps(s.store, fake.stripe, SETTLED).d, emptyRefundSummary());
    expect(s.transitions[0]).toMatchObject({ to: "held", holdReason: "setup_line_missing" });
  });

  it("a dispute holds the row, on Stripe's word or on ours", async () => {
    for (const scenario of [{ chargeDisputed: true, rowDisputed: false }, { chargeDisputed: false, rowDisputed: true }]) {
      const s = makeStore([row({}, { disputed: scenario.rowDisputed })]);
      const fake = createStrictStripeFake({
        charges: { retrieve: async () => charge({ disputed: scenario.chargeDisputed }) },
        refunds: { list: async () => [] },
      });
      await stepSubmit(deps(s.store, fake.stripe, SETTLED).d, emptyRefundSummary());
      expect(fake.callsOf("refunds.create")).toHaveLength(0);
      expect(s.transitions[0]).toMatchObject({ to: "held", holdReason: "disputed" });
    }
  });

  it("an amount over what is left on the charge holds the row", async () => {
    const s = makeStore([row()]);
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge({ amountCapturedCents: RECORDED - 1 }) },
      refunds: { list: async () => [] },
    });
    await stepSubmit(deps(s.store, fake.stripe, SETTLED).d, emptyRefundSummary());
    expect(s.transitions[0]).toMatchObject({ to: "held", holdReason: "amount_too_large" });
  });

  it("holds when the recorded parts disagree with the row's amount, or the setup line was never found", async () => {
    const mismatch = makeStore([row({ amountCents: RECORDED + 1 })]);
    const fake = createStrictStripeFake({ charges: { retrieve: async () => charge() }, refunds: { list: async () => [] } });
    await stepSubmit(deps(mismatch.store, fake.stripe, SETTLED).d, emptyRefundSummary());
    expect(mismatch.transitions[0]).toMatchObject({ to: "held", holdReason: "setup_mismatch" });
    const missing = makeStore([row({}, { setupLineCents: null })]);
    const fake2 = createStrictStripeFake({ charges: { retrieve: async () => charge() }, refunds: { list: async () => [] } });
    await stepSubmit(deps(missing.store, fake2.stripe, SETTLED).d, emptyRefundSummary());
    expect(missing.transitions[0]).toMatchObject({ to: "held", holdReason: "setup_line_missing" });
    expect(fake2.callsOf("refunds.create")).toHaveLength(0);
  });

  it("holds when the charge cannot be found, and when its currency is not the payment's", async () => {
    const noCharge = makeStore([row({}, { chargeId: null, paymentIntentId: null })]);
    const fake = createStrictStripeFake();
    await stepSubmit(deps(noCharge.store, fake.stripe, SETTLED).d, emptyRefundSummary());
    expect(noCharge.transitions[0]).toMatchObject({ to: "held", holdReason: "charge_missing" });
    const currency = makeStore([row()]);
    const fake2 = createStrictStripeFake({ charges: { retrieve: async () => charge({ currency: "eur" }) }, refunds: { list: async () => [] } });
    await stepSubmit(deps(currency.store, fake2.stripe, SETTLED).d, emptyRefundSummary());
    expect(currency.transitions[0]).toMatchObject({ to: "held", holdReason: "setup_mismatch" });
  });

  it("dry_run makes no Stripe call and no move", async () => {
    const s = makeStore([row()]);
    const fake = createStrictStripeFake();
    const summary = emptyRefundSummary();
    await stepSubmit(deps(s.store, fake.stripe, SETTLED, { refund_mode: "dry_run" }).d, summary);
    expect(fake.calls).toHaveLength(0);
    expect(s.transitions).toHaveLength(0);
    expect(summary.dryRun).toBe(1);
  });

  it("without Stripe it submits nothing and says so", async () => {
    const s = makeStore([row()]);
    const summary = emptyRefundSummary();
    await stepSubmit(deps(s.store, null, SETTLED).d, summary);
    expect(s.transitions).toHaveLength(0);
    expect(summary.skippedNoStripe).toBe(true);
  });

  it("a Stripe failure on create leaves the row approved (the next run looks first), counted once", async () => {
    const s = makeStore([row()]);
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge() },
      refunds: { list: async () => [], create: async () => { throw new StripeApiError("api_connection", 502); } },
    });
    const summary = emptyRefundSummary();
    await stepSubmit(deps(s.store, fake.stripe, SETTLED).d, summary);
    expect(s.rows[0]?.state).toBe("approved");
    expect(summary.errors).toBe(1);
    expect(s.transitions).toHaveLength(0);
  });

  it("a failed refund is not retried by the job", async () => {
    const s = makeStore([row({ state: "failed" })]);
    const fake = createStrictStripeFake();
    await runRefundSteps(deps(s.store, fake.stripe, SETTLED).d);
    expect(fake.calls).toHaveLength(0);
    expect(s.transitions).toHaveLength(0);
  });
});

describe("telling people", () => {
  it("announces a proposal, a failure and a recent success, once per dedupe key", async () => {
    const s = makeStore([
      row({ id: "p", state: "proposed" }),
      row({ id: "f", state: "failed" }),
      row({ id: "s", state: "succeeded", updatedAt: SETTLED.toISOString() }),
    ]);
    const { d, notifier } = deps(s.store, null, SETTLED);
    await stepAnnounce(d, emptyRefundSummary());
    expect(notifier.sent.map((n) => [n.kind, n.dedupeKey])).toEqual([
      ["refund_proposed", "refund_proposed:p:2026-12-15T12:00:00.000Z"],
      ["refund_failed", "refund_failed:f:2026-12-16T00:00:00.000Z"],
      ["setup_fee_refunded", "setup_fee_refunded:s"],
    ]);
  });

  it("200 old finished rows never hide a new proposed row (m7)", async () => {
    const old = Array.from({ length: 200 }, (_, i) =>
      row({ id: `old-${i}`, state: "succeeded", windowEndsAt: "2026-06-01T00:00:00.000Z", updatedAt: "2026-06-02T00:00:00.000Z" }),
    );
    const fresh = row({ id: "new-proposed", state: "proposed", windowEndsAt: "2026-12-15T10:00:00.000Z" });
    const s = makeStore([...old, fresh]);
    const { d, notifier } = deps(s.store, null, SETTLED);
    await stepAnnounce(d, emptyRefundSummary());
    expect(notifier.sent.map((n) => n.dedupeKey)).toEqual(["refund_proposed:new-proposed:2026-12-15T12:00:00.000Z"]);
  });

  it("recent finished rows are announced newest first, and a proposed row is announced however old it is", async () => {
    const s = makeStore([
      row({ id: "ancient", state: "proposed", windowEndsAt: "2026-01-01T00:00:00.000Z" }),
      row({ id: "older", state: "failed", updatedAt: "2026-12-14T00:00:00.000Z" }),
      row({ id: "newer", state: "succeeded", updatedAt: "2026-12-15T10:00:00.000Z" }),
    ]);
    const { d, notifier } = deps(s.store, null, SETTLED);
    await stepAnnounce(d, emptyRefundSummary());
    expect(notifier.sent.map((n) => n.dedupeKey)).toEqual([
      "refund_proposed:ancient:2026-12-15T12:00:00.000Z",
      "setup_fee_refunded:newer",
      "refund_failed:older:2026-12-14T00:00:00.000Z",
    ]);
  });

  it("alert keys name the episode: a second hold, a second failure or a second proposal is a new key; a repeat is the same", () => {
    const held = { id: R1, holdReason: "setup_line_missing", updatedAt: "2026-12-16T00:00:00.000Z" };
    expect(refundAlertKeys.held(held)).toBe(refundAlertKeys.held({ ...held }));
    // Held, released, held again later (same reason): a different time, a different key.
    expect(refundAlertKeys.held({ ...held, updatedAt: "2026-12-20T00:00:00.000Z" })).not.toBe(refundAlertKeys.held(held));
    // Held again for another reason: a different key even at the same time.
    expect(refundAlertKeys.held({ ...held, holdReason: "disputed" })).not.toBe(refundAlertKeys.held(held));

    const failed = { id: R1, stripeRefundId: "re_r1", updatedAt: "2026-12-16T00:00:00.000Z" };
    expect(refundAlertKeys.failed(failed)).toBe(refundAlertKeys.failed({ ...failed, updatedAt: "2026-12-17T00:00:00.000Z" })); // same refund: same message
    expect(refundAlertKeys.failed({ ...failed, stripeRefundId: "re_r2" })).not.toBe(refundAlertKeys.failed(failed)); // the retry failed too

    const proposed = { id: R1, proposedAt: "2026-12-15T12:00:00.000Z", updatedAt: "2026-12-15T12:00:00.000Z" };
    expect(refundAlertKeys.proposed({ ...proposed, updatedAt: "2026-12-16T00:00:00.000Z" })).toBe(refundAlertKeys.proposed(proposed));
    expect(refundAlertKeys.proposed({ ...proposed, proposedAt: "2026-12-30T00:00:00.000Z" })).not.toBe(refundAlertKeys.proposed(proposed));
  });

  it("a held row is announced with the same key on the next run, and with a new key after it is held again", async () => {
    const held = row({ state: "held", holdReason: "disputed", updatedAt: "2026-12-16T00:00:00.000Z" });
    const s = makeStore([held]);
    const a = deps(s.store, null, SETTLED);
    await stepAnnounce(a.d, emptyRefundSummary());
    await stepAnnounce(a.d, emptyRefundSummary());
    expect(new Set(a.notifier.sent.map((n) => n.dedupeKey)).size).toBe(1);
    held.updatedAt = "2026-12-17T00:00:00.000Z"; // released, then held again
    await stepAnnounce(a.d, emptyRefundSummary());
    expect(new Set(a.notifier.sent.map((n) => n.dedupeKey)).size).toBe(2);
  });

  it("a closed refund (ended or canceled) is told to the owner only after an hour, once per decision (Q51 tests 9)", async () => {
    const decided = "2026-12-15T10:00:00.000Z";
    const s = makeStore([row({ id: "e", state: "ended_live", decidedAt: decided, updatedAt: decided }), row({ id: "c", state: "canceled", decidedAt: decided, updatedAt: decided })]);
    const early = deps(s.store, null, new Date("2026-12-15T10:59:59.000Z"));
    await stepAnnounce(early.d, emptyRefundSummary());
    expect(early.notifier.sent).toHaveLength(0); // inside the hour: a slip can still be undone
    const later = deps(s.store, null, new Date("2026-12-15T11:00:01.000Z"));
    await stepAnnounce(later.d, emptyRefundSummary());
    await stepAnnounce(later.d, emptyRefundSummary());
    expect(later.notifier.sent.map((n) => [n.kind, n.dedupeKey])).toEqual([
      ["setup_fee_refund_closed", `setup_fee_refund_closed:e:${decided}`],
      ["setup_fee_refund_closed", `setup_fee_refund_closed:c:${decided}`],
      ["setup_fee_refund_closed", `setup_fee_refund_closed:e:${decided}`],
      ["setup_fee_refund_closed", `setup_fee_refund_closed:c:${decided}`],
    ]); // the repeat run sends the same keys, which the receiver keeps once
  });

  it("ended, reopened within the hour, ended again later: no message for the first, one for the second; ended twice gives two keys", async () => {
    const first = row({ id: "e", state: "ended_live", decidedAt: "2026-12-15T10:00:00.000Z", updatedAt: "2026-12-15T10:00:00.000Z" });
    const s = makeStore([first]);
    const a = deps(s.store, null, new Date("2026-12-15T10:30:00.000Z"));
    await stepAnnounce(a.d, emptyRefundSummary());
    first.state = "eligible"; // check again, within the hour
    first.decidedAt = null;
    await stepAnnounce(deps(s.store, null, new Date("2026-12-15T12:00:00.000Z")).d, emptyRefundSummary());
    expect(a.notifier.sent).toHaveLength(0);
    first.state = "ended_live"; // named again, later
    first.decidedAt = "2026-12-16T10:00:00.000Z";
    first.updatedAt = "2026-12-16T10:00:00.000Z";
    const b = deps(s.store, null, new Date("2026-12-16T12:00:00.000Z"));
    await stepAnnounce(b.d, emptyRefundSummary());
    expect(b.notifier.sent.map((n) => n.dedupeKey)).toEqual(["setup_fee_refund_closed:e:2026-12-16T10:00:00.000Z"]);
  });

  it("stops announcing a result after a week", async () => {
    const s = makeStore([row({ state: "succeeded", updatedAt: "2026-12-01T00:00:00.000Z" })]);
    const { d, notifier } = deps(s.store, null, SETTLED);
    await stepAnnounce(d, emptyRefundSummary());
    expect(notifier.sent).toHaveLength(0);
  });
});
