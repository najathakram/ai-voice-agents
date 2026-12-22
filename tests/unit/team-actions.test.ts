import { beforeEach, describe, expect, it, vi } from "vitest";
import { cancelInvitation, resendInvitation } from "@/modules/team/actions";
import { teamMessage } from "@/modules/team/model";
import { AuthorizationError } from "@/modules/tenancy/context";

/** Resend and Cancel on an invitation that closed while the page was open: not "you are not an owner". */
const fake = vi.hoisted(() => ({ requireRole: vi.fn(), send: vi.fn(), rpc: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: fake.rpc }) }));
vi.mock("@/modules/team/send", () => ({ sendInvitationEmail: fake.send }));
vi.mock("@/modules/tenancy/context", () => ({
  AuthorizationError: class extends Error {
    constructor(public reason: string) {
      super(reason);
    }
  },
  requireRole: fake.requireRole,
}));

const input = { tenantId: "t-1", invitationId: "11111111-1111-4111-8111-111111111111" };
const CLOSED = "This invitation is no longer open. The list now shows the latest.";

beforeEach(() => {
  vi.resetAllMocks();
  fake.requireRole.mockResolvedValue({ active: { tenantId: "t-1" } });
  fake.send.mockResolvedValue({ status: "not_found" });
  fake.rpc.mockResolvedValue({ data: { error: "not_found" }, error: null });
});

describe.each([
  ["resend", resendInvitation],
  ["cancel", cancelInvitation],
])("%s an invitation", (_, action) => {
  it("an owner is told a closed invitation is no longer open", async () => {
    const r = await action(input);
    expect(r).toEqual({ ok: false, code: "invite_closed" });
    expect(r.ok ? "" : teamMessage(r.code)).toBe(CLOSED);
  });

  it("someone who is not an owner is still told that, and nothing is touched", async () => {
    fake.requireRole.mockRejectedValue(new AuthorizationError("forbidden" as never));
    expect(await action(input)).toEqual({ ok: false, code: "forbidden" });
    expect(fake.send).not.toHaveBeenCalled();
    expect(fake.rpc).not.toHaveBeenCalled();
  });
});
