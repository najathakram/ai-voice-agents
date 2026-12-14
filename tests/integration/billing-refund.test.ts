/**
 * S5-C integration: the D4 refund steps against the LOCAL Supabase stack, through the real store and the real SQL
 * (refund_transition and its guards). Stripe is the STRICT FAKE: no network, no keys, test data only, so nothing here is live
 * Stripe evidence. Written for CI (not run on the laptop). Synthetic tenants only (L-008, L-026: each test owns its tenant).
 *
 * Not covered yet, because the seam private.first_real_call answers "unknown" until S8 replaces its body:
 * "a late call inside the window ends eligibility" and "a call before payment means not eligible once the seam is live".
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StripeCharge, StripeRefund } from "@/integrations/stripe/billing";
import { createStrictStripeFake } from "@/integrations/stripe/fake";
import { createRecordingNotifier } from "@/modules/billing/notifier";
import { parsePlanRow } from "@/modules/billing/plan";
import { createRefundStore, stepAutoApprove, stepEligible, stepSubmit, emptyRefundSummary, type RefundDeps } from "@/modules/billing/refund";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const run = randomUUID().slice(0, 8);
const HOUR = 3_600_000;
const tenants: SyntheticTenant[] = [];

function plan(over: Record<string, unknown> = {}) {
  return parsePlanRow({
    code: "standard", currency: "usd", monthly_price_id: null, setup_price_id: null, portal_configuration_id: null,
    monthly_cents: 12_300, setup_cents: 45_600, allowance_minutes: 100, overage_cents_per_minute: 10, alert_thresholds: [80, 100],
    grace_days: 7, rounding: "period_ceil", min_real_call_seconds: 10, refund_window_hours: 336, settle_hours: 2,
    refund_mode: "approve", auto_approve_after_hours: 72, overage_mode: "off", cancel_after_refund: false,
    second_setup_fee: false, excluded_dispositions: [], ...over,
  });
}

interface Paid {
  tenant: SyntheticTenant;
  n: string;
  refundId: string;
  paidAt: Date;
}

/** A business that paid `paidAgoHours` ago: customer, checkout terms, subscription and first payment, all through the RPCs. */
async function paid(label: string, o: { paidAgoHours: number; terms: number; line: number | null; tax?: number }): Promise<Paid> {
  const tenant = await createTenant(db, label);
  tenants.push(tenant);
  const n = `${label}${run}${tenants.length}`;
  const paidAt = new Date(Date.now() - o.paidAgoHours * HOUR);
  const calls: Array<[string, Record<string, unknown>]> = [
    ["billing_link_customer", { p_tenant_id: tenant.tenantId, p_stripe_customer_id: `cus_${n}` }],
    ["billing_record_checkout_terms", { p_tenant_id: tenant.tenantId, p_setup_cents: o.terms }],
    [
      "billing_apply_subscription",
      {
        p_stripe_customer_id: `cus_${n}`, p_stripe_subscription_id: `sub_${n}`, p_plan_code: "standard", p_status: "active",
        p_pause_collection: false, p_cancel_at_period_end: false,
        p_current_period_start: new Date(paidAt.getTime()).toISOString(),
        p_current_period_end: new Date(paidAt.getTime() + 30 * 24 * HOUR).toISOString(),
        p_canceled_at: null, p_stripe_updated_at: new Date().toISOString(),
      },
    ],
  ];
  for (const [fn, args] of calls) {
    const { error } = await db.rpc(fn, args);
    expect(error, fn).toBeNull();
  }
  const { data, error } = await db.rpc("billing_record_first_payment", {
    p_stripe_customer_id: `cus_${n}`, p_stripe_subscription_id: `sub_${n}`, p_stripe_invoice_id: `in_${n}`,
    p_payment_intent_id: `pi_${n}`, p_charge_id: `ch_${n}`, p_currency: "usd", p_setup_line_cents: o.line,
    p_setup_tax_cents: o.tax ?? 0, p_amount_captured_cents: (o.line ?? 0) + (o.tax ?? 0) + 29_900, p_amount_refunded_cents: 0,
    p_paid_at: paidAt.toISOString(),
  });
  expect(error).toBeNull();
  return { tenant, n, refundId: (data as { d4_id: string }).d4_id, paidAt };
}

async function refundRow(id: string) {
  const { data, error } = await db.from("setup_fee_refunds").select("*").eq("id", id).single();
  expect(error).toBeNull();
  return data!;
}

