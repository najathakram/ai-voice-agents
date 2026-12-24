import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EmailMessage, EmailProvider } from "@/integrations/email/provider";
import { syncSubscription, type BillingEventStore } from "@/modules/billing/events";
import { createStrictStripeFake } from "@/integrations/stripe/fake";
import type { StripeSubscription } from "@/integrations/stripe/billing";
import { runBillingJob, runOwnerAlertRetry, type BillingJobDeps } from "@/modules/billing/job";
import { countUndeliveredAlerts, createBillingAlert, createBillingNotifier, notificationForAlert, type BillingNotification } from "@/modules/billing/notifier";
import { parsePlanRow } from "@/modules/billing/plan";
import { createPlatformAlertStore, runPlatformAlertEmails } from "@/modules/billing/platform-alerts";
import { refundAlertKeys } from "@/modules/billing/refund";

/**
 * Owner and platform admin alerts end to end, with the real notifier, the real row store and the real job over an in-memory
 * billing_alerts table and an owner channel (notify_service) that can be switched off. What the owner was told is counted by
 * dedupe key, the way the database keeps it, so "told twice" would show as a second key.
 */
const T = "11111111-1111-4111-8111-111111111111";
const SUB = "33333333-3333-4333-8333-333333333333";
const D4 = "44444444-4444-4444-8444-444444444444";
const OWNER_ACCEPTS = ["usage_80", "usage_100", "payment_failed", "billing_lapsed", "refund_proposed", "setup_fee_refunded"];

interface Row {
  id: string;
  kind: string;
  tenant_id: string | null;
  dedupe_key: string;
  result: string;
  created_at: string;
  delivered_at: string | null;
}

