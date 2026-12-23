import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { audienceFor, createBillingAlert, lapseAlertKey, createRecordingNotifier, notificationForAlert } from "@/modules/billing/notifier";
import { parsePlanRow } from "@/modules/billing/plan";
import type { StripeBilling } from "@/integrations/stripe/billing";
import { createStrictStripeFake } from "@/integrations/stripe/fake";
import { runBillingJob, runLapseAlerts, type BillingJobDeps, type HeartbeatStore, type LapseStore } from "@/modules/billing/job";
import {
  BILLING_JOB_HEARTBEAT_SCOPE,
  BILLING_RECONCILE_INTERVAL_MINUTES,
  RECONCILE_HEARTBEAT_SCOPE,
} from "@/modules/billing/reconcile";

const RECONCILE_INTERVAL_MS = BILLING_RECONCILE_INTERVAL_MINUTES * 60_000;
import type { OverageStore } from "@/modules/billing/overage";
import type { RefundRow, RefundStore } from "@/modules/billing/refund";
import type { UsageStore } from "@/modules/billing/usage";
import type { LapsedServiceStore } from "@/modules/billing/lapsed-service";

const NOW = new Date("2026-12-20T12:00:00Z");
const plan = () =>
  parsePlanRow({
    code: "test_plan", currency: "usd", monthly_price_id: null, setup_price_id: null, portal_configuration_id: null,
    monthly_cents: 12_300, setup_cents: 45_600, allowance_minutes: 100, overage_cents_per_minute: 10, alert_thresholds: [80, 100],
    grace_days: 7, rounding: "period_ceil", min_real_call_seconds: 10, refund_window_hours: 336, settle_hours: 2,
    refund_mode: "approve", auto_approve_after_hours: 72, overage_mode: "off", cancel_after_refund: false,
    second_setup_fee: false, excluded_dispositions: [],
  });

const emptyUsage: UsageStore = {
  listTenantsToBook: async () => [],
  bookCalls: async () => ({ scanned: 0, booked: 0, adjusted: 0, waiting: 0, hasMore: false }),
  listAlertCandidates: async () => [],
  markAlert: async () => true,
};
const emptyOverage: OverageStore = {
  listClosable: async () => [],
  listInStates: async () => [],
  closePeriod: async () => ({ closed: false, state: null }),
  transition: async () => false,
};
const emptyRefund: RefundStore = {
  listRows: async () => [],
  seam: async () => "unknown",
  callFacts: async () => ({ completedEver: 0, sample: [] }),
  transition: async () => false,
};

const emptyLapse: LapseStore = { listGraceOver: async () => [] };
const emptyLapsedService: LapsedServiceStore = { listLapsed: async () => ({ businesses: [], capped: false }), activitySince: async () => ({ calls: 0, texts: 0 }) };

function heartbeat(reconcileAt: Date | null) {
  const writes: Array<{ scope: string; at: Date; result: string }> = [];
  const store: HeartbeatStore = {
    lastRun: async (scope) => (scope === RECONCILE_HEARTBEAT_SCOPE ? reconcileAt : null),
    write: async (scope, at, result) => {
      writes.push({ scope, at, result });
    },
  };
  return { store, writes };
}

function deps(over: Partial<BillingJobDeps> = {}) {
  const notifier = createRecordingNotifier();
  const hb = heartbeat(new Date(NOW.getTime() - 60_000));
  const d: BillingJobDeps = {
    usage: emptyUsage,
    overage: emptyOverage,
    refund: emptyRefund,
    lapse: emptyLapse,
    lapsedService: emptyLapsedService,
    serviceHold: async () => ({ switched: 0, restored: 0, failed: 0, unknown: 0, deferred: 0 }),
    alertStore: { listUndelivered: async () => [], markDelivered: async () => undefined },
    emailPlatformAlerts: async () => ({ sent: 0, failed: 0, configured: false }),
    countUndelivered: async () => 0,
    heartbeat: hb.store,
    // Set up: the empty stores give it nothing to call.
    stripe: {} as StripeBilling,
    getPlan: async () => plan(),
    notifier,
    now: () => NOW,
    ...over,
  };
  return { d, notifier, hb };
}