async function callAt(t: SyntheticTenant, startedAt: Date, seconds: number) {
  const { error } = await db.from("calls").insert({
    tenant_id: t.tenantId, agent_id: t.agentId, provider_conversation_id: `d4-${randomUUID()}`, status: "completed",
    started_at: startedAt.toISOString(), ended_at: new Date(startedAt.getTime() + seconds * 1000).toISOString(), duration_seconds: seconds,
  });
  expect(error).toBeNull();
}

function deps(over: Partial<RefundDeps> = {}) {
  const notifier = createRecordingNotifier();
  const d: RefundDeps = { store: createRefundStore(db), stripe: null, plan: plan(), notifier, now: new Date(), ...over };
  return { d, notifier };
}

afterAll(async () => {
  // deleteTenant cannot succeed once audit_log has rows (append-only), so the tenant stays. Its refund rows must not: stepSubmit
  // sweeps every approved row, and a leftover one (the dry_run case) would be submitted first on the next run against this database.
  const { error } = await db.from("setup_fee_refunds").delete().in("tenant_id", tenants.map((t) => t.tenantId));
  expect(error).toBeNull();
  for (const t of tenants) await deleteTenant(db, t.tenantId);
});

describe("eligible -> proposed", () => {
  it("after window end plus settle time, with evidence from the whole call history and a half open window", async () => {
    const p = await paid("d4a", { paidAgoHours: 336 + 24, terms: 59_900, line: 59_900 });
    const row = await refundRow(p.refundId);
    expect(row.state).toBe("eligible");
    const windowEnd = new Date(row.window_ends_at as string);
    await callAt(p.tenant, new Date(p.paidAt.getTime() - 10 * 24 * HOUR), 120); // before payment: history, not the window
    await callAt(p.tenant, new Date(windowEnd.getTime() - 1), 90); // 1 ms inside the window
    await callAt(p.tenant, windowEnd, 90); // exactly at the end: outside

    const { d } = deps();
    const summary = emptyRefundSummary();
    await stepEligible(d, summary);
    const after = await refundRow(p.refundId);
    expect(after.state).toBe("proposed");
    expect(after.proposed_at).not.toBeNull();
    expect(after.evidence).toMatchObject({
      completed_calls_ever: 3,
      completed_calls_before_payment: 1,
      completed_calls_in_window: 1,
      long_calls_in_window: 1,
      sample_truncated: false,
    });
    expect(JSON.stringify(after.evidence)).not.toMatch(/\+1|caller|transcript/);
  });

  it("not before the settle time has passed", async () => {
    const p = await paid("d4b", { paidAgoHours: 336 + 1, terms: 59_900, line: 59_900 }); // window ended 1 h ago, settle is 2 h
    const { d } = deps();
    await stepEligible(d, emptyRefundSummary());
    expect((await refundRow(p.refundId)).state).toBe("eligible");
  });
});

describe("proposed -> approved without a person", () => {
  it("unknown never auto-approves, even in auto mode after the wait", async () => {
    const p = await paid("d4c", { paidAgoHours: 336 + 24, terms: 59_900, line: 59_900 });
    const { d } = deps({ plan: plan({ refund_mode: "auto", auto_approve_after_hours: 1 }) });
    await stepEligible(d, emptyRefundSummary());
    expect((await refundRow(p.refundId)).state).toBe("proposed");
    await db.from("setup_fee_refunds").update({ proposed_at: new Date(Date.now() - 200 * HOUR).toISOString() }).eq("id", p.refundId);
    await stepAutoApprove(d, emptyRefundSummary());
    expect((await refundRow(p.refundId)).state).toBe("proposed");
  });
});

