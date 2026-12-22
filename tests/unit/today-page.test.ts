import { createElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Q104: Today asks the one in-service rule, with the service client (a manager cannot read billing rows) and the
// tenant id of the signed-in membership. Synthetic only.

const TENANT = "00000000-0000-4000-8000-000000000001";
const SERVICE_CLIENT = { synthetic: "service" };
const readServiceState = vi.fn();
const queue = vi.fn();

vi.mock("@/server/supabase-admin", () => ({ createServiceClient: () => SERVICE_CLIENT }));
vi.mock("@/modules/billing/service-state", () => ({ readServiceState }));
vi.mock("@/modules/tenancy/context", () => ({
  requireMembership: async () => ({ active: { tenantId: TENANT, role: "manager", tenant: { status: "active", timezone: "America/New_York" } } }),
}));
vi.mock("@/modules/calls/queries", () => ({
  getCall: async () => null,
  getToday: async () => ({ needsCount: 0, needsCallers: 0, answered7d: 4, items: [], truncated: false, searching: false, anyCalls: true }),
}));
vi.mock("@/modules/calls/feedback-queries", () => ({ feedbackForCalls: async () => new Map() }));
vi.mock("@/modules/ops/metrics", () => ({ getTenantStatus: async () => ({ delayed: false }) }));
vi.mock("@/components/today/today-queue", () => ({ TodayQueue: (props: object) => (queue(props), null), DetailFrame: () => null }));
vi.mock("@/components/today/pause-banner", () => ({ PauseBanner: () => null }));
vi.mock("@/components/refresh/screen-refresh", () => ({ ScreenRefresh: () => null }));
vi.mock("@/components/ops/delayed-note", () => ({ DelayedNote: () => null }));
vi.mock("@/components/calls/call-detail-view", () => ({ CallDetailView: () => null }));

const { default: TodayPage } = await import("@/app/(app)/page");

async function state(service: string) {
  queue.mockClear();
  readServiceState.mockResolvedValue(service);
  const stream = await renderToReadableStream(createElement(TodayPage, { searchParams: Promise.resolve({}) }));
  await stream.allReady;
  return queue.mock.calls.at(-1)![0] as { state: string; anyCalls: boolean };
}

describe("the Today page", () => {
  it("shows a lapsed business as stopped, to a manager too, and an unreadable state as before", async () => {
    expect(await state("lapsed")).toMatchObject({ state: "stopped", anyCalls: true });
    expect(readServiceState).toHaveBeenCalledWith(SERVICE_CLIENT, TENANT);
    expect(await state("in_service")).toMatchObject({ state: "live" });
    expect(await state("unknown")).toMatchObject({ state: "live" });
  });
});