describe("the billing job", () => {
  it("runs every step, writes its own heartbeat, and reports no error", async () => {
    const { d, hb } = deps();
    const r = await runBillingJob(d);
    expect(r.errors).toBe(0);
    expect(r.booking).toMatchObject({ tenants: 0 });
    expect(hb.writes).toEqual([{ scope: BILLING_JOB_HEARTBEAT_SCOPE, at: NOW, result: "ok" }]);
  });

  it("without Stripe the heartbeat says not_configured, never ok; a failed step still says errors (Q153)", async () => {
    const off = deps({ stripe: null });
    expect((await runBillingJob(off.d)).errors).toBe(0);
    expect(off.hb.writes[0]?.result).toBe("not_configured");
    const broken = deps({ stripe: null, countUndelivered: async () => 0, emailPlatformAlerts: async () => ({ sent: 0, failed: 1, configured: false }) });
    await runBillingJob(broken.d);
    expect(broken.hb.writes[0]?.result).toBe("errors:1");
  });

  it("one step failing does not stop the others, and the heartbeat says so", async () => {
    const calls: string[] = [];
    const { d, hb } = deps({
      usage: {
        ...emptyUsage,
        listTenantsToBook: async () => {
          throw new Error("db down");
        },
        listAlertCandidates: async () => {
          calls.push("alerts");
          return [];
        },
      },
      overage: {
        ...emptyOverage,
        listClosable: async () => {
          calls.push("overage");
          return [];
        },
      },
      refund: {
        ...emptyRefund,
        listRows: async () => {
          calls.push("refunds");
          return [];
        },
      },
    });
    const r = await runBillingJob(d);
    expect(r.booking).toEqual({ error: true });
    expect(calls).toEqual(expect.arrayContaining(["alerts", "overage", "refunds"]));
    expect(r.errors).toBe(1);
    expect(hb.writes[0]?.result).toBe("errors:1");
  });

  it("a plan that cannot be read fails the plan steps only; usage booking still ran", async () => {
    const booked: string[] = [];
    const { d } = deps({
      usage: { ...emptyUsage, listTenantsToBook: async () => ["t"], bookCalls: async (t) => (booked.push(t), { scanned: 1, booked: 1, adjusted: 0, waiting: 0, hasMore: false }) },
      getPlan: async () => {
        throw new Error("no plan");
      },
    });
    const r = await runBillingJob(d);
    expect(booked).toEqual(["t"]);
    expect(r.alerts).toEqual({ error: true });
    expect(r.overage).toEqual({ error: true });
    expect(r.refunds).toEqual({ error: true });
    expect(r.lapses).toEqual({ error: true });
    expect(r.lapsedService).toEqual({ error: true });
    expect(r.errors).toBe(5);
  });

  it("a lapsed business that still takes calls raises the staff alert in the job; a failed read is one error and the other steps still run", async () => {
    const rec = createRecordingNotifier();
    const lapsedService: LapsedServiceStore = { listLapsed: async () => ({ businesses: [{ tenantId: "11111111-1111-4111-8111-111111111111" }], capped: false }), activitySince: async () => ({ calls: 1, texts: 0 }) };
    const ok = await runBillingJob(deps({ notifier: rec, lapsedService }).d);
    expect(ok.lapsedService).toEqual({ lapsed: 1, active: 1, alerted: 1, capped: false });
    expect(rec.sent.map((n) => n.kind)).toEqual(["service_after_lapse"]);
    const broken = await runBillingJob(deps({ lapsedService: { ...lapsedService, listLapsed: async () => { throw new Error("read"); } } }).d);
    expect(broken.lapsedService).toEqual({ error: true });
    expect(broken.errors).toBe(1);
    const capped = await runBillingJob(deps({ lapsedService: { ...lapsedService, listLapsed: async () => ({ businesses: [], capped: true }) } }).d);
    expect(capped.errors).toBe(1);
  });

  it("a hold step with a failed switch or an unreadable state is counted as errors (Q104)", async () => {
    const r = await runBillingJob(deps({ serviceHold: async () => ({ switched: 0, restored: 0, failed: 2, unknown: 1, deferred: 0 }) }).d);
    expect(r.errors).toBe(3);
  });

  it.each(["failed", "not_stored"] as const)("a notification that comes back %s counts as an error in the job", async (answer) => {
    const { d } = deps({
      notifier: createRecordingNotifier(answer),
      lapse: { listGraceOver: async () => [{ subscriptionId: "33333333-3333-4333-8333-333333333333", tenantId: "11111111-1111-4111-8111-111111111111", pastDueSince: "2026-12-01T00:00:00.000Z" }] },
    });
    const r = await runBillingJob(d);
    expect(r.errors).toBe(1);
  });

  it("handing owner alerts over again is its own step: it asks for the owner kinds, and a store that fails is one error that stops nothing", async () => {
    const asked: Array<{ kinds: readonly string[]; limit: number }> = [];
    const { d } = deps({
      alertStore: {
        listUndelivered: async (kinds, limit) => {
          asked.push({ kinds, limit });
          throw new Error("db down");
        },
        markDelivered: async () => undefined,
      },
    });
    const r = await runBillingJob(d);
    expect(asked).toEqual([{ kinds: ["payment_failed", "setup_fee_refunded", "setup_fee_refund_closed", "billing_lapsed"], limit: 50 }]);
    expect(r.ownerAlerts).toEqual({ error: true });
    expect(r.errors).toBe(1);
  });

  it("reports how many alerts nobody has been told about, and counts an unreadable table as an error", async () => {
    const ok = deps({ countUndelivered: async () => 3 });
    const r = await runBillingJob(ok.d);
    expect(r.undelivered_alerts).toBe(3);
    expect(r.errors).toBe(0);
    const bad = deps({
      countUndelivered: async () => {
        throw new Error("db down");
      },
    });
    const b = await runBillingJob(bad.d);
    expect(b.undelivered_alerts).toBe(-1);
    expect(b.errors).toBe(1);
  });

  it("emails platform alerts after the other steps, before the count; a failed or thrown send is an error but the heartbeat still writes", async () => {
    const order: string[] = [];
    const ok = deps({
      emailPlatformAlerts: async () => (order.push("email"), { sent: 1, failed: 0, configured: true }),
      countUndelivered: async () => (order.push("count"), 0),
    });
    const r = await runBillingJob(ok.d);
    expect(order).toEqual(["email", "count"]);
    expect(r.platformEmail).toEqual({ sent: 1, failed: 0, configured: true });
    expect(r.errors).toBe(0);
    const bad = deps({ emailPlatformAlerts: async () => ({ sent: 0, failed: 1, configured: true }) });
    expect((await runBillingJob(bad.d)).errors).toBe(1);
    expect(bad.hb.writes[0]?.result).toBe("errors:1");
    const thrown = deps({ emailPlatformAlerts: async () => { throw new Error("x"); } });
    const t = await runBillingJob(thrown.d);
    expect(t.platformEmail).toEqual({ error: true });
    expect(t.errors).toBe(1);
    expect(thrown.hb.writes).toHaveLength(1);
  });

  it("raises billing_job_stale only when the reconcile heartbeat is older than twice its interval", async () => {
    const exactly = deps({ heartbeat: heartbeat(new Date(NOW.getTime() - 2 * RECONCILE_INTERVAL_MS)).store });
    expect((await runBillingJob(exactly.d)).reconcileStale).toBe(false);
    const hb = heartbeat(new Date(NOW.getTime() - 2 * RECONCILE_INTERVAL_MS - 1));
    const { d, notifier } = deps({ heartbeat: hb.store });
    const r = await runBillingJob(d);
    expect(r.reconcileStale).toBe(true);
    expect(notifier.sent).toEqual([
      { kind: "billing_job_stale", tenantId: null, subjectId: null, dedupeKey: `billing_job_stale:${RECONCILE_HEARTBEAT_SCOPE}:2026-12-20` },
    ]);
  });

  it("a fresh reconcile heartbeat raises nothing", async () => {
    const { d, notifier } = deps();
    const r = await runBillingJob(d);
    expect(r.reconcileStale).toBe(false);
    expect(notifier.sent).toHaveLength(0);
  });

  it("a reconcile job that never ran is stale too", async () => {
    const { d, notifier } = deps({ heartbeat: heartbeat(null).store });
    const r = await runBillingJob(d);
    expect(r.reconcileStale).toBe(true);
    expect(notifier.sent).toHaveLength(1);
  });

  it("a heartbeat that cannot be written counts as an error", async () => {
    const { d } = deps({
      heartbeat: {
        lastRun: async () => new Date(NOW.getTime() - 1000),
        write: async () => {
          throw new Error("db down");
        },
      },
    });
    expect((await runBillingJob(d)).errors).toBe(1);
  });
});

