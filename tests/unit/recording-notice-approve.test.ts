import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { agentMessage } from "@/modules/receptionist/agent-screen";
import { RECORDING_NOTICE_REFUSED } from "@/modules/receptionist/notice";

// Q131: the database stores any notice, so the server refuses it at save and at approve. Synthetic only.

const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => ({ error: null, name, args }));
let greeting = "Thanks for calling.";
let notice: string | null = "Recording is off.";
let noFacts = false;
const content = () => ({
  companyName: "Example Plumbing", greeting, recordingNotice: notice, about: "", services: [], serviceArea: { summary: "", zips: [] },
  faqs: [{ id: "free", question: "Free estimates?", answer: "Yes." }], policies: [], emergency: { script: "", escalateTo: "callback" }, neverSay: [],
});
const client = {
  rpc,
  from() {
    const row = () => ({ id: DRAFT, status: "draft", revision: 1, content: content() });
    const q = {
      select: () => q, eq: () => q, in: () => q,
      maybeSingle: async () => ({ data: row(), error: null }),
      then: (ok: (v: unknown) => void) => ok({ data: noFacts ? [] : [row()], error: null }),
    };
    return q;
  },
};
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client }));
vi.mock("@/modules/tenancy/context", () => ({
  AuthorizationError: class extends Error {},
  requireRole: async () => ({ userId: "u", active: { tenantId: "t", tenant: { name: "Example Plumbing", timezone: "America/Chicago" } } }),
}));

const { publishKnowledge, saveFaq, saveWording } = await import("@/modules/receptionist/agent-actions");
const { loadKnowledge } = await import("@/modules/receptionist/agent-queries");
const { ReceptionistScreen, Wording } = await import("@/components/settings/receptionist/receptionist-screen");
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

/** The screen as the page builds it from what was read. */
async function screen(): Promise<string> {
  const k = await loadKnowledge("t");
  return renderToStaticMarkup(
    createElement(ReceptionistScreen, {
      isOwner: true, faqs: k?.content?.faqs ?? [], revision: k?.revision ?? null, draftId: k?.draftId ?? null, hasDraft: k?.hasDraft ?? false, isLive: k?.isLive ?? false,
      knowledgeReadable: k !== null && k.content !== null, wording: k?.wording ?? null, opening: k?.opening ?? null, prices: [], transfer: null, publish: null, timezone: "America/Chicago", today: "2026-12-22",
    }),
  );
}

describe("Q131: a stored greeting or notice that is now refused", () => {
  it("leaves the screen usable, with the message and the text to change", async () => {
    greeting = "This call is not recorded.";
    notice = "Recording is off.";
    const html = await screen();
    expect(html).toContain("Leave recording out of your greeting.");
    expect(html).toContain('value="This call is not recorded."');
    expect(html).toContain("Your recording notice must say plainly");
    expect(html).toContain(">Recording is off.</textarea>");
    expect(html).toContain("Free estimates?");
    expect(html).not.toContain("These could not be loaded");
  });

  it("Q143: holds Save draft while a question is half typed, and says why", async () => {
    greeting = "This call is not recorded.";
    const k = await loadKnowledge("t");
    const html = (typing: boolean) => renderToStaticMarkup(createElement(Wording, { wording: k!.wording, revision: 1, typing }));
    expect(html(true)).toContain("Save or cancel the question you are typing first.");
    expect(html(true)).toMatch(/disabled=""[^>]*>Save as draft/);
    expect(html(false)).not.toContain("Save or cancel");
  });

  it("is fixed by saving new words as a draft", async () => {
    greeting = "This call is not recorded.";
    notice = null;
    rpc.mockClear();
    expect(await saveWording({ tenantId: "t", greeting, recordingNotice: "", revision: 1 })).toEqual({ ok: false, code: "greeting_recording" });
    expect(rpc).not.toHaveBeenCalled();
    expect(await saveWording({ tenantId: "t", greeting: "Thanks for calling.", recordingNotice: "", revision: 1 })).toEqual({ ok: true });
    expect(rpc.mock.calls[0]).toMatchObject(["knowledge_draft_save", { p_content: { greeting: "Thanks for calling.", recordingNotice: null }, p_expected_revision: 1 }]);
  });

  it("is refused at approve", async () => {
    greeting = "This call is not recorded.";
    notice = null;
    expect(await publishKnowledge("t", 1, DRAFT)).toEqual({ ok: false, code: "greeting_recording" });
  });

});

describe("Q150: the greeting can always be changed", () => {
  it("shows the stored greeting, no notice field while the notice is fine, and nothing to save until it changes", async () => {
    greeting = "Thanks for calling.";
    for (notice of [null, "This call may be recorded."]) {
      const html = await screen();
      expect(html).toContain('value="Thanks for calling."');
      expect(html).not.toContain("Recording notice (");
      expect(html).toMatch(/disabled=""[^>]*>Save as draft/);
    }
  });

  it("saves a new greeting and keeps the notice and every other fact", async () => {
    greeting = "Thanks for calling.";
    notice = "This call may be recorded.";
    rpc.mockClear();
    expect(await saveWording({ tenantId: "t", greeting: "Hello there.", recordingNotice: notice, revision: 1 })).toEqual({ ok: true });
    expect(rpc.mock.calls[0]![1]).toEqual({ p_tenant_id: "t", p_content: { ...content(), greeting: "Hello there." }, p_expected_revision: 1 });
  });

  it("gives a business with no facts an empty field, and saves what is written there", async () => {
    noFacts = true;
    try {
      const html = await screen();
      expect(html).toContain("No greeting is saved yet.");
      expect(html).toMatch(/<input[^>]*value=""[^>]*>/);
      expect(html).not.toContain("Recording notice (");
      rpc.mockClear();
      expect(await saveWording({ tenantId: "t", greeting: "Hello there.", recordingNotice: "", revision: null })).toEqual({ ok: true });
      expect(rpc.mock.calls[0]).toMatchObject(["knowledge_draft_save", { p_content: { companyName: "Example Plumbing", greeting: "Hello there.", recordingNotice: null }, p_expected_revision: null }]);
    } finally {
      noFacts = false;
    }
  });
});
