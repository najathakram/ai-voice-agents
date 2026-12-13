/** D01 (S9): the release check refuses while a money or job gate is open. judge() is pure; main() is driven with injected facts. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { JOB_INTERVALS, judge, main, type Facts } from "../../scripts/release-check.mjs";

const NOW = Date.parse("2026-12-13T12:00:00Z");
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const plan = (over: Partial<Facts["plans"][number]> = {}) => ({ code: "standard", refund_mode: "approve", overage_mode: "off", active: true, ...over });
const clean = (over: Partial<Facts> = {}): Facts => ({
  plans: [plan()],
  undelivered: {},
  heartbeats: {
    "billing-job": { last_run_at: minutesAgo(1), last_result: "ok" },
    "billing-reconcile-job": { last_run_at: minutesAgo(1), last_result: "ok" },
  },
  billingRows: 25,
  unverifiedBilling: 0,
  s5f3: "DEFERRED",
  ...over,
});
const gates = (f: Facts) => judge(f, NOW).map((g) => g.gate);

describe("billing_plan gate", () => {
  it("passes clean facts", () => expect(judge(clean(), NOW)).toEqual([]));
  it("refuses overage on while a billing contract row is UNVERIFIED", () => {
    expect(gates(clean({ plans: [plan({ overage_mode: "review" })], unverifiedBilling: 1, s5f3: "DONE" }))).toEqual(["billing_plan"]);
  });
  it("refuses auto refunds while a billing contract row is UNVERIFIED, and only then", () => {
    expect(gates(clean({ plans: [plan({ refund_mode: "auto" })], unverifiedBilling: 1 }))).toEqual(["billing_plan"]);
    expect(gates(clean({ plans: [plan({ refund_mode: "auto" })], unverifiedBilling: 0 }))).toEqual([]);
  });
  it("treats a register with no billing rows as unverified", () => {
    expect(gates(clean({ plans: [plan({ refund_mode: "auto" })], billingRows: 0 }))).toEqual(["billing_plan"]);
    expect(gates(clean({ plans: [plan({ overage_mode: "review" })], billingRows: 0, s5f3: "DONE" }))).toEqual(["billing_plan"]);
    expect(gates(clean({ billingRows: 0 }))).toEqual([]);
  });
  it("refuses overage on while S5-F3 is not DONE, and passes once it is", () => {
    expect(gates(clean({ plans: [plan({ overage_mode: "auto" })], s5f3: "DEFERRED" }))).toEqual(["billing_plan"]);
    expect(gates(clean({ plans: [plan({ overage_mode: "auto" })], s5f3: "DONE" }))).toEqual([]);
  });
  it("needs exactly one active plan; an inactive plan is ignored", () => {
    expect(gates(clean({ plans: [] }))).toEqual(["billing_plan"]);
    expect(gates(clean({ plans: [plan({ active: false })] }))).toEqual(["billing_plan"]);
    expect(gates(clean({ plans: [plan(), plan({ code: "second" })] }))).toEqual(["billing_plan"]);
    expect(gates(clean({ plans: [plan(), plan({ code: "old", overage_mode: "auto", active: false })] }))).toEqual([]);
  });
});

describe("undelivered_alerts gate", () => {
  it("fails on any undelivered row, naming kinds and counts and the runbook, never a key", () => {
    const [g, ...rest] = judge(clean({ undelivered: { refund_proposed: 1 } }), NOW) as [{ gate: string; why: string }];
    expect(rest).toEqual([]);
    expect(g.gate).toBe("undelivered_alerts");
    expect(g.why).toContain("refund_proposed");
    expect(g.why).toContain("Reviewing undelivered alerts");
    expect(g.why).not.toContain(":");
  });
});

describe("billing_jobs gate", () => {
  const hb = (scope: string, last_run_at: string | null, last_result: string | null = "ok") => ({ ...clean().heartbeats, [scope]: { last_run_at, last_result } });
  it("fails when a heartbeat is missing", () => {
    expect(gates(clean({ heartbeats: { "billing-job": null, "billing-reconcile-job": clean().heartbeats["billing-reconcile-job"] ?? null } }))).toEqual(["billing_jobs"]);
    expect(gates(clean({ heartbeats: {} }))).toEqual(["billing_jobs"]);
  });
  it("passes at exactly twice the interval and fails just over", () => {
    expect(gates(clean({ heartbeats: hb("billing-job", minutesAgo(30)) }))).toEqual([]);
    expect(gates(clean({ heartbeats: hb("billing-job", minutesAgo(31)) }))).toEqual(["billing_jobs"]);
    expect(gates(clean({ heartbeats: hb("billing-reconcile-job", minutesAgo(120)) }))).toEqual([]);
    expect(gates(clean({ heartbeats: hb("billing-reconcile-job", minutesAgo(121)) }))).toEqual(["billing_jobs"]);
  });
  it("fails on a result that is not ok or a run time that is not a date", () => {
    expect(gates(clean({ heartbeats: hb("billing-job", minutesAgo(1), "errors:1") }))).toEqual(["billing_jobs"]);
    expect(gates(clean({ heartbeats: hb("billing-job", null) }))).toEqual(["billing_jobs"]);
  });
  it("mirrors the intervals the jobs themselves use", () => {
    const src = readFileSync("src/modules/billing/reconcile.ts", "utf8");
    expect(JOB_INTERVALS["billing-job"]).toBe(Number(/BILLING_JOB_INTERVAL_MINUTES = (\d+)/.exec(src)![1]));
    expect(JOB_INTERVALS["billing-reconcile-job"]).toBe(Number(/BILLING_RECONCILE_INTERVAL_MINUTES = (\d+)/.exec(src)![1]));
  });
});

describe("main", () => {
  const env = { NEXT_PUBLIC_SUPABASE_URL: "http://secret-host.invalid:54321", SUPABASE_SERVICE_ROLE_KEY: "service-key-do-not-print" };
  const run = (e: Record<string, string | undefined>, facts: Facts | Error) => {
    const lines: string[] = [];
    const gather = async () => { if (facts instanceof Error) throw facts; return facts; };
    return main(e, { gather, log: (l) => lines.push(l), now: () => NOW }).then((code) => ({ code, out: lines.join("\n") }));
  };
  it("exits 2 when an environment variable is missing", async () => {
    expect((await run({}, clean())).code).toBe(2);
    expect((await run({ NEXT_PUBLIC_SUPABASE_URL: env.NEXT_PUBLIC_SUPABASE_URL }, clean())).code).toBe(2);
    expect((await run({ SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY }, clean())).code).toBe(2);
  });
  it("exits 0 when every gate passes", async () => expect((await run(env, clean())).code).toBe(0));
  it("exits 1 with one FAIL line per failed gate, and prints no URL, key or id", async () => {
    const r = await run(env, clean({ undelivered: { refund_proposed: 1 }, heartbeats: {} }));
    expect(r.code).toBe(1);
    expect(r.out.split("\n").filter((l) => l.startsWith("FAIL "))).toHaveLength(2);
    expect(r.out).toMatch(/^FAIL undelivered_alerts: /m);
    expect(r.out).toMatch(/^FAIL billing_jobs: /m);
    expect(r.out).not.toContain("secret-host");
    expect(r.out).not.toContain("service-key");
  });
  it("exits 2 when a read fails, without printing the error text", async () => {
    const r = await run(env, new Error("connect ECONNREFUSED http://secret-host.invalid:54321 key service-key-do-not-print"));
    expect(r.code).toBe(2);
    expect(r.out).not.toContain("secret-host");
    expect(r.out).not.toContain("service-key");
  });
});
