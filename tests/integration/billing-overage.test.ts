/**
 * S5-C integration: closing a billing period and the overage item, against the LOCAL Supabase stack, through the real stores
 * and the real SQL (usage_book_calls, usage_close_period, overage_transition). Stripe is the STRICT FAKE: no network, no keys,
 * test data only, so nothing here is live Stripe evidence. Written for CI (not run on the laptop).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StripeInvoice, StripeInvoiceItem } from "@/integrations/stripe/billing";
import { createStrictStripeFake } from "@/integrations/stripe/fake";
import { createRecordingNotifier } from "@/modules/billing/notifier";
import { createOverageStore, runOverage, type OverageStore } from "@/modules/billing/overage";
import { parsePlanRow } from "@/modules/billing/plan";
import { createUsageStore } from "@/modules/billing/usage";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const run = randomUUID().slice(0, 8);
const DAY = 86_400_000;
const tenants: SyntheticTenant[] = [];

/**
 * The database decides the closing state from the plan row the PERIOD references (usage_close_period), never from the
 * plan object the job holds. So each mode gets its own inactive plan row in the shared database (one active plan is
 * allowed; these never become active), and the job is handed the same figures. Rows stay behind like the tenants do
 * (audit_log refuses DELETE, so a tenant with billing history cannot be removed); the run id keeps them apart.
 */
const PLAN_FIGURES = { allowance_minutes: 1000, overage_cents_per_minute: 25, settle_hours: 2 } as const;
const planCode = { auto: `ov_auto_${run}`, review: `ov_review_${run}`, off: `ov_off_${run}` } as const;
type Mode = keyof typeof planCode;

beforeAll(async () => {
  for (const mode of Object.keys(planCode) as Mode[]) {
    const { error } = await db.from("billing_plans").insert({
      code: planCode[mode], currency: "usd", monthly_cents: 29_900, setup_cents: 59_900, refund_window_hours: 336,
      overage_mode: mode, active: false, ...PLAN_FIGURES,
    });
    expect(error, planCode[mode]).toBeNull();
  }
});

function plan(mode: Mode) {
  return parsePlanRow({
    code: planCode[mode], currency: "usd", monthly_price_id: null, setup_price_id: null, portal_configuration_id: null,
    monthly_cents: 29_900, setup_cents: 59_900, alert_thresholds: [80, 100],
    grace_days: 7, rounding: "period_ceil", min_real_call_seconds: 10, refund_window_hours: 336,
    refund_mode: "approve", auto_approve_after_hours: 72, overage_mode: mode, cancel_after_refund: false,
    second_setup_fee: false, excluded_dispositions: [], ...PLAN_FIGURES,
  });
}

/** A business whose one billing period ended 10 days ago, with a single completed call that put it over the allowance. */
async function overBy(label: string, seconds: number, mode: Mode) {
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
        p_stripe_customer_id: `cus_${n}`, p_stripe_subscription_id: `sub_${n}`, p_plan_code: planCode[mode], p_status: "active",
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
  return { tenant, n, mode };
}

async function periodOf(tenantId: string) {
  const { data, error } = await db.from("usage_periods").select("*").eq("tenant_id", tenantId).single();
  expect(error).toBeNull();
  return data!;
}

/**
 * The real store, but listing only this test's business. The job sweeps every period in the database, and the shared
 * test database keeps other tests' businesses (L-008): without this, one test's fake would answer for another's periods.
 */
function scopedStore(tenantId: string): OverageStore {
  const store = createOverageStore(db);
  return {
    ...store,
    listClosable: async (nowIso) => (await store.listClosable(nowIso)).filter((x) => x.tenantId === tenantId),
    listInStates: async (states) => (await store.listInStates(states)).filter((x) => x.tenantId === tenantId),
  };
}