describe("a failed step inside a step's own summary is seen", () => {
  const TEN = "11111111-1111-4111-8111-111111111111";
  const boom = async (): Promise<never> => {
    throw new Error("down");
  };
  const ALERT = { kind: "billing_attention", tenantId: null, subjectId: null, dedupeKey: "billing_job_errors:2026-12-20" };
  const approved: RefundRow = {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", tenantId: TEN, state: "approved", windowEndsAt: "2026-12-15T10:00:00.000Z",
    proposedAt: null, decidedAt: null, amountCents: 100, amountSource: "setup_line", holdReason: null, stripeRefundId: null,
    updatedAt: "2026-12-16T00:00:00.000Z",
    payment: { paymentIntentId: "pi_one", chargeId: "ch_one", currency: "usd", setupLineCents: 100, setupTaxCents: 0, amountCapturedCents: 100, amountRefundedCents: 0, paidAt: "2026-12-01T10:00:00.000Z", disputed: false },
  };
  const ended = {
    id: "p1", tenantId: TEN, periodStart: "2026-11-01T00:00:00Z", periodEnd: "2026-12-01T00:00:00Z", usedSeconds: 60, allowanceMinutes: 100,
    overageCentsPerMinute: 10, overageMinutes: null, overageCents: null, overageState: "open", stripeInvoiceItemId: null, stripeInvoiceId: null,
    stripeCustomerId: null, stripeSubscriptionId: null, subscriptionStatus: "active",
  } as unknown as Awaited<ReturnType<OverageStore["listClosable"]>>[number];

  it.each<[string, () => Partial<BillingJobDeps>]>([
    [
      "an approved refund whose Stripe call throws",
      () => ({
        refund: { ...emptyRefund, listRows: async (states) => (states.includes("approved") ? [approved] : []) },
        stripe: createStrictStripeFake({ charges: { retrieve: boom } }).stripe,
      }),
    ],
    ["usage booking that fails for a business", () => ({ usage: { ...emptyUsage, listTenantsToBook: async () => [TEN], bookCalls: boom } })],
    ["a period that cannot be closed", () => ({ overage: { ...emptyOverage, listClosable: async () => [ended], closePeriod: boom } })],
  ])("%s: the heartbeat says errors:1 and a person is told once that day", async (_n, over) => {
    const { d, notifier, hb } = deps(over());
    expect((await runBillingJob(d)).errors).toBe(1);
    expect(hb.writes[0]?.result).toBe("errors:1");
    expect(notifier.sent).toEqual([ALERT]);
  });

  it("a failing step records billing_job_errors:<day> before the mail step", async () => {
    const order: string[] = [];
    const { d } = deps({
      lapse: { listGraceOver: boom },
      notifier: { notify: async (n) => (order.push(n.dedupeKey), "not_connected") },
      emailPlatformAlerts: async () => (order.push("email"), { sent: 1, failed: 0, configured: true }),
    });
    await runBillingJob(d);
    expect(order).toEqual(["billing_job_errors:2026-12-20", "email"]);
  });

  it("no Stripe key and no work: not_configured, no alert; mail trouble alone raises none either", async () => {
    const off = deps({ stripe: null });
    await runBillingJob(off.d);
    expect(off.hb.writes[0]?.result).toBe("not_configured");
    expect(off.notifier.sent).toEqual([]);
    const mail = deps({ emailPlatformAlerts: async () => ({ sent: 0, failed: 1, configured: true }), countUndelivered: boom });
    await runBillingJob(mail.d);
    expect(mail.notifier.sent).toEqual([]);
  });

  it("an overage alert that cannot be saved is one error, not two", async () => {
    const billing = { ...ended, overageState: "billing" as const, stripeCustomerId: "cus_one", stripeInvoiceItemId: "ii_one", stripeInvoiceId: "in_one" };
    const { d } = deps({
      overage: { ...emptyOverage, listInStates: async (states) => (states.length === 1 ? [billing] : []) },
      stripe: createStrictStripeFake({ invoices: { retrieve: async () => ({ status: "void" }) as never } }).stripe,
      notifier: createRecordingNotifier("not_stored"),
    });
    const r = await runBillingJob(d);
    expect(r.overage).toMatchObject({ errors: 1 });
    expect(r.errors).toBe(1);
  });
});