function world() {
  const clock = { now: new Date("2026-12-20T12:00:00Z") };
  const rows: Row[] = [];
  const owner = { up: true, told: [] as string[] };
  const mails: EmailMessage[] = [];
  const client = {
    rpc: async (fn: string, a: { p_kind: string; p_tenant_id?: string; p_dedupe_key: string; p_result: string }) => {
      if (fn === "notify_service") {
        if (!owner.up) return { data: null, error: { code: "XX000" } };
        if (!OWNER_ACCEPTS.includes(a.p_kind)) return { data: { error: "invalid" }, error: null };
        if (!owner.told.includes(a.p_dedupe_key)) owner.told.push(a.p_dedupe_key);
        return { data: { event_id: "e", created: true }, error: null };
      }
      if (fn === "billing_alert_record") {
        if (rows.some((r) => r.dedupe_key === a.p_dedupe_key)) return { data: false, error: null };
        const id = `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`;
        rows.push({ id, kind: a.p_kind, tenant_id: a.p_tenant_id ?? null, dedupe_key: a.p_dedupe_key, result: a.p_result, created_at: clock.now.toISOString(), delivered_at: null });
        return { data: true, error: null };
      }
      const row = rows.find((r) => r.dedupe_key === a.p_dedupe_key && r.delivered_at === null);
      if (row) row.delivered_at = clock.now.toISOString();
      return { data: Boolean(row), error: null };
    },
    from: () => ({
      select: (_cols: string, opts?: { head?: boolean }) => {
        const f: { kinds: string[] | null; limit: number } = { kinds: null, limit: Infinity };
        const q = {
          is: () => q,
          in: (_c: string, kinds: string[]) => ((f.kinds = kinds), q),
          order: () => q,
          limit: (n: number) => ((f.limit = n), q),
          then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
            const m = rows.filter((r) => r.delivered_at === null && (!f.kinds || f.kinds.includes(r.kind)));
            return Promise.resolve(opts?.head ? { count: m.length, error: null } : { data: m.slice(0, f.limit), error: null }).then(res, rej);
          },
        };
        return q;
      },
    }),
  } as unknown as SupabaseClient;
  const email: EmailProvider = {
    configured: () => true,
    send: async (m) => (mails.push(m), { kind: "sent", providerMessageId: `re_${mails.length}` }),
  };
  // The one subscription's row as billing_apply_subscription leaves it: the spell start is set by past_due and unpaid, kept by canceled, cleared by anything else.
  const db = { status: "none", pastDueSince: null as string | null };
  const stamp = () => clock.now.toISOString().replace("Z", "+00:00");
  const eventStore = {
    tenantForCustomer: async () => T,
    planCodeForPrices: async () => "test_plan",
    listSubscriptions: async () => [{ id: SUB, stripe_subscription_id: "sub_1", status: db.status, past_due_since: db.pastDueSince }],
    applySubscription: async (a: { status: string }) => {
      db.pastDueSince = ["past_due", "unpaid"].includes(a.status) ? (db.pastDueSince ?? stamp()) : a.status === "canceled" ? db.pastDueSince : null;
      db.status = a.status;
      return { applied: true };
    },
  } as unknown as BillingEventStore;
  let stripeSub: StripeSubscription = { id: "sub_1", customerId: "cus_A", status: "active", pauseCollection: false, cancelAtPeriodEnd: false, canceledAt: null, currentPeriodStart: 1_790_000_000, currentPeriodEnd: 1_792_592_000, priceIds: ["price_monthly1"], created: 1_790_000_000 };
  const stripe = createStrictStripeFake({ subscriptions: { retrieve: async () => stripeSub } }).stripe;
  /** Stripe reports the subscription in this state; the webhook handler applies it and raises its alerts. */
  const stripeSays = async (over: Partial<StripeSubscription>) => {
    stripeSub = { ...stripeSub, ...over };
    return syncSubscription({ stripe, store: eventStore, alert: createBillingAlert(notifier), now: () => clock.now.getTime() } as never, "sub_1");
  };
  const store = createPlatformAlertStore(client);
  const notifier = createBillingNotifier(client);
  const mailAdmin = () => runPlatformAlertEmails({ store, email, to: "admin@synthetic.test" });
  const count = () => countUndeliveredAlerts(client);
  const plan = parsePlanRow({
    code: "test_plan", currency: "usd", monthly_price_id: null, setup_price_id: null, portal_configuration_id: null,
    monthly_cents: 12_300, setup_cents: 45_600, allowance_minutes: 100, overage_cents_per_minute: 10, alert_thresholds: [80, 100],
    grace_days: 7, rounding: "period_ceil", min_real_call_seconds: 10, refund_window_hours: 336, settle_hours: 2,
    refund_mode: "approve", auto_approve_after_hours: 72, overage_mode: "off", cancel_after_refund: false,
    second_setup_fee: false, excluded_dispositions: [],
  });
  const job = () =>
    runBillingJob({
      usage: { listTenantsToBook: async () => [], bookCalls: async () => ({ scanned: 0, booked: 0, adjusted: 0, waiting: 0, hasMore: false }), listAlertCandidates: async () => [], markAlert: async () => true },
      overage: { listClosable: async () => [], listInStates: async () => [], closePeriod: async () => ({ closed: false, state: null }), transition: async () => false },
      refund: { listRows: async () => [], seam: async () => "unknown", callFacts: async () => ({ completedEver: 0, sample: [] }), transition: async () => false },
      lapse: { listGraceOver: async (graceDays, now) => (db.status === "past_due" && db.pastDueSince && Date.parse(db.pastDueSince) <= now.getTime() - graceDays * 86_400_000 ? [{ subscriptionId: SUB, tenantId: T, pastDueSince: db.pastDueSince }] : []) },
      lapsedService: { listLapsed: async () => ({ businesses: [], capped: false }), activitySince: async () => ({ calls: 0, texts: 0 }) },
      serviceHold: async () => ({ switched: 0, restored: 0, failed: 0, unknown: 0, deferred: 0 }),
      alertStore: store,
      heartbeat: { lastRun: async () => new Date(clock.now.getTime() - 60_000), write: async () => undefined },
      emailPlatformAlerts: mailAdmin,
      countUndelivered: count,
      stripe: null,
      getPlan: async () => plan,
      notifier,
      now: () => clock.now,
    } satisfies BillingJobDeps);
  return { clock, rows, owner, mails, notifier, store, mailAdmin, count, job, stripeSays, db };
}

const proposed: BillingNotification = { kind: "billing_lapsed", tenantId: T, subjectId: D4, dedupeKey: `lapsed:${D4}:2026-12-19T00:00:00+00:00` };
const failedPayment = notificationForAlert("payment_failed", { tenant_id: T, invoice_id: "in_1" });

