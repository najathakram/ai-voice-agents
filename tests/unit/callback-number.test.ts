import { createElement, Fragment, type ReactNode } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QueueItem } from "@/components/today/queue-card";
import { UNCONFIRMED_BOOKING } from "@/modules/calls/booking-claim";

// Q148: a caller who asks to be rung on another number is rung on that number. The real queries and screens run over a
// fake database that applies the tenant and id filters. Synthetic 555-01xx numbers only.

const TENANT = "00000000-0000-4000-8000-000000000001";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CALLER = "+15550100100";
const OTHER = "+15550100142";

const call = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n), tenant_id: TENANT, caller_e164: CALLER, caller_withheld: false, started_at: null, sort_at: `2026-12-13T10:${String(n).padStart(2, "0")}:00Z`,
  duration_seconds: 30, status: "completed", disposition: "callback_requested", urgency: "normal", follow_up_status: "needs_action",
  summary: null, has_full_snapshot: true, contact_id: null, consent_state: "granted", recording_state: "none", ...over,
});
const intent = (n: number, over: Record<string, unknown> = {}) => ({
  tenant_id: TENANT, call_id: id(n), kind: "callback", callback_e164: OTHER, best_time: "after 4", ...over,
});

let tables: Record<string, Record<string, unknown>[]> = {};
let broken = false;
let reads: string[] = [];
function fakeClient() {
  return {
    from(table: string) {
      reads.push(table);
      let rows = tables[table] ?? [];
      let one = false;
      const chain: unknown = new Proxy({} as Record<string, unknown>, {
        get: (_t, k: string) => {
          if (k === "then") {
            return (ok: (v: unknown) => unknown) =>
              ok(broken && table === "conversation_intents"
                ? { data: null, error: { code: "boom" } }
                : { data: one ? (rows[0] ?? null) : rows, error: null, count: rows.length });
          }
          return (column: string, value: unknown) => {
            if (k === "eq") rows = rows.filter((r) => r[column] === value);
            if (k === "in") rows = rows.filter((r) => (value as unknown[]).includes(r[column]));
            if (k === "maybeSingle") one = true;
            return chain;
          };
        },
      });
      return chain;
    },
  };
}

let items: QueueItem[] = [];
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeClient() }));
vi.mock("@/server/supabase-admin", () => ({ createServiceClient: () => ({}) }));
vi.mock("@/modules/billing/service-state", () => ({ readServiceState: async () => "in_service" }));
vi.mock("@/modules/tenancy/context", () => ({
  requireMembership: async () => ({ active: { tenantId: TENANT, role: "owner", tenant: { status: "active", timezone: "America/New_York" } } }),
}));
vi.mock("@/modules/calls/feedback-queries", () => ({ feedbackForCalls: async () => new Map() }));
vi.mock("@/modules/calls/actions", () => ({ setFollowUp: vi.fn(), setFollowUpMany: vi.fn(), undoFollowUpMany: vi.fn() }));
vi.mock("@/modules/ops/metrics", () => ({ getTenantStatus: async () => ({ delayed: false }) }));
vi.mock("@/components/today/today-queue", () => ({
  TodayQueue: (props: { items: QueueItem[]; children: ReactNode }) => ((items = props.items), createElement(Fragment, null, props.children)),
  DetailFrame: ({ children }: { children: ReactNode }) => children,
  useTodayActions: () => null,
}));
vi.mock("@/components/today/pause-banner", () => ({ PauseBanner: () => null }));
vi.mock("@/components/refresh/screen-refresh", () => ({ ScreenRefresh: () => null }));
vi.mock("@/components/ops/delayed-note", () => ({ DelayedNote: () => null }));
vi.mock("@/components/calls/call-feedback", () => ({ CallFeedback: () => null }));
vi.mock("@/components/notifications/call-text-status", () => ({ CallTextStatus: () => null }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: ReactNode }) => createElement("a", { href }, children) }));