describe("grace over: the owner and the platform admin are told once", () => {
  const SUB = "33333333-3333-4333-8333-333333333333";
  const TEN = "11111111-1111-4111-8111-111111111111";
  const PAST_DUE = "2026-12-01T00:00:00.000Z";

  it("asks for subscriptions whose grace is over, using the plan's grace days, and sends billing_lapsed with lapsed:<subscription id>", async () => {
    const asked: Array<{ days: number; at: Date }> = [];
    const rec = createRecordingNotifier();
    const store: LapseStore = {
      listGraceOver: async (days, at) => {
        asked.push({ days, at });
        return [{ subscriptionId: SUB, tenantId: TEN, pastDueSince: PAST_DUE }];
      },
    };
    const summary = await runLapseAlerts({ store, notifier: rec, plan: plan(), now: NOW });
    expect(asked).toEqual([{ days: 7, at: NOW }]);
    expect(rec.sent).toEqual([{ kind: "billing_lapsed", tenantId: TEN, subjectId: SUB, dedupeKey: `lapsed:${SUB}:${PAST_DUE}` }]);
    expect(summary).toEqual({ found: 1, alerted: 1 });
  });

  it("the same subscription on the next run asks with the same dedupe key, so the receiver keeps one", async () => {
    const rec = createRecordingNotifier();
    const store: LapseStore = { listGraceOver: async () => [{ subscriptionId: SUB, tenantId: TEN, pastDueSince: PAST_DUE }] };
    await runLapseAlerts({ store, notifier: rec, plan: plan(), now: NOW });
    await runLapseAlerts({ store, notifier: rec, plan: plan(), now: new Date(NOW.getTime() + 15 * 60_000) });
    expect(new Set(rec.sent.map((n) => n.dedupeKey)).size).toBe(1);
  });

  it("a subscription that recovers and lapses again is a new alert: the key names the spell of past due", () => {
    const first = lapseAlertKey({ subscriptionId: SUB, pastDueSince: PAST_DUE });
    expect(lapseAlertKey({ subscriptionId: SUB, pastDueSince: PAST_DUE })).toBe(first);
    expect(lapseAlertKey({ subscriptionId: SUB, pastDueSince: "2027-02-01T00:00:00.000Z" })).not.toBe(first);
    expect(lapseAlertKey({ subscriptionId: "44444444-4444-4444-8444-444444444444", pastDueSince: PAST_DUE })).not.toBe(first);
  });

  it("nothing past due, nothing sent; an undelivered alert is not counted as alerted", async () => {
    const none = createRecordingNotifier();
    expect(await runLapseAlerts({ store: emptyLapse, notifier: none, plan: plan(), now: NOW })).toEqual({ found: 0, alerted: 0 });
    expect(none.sent).toHaveLength(0);
    const down = createRecordingNotifier("not_connected");
    const store: LapseStore = { listGraceOver: async () => [{ subscriptionId: SUB, tenantId: TEN, pastDueSince: PAST_DUE }] };
    expect(await runLapseAlerts({ store, notifier: down, plan: plan(), now: NOW })).toEqual({ found: 1, alerted: 0 });
  });

  it("the job runs the step, and it is isolated like the others", async () => {
    const rec = createRecordingNotifier();
    const { d } = deps({ notifier: rec, lapse: { listGraceOver: async () => [{ subscriptionId: SUB, tenantId: TEN, pastDueSince: PAST_DUE }] } });
    const r = await runBillingJob(d);
    expect(r.lapses).toEqual({ found: 1, alerted: 1 });
    expect(rec.sent.map((n) => n.kind)).toContain("billing_lapsed");
    const broken = deps({
      lapse: {
        listGraceOver: async () => {
          throw new Error("db down");
        },
      },
    });
    const b = await runBillingJob(broken.d);
    expect(b.lapses).toEqual({ error: true });
    expect(b.errors).toBe(1);
  });

  it("billing_lapsed reaches the owner and the platform admin", () => {
    expect([...audienceFor("billing_lapsed")].sort()).toEqual(["owner", "platform_admin"]);
    expect(notificationForAlert("billing_lapsed", { tenant_id: TEN }).kind).toBe("billing_lapsed");
  });
});

