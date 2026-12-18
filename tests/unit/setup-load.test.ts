import { describe, expect, it, vi } from "vitest";
import { loadSetupData, type SetupReaders } from "@/modules/setup/load";

const planView = { monthlyCents: 29900, setupCents: 59900, allowanceMinutes: 1000 };

function readers() {
  const client = { marker: "service" };
  const r = {
    full: vi.fn(async () => ({ state: "active", firstPaymentRecorded: true, plan: planView })),
    stateOnly: vi.fn(async () => ({ state: "none", firstPaymentRecorded: false, plan: planView })),
    serviceClient: vi.fn(() => client),
  };
  return { r, client, as: r as unknown as SetupReaders };
}

describe("loadSetupData: which reader each role uses", () => {
  it("owner: the full page reader with their own client, no service client", async () => {
    const { r, as } = readers();
    const data = await loadSetupData("t-1", "owner", as);
    expect(r.full).toHaveBeenCalledWith("t-1");
    expect(r.stateOnly).not.toHaveBeenCalled();
    expect(r.serviceClient).not.toHaveBeenCalled();
    expect(data).toMatchObject({ state: "active", firstPaymentRecorded: true });
  });

  it.each(["manager", "staff"] as const)("%s: only the subscription reader, with the service client and the verified tenant", async (role) => {
    const { r, client, as } = readers();
    const data = await loadSetupData("t-2", role, as);
    expect(r.stateOnly).toHaveBeenCalledWith("t-2", { client });
    expect(r.full).not.toHaveBeenCalled();
    expect(data).toMatchObject({ state: "none", firstPaymentRecorded: false });
  });

  it("a failed read is not swallowed", async () => {
    const { r, as } = readers();
    r.stateOnly.mockRejectedValueOnce(new Error("billing read failed"));
    await expect(loadSetupData("t-3", "manager", as)).rejects.toThrow("billing read failed");
  });
});