describe("a kind the owner and the platform admin are both told", () => {
  it("the owner is told first: the admin is still mailed, once, and raising it again tells neither a second time", async () => {
    const w = world();
    expect(await w.notifier.notify(proposed)).toBe("sent");
    expect(w.owner.told).toEqual([proposed.dedupeKey]);
    expect(await w.count()).toBe(1); // the admin's row waits for the admin's mail
    expect(await w.mailAdmin()).toMatchObject({ sent: 1, failed: 0 });
    expect(w.mails.map((m) => m.subject)).toEqual(["oiee billing alert: billing_lapsed"]);
    expect(await w.count()).toBe(0);
    expect(await w.notifier.notify(proposed)).toBe("sent"); // the next job run raises it again while it waits
    expect(await w.mailAdmin()).toMatchObject({ sent: 0 });
    expect(w.mails).toHaveLength(1);
    expect(w.owner.told).toHaveLength(1);
    expect(await w.count()).toBe(0);
  });

  it("the admin is mailed first and the owner hand-off had failed: the owner is still told, once, by the job, and the admin is not mailed again", async () => {
    const w = world();
    w.owner.up = false;
    expect(await w.notifier.notify(proposed)).toBe("failed");
    expect(await w.count()).toBe(2); // the owner's row and the admin's row
    expect(await w.mailAdmin()).toMatchObject({ sent: 1 });
    expect(await w.count()).toBe(1); // the admin's mail did not hide the owner's row
    expect(w.owner.told).toHaveLength(0);
    w.owner.up = true;
    const r = await w.job();
    expect(r.ownerAlerts).toEqual({ found: 1, sent: 1, expired: 0 });
    expect(w.owner.told).toEqual([proposed.dedupeKey]);
    expect(r.undelivered_alerts).toBe(0);
    expect(w.mails).toHaveLength(1);
    await w.job();
    expect(w.owner.told).toHaveLength(1);
    expect(w.mails).toHaveLength(1);
  });
});

describe("an owner alert that was raised once and failed once (a failed payment, an ended plan, a refund paid)", () => {
  it("is handed over again by the billing job with its own key, and the undelivered count reaches 0", async () => {
    const w = world();
    w.owner.up = false;
    expect(await w.notifier.notify(failedPayment)).toBe("failed");
    expect(await w.count()).toBe(1);
    const stuck = await w.job(); // still down: nothing is lost, nothing is told
    expect(stuck.ownerAlerts).toEqual({ found: 1, sent: 0, expired: 0 });
    expect(stuck.undelivered_alerts).toBe(1);
    w.owner.up = true;
    const r = await w.job();
    expect(r.ownerAlerts).toEqual({ found: 1, sent: 1, expired: 0 });
    expect(r.undelivered_alerts).toBe(0);
    expect(r.errors).toBe(0);
    expect(w.owner.told).toEqual([failedPayment.dedupeKey]);
    expect((await w.job()).ownerAlerts).toEqual({ found: 0, sent: 0, expired: 0 });
    expect(w.owner.told).toHaveLength(1);
  });

  const overdue = (w: ReturnType<typeof world>) => (w.clock.now = new Date(w.clock.now.getTime() + 24 * 3_600_000 + 1));

  it("a row older than 24 hours is not sent as news: one admin alert says the owner was not told, the row is closed, and the next run does nothing", async () => {
    const w = world();
    w.owner.up = false;
    await w.notifier.notify(failedPayment);
    w.owner.up = true;
    overdue(w);
    const r = await w.job();
    expect(r.ownerAlerts).toEqual({ found: 0, sent: 0, expired: 1 });
    expect(w.owner.told).toHaveLength(0);
    expect(w.rows.filter((x) => x.kind === "billing_attention").map((x) => x.dedupe_key)).toEqual([`owner_not_told:${failedPayment.dedupeKey}`]);
    expect(w.mails.map((m) => m.subject)).toEqual(["oiee billing alert: billing_attention"]);
    expect(r.undelivered_alerts).toBe(0);
    expect(r.errors).toBe(0);
    const again = await w.job();
    expect(again.ownerAlerts).toEqual({ found: 0, sent: 0, expired: 0 });
    expect(w.mails).toHaveLength(1);
    expect(w.rows).toHaveLength(2);
  });

  it("a crash after the admin alert was recorded and before the old row was closed: the next run records nothing twice and closes the row", async () => {
    const w = world();
    w.owner.up = false;
    await w.notifier.notify(failedPayment);
    w.owner.up = true;
    overdue(w);
    await w.notifier.notify({ kind: "billing_attention", tenantId: T, subjectId: null, dedupeKey: `owner_not_told:${failedPayment.dedupeKey}` }); // recorded, then the crash
    expect(w.rows.filter((x) => x.delivered_at === null)).toHaveLength(2);
    const r = await w.job();
    expect(r.ownerAlerts).toEqual({ found: 0, sent: 0, expired: 1 });
    expect(w.rows).toHaveLength(2);
    expect(w.mails).toHaveLength(1);
    expect(r.undelivered_alerts).toBe(0);
  });

  it("an expired row stays open when the admin alert could not be recorded: nothing is closed and nothing is counted as expired", async () => {
    const w = world();
    w.owner.up = false;
    await w.notifier.notify(failedPayment);
    overdue(w);
    const closed: string[] = [];
    const notified: string[] = [];
    const r = await runOwnerAlertRetry({
      store: { ...w.store, markDelivered: async (key: string) => void closed.push(key) } as never,
      notifier: { notify: async (n) => (notified.push(n.kind), n.kind === "billing_attention" ? "not_stored" : "sent") },
      now: w.clock.now,
    });
    expect(notified).toEqual(["billing_attention"]);
    expect(closed).toEqual([]);
    expect(r).toEqual({ found: 0, sent: 0, expired: 0 });
  });

  it("a usage alert is left to the usage step, which works it out again from the period", async () => {
    const w = world();
    w.owner.up = false;
    await w.notifier.notify({ kind: "usage_80", tenantId: T, subjectId: SUB, dedupeKey: `usage_80:${SUB}` });
    w.owner.up = true;
    const r = await w.job();
    expect(r.ownerAlerts).toEqual({ found: 0, sent: 0, expired: 0 });
    expect(w.owner.told).toHaveLength(0);
  });
});

