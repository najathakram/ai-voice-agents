import { describe, expect, it, vi } from "vitest";
import { compileForAgent } from "@/modules/receptionist/releases";
import { currentFixedLinesSha256 } from "@/modules/receptionist/compile";
import { KnowledgeContentSchema } from "@/modules/receptionist/types";

// Q104: a release made before the fixed lines changed must leave the owner's Publish button usable. Synthetic only.

const TENANT = "00000000-0000-4000-8000-000000000001";
const AGENT = "00000000-0000-4000-8000-000000000002";
const BASE = "https://app.example.test";
const tenant = { name: "Example Plumbing", timezone: "America/Chicago" };
const content = {
  companyName: tenant.name, greeting: "Thanks for calling.", recordingNotice: null as string | null, about: "", services: [], serviceArea: { summary: "", zips: [] },
  faqs: [{ id: "free", question: "Free estimates?", answer: "Yes." }], policies: [], emergency: { script: "", escalateTo: "callback" }, neverSay: [],
};
const { agent, tools } = compileForAgent(
  {
    tenant, knowledge: KnowledgeContentSchema.parse(content), publishedAt: "2026-12-05T12:00:00Z", translations: [], tools: { baseUrl: BASE },
    spanishEvalPassed: false, transfer: { destination: null, ourNumbers: [], tenantPublicNumbers: [] },
  },
  AGENT,
);

const priceRows: Record<string, unknown>[] = [];
let hold: string | null = null;
let marked: string | null = null;
let liveSha = currentFixedLinesSha256();
type Row = Record<string, unknown>;
const tables = (): Record<string, Row[]> => ({
  agents: [{ id: AGENT, published_version: 1, publishing_release_id: marked, service_hold_since: hold, status: "active" }],
  knowledge_versions: [{ id: "kv-1", content, published_at: "2026-12-05T12:00:00Z" }],
  agent_releases: [{ id: "rel-1", status: "published", config: { agent, tools }, updated_at: "2026-12-05T12:00:00Z", fixed_lines_sha256: liveSha }],
  tool_credentials: [{ id: "c-1" }],
  transfer_destinations: [],
  pricing_rules: priceRows,
});
const client = () => ({
  from(table: string) {
    const rows = tables()[table] ?? [];
    const q = {
      select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => q, or: () => q, lte: () => q,
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (ok: (v: unknown) => void) => ok({ data: rows, error: null }),
    };
    return q;
  },
});
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));
vi.mock("@/server/supabase-admin", () => ({ createServiceClient: () => client() }));
vi.mock("@/server/config", () => ({ getConfig: async () => ({ PHONIC_API_KEY: "synthetic", APP_BASE_URL: BASE }) }));

const { compileForTenant, loadPublishView } = await import("@/modules/receptionist/publish-server");

describe("loadPublishView", () => {
  it("has no changes when the live release matches, and changes when only its fixed lines are old", async () => {
    expect(await loadPublishView(TENANT, tenant)).toMatchObject({ unfinished: null, hasChanges: false });
    liveSha = "0".repeat(64);
    expect(await loadPublishView(TENANT, tenant)).toMatchObject({ unfinished: null, hasChanges: true });
  });

  it("Q175: today's approved price labels are boosted, and a new one counts as a change to publish", async () => {
    priceRows.push({ label: "Gutter replacement" });
    const compiled = await compileForTenant(TENANT, tenant);
    expect(compiled.error ? null : compiled.compile.priceLabels).toEqual(["Gutter replacement"]);
    expect(await loadPublishView(TENANT, tenant)).toMatchObject({ hasChanges: true });
    priceRows.length = 0;
  });

  it("Q131: a stored notice that says calls are not recorded blocks publishing and says what to write", async () => {
    content.recordingNotice = "This call is off the record.";
    expect(await compileForTenant(TENANT, tenant)).toMatchObject({ error: "recording_notice" });
    expect((await loadPublishView(TENANT, tenant))?.problem).toContain("This call is recorded.");
    content.recordingNotice = null;
    content.greeting = "This call is not recorded.";
    expect(await compileForTenant(TENANT, tenant)).toMatchObject({ error: "greeting_recording" });
    expect((await loadPublishView(TENANT, tenant))?.problem).toContain("Leave recording out of your greeting.");
    content.greeting = "Thanks for calling.";
  });

  it("Q143: gives the words the next publish opens with, and the live words only when the release really carries them", async () => {
    liveSha = currentFixedLinesSha256();
    const view = await loadPublishView(TENANT, tenant);
    expect(view?.nextOpening).toBe(agent.welcome_message);
    expect(view?.liveOpening).toBe(agent.welcome_message);
    hold = "2026-12-22T10:00:00Z"; // the holding line answers: the release is not what callers hear
    expect((await loadPublishView(TENANT, tenant))?.liveOpening).toBeUndefined();
    hold = null;
    marked = "rel-1"; // an unfinished publish: no claim about what is live
    expect((await loadPublishView(TENANT, tenant))?.liveOpening).toBeUndefined();
    marked = null;
  });
});
