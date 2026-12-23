import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { resetServerEnvForTests } from "@/server/env";

// Q161: the job secret is the only way into the job routes. A CRON_SECRET left in an environment opens nothing.
const refresh = vi.fn();
const purge = vi.fn();
const metrics = vi.fn();
const db = vi.fn(() => ({}));
vi.mock("@/modules/ops/metrics", () => ({
  refreshOpsStatus: (...a: unknown[]) => refresh(...a),
  purgeProcessedInbox: (...a: unknown[]) => purge(...a),
  fetchOpsMetricsService: (...a: unknown[]) => metrics(...a),
}));
vi.mock("@/server/supabase-admin", () => ({ createServiceClient: () => db() }));

const routes = {
  billing: await import("@/app/api/jobs/billing/route"),
  "billing-reconcile": await import("@/app/api/jobs/billing-reconcile/route"),
  maintenance: await import("@/app/api/jobs/maintenance/route"),
  notifications: await import("@/app/api/jobs/notifications/route"),
  ops: await import("@/app/api/jobs/ops/route"),
  "process-inbox": await import("@/app/api/jobs/process-inbox/route"),
  reconcile: await import("@/app/api/jobs/reconcile/route"),
  recordings: await import("@/app/api/jobs/recordings/route"),
  routing: await import("@/app/api/jobs/routing/route"),
  scheduling: await import("@/app/api/jobs/scheduling/route"),
  texts: await import("@/app/api/jobs/texts/route"),
};

const req = (path: string, method: string, secret?: string) =>
  new NextRequest(`http://localhost/api/jobs/${path}`, { method, headers: secret ? { authorization: `Bearer ${secret}` } : {} });

describe("job routes take the job secret only", () => {
  beforeAll(() => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-synthetic");
    vi.stubEnv("JOB_RUNNER_SECRET", "job-secret-synthetic");
    vi.stubEnv("CRON_SECRET", "cron-secret-synthetic");
    resetServerEnvForTests();
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    resetServerEnvForTests();
  });

  it("covers every job route", async () => {
    const { readdirSync } = await import("node:fs");
    expect(Object.keys(routes).sort()).toEqual(readdirSync("src/app/api/jobs").sort());
  });

  it.each(Object.entries(routes))("%s: GET exists only for ops; POST refuses a missing, wrong or old secret", async (name, route) => {
    expect("GET" in route).toBe(name === "ops");
    for (const secret of [undefined, "nope", "cron-secret-synthetic"]) {
      expect((await route.POST(req(name, "POST", secret))).status).toBe(401);
    }
    expect(db).not.toHaveBeenCalled();
  });

  it.each([undefined, "cron-secret-synthetic", "job-secret-synthetic"])("GET ops without metrics=1 is 405 and runs nothing (secret %s)", async (secret) => {
    for (const path of ["ops", "ops?metrics=0"]) {
      const res = await routes.ops.GET(req(path, "GET", secret));
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
    expect(db).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
    expect(metrics).not.toHaveBeenCalled();
  });
});
