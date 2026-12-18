import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const processInboxBatch = vi.fn((options: { batch?: number; leaseSeconds?: number }) => Promise.resolve(options && { claimed: 0 }));
vi.mock("@/modules/calls/process", () => ({ processInboxBatch: (o: { batch?: number; leaseSeconds?: number }) => processInboxBatch(o) }));
vi.mock("@/server/env", () => ({ serverEnv: () => ({ JOB_RUNNER_SECRET: "job-secret-synthetic", CRON_SECRET: "cron-secret-synthetic" }) }));

const route = await import("@/app/api/jobs/process-inbox/route");

describe("/api/jobs/process-inbox", () => {
  it("claims a lease at least as long as the function may run, so a slow batch does not run twice", async () => {
    const res = await route.POST(
      new NextRequest("http://localhost/api/jobs/process-inbox", { method: "POST", headers: { authorization: "Bearer job-secret-synthetic" } }),
    );
    expect(res.status).toBe(200);
    expect(processInboxBatch.mock.calls[0]?.[0]?.leaseSeconds).toBe(300);
    expect(route.maxDuration).toBe(300);
  });
});
