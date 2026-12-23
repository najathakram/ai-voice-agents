import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const refresh = vi.fn();
const purge = vi.fn();
const metrics = vi.fn();
vi.mock("@/modules/ops/metrics", () => ({
  refreshOpsStatus: (...a: unknown[]) => refresh(...a),
  purgeProcessedInbox: (...a: unknown[]) => purge(...a),
  fetchOpsMetricsService: (...a: unknown[]) => metrics(...a),
}));
vi.mock("@/server/supabase-admin", () => ({ createServiceClient: () => ({}) }));
vi.mock("@/server/env", () => ({ serverEnv: () => ({ JOB_RUNNER_SECRET: "job-secret-synthetic", CRON_SECRET: "cron-secret-synthetic" }) }));

const { POST, GET } = await import("@/app/api/jobs/ops/route");
const req = (method: string, auth?: string, query = "") =>
  new NextRequest(`http://localhost/api/jobs/ops${query}`, { method, headers: auth ? { authorization: auth } : {} });

describe("/api/jobs/ops", () => {
  beforeEach(() => {
    refresh.mockReset();
    purge.mockReset();
    metrics.mockReset();
  });

  it.each([
    ["POST without a secret", () => POST(req("POST"))],
    ["POST with the cron secret", () => POST(req("POST", "Bearer cron-secret-synthetic"))],
    ["metrics without a secret", () => GET(req("GET", undefined, "?metrics=1"))],
    ["metrics with the cron secret", () => GET(req("GET", "Bearer cron-secret-synthetic", "?metrics=1"))],
  ])("%s gives 401 and does nothing", async (_n, call) => {
    const res = await call();
    expect(res.status).toBe(401);
    expect(refresh).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
    expect(metrics).not.toHaveBeenCalled();
  });

  it.each([
    ["GET without a secret", () => GET(req("GET"))],
    ["GET with the job secret (there is no GET run)", () => GET(req("GET", "Bearer job-secret-synthetic"))],
  ])("%s gives 405 and does nothing", async (_n, call) => {
    expect((await call()).status).toBe(405);
    expect(refresh).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
    expect(metrics).not.toHaveBeenCalled();
  });

  it("runs refresh and purge and returns counts only", async () => {
    refresh.mockResolvedValue({ globalDelayed: false, bad: false, delayedTenants: 0 });
    purge.mockResolvedValue({ purged: 4 });
    const res = await POST(req("POST", "Bearer job-secret-synthetic"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: { globalDelayed: false, bad: false, delayedTenants: 0 }, purged: 4 });
    expect((await GET(req("GET", "Bearer cron-secret-synthetic"))).status).toBe(405);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("a failed purge still returns the status, and both failing is a 500 with no detail", async () => {
    refresh.mockResolvedValue({ globalDelayed: true, bad: true, delayedTenants: 1 });
    purge.mockRejectedValue(new Error("boom"));
    const half = await POST(req("POST", "Bearer job-secret-synthetic"));
    expect(half.status).toBe(200);
    expect(await half.json()).toEqual({ status: { globalDelayed: true, bad: true, delayedTenants: 1 }, purged: null });
    refresh.mockRejectedValue(new Error("boom"));
    const both = await POST(req("POST", "Bearer job-secret-synthetic"));
    expect(both.status).toBe(500);
    expect(await both.json()).toEqual({ error: "failed" });
  });

  it("serves metrics JSON to the job secret", async () => {
    metrics.mockResolvedValue({ lag: { samples: 0 }, lanes: {} });
    const res = await GET(req("GET", "Bearer job-secret-synthetic", "?metrics=1"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ lag: { samples: 0 }, lanes: {} });
  });
});