describe("approved -> submitted", () => {
  const charge = (n: string, over: Partial<StripeCharge> = {}): StripeCharge => ({
    id: `ch_${n}`, amountCents: 90_000, amountCapturedCents: 90_000, amountRefundedCents: 0, currency: "usd", disputed: false,
    paymentIntentId: `pi_${n}`, customerId: `cus_${n}`, ...over,
  });

  async function approved(label: string) {
    // A recorded setup line after a discount (29,950) plus its tax (1,500); the plan row says 45,600 and 59,900 was never paid.
    const p = await paid(label, { paidAgoHours: 336 + 24, terms: 59_900, line: 29_950, tax: 1_500 });
    // Fixture: the person's approval (billing_approve_refund needs a platform admin session) is a direct service write.
    const { error } = await db.from("setup_fee_refunds").update({ state: "approved" }).eq("id", p.refundId);
    expect(error).toBeNull();
    return p;
  }

  it("creates one refund of exactly the recorded setup line plus tax, then adopts it on a second run", async () => {
    const p = await approved("d4d");
    const onStripe: StripeRefund[] = [];
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge(p.n, { amountRefundedCents: onStripe.length ? 31_450 : 0 }) },
      refunds: {
        list: async () => [...onStripe],
        create: async (params: { amountCents: number; metadata: Record<string, string> }) => {
          const made: StripeRefund = {
            id: `re_${p.n}`, status: "pending", amountCents: params.amountCents, currency: "usd", chargeId: `ch_${p.n}`,
            paymentIntentId: `pi_${p.n}`, metadata: params.metadata, failureReason: null,
          };
          onStripe.push(made);
          return made;
        },
      },
    });
    const { d } = deps({ stripe: fake.stripe });
    await stepSubmit(d, emptyRefundSummary());
    const after = await refundRow(p.refundId);
    expect(after.state).toBe("submitted");
    expect(after.stripe_refund_id).toBe(`re_${p.n}`);
    expect(fake.callsOf("refunds.create")).toHaveLength(1);
    const [params, key] = fake.callsOf("refunds.create")[0]!.args as [{ amountCents: number }, { idempotencyKey: string }];
    expect(params.amountCents).toBe(31_450);
    expect(key.idempotencyKey).toBe(`d4:${p.refundId}:0`);

    // The database write is lost (fixture: put the row back), the refund is already on Stripe: the next run adopts it.
    await db.from("setup_fee_refunds").update({ state: "approved", stripe_refund_id: null }).eq("id", p.refundId);
    const second = emptyRefundSummary();
    await stepSubmit(d, second);
    expect(fake.callsOf("refunds.create")).toHaveLength(1);
    expect(second.adopted).toBe(1);
    expect((await refundRow(p.refundId)).stripe_refund_id).toBe(`re_${p.n}`);
  });

  it("amount_refunded > 0 holds the row (already_refunded) and creates nothing", async () => {
    const p = await approved("d4e");
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge(p.n, { amountRefundedCents: 500 }) },
      refunds: { list: async () => [] },
    });
    const { d } = deps({ stripe: fake.stripe });
    await stepSubmit(d, emptyRefundSummary());
    expect(fake.callsOf("refunds.create")).toHaveLength(0);
    const after = await refundRow(p.refundId);
    expect(after.state).toBe("held");
    expect(after.hold_reason).toBe("already_refunded");
  });

  it("a dispute holds the row", async () => {
    const p = await approved("d4f");
    const fake = createStrictStripeFake({
      charges: { retrieve: async () => charge(p.n, { disputed: true }) },
      refunds: { list: async () => [] },
    });
    await stepSubmit(deps({ stripe: fake.stripe }).d, emptyRefundSummary());
    const after = await refundRow(p.refundId);
    expect(after.state).toBe("held");
    expect(after.hold_reason).toBe("disputed");
  });

  it("dry_run submits nothing: the SQL guard and the job agree", async () => {
    const p = await approved("d4g");
    const fake = createStrictStripeFake();
    await stepSubmit(deps({ stripe: fake.stripe, plan: plan({ refund_mode: "dry_run" }) }).d, emptyRefundSummary());
    expect(fake.calls).toHaveLength(0);
    expect((await refundRow(p.refundId)).state).toBe("approved");
  });
});

describe("what Checkout recorded decides the D4 row, not today's plan row (pricing addendum)", () => {
  let original: number | null = null;

  beforeAll(async () => {
    const { data } = await db.from("billing_plans").select("setup_cents").eq("active", true).single();
    original = (data as { setup_cents: number }).setup_cents;
  });
  afterAll(async () => {
    if (original !== null) await db.from("billing_plans").update({ setup_cents: original }).eq("active", true);
  });

  it("tenant A paid a setup fee, the plan row is then edited to 0: A stays eligible; B recorded setup 0 and gets not_offered", async () => {
    const a = await paid("d4h", { paidAgoHours: 1, terms: 59_900, line: 59_900 });
    const b = await paid("d4i", { paidAgoHours: 1, terms: 0, line: null });
    await db.from("billing_plans").update({ setup_cents: 0 }).eq("active", true);
    expect((await refundRow(a.refundId)).state).toBe("eligible");
    expect((await refundRow(b.refundId)).state).toBe("not_offered");
  });
});

describe("the seam", () => {
  it.todo("a late call inside the window ends eligibility within settle_hours (needs the S8 body of private.first_real_call)");
  it.todo("a real call before payment means not eligible once the seam is live (needs the S8 body of private.first_real_call)");
});