const { default: TodayPage } = await import("@/app/(app)/page");
const { getCall, queryCallsPage } = await import("@/modules/calls/queries");
const { CallDetailView } = await import("@/components/calls/call-detail-view");
const { QueueCard } = await import("@/components/today/queue-card");

/** Renders Today: the cards it hands the queue, and the HTML of the pane beside them. */
async function today() {
  const stream = await renderToReadableStream(createElement(TodayPage, { searchParams: Promise.resolve({}) }));
  await stream.allReady;
  return { item: items[0]!, pane: await new Response(stream).text() };
}
/** The call page's view of one call. */
async function callView(n: number) {
  const c = await getCall(TENANT, id(n));
  return renderToStaticMarkup(createElement(CallDetailView, { call: c!, timeZone: "America/New_York", headingLevel: "h1" }));
}
const card = (item: QueueItem) =>
  renderToStaticMarkup(createElement(QueueCard, { item, href: "/x", selected: false, leaving: false, onSelect: () => {}, onDone: () => {} }));
/** The number behind the filled "Call back" button. */
const dialled = (html: string) => /<a(?=[^>]*data-slot="button")[^>]*href="(tel:[^"]*)"[^>]*>Call back<\/a>/.exec(html)?.[1] ?? null;

beforeEach(() => {
  tables = { calls: [call(1)], conversation_intents: [intent(1)] };
  broken = false;
  reads = [];
});

describe("the caller asked to be rung on another number", () => {
  it("Today's card dials it, shows both numbers, the asked one first, and the best time in their words", async () => {
    const { item, pane } = await today();
    expect(item.telHref).toBe(`tel:${OTHER}`);
    const out = card(item);
    expect(out).toContain('aria-label="Call (555) 010-0142"');
    expect(out).toContain("Call back on");
    expect(out).toContain("Best time");
    expect(out).toContain("after 4");
    expect(out.indexOf("Call back on")).toBeLessThan(out.lastIndexOf("(555) 010-0100"));
    expect(dialled(pane)).toBe(`tel:${OTHER}`);
  });

  it("the call page dials it and keeps the number they called from as a second link", async () => {
    const out = await callView(1);
    expect(dialled(out)).toBe(`tel:${OTHER}`);
    expect(out).toContain("Call back on");
    expect(out).toContain("Called from");
    expect(out).toContain(`href="tel:${CALLER}"`);
    expect(out).toContain("after 4");
  });

  it("a withheld caller id with a given number can be called back", async () => {
    tables.calls = [call(1, { caller_e164: null, caller_withheld: true })];
    const { item } = await today();
    expect(item.telHref).toBe(`tel:${OTHER}`);
    expect(card(item)).not.toContain("Called from");
    const out = await callView(1);
    expect(dialled(out)).toBe(`tel:${OTHER}`);
    expect(out).not.toContain("no number to call back");
    expect(out).not.toContain("Called from");
  });

  it("an older open call's request is not lost when the same caller rings again, on the card and in the pane", async () => {
    tables.calls = [call(2, { disposition: "unknown" }), call(1)];
    const { item, pane } = await today();
    expect(item.id).toBe(id(2));
    expect(item.telHref).toBe(`tel:${OTHER}`);
    expect(dialled(pane)).toBe(`tel:${OTHER}`);
  });

  it("the caller's newer request for their own number replaces the older one", async () => {
    tables.calls = [call(2), call(1)];
    tables.conversation_intents = [intent(1), intent(2, { callback_e164: CALLER })];
    const { item } = await today();
    expect(item.telHref).toBe(`tel:${CALLER}`);
  });
});