describe("the refund paid is told by the webhook and by the announce step", () => {
  it("with one dedupe key, so the owner gets one message", () => {
    const fromWebhook = notificationForAlert("setup_fee_refunded", { tenant_id: T, d4_id: D4, refund_id: "re_1" });
    expect(fromWebhook.dedupeKey).toBe(refundAlertKeys.succeeded({ id: D4 }));
    expect(fromWebhook).toMatchObject({ kind: "setup_fee_refunded", tenantId: T, subjectId: D4 });
  });
});

describe("one owner notice per spell of non-payment, whichever path raises it", () => {
  const days = (w: ReturnType<typeof world>, n: number) => (w.clock.now = new Date(w.clock.now.getTime() + n * 86_400_000));
  const lapsedKeys = (w: ReturnType<typeof world>) => w.owner.told.filter((k) => k.includes("lapsed") || k.includes("billing_lapsed"));
  const adminRows = (w: ReturnType<typeof world>) => w.rows.filter((r) => r.kind === "platform_billing_lapsed");

  it("grace over, then unpaid, then a new cycle, then canceled: the owner is told once and the admin row is one", async () => {
    const w = world();
    await w.stripeSays({ status: "past_due" });
    expect(w.owner.told).toHaveLength(0); // still in grace
    days(w, 8);
    await w.job(); // grace over
    expect(lapsedKeys(w)).toEqual([`lapsed:${SUB}:${w.db.pastDueSince}`]);
    await w.stripeSays({ status: "unpaid" });
    await w.stripeSays({ status: "unpaid", currentPeriodStart: 1_792_592_000, currentPeriodEnd: 1_795_184_000 });
    await w.stripeSays({ status: "canceled", canceledAt: 1_793_000_000 });
    await w.job();
    expect(lapsedKeys(w)).toHaveLength(1);
    expect(adminRows(w)).toHaveLength(1);
  });

  it("unpaid and canceled with no grace-over notice in between are still one notice", async () => {
    const w = world();
    await w.stripeSays({ status: "past_due" });
    await w.stripeSays({ status: "unpaid" });
    await w.stripeSays({ status: "unpaid", currentPeriodStart: 1_792_592_000, currentPeriodEnd: 1_795_184_000 });
    await w.stripeSays({ status: "canceled", canceledAt: 1_793_000_000 });
    days(w, 8);
    await w.job();
    expect(lapsedKeys(w)).toEqual([`lapsed:${SUB}:${w.db.pastDueSince}`]);
    expect(adminRows(w)).toHaveLength(1);
  });

  it("a recovery ends the spell: the next spell is a second notice", async () => {
    const w = world();
    await w.stripeSays({ status: "past_due" });
    await w.stripeSays({ status: "unpaid" });
    const first = w.db.pastDueSince;
    days(w, 3);
    await w.stripeSays({ status: "active" });
    expect(w.db.pastDueSince).toBeNull();
    days(w, 3);
    await w.stripeSays({ status: "past_due" });
    await w.stripeSays({ status: "unpaid" });
    expect(w.db.pastDueSince).not.toBe(first);
    expect(lapsedKeys(w)).toEqual([`lapsed:${SUB}:${first}`, `lapsed:${SUB}:${w.db.pastDueSince}`]);
    expect(adminRows(w)).toHaveLength(2);
  });

  it("canceled straight from active is one notice, and the same event twice is still one", async () => {
    const w = world();
    await w.stripeSays({ status: "active" });
    await w.stripeSays({ status: "canceled", canceledAt: 1_793_000_000 });
    await w.stripeSays({ status: "canceled", canceledAt: 1_793_000_000 });
    expect(lapsedKeys(w)).toHaveLength(1);
    expect(w.owner.told[0]).toContain("canceled_1793000000");
    expect(adminRows(w)).toHaveLength(1);
  });
});