function deps(stripe: ReturnType<typeof createStrictStripeFake>["stripe"] | null, mode: Mode, tenantId: string) {
  const notifier = createRecordingNotifier();
  return { d: { store: scopedStore(tenantId), stripe, plan: plan(mode), notifier, now: new Date() }, notifier };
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
    // 61,000 seconds is 1,017 minutes against a 1,000 minute allowance: 17 minutes over at 25 cents, from the period's snapshot.
    const o = await overBy("ova", 61_000, "auto");
    const before = await periodOf(o.tenant.tenantId);
    expect(before.allowance_minutes).toBe(1000);
    const over = Math.ceil(61_000 / 60) - 1000;
    const cents = over * 25;
    expect(over).toBe(17);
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
    const { d } = deps(fake.stripe, "auto", o.tenant.tenantId);
    await runOverage(d);
    const after = await periodOf(o.tenant.tenantId);
    expect(after.closed_at).not.toBeNull();
    expect(after.overage_minutes).toBe(over);
    expect(after.overage_cents).toBe(cents);
    expect(after.overage_state).toBe("billing");
    expect(after.stripe_invoice_item_id).toBe(`ii_${o.n}`);
    expect(fake.callsOf("invoiceItems.create")).toHaveLength(1);
    // A second run adopts, never creates again.
    await runOverage(d);
    expect(fake.callsOf("invoiceItems.create")).toHaveLength(1);
  });

  it("off: the period closes as not_charged and nothing is sent to Stripe", async () => {
    const o = await overBy("ovb", 61_000, "off");
    const fake = createStrictStripeFake();
    await runOverage(deps(fake.stripe, "off", o.tenant.tenantId).d);
    const after = await periodOf(o.tenant.tenantId);
    expect(after.closed_at).not.toBeNull();
    expect(after.overage_state).toBe("not_charged");
    expect(fake.calls).toHaveLength(0);
  });

  it("review: the period waits for a person (awaiting_approval) and nothing is sent to Stripe", async () => {
    const o = await overBy("ovc", 61_000, "review");
    const fake = createStrictStripeFake();
    await runOverage(deps(fake.stripe, "review", o.tenant.tenantId).d);
    const after = await periodOf(o.tenant.tenantId);
    expect(after.overage_state).toBe("awaiting_approval");
    expect(fake.callsOf("invoiceItems.create")).toHaveLength(0);
  });

  it("a voided invoice moves the period to void and raises an alert", async () => {
    const o = await overBy("ovd", 61_000, "auto");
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
    const { d, notifier } = deps(fake.stripe, "auto", o.tenant.tenantId);
    await runOverage(d);
    const mid = await periodOf(o.tenant.tenantId);
    expect(mid.overage_state).toBe("billing");
    status = "void";
    await runOverage(d);
    const after = await periodOf(o.tenant.tenantId);
    expect(after.overage_state).toBe("void");
    expect(notifier.sent.map((x) => x.kind)).toContain("overage_not_billed");
  });

  it("a canceled subscription: the pending item is deleted and the period goes to final_review", async () => {
    const o = await overBy("ove", 61_000, "auto");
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
    const { d } = deps(fake.stripe, "auto", o.tenant.tenantId);
    await runOverage(d);
    const mid = await periodOf(o.tenant.tenantId);
    expect(mid.overage_state).toBe("billing");
    const { error } = await db.rpc("billing_apply_subscription", {
      p_stripe_customer_id: `cus_${o.n}`, p_stripe_subscription_id: `sub_${o.n}`, p_plan_code: planCode.auto, p_status: "canceled",
      p_pause_collection: false, p_cancel_at_period_end: false, p_current_period_start: mid.period_start,
      p_current_period_end: mid.period_end, p_canceled_at: new Date().toISOString(), p_stripe_updated_at: new Date().toISOString(),
    });
    expect(error).toBeNull();
    await runOverage(d);
    expect(deleted).toEqual([`ii_${o.n}`]);
    expect((await periodOf(o.tenant.tenantId)).overage_state).toBe("final_review");
  });
});
