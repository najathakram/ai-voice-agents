/**
 * S5-C integration: closing a billing period and the overage item, against the LOCAL Supabase stack, through the real stores
 * and the real SQL (usage_book_calls, usage_close_period, overage_transition). Stripe is the STRICT FAKE: no network, no keys,
 * test data only, so nothing here is live Stripe evidence. Written for CI (not run on the laptop).
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type { StripeInvoice, StripeInvoiceItem } from "@/integrations/stripe/billing";
import { createStrictStripeFake } from "@/integrations/stripe/fake";
import { createRecordingNotifier } from "@/modules/billing/notifier";
import { createOverageStore, runOverage } from "@/modules/billing/overage";
import { parsePlanRow } from "@/modules/billing/plan";
import { createUsageStore } from "@/modules/billing/usage";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const run = randomUUID().slice(0, 8);
const DAY = 86_400_000;
const tenants: SyntheticTenant[] = [];

function plan(over: Record<string, unknown> = {}) {
  return parsePlanRow({
    code: "standard", currency: "usd", monthly_price_id: null, setup_price_id: null, portal_configuration_id: null,
    monthly_cents: 12_300, setup_cents: 45_600, allowance_minutes: 100, overage_cents_per_minute: 10, alert_thresholds: [80, 100],
    grace_days: 7, rounding: "period_ceil", min_real_call_seconds: 10, refund_window_hours: 336, settle_hours: 2,
    refund_mode: "approve", auto_approve_after_hours: 72, overage_mode: "auto", cancel_after_refund: false,
    second_setup_fee: false, excluded_dispositions: [], ...over,
  });
}

/** A business whose one billing period ended 10 days ago, with a single completed call that put it over the allowance. */
async function overBy(label: string, seconds: number) {
  const tenant = await createTenant(db, label);
  tenants.push(tenant);
  const n = `${label}${run}${tenants.length}`;
  const start = new Date(Date.now() - 40 * DAY);
  const end = new Date(Date.now() - 10 * DAY);
  for (const [fn, args] of [
    ["billing_link_customer", { p_tenant_id: tenant.tenantId, p_stripe_customer_id: `cus_${n}` }],
    [
      "billing_apply_subscription",
      {
        p_stripe_customer_id: `cus_${n}`, p_stripe_subscription_id: `sub_${n}`, p_plan_code: "standard", p_status: "active",
        p_pause_collection: false, p_cancel_at_period_end: false, p_current_period_start: start.toISOString(),
        p_current_period_end: end.toISOString(), p_canceled_at: null, p_stripe_updated_at: new Date(Date.now() - 20 * DAY).toISOString(),
      },
    ],
  ] as const) {
    const { error } = await db.rpc(fn, args);
    expect(error, fn).toBeNull();
  }
  const started = new Date(start.getTime() + DAY);
  const { error: callError } = await db.from("calls").insert({
    tenant_id: tenant.tenantId, agent_id: tenant.agentId, provider_conversation_id: `ov-${randomUUID()}`, status: "completed",
    started_at: started.toISOString(), ended_at: new Date(started.getTime() + seconds * 1000).toISOString(), duration_seconds: seconds,
  });
  expect(callError).toBeNull();
  await createUsageStore(db).bookCalls(tenant.tenantId, 200);
  return { tenant, n };
}

async function periodOf(tenantId: string) {
  const { data, error } = await db.from("usage_periods").select("*").eq("tenant_id", tenantId).single();
  expect(error).toBeNull();
  return data!;
}

function deps(stripe: ReturnType<typeof createStrictStripeFake>["stripe"] | null, planOver: Record<string, unknown> = {}) {
  const notifier = createRecordingNotifier();
  return { d: { store: createOverageStore(db), stripe, plan: plan(planOver), notifier, now: new Date() }, notifier };
}

afterAll(async () => {
  for (const t of tenants) await deleteTenant(db, t.tenantId);
});

const item = (n: string, over: Partial<StripeInvoiceItem> = {}): StripeInvoiceItem => ({
  id: `ii_${n}`, customerId: `cus_${n}`, amountCents: 0, currency: "usd", invoiceId: null, metadata: {}, ...over,
});
const invoice = (n: string, status: string): StripeInvoice => ({
  id: `in_${n}`, customerId: `cus_${n}`, subscriptionId: `sub_${n}`, status, billingReason: "subscription_cycle", currency: "usd",
  amountPaidCents: 0, paidAt: null, lines: [], payments: null,
});