describe("/api/jobs/billing", () => {
  const runJob = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    runJob.mockReset();
  });

  async function loadRoute() {
    vi.doMock("@/modules/billing/job", async (orig) => ({ ...(await orig<typeof import("@/modules/billing/job")>()), runBillingJob: (...a: unknown[]) => runJob(...a) }));
    vi.doMock("@/server/supabase-admin", () => ({ createServiceClient: () => ({}) }));
    vi.doMock("@/integrations/stripe/client", () => ({ getStripeBilling: () => ({ ok: false, reason: "not_configured" }) }));
    vi.doMock("@/modules/billing/plan", () => ({ getActivePlan: async () => plan() }));
    vi.doMock("@/server/config", () => ({ getConfig: async () => ({}) })); // no stored values
    vi.doMock("@/server/env", () => ({ serverEnv: () => ({ JOB_RUNNER_SECRET: "job-secret-synthetic", CRON_SECRET: "cron-secret-synthetic" }) }));
    return import("@/app/api/jobs/billing/route");
  }
  const req = (method: string, auth?: string) =>
    new NextRequest("http://localhost/api/jobs/billing", { method, headers: auth ? { authorization: auth } : {} });

  it.each([
    ["POST without a secret", (r: Awaited<ReturnType<typeof loadRoute>>) => r.POST(req("POST"))],
    ["POST with a wrong secret", (r: Awaited<ReturnType<typeof loadRoute>>) => r.POST(req("POST", "Bearer nope"))],
    ["POST with the cron secret", (r: Awaited<ReturnType<typeof loadRoute>>) => r.POST(req("POST", "Bearer cron-secret-synthetic"))],
  ])("%s gives 401 and runs nothing", async (_n, call) => {
    const route = await loadRoute();
    const res = await call(route);
    expect(res.status).toBe(401);
    expect(runJob).not.toHaveBeenCalled();
  });

  it("runs with the right secret and returns counts only", async () => {
    runJob.mockResolvedValue({ errors: 0, reconcileStale: false });
    const route = await loadRoute();
    const res = await route.POST(req("POST", "Bearer job-secret-synthetic"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ errors: 0, reconcileStale: false });
    expect(runJob).toHaveBeenCalledTimes(1); // tamper-ok: Q161 removed the GET run, so one run is left
  });
});