describe("a best time with no other number", () => {
  it.each([
    ["no number on the request", null],
    ["the number they called from", CALLER],
  ])("is shown on the card, the pane and the call page (%s)", async (_label, number) => {
    tables.conversation_intents = [intent(1, { callback_e164: number })];
    const { item, pane } = await today();
    expect(item.telHref).toBe(`tel:${CALLER}`);
    const out = await callView(1);
    for (const html of [card(item), pane, out]) {
      expect(html).toContain("Best time");
      expect(html).toContain("after 4");
      expect(html).not.toContain("Call back on");
      expect(html).not.toContain("Called from");
    }
    expect(card(item)).toContain('aria-label="Call (555) 010-0100"');
    expect(dialled(out)).toBe(`tel:${CALLER}`);
    expect(out.split(`tel:${CALLER}`)).toHaveLength(2);
  });

  it("shows for a withheld caller id too, with nothing to dial", async () => {
    tables.calls = [call(1, { caller_e164: null, caller_withheld: true })];
    tables.conversation_intents = [intent(1, { callback_e164: null })];
    const { item } = await today();
    expect(item.telHref).toBeNull();
    expect(card(item)).toContain("after 4");
    const out = await callView(1);
    expect(out).toContain("after 4");
    expect(out).toContain("no number to call back");
  });
});

describe("nothing changes", () => {
  const unchanged = async () => {
    const { item, pane } = await today();
    expect(item.telHref).toBe(`tel:${CALLER}`);
    const out = await callView(1);
    for (const html of [card(item), pane, out]) {
      expect(html).not.toContain("Call back on");
      expect(html).not.toContain("Best time");
    }
    expect(dialled(out)).toBe(`tel:${CALLER}`);
  };

  it("when the request has no other number and no best time", async () => {
    for (const number of [null, CALLER]) {
      tables.conversation_intents = [intent(1, { callback_e164: number, best_time: null })];
      await unchanged();
    }
  });

  it("when there is no call-back request, or only another business's", async () => {
    tables.conversation_intents = [intent(1, { tenant_id: id(999) })];
    await unchanged();
  });

  it("when the read fails", async () => {
    broken = true;
    await unchanged();
  });
});

describe("Q174: a call with no summary shows the call-back reason", () => {
  const REASON = "Water heater <leaking>";
  const ESCAPED = "Water heater &lt;leaking&gt;";
  const listed = async () => (await queryCallsPage(fakeClient() as never, TENANT, {})).items[0]!.summary;

  it("on the call page, in the calls list and on Today", async () => {
    tables.conversation_intents = [intent(1, { reason: REASON })];
    expect(await listed()).toBe(REASON);
    const { item, pane } = await today();
    for (const html of [card(item), pane, await callView(1)]) expect(html).toContain(ESCAPED);
  });

  it("never in place of a summary", async () => {
    tables.calls = [call(1, { summary: "A summary." })];
    tables.conversation_intents = [intent(1, { reason: REASON })];
    expect(await listed()).toBe("A summary.");
    expect(await callView(1)).not.toContain(ESCAPED);
  });

  it("in front of a summary when no visit is confirmed (Q185)", async () => {
    tables.calls = [call(1, { summary: "A summary." })];
    tables.conversation_intents = [intent(1, { reason: UNCONFIRMED_BOOKING })];
    expect(await listed()).toBe(`${UNCONFIRMED_BOOKING} · A summary.`);
    expect(await callView(1)).toContain(UNCONFIRMED_BOOKING);
  });

  it("never for a caller who declined recording", async () => {
    tables.calls = [call(1, { consent_state: "refused" })];
    tables.conversation_intents = [intent(1, { reason: REASON })];
    expect(await listed()).toBeNull();
    const { item, pane } = await today();
    const out = await callView(1);
    for (const html of [card(item), pane, out]) expect(html).not.toContain(ESCAPED);
    expect(out).toContain("No summary is kept because the caller declined recording.");
  });
});

describe("the read", () => {
  it("is one read for Today's whole list and one for the pane's call", async () => {
    tables.calls = [call(1), call(2, { caller_e164: "+15550100101" }), call(3, { caller_e164: "+15550100102" })];
    await today();
    expect(reads.filter((t) => t === "conversation_intents")).toHaveLength(2);
  });
});
