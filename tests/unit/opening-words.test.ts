import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openingLabel } from "@/modules/receptionist/agent-screen";
import { compileAgent, openingOf } from "@/modules/receptionist/compile";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";
import { KnowledgeContentSchema } from "@/modules/receptionist/types";

// Q143: the settings screen shows the opening callers will hear, from the code that builds it. Synthetic only.

const STANDARD = FIXED_LINES.recording_notice.en;
const OWN = "This call may be recorded.";
const content = (greeting = "Thanks for calling.", recordingNotice: string | null = null) => ({
  companyName: "Example Plumbing", greeting, recordingNotice, about: "", services: [], serviceArea: { summary: "", zips: [] },
  faqs: [], policies: [], emergency: { script: "", escalateTo: "callback" }, neverSay: [],
});

let rows: { id: string; status: "draft" | "published"; revision: number; content: unknown }[] = [];
const row = (status: "draft" | "published", c: unknown) => ({ id: status, status, revision: 1, content: c });
const client = { from: () => { const q = { select: () => q, eq: () => q, in: () => q, then: (ok: (v: unknown) => void) => ok({ data: rows, error: null }) }; return q; } };
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client }));
vi.mock("@/modules/receptionist/agent-actions", () => ({}));

const { loadKnowledge } = await import("@/modules/receptionist/agent-queries");
const { PublishSection } = await import("@/components/settings/receptionist/publish-section");

beforeEach(() => {
  rows = [row("published", content())];
});

describe("Q143: the words", () => {
  it("are exactly what the compiled agent opens the call with", () => {
    for (const notice of [null, OWN]) {
      const knowledge = KnowledgeContentSchema.parse(content("Hello.", notice));
      const { agent } = compileAgent({ tenant: { name: "x", timezone: "America/Chicago" }, knowledge, publishedAt: "2026-12-05T12:00:00Z", translations: [], tools: { baseUrl: "https://app.example.test" }, spanishEvalPassed: false, transfer: { destination: null, ourNumbers: [], tenantPublicNumbers: [] } });
      expect(openingOf(knowledge)).toBe(agent.welcome_message);
      expect(openingOf(knowledge)).toBe(`Hello. ${notice ?? STANDARD}`);
    }
  });

  it("come from the approved facts, or from a draft that changes them", async () => {
    expect((await loadKnowledge("t"))?.opening).toEqual({ text: `Thanks for calling. ${STANDARD}`, state: "approved", greeting: "Thanks for calling.", ownNotice: false });
    rows.push(row("draft", content("Hello there.", OWN)));
    expect((await loadKnowledge("t"))?.opening).toEqual({ text: `Hello there. ${OWN}`, state: "draft", greeting: "Hello there.", ownNotice: true });
  });

  it("are called approved while a draft changes only other things", async () => {
    rows.push(row("draft", { ...content(), about: "New about." }));
    expect((await loadKnowledge("t"))?.opening?.state).toBe("approved");
  });

  it("are a draft before anything is approved, and absent when there is nothing or the words are refused", async () => {
    rows = [row("draft", content())];
    expect((await loadKnowledge("t"))?.opening?.state).toBe("draft");
    rows = [];
    expect((await loadKnowledge("t"))?.opening).toBeNull();
    rows = [row("published", content("This call is not recorded."))];
    expect((await loadKnowledge("t"))?.opening).toBeNull();
  });
});

describe("Q143: the label", () => {
  const approved = { text: "A", state: "approved" as const };
  it("says live only when the published release carries exactly these words", () => {
    expect(openingLabel(approved, "A")).toBe("Opening (live):");
    expect(openingLabel(approved, "B")).toBe("Opening (approved):");
    expect(openingLabel(approved, undefined)).toBe("Opening (approved):");
    expect(openingLabel({ text: "A", state: "draft" }, "A")).toBe("Opening (draft, not approved yet):");
  });
});

describe("Q180: the publish texts", () => {
  const section = (view: object) =>
    renderToStaticMarkup(createElement(PublishSection, { isOwner: true, timezone: "UTC", revision: null, baseId: null, opening: null, view: { missing: null, unfinished: null, live: null, hasChanges: true, hasKnowledge: true, canRollBack: false, transfer: null, ...view } }));

  it("name the greeting as well as the questions and answers", () => {
    expect(section({})).toContain("Sends your approved greeting, questions and answers to callers.");
    expect(section({ unfinished: "publish" })).toContain("Sends your latest approved greeting, questions and answers to callers.");
    const none = section({ hasKnowledge: false, hasChanges: false });
    expect(none).toContain("You have not approved anything yet.");
    expect(none).toContain("Approve a draft first. Only what is approved goes to callers.");
  });
});

describe("Q143: the line on the screen", () => {
  const view = { missing: null, unfinished: null, live: null, hasChanges: true, hasKnowledge: true, canRollBack: false, transfer: null };
  const html = (ownNotice: boolean, extra: object = {}) =>
    renderToStaticMarkup(
      createElement(PublishSection, {
        isOwner: false, view, timezone: "America/Chicago", revision: null, baseId: null,
        opening: { text: `${"Long".repeat(40)} ${OWN}`, state: "approved", greeting: "Hi.", ownNotice }, ...extra,
      }),
    );

  it("shows the words, wraps a long one, and offers the standard notice only for a notice of their own", () => {
    const own = html(true);
    expect(own).toContain("Opening (approved):");
    expect(own).toContain("Long".repeat(40));
    expect(own).toContain("[overflow-wrap:anywhere]");
    expect(own).toContain("Use the standard notice");
    expect(html(false)).not.toContain("Use the standard notice");
  });

  it("shows them while the phone number is not connected too", () => {
    const out = html(true, { view: { ...view, missing: "agent" } });
    expect(out).toContain("Opening (approved):");
    expect(out).toContain("Use the standard notice");
  });

  it("holds the button while a question is being typed, and says why", () => {
    const out = html(true, { typing: true });
    expect(out).toContain("Save or cancel the question you are typing first.");
    expect(out).toMatch(/disabled=""[^>]*>Use the standard notice/);
  });
});
