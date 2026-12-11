import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const purge = vi.fn();
const sweep = vi.fn();
const oauth = vi.fn();
vi.mock("@/modules/measurement/maintenance", () => ({ purgeUsageSignals: (...a: unknown[]) => purge(...a) }));
vi.mock("@/modules/calls/recording-sweep", () => ({ sweepStaleRecordings: (...a: unknown[]) => sweep(...a) }));
vi.mock("@/modules/scheduling/oauth-maintenance", () => ({ purgeOAuthStates: (...a: unknown[]) => oauth(...a) }));
vi.mock("@/server/supabase-admin", () => ({ createServiceClient: () => ({}) }));
vi.mock("@/server/env", () => ({ serverEnv: () => ({ JOB_RUNNER_SECRET: "job-secret-synthetic", CRON_SECRET: "cron-secret-synthetic" }) }));

const { POST, GET } = await import("@/app/api/jobs/maintenance/route");
const req = (method: string, auth?: string) =>
  new NextRequest("http://localhost/api/jobs/maintenance", { method, headers: auth ? { authorization: auth } : {} });

describe("/api/jobs/maintenance", () => {
  beforeEach(() => {
    purge.mockReset();
    sweep.mockReset();
    oauth.mockReset();
  });

  it.each([
    ["POST without a secret", () => POST(req("POST"))],
    ["POST with a wrong secret", () => POST(req("POST", "Bearer nope"))],
    ["POST with the cron secret", () => POST(req("POST", "Bearer cron-secret-synthetic"))],
    ["GET without a secret", () => GET(req("GET"))],
    ["GET with a wrong secret", () => GET(req("GET", "Bearer nope"))],
  ])("%s gives 401 and purges nothing", async (_n, call) => {
    const res = await call();
    expect(res.status).toBe(401);
    expect(purge).not.toHaveBeenCalled();
    expect(sweep).not.toHaveBeenCalled();
  });

  it("runs the purge with the right secret and returns a count only", async () => {
    purge.mockResolvedValue({ purged: 3 });
    sweep.mockResolvedValue({ checked: 2, recovered: 1, failed: 1 });
    oauth.mockResolvedValue({ purged: 4 });
    const res = await POST(req("POST", "Bearer job-secret-synthetic"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ purged: 3, recordings: { checked: 2, recovered: 1, failed: 1 }, oauthStates: { purged: 4 } });
    const cron = await GET(req("GET", "Bearer cron-secret-synthetic"));
    expect(cron.status).toBe(200);
  });

  it("a failed recording sweep still returns the purge count", async () => {
    purge.mockResolvedValue({ purged: 3 });
    sweep.mockRejectedValue(new Error("boom"));
    oauth.mockResolvedValue({ purged: 4 });
    const res = await POST(req("POST", "Bearer job-secret-synthetic"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ purged: 3, recordings: null, oauthStates: { purged: 4 } });
  });

  it("a failed Google state purge still returns the other results, and the state purge runs even when the sweep failed", async () => {
    purge.mockResolvedValue({ purged: 3 });
    sweep.mockResolvedValue({ checked: 2, recovered: 1, failed: 1 });
    oauth.mockRejectedValue(new Error("boom"));
    const res = await POST(req("POST", "Bearer job-secret-synthetic"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ purged: 3, recordings: { checked: 2, recovered: 1, failed: 1 }, oauthStates: null });
    sweep.mockRejectedValue(new Error("boom"));
    oauth.mockResolvedValue({ purged: 1 });
    expect(await (await POST(req("POST", "Bearer job-secret-synthetic"))).json()).toMatchObject({ recordings: null, oauthStates: { purged: 1 } });
  });
});