describe("the reconcile sweep without Stripe (Q153)", () => {
  async function sweep(mailFailed: number) {
    vi.resetModules();
    vi.doMock("@/integrations/stripe/client", () => ({ getStripeBilling: async () => ({ ok: false, reason: "not_configured" }) }));
    const { runBillingReconcile } = await import("@/modules/billing/reconcile");
    const beats: string[] = [];
    const mail = vi.fn(async () => ({ sent: 1, failed: mailFailed, configured: true }));
    const result = await runBillingReconcile({
      store: {
        listCustomers: async () => [],
        putState: async (_scope, state) => void beats.push(state.lastResult),
        listSubscriptionSummaries: async () => [],
        deadStripeRows: async () => [],
        heartbeatOf: async () => null,
      },
      alert: () => undefined,
      emailPlatformAlerts: mail,
      now: () => NOW.getTime(),
    });
    vi.doUnmock("@/integrations/stripe/client");
    return { result, beats, mail };
  }

  it("says not_configured, never ok, and still emails the platform alerts", async () => {
    const { result, beats, mail } = await sweep(0);
    expect(result.skipped).toBe("not_configured");
    expect(mail).toHaveBeenCalledOnce();
    expect(beats).toEqual(["not_configured"]);
  });

  it("a failed alert email is still partial", async () => {
    expect((await sweep(1)).beats).toEqual(["partial"]);
  });
});

