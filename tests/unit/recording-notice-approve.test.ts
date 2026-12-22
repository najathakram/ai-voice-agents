import { describe, expect, it, vi } from "vitest";
import { agentMessage } from "@/modules/receptionist/agent-screen";
import { RECORDING_NOTICE_REFUSED } from "@/modules/receptionist/notice";

// Q131: the database stores any notice, so the server refuses it at save and at approve. Synthetic only.

const rpc = vi.fn(async () => ({ error: null }));
let notice: string | null = "Recording is off.";
const content = () => ({
  companyName: "Example Plumbing", greeting: "Thanks for calling.", recordingNotice: notice, about: "", services: [], serviceArea: { summary: "", zips: [] },
  faqs: [], policies: [], emergency: { script: "", escalateTo: "callback" }, neverSay: [],
});
const client = {
  rpc,
  from() {
    const row = () => ({ status: "draft", revision: 1, content: content() });
    const q = {
      select: () => q, eq: () => q, in: () => q,
      maybeSingle: async () => ({ data: row(), error: null }),
      then: (ok: (v: unknown) => void) => ok({ data: [row()], error: null }),
    };
    return q;
  },
};
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client }));
vi.mock("@/modules/tenancy/context", () => ({
  AuthorizationError: class extends Error {},
  requireRole: async () => ({ userId: "u", active: { tenantId: "t", tenant: { name: "Example Plumbing", timezone: "America/Chicago" } } }),
}));

const { publishKnowledge, saveFaq } = await import("@/modules/receptionist/agent-actions");
const DRAFT = "00000000-0000-4000-8000-000000000003";

describe("Q131: the server's check of a stored notice", () => {
  it("refuses to save over it or approve it, and says what to write", async () => {
    expect(await saveFaq({ tenantId: "t", id: "free", question: "Free?", answer: "Yes.", revision: 1 })).toEqual({ ok: false, code: "recording_notice" });
    expect(await publishKnowledge("t", 1, DRAFT)).toEqual({ ok: false, code: "recording_notice" });
    expect(rpc).not.toHaveBeenCalled();
    expect(agentMessage("recording_notice")).toBe(RECORDING_NOTICE_REFUSED);
  });

  it("approves the default and an accepted notice", async () => {
    for (notice of [null, "This call may be recorded."]) expect(await publishKnowledge("t", 1, DRAFT)).toEqual({ ok: true });
  });
});
