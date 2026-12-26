/**
 * Q138 model test: usage_book_calls books exactly the calls that deriveBillingState says were not lapsed when they began,
 * over random histories of one subscription. Real SQL on the LOCAL Supabase stack, synthetic data only.
 *
 * Every time comes from the database (updated_at of the changed row), never from the client clock.
 */
import { randomUUID } from "node:crypto";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { deriveBillingState, type BillingStateInput } from "@/modules/billing/state";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const DAY = 86_400_000;
const tenants: SyntheticTenant[] = [];

afterAll(async () => {
  for (const t of tenants) await deleteTenant(db, t.tenantId);
});

type Step =
  | { status: "active" | "trialing" | "paused" | "unpaid" | "canceled" }
  | { status: "past_due"; beyond: false }
  // The grace days ended at one of the earlier step times, picked by `from`.
  | { status: "past_due"; beyond: true; from: number };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.constantFrom<Step>({ status: "active" }, { status: "trialing" }, { status: "paused" }, { status: "unpaid" }),
  fc.constant<Step>({ status: "past_due", beyond: false }),
  fc.nat(6).map((from): Step => ({ status: "past_due", beyond: true, from })),
);
/** 3 to 6 steps; canceled only as the last one. */
const historyArb = fc
  .tuple(fc.array(stepArb, { minLength: 2, maxLength: 5 }), fc.oneof(stepArb, fc.constant<Step>({ status: "canceled" })))
  .map(([steps, last]) => [...steps, last]);

async function run(history: Step[], plan: { code: string; grace_days: number }) {
  const tenant = await createTenant(db, "q138model");
  tenants.push(tenant);
  const n = `q138m${randomUUID().slice(0, 8)}`;
  for (const [fn, args] of [
    ["billing_link_customer", { p_tenant_id: tenant.tenantId, p_stripe_customer_id: `cus_${n}` }],
    [
      "billing_apply_subscription",
      {
        p_stripe_customer_id: `cus_${n}`, p_stripe_subscription_id: `sub_${n}`, p_plan_code: plan.code, p_status: "active",
        p_pause_collection: false, p_cancel_at_period_end: false,
        p_current_period_start: new Date(Date.now() - 60 * DAY).toISOString(),
        p_current_period_end: new Date(Date.now() + 30 * DAY).toISOString(), p_canceled_at: null,
        p_stripe_updated_at: new Date().toISOString(),
      },
    ],
  ] as const) {
    const { error } = await db.rpc(fn, args);
    expect(error, fn).toBeNull();
  }
  const facts = (status: string, pastDueSince: string | null): BillingStateInput => ({
    status, pauseCollection: false, cancelAtPeriodEnd: false, pastDueSince,
  });
  const seed = await db.from("billing_subscriptions").select("updated_at").eq("stripe_subscription_id", `sub_${n}`).single();
  expect(seed.error).toBeNull();
  const timeline = [{ at: Date.parse(seed.data!.updated_at), facts: facts("active", null) }];

  for (const step of history) {
    await new Promise((r) => setTimeout(r, 10));
    const prev = timeline[timeline.length - 1]!.at;
    let since: string | null = null;
    if (step.status === "unpaid") since = new Date(prev).toISOString();
    if (step.status === "past_due") {
      const graceEnd = step.beyond ? timeline[step.from % timeline.length]!.at : prev + (plan.grace_days * DAY) / 2;
      since = new Date(graceEnd - plan.grace_days * DAY).toISOString();
    }
    // A direct update, so that past_due_since can lie in the past.
    const { data, error } = await db
      .from("billing_subscriptions")
      .update({ status: step.status, past_due_since: since })
      .eq("stripe_subscription_id", `sub_${n}`)
      .select("updated_at")
      .single();
    expect(error, step.status).toBeNull();
    timeline.push({ at: Date.parse(data!.updated_at), facts: facts(step.status, since) });
  }

  // One call in the middle of every interval, and one after the last step.
  const probes = timeline.map((s, i) => {
    const next = timeline[i + 1];
    return next ? Math.floor((s.at + next.at) / 2) : s.at + 1000;
  });
  // Lapsed is the UNION over the whole timeline. A step speaks for its own interval. A past_due step whose grace ended
  // before the step itself also covers earlier times from past_due_since + grace on: the SQL records that, and it is right.
  // deriveBillingState at the probe time says exactly that; no other status reaches back.
  const lapsed = (probe: number) =>
    timeline.some((s, i) => {
      const inInterval = probe >= s.at && probe < (timeline[i + 1]?.at ?? Infinity);
      const reachesBack = probe < s.at && s.facts.status === "past_due";
      return (inInterval || reachesBack) && deriveBillingState(s.facts, { graceDays: plan.grace_days, now: probe }) === "lapsed";
    });

  // Power-of-two durations: the total says which calls were booked. Whole minutes, so no rounding changes them.
  const seconds = probes.map((_, i) => 60 * 2 ** i);
  const { error: callError } = await db.from("calls").insert(
    probes.map((probe, i) => ({
      tenant_id: tenant.tenantId, agent_id: tenant.agentId, provider_conversation_id: `q138-${randomUUID()}`,
      status: "completed", started_at: new Date(probe).toISOString(), duration_seconds: seconds[i],
    })),
  );
  expect(callError).toBeNull();
  const booked = await db.rpc("usage_book_calls", { p_tenant_id: tenant.tenantId });
  expect(booked.error).toBeNull();
  const periods = await db.from("usage_periods").select("used_seconds").eq("tenant_id", tenant.tenantId);
  expect(periods.error).toBeNull();

  const out = probes.map(lapsed);
  expect(
    periods.data!.reduce((sum, p) => sum + Number(p.used_seconds), 0),
    `lapsed per call: ${out.join(",")}`,
  ).toBe(seconds.reduce((sum, s, i) => sum + (out[i] ? 0 : s), 0));
  return out;
}

describe("Q138: booking agrees with deriveBillingState", () => {
  it("books exactly the calls that did not begin during a lapse", async () => {
    const { data: plan, error } = await db.from("billing_plans").select("code, grace_days").eq("active", true).single();
    expect(error).toBeNull();
    const seen: boolean[] = [];
    await fc.assert(
      fc.asyncProperty(historyArb, async (history) => {
        seen.push(...(await run(history, plan!)));
      }),
      // No shrinking: every attempt would write another business into the database.
      { numRuns: 15, seed: 138, endOnFailure: true },
    );
    // The histories must hold both kinds of call, or the comparison proves nothing.
    expect(seen).toContain(true);
    expect(seen).toContain(false);
  }, 60_000);
});