describe("the alert function for the webhook and reconcile code", () => {
  const T = "11111111-1111-4111-8111-111111111111";
  it("turns an alert into the same notification every time, whatever order the ids come in", () => {
    const a = notificationForAlert("payment_failed", { tenant_id: T, invoice_id: "in_1" });
    const b = notificationForAlert("payment_failed", { invoice_id: "in_1", tenant_id: T });
    expect(a).toEqual(b);
    expect(a).toMatchObject({ kind: "payment_failed", tenantId: T });
  });
  it("a different invoice or a different alert kind is a different message", () => {
    const base = notificationForAlert("payment_failed", { tenant_id: T, invoice_id: "in_1" }).dedupeKey;
    expect(notificationForAlert("payment_failed", { tenant_id: T, invoice_id: "in_2" }).dedupeKey).not.toBe(base);
    expect(notificationForAlert("dispute_opened", { tenant_id: T, invoice_id: "in_1" }).dedupeKey).not.toBe(base);
  });
  it("alerts for the platform admin share one kind, and ids that are not ids of ours are never a subject", () => {
    const n = notificationForAlert("stripe_inbox_dead", { inbox_id: "42" });
    expect(n).toMatchObject({ kind: "billing_attention", tenantId: null, subjectId: null });
  });
  it("hands the notification over, and raises when the notifier fails so the caller retries (Q100)", async () => {
    const rec = createRecordingNotifier();
    await createBillingAlert(rec)("refund_failed", { tenant_id: T, d4_id: "22222222-2222-4222-8222-222222222222" });
    expect(rec.sent).toHaveLength(1);
    expect(rec.sent[0]).toMatchObject({ kind: "refund_failed", subjectId: "22222222-2222-4222-8222-222222222222" });
    await expect(createBillingAlert(createRecordingNotifier("not_stored"))("billing_job_stale", { job: "billing-job" })).rejects.toThrow("billing_alert_failed");
  });
});