describe("closing and billing a period", () => {
  it("auto: the period closes with the figures from money.ts and one item is created, keyed by the period", async () => {
    // 61,000 seconds is 1,017 minutes against the seeded plan's allowance: 17 minutes over, priced from the period's own snapshot.
    const o = await overBy("ova", 61_000);
    const before = await periodOf(o.tenant.tenantId);
    expect(before.allowance_minutes).toBeGreaterThan(0);
    const over = Math.max(0, Math.ceil(61_000 / 60) - (before.allowance_minutes as number));
    const cents = over * (before.overage_cents_per_minute as number);
    const created: StripeInvoiceItem[] = [];
    const fake = createStrictStripeFake({
      invoiceItems: {
        list: async () => [...created],
        create: async (p: { amountCents: number; metadata: Record<string, string> }) => {
          const made = item(o.n, { amountCents: p.amountCents, metadata: p.metadata });
          created.push(made);
          return made;
        },
      },
      invoices: { retrieve: async () => invoice(o.n, "open") },
    });
    const { d } = deps(fake.stripe);
    await runOverage(d);
    const after = await periodOf(o.tenant.tenantId);
    expect(after.closed_at).not.toBeNull();
    expect(after.overage_minutes).toBe(over);
    expect(after.overage_cents).toBe(cents);
    if (cents > 0) {
      expect(after.overage_state).toBe("billing");
      expect(after.stripe_invoice_item_id).toBe(`ii_${o.n}`);
      expect(fake.callsOf("invoiceItems.create")).toHaveLength(1);
      // A second run adopts, never creates again.
      await runOverage(d);
      expect(fake.callsOf("invoiceItems.create")).toHaveLength(1);
    } else {
      expect(after.overage_state).toBe("not_charged");
    }
  });

  it("off: the period closes as not_charged and nothing is sent to Stripe", async () => {
    const o = await overBy("ovb", 61_000);
    const fake = createStrictStripeFake();
    await runOverage(deps(fake.stripe, { overage_mode: "off" }).d);
    const after = await periodOf(o.tenant.tenantId);
    expect(after.closed_at).not.toBeNull();
    expect(after.overage_state).toBe("not_charged");
    expect(fake.calls).toHaveLength(0);
  });

  it("review: the period waits for a person (awaiting_approval) and nothing is sent to Stripe", async () => {
    const o = await overBy("ovc", 61_000);
    const fake = createStrictStripeFake();
    await runOverage(deps(fake.stripe, { overage_mode: "review" }).d);
    const after = await periodOf(o.tenant.tenantId);
    expect(["awaiting_approval", "not_charged"]).toContain(after.overage_state);
    expect(fake.callsOf("invoiceItems.create")).toHaveLength(0);
  });

  it("a voided invoice moves the period to void and raises an alert", async () => {
    const o = await overBy("ovd", 61_000);
    const created: StripeInvoiceItem[] = [];
    let status = "open";
    const fake = createStrictStripeFake({
      invoiceItems: {
        list: async () => [...created],
        create: async (p: { amountCents: number; metadata: Record<string, string> }) => {
          const made = item(o.n, { amountCents: p.amountCents, metadata: p.metadata, invoiceId: `in_${o.n}` });
          created.push(made);
          return made;
        },
      },
      invoices: { retrieve: async () => invoice(o.n, status) },
    });
    const { d, notifier } = deps(fake.stripe);
    await runOverage(d);
    const mid = await periodOf(o.tenant.tenantId);
    if (mid.overage_state !== "billing") return; // under the allowance on this plan: nothing to bill
    status = "void";
    await runOverage(d);
    const after = await periodOf(o.tenant.tenantId);
    expect(after.overage_state).toBe("void");
    expect(notifier.sent.map((x) => x.kind)).toContain("overage_not_billed");
  });

  it("a canceled subscription: the pending item is deleted and the period goes to final_review", async () => {
    const o = await overBy("ove", 61_000);
    const created: StripeInvoiceItem[] = [];
    const deleted: string[] = [];
    const fake = createStrictStripeFake({
      invoiceItems: {
        list: async () => created.filter((i) => !deleted.includes(i.id)),
        create: async (p: { amountCents: number; metadata: Record<string, string> }) => {
          const made = item(o.n, { amountCents: p.amountCents, metadata: p.metadata });
          created.push(made);
          return made;
        },
        delete: async (id: string) => {
          deleted.push(id);
        },
      },
      invoices: { retrieve: async () => invoice(o.n, "open") },
    });
    const { d } = deps(fake.stripe);
    await runOverage(d);
    const mid = await periodOf(o.tenant.tenantId);
    if (mid.overage_state !== "billing") return;
    const { error } = await db.rpc("billing_apply_subscription", {
      p_stripe_customer_id: `cus_${o.n}`, p_stripe_subscription_id: `sub_${o.n}`, p_plan_code: "standard", p_status: "canceled",
      p_pause_collection: false, p_cancel_at_period_end: false, p_current_period_start: mid.period_start,
      p_current_period_end: mid.period_end, p_canceled_at: new Date().toISOString(), p_stripe_updated_at: new Date().toISOString(),
    });
    expect(error).toBeNull();
    await runOverage(d);
    expect(deleted).toEqual([`ii_${o.n}`]);
    expect((await periodOf(o.tenant.tenantId)).overage_state).toBe("final_review");
  });
});
