/** Q54: the text question after a booking and the caller's answer. The real routes and wrapper over a fake database. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookingCanonical } from "@/modules/receptionist/compile";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";
import { sha256Hex } from "@/modules/receptionist/i18n";
import { fillLine, slotSay } from "@/modules/receptionist/say";
import { BOOKING_REVIEW } from "@/modules/receptionist/skills";
import { SERVICE_RPC, TOOL_BUDGET_MS, type Lang } from "@/modules/receptionist/types";
import { consentQuestion } from "@/modules/texts/consent-script";
import type { Booking } from "@/modules/scheduling/voice";

const TENANT = "11111111-2222-4333-8444-555555555555";
const AGENT = "3f6c1e52-8a0b-4d7e-9c11-0a1b2c3d4e5f";
const CALLER = "+15550100001";
const BUSINESS = "Synthetic Roofing";
const START = "2027-01-04T15:00:00.000Z";
const ZONE = "America/New_York";
const RECORD = "text_consent_record_service";
const ALLOWED = "caller_text_promise_allowed";

type Args = Record<string, unknown>;
const calls: { name: string; args: Args }[] = [];
/** What goes wrong, by function or table name. */
let broken: Record<string, "error" | "throw" | "hang"> = {};
/** When true, what is in `broken` goes wrong on the first request only. */
let brokenOnce = false;
/** How many saves answer {"error"} before `recorded`. */
let refusals = 0;
let toolCallRows: Args[] = [];
let allowed = true;
let recorded: unknown = { id: "c1", created: true };
let begun: Args = {};
let sticky: "es" | null = null;
let booking: Booking;
let readsBeforeBooking: string[] = [];
let bookingTakesMs = 0;
/** Time that passes before the tool's own work starts. */
let leadInMs = 0;

/** A supabase-like request: sent when awaited, and it answers an error when its signal aborts. */
function request(name: string, args: Args, data: () => unknown) {
  let signal: AbortSignal | undefined;
  const send = async () => {
    calls.push({ name, args });
    const how = broken[name];
    if (brokenOnce) delete broken[name];
    if (how === "throw") throw new Error("synthetic");
    if (how === "error") return { data: null, error: { code: "XX000" } };
    if (how === "hang") return new Promise((resolve) => signal?.addEventListener("abort", () => resolve({ data: null, error: { code: "aborted" } })));
    return { data: data(), error: null };
  };
  const q = {
    abortSignal: (s: AbortSignal) => ((signal = s), q),
    then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => send().then(ok, no),
  };
  return q;
}

vi.mock("@/server/supabase-admin", () => ({
  createServiceClient: () => ({
    rpc: (name: string, args: Args) =>
      request(name, args, () => {
        if (name === SERVICE_RPC.toolCallBegin) {
          if (leadInMs) vi.setSystemTime(Date.now() + leadInMs);
          return [begun];
        }
        if (name === SERVICE_RPC.conversationLang) return sticky;
        if (name === ALLOWED) return allowed;
        if (name === RECORD) return refusals-- > 0 ? { error: "invalid" } : recorded;
        return null;
      }),
    from: (table: string) => {
      const filters: Args = {};
      const below: [string, number][] = [];
      const q = request(table, filters, () =>
        table === "tenants"
          ? filters.id === TENANT ? { name: BUSINESS } : null
          : toolCallRows.filter(
              (r) => Object.entries(filters).every(([k, v]) => r[k] === v) && below.every(([k, v]) => typeof r[k] === "number" && r[k] < v), // as in SQL, null is not below
            ),
      );
      const more = { select: () => q, eq: (k: string, v: unknown) => ((filters[k] = v), q), lt: (k: string, v: number) => (below.push([k, v]), q), order: () => q, limit: () => q, maybeSingle: () => q };
      return Object.assign(q, more);
    },
  }),
}));
vi.mock("@/modules/billing/service-state", () => ({ isInService: async () => true }));
vi.mock("@/server/tool-auth", () => ({ authenticateTool: async () => ({ tenantId: TENANT, agentId: AGENT }) }));
vi.mock("@/modules/scheduling/voice-deps", () => ({ voiceDepsFor: async () => ({}) }));
vi.mock("@/modules/scheduling/voice", () => ({
  bookOffered: async () => {
    readsBeforeBooking = calls.map((c) => c.name);
    if (bookingTakesMs) vi.setSystemTime(Date.now() + bookingTakesMs);
    return booking;
  },
}));

const { POST: book } = await import("@/app/api/tools/book_visit/route");
const { POST: consent } = await import("@/app/api/tools/text_consent/route");

async function post(route: (r: Request) => Promise<Response>, params: Args, o: { from?: string | null; lang?: Lang } = {}) {
  const res = await route(
    new Request("http://localhost/api/tools/x", {
      method: "POST",
      headers: { authorization: `Bearer ${AGENT}.s` },
      body: JSON.stringify({ ...params, lang: o.lang ?? "en", call_info: { conversation_id: "conv-1", from_phone_number: o.from === undefined ? CALLER : o.from } }),
    }),
  );
  return (await res.json()) as { status: string; say: string; data: Args | null };
}

const BOOK = { start: START, caller_name: "Pat Example", callback_number: "+15550100002", caller_confirmed: true };
const askedRow = (over: Args = {}): Args => ({
  tenant_id: TENANT,
  provider_conversation_id: "conv-1",
  tool: "book_visit",
  status: "ok",
  duration_ms: 1_000,
  result: { status: "ok", say: "x", data: { text_consent: "consent-v1" } },
  ...over,
});
const writes = () => calls.filter((c) => c.name === RECORD);
const consentReads = (names: string[]) => names.filter((n) => n === ALLOWED || n === "tenants");

const saved = { ...BOOKING_REVIEW };
const logged: string[] = [];
beforeEach(() => {
  calls.length = 0;
  logged.length = 0;
  broken = {};
  brokenOnce = false;
  refusals = 0;
  toolCallRows = [askedRow()];
  allowed = true;
  recorded = { id: "c1", created: true };
  begun = { id: "r1", existing_result: null, is_new: true };
  sticky = null;
  booking = { kind: "booked", start: START, timeZone: ZONE };
  readsBeforeBooking = [];
  bookingTakesMs = 0;
  leadInMs = 0;
  Object.assign(BOOKING_REVIEW, { approvedBy: "Owner Example", approvedAt: "2026-12-24T00:00:00Z", sha256: sha256Hex(bookingCanonical()) });
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
});
afterEach(() => {
  Object.assign(BOOKING_REVIEW, saved);
  vi.restoreAllMocks();
});

const bookedSay = (lang: Lang) => fillLine("booked", lang, { slot: slotSay(START, ZONE, lang) });
const plainBooked = (lang: Lang = "en") => ({ status: "ok", say: bookedSay(lang), data: null });

describe("book_visit: the text question (Q54)", () => {
  it("booked: the question follows the booked line, about the caller id, and the reads start before the booking", async () => {
    expect(await post(book, BOOK)).toEqual({ status: "ok", say: `${bookedSay("en")} ${consentQuestion("en", BUSINESS, "0001")}`, data: { text_consent: "consent-v1" } });
    expect(consentReads(readsBeforeBooking)).toEqual([ALLOWED, "tenants"]);
    expect(calls.find((c) => c.name === ALLOWED)!.args).toEqual({ p_tenant_id: TENANT, p_phone_e164: CALLER });
    expect(writes()).toEqual([]);
  });

  it("not confirmed: nothing is read for the question", async () => {
    await post(book, { ...BOOK, caller_confirmed: "true" });
    expect(consentReads(calls.map((c) => c.name))).toEqual([]);
  });

  it.each([
    ["pending", { kind: "pending", start: START, timeZone: ZONE }, { status: "pending", say: FIXED_LINES.booking_pending.en, data: null }],
    ["refused", { kind: "refused", reason: "slot_taken" }, { status: "unavailable", say: FIXED_LINES.slot_gone.en, data: { reason: "slot_taken" } }],
  ] as const)("%s: no question", async (_label, outcome, expected) => {
    booking = outcome as Booking;
    expect(await post(book, BOOK)).toEqual(expected);
  });

  it.each([[0, 2_900, true], [0, 3_100, false], [1_400, 2_900, false]])("%s ms before a booking of %s ms: question asked is %s (Q172)", async (before, ms, asked) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      leadInMs = before;
      bookingTakesMs = ms;
      const r = await post(book, BOOK);
      expect(r.say.startsWith(bookedSay("en"))).toBe(true);
      expect(r.data).toEqual(asked ? { text_consent: "consent-v1" } : null);
      expect(r.say === bookedSay("en")).toBe(!asked);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Spanish, asked for now or earlier on the call: no question and nothing read for it", async () => {
    expect(await post(book, BOOK, { lang: "es" })).toEqual(plainBooked("es"));
    sticky = "es";
    expect(await post(book, BOOK)).toEqual(plainBooked("es"));
    expect(consentReads(calls.map((c) => c.name))).toEqual([]);
  });

  it("caller id withheld: no question, the callback number is never texted", async () => {
    expect(await post(book, BOOK, { from: null })).toEqual(plainBooked());
    expect(consentReads(calls.map((c) => c.name))).toEqual([]);
  });

  it("a text may not be promised: no question", async () => {
    allowed = false;
    expect(await post(book, BOOK)).toEqual(plainBooked());
  });

  it.each([ALLOWED, "tenants"].flatMap((read) => (["error", "throw", "hang"] as const).map((how) => [read, how] as const)))(
    "%s read, %s: the booking answer is as before, and soon",
    async (read, how) => {
      broken = { [read]: how };
      const before = Date.now();
      expect(await post(book, BOOK)).toEqual(plainBooked());
      expect(Date.now() - before).toBeLessThan(1_000);
    },
  );
});

describe("text_consent", () => {
  it("true records a yes for the caller id with the asked script version, in English", async () => {
    expect(await post(consent, { agreed: true, phone: "+15550100009" })).toEqual({ status: "ok", say: "Great, thanks.", data: null });
    expect(writes().map((c) => c.args)).toEqual([
      { p_tenant_id: TENANT, p_provider_conversation_id: "conv-1", p_phone_e164: CALLER, p_granted: true, p_language: "en", p_script_version: "consent-v1" },
    ]);
  });

  it.each([["false", { agreed: false }], ['the string "true"', { agreed: "true" }], ["the number 1", { agreed: 1 }], ["missing", {}]])("%s records a no", async (_label, params) => {
    expect(await post(consent, params)).toEqual({ status: "ok", say: "No problem, we won't text you.", data: null });
    expect(writes().map((c) => c.args.p_granted)).toEqual([false]);
  });

  it.each([
    ["no tool call", []],
    ["another business's booking", [askedRow({ tenant_id: "99999999-9999-4999-8999-999999999999" })]],
    ["another call's booking", [askedRow({ provider_conversation_id: "conv-2" })]],
    ["a booking that did not succeed", [askedRow({ status: "pending" })]],
    ["another tool's answer", [askedRow({ tool: "check_availability" })]],
    ["a booking with no question", [askedRow({ result: { status: "ok", say: "x", data: null } })]],
  ])("no question asked on this call (%s): nothing is recorded", async (_label, rows) => {
    toolCallRows = rows;
    expect(await post(consent, { agreed: true })).toEqual({ status: "unavailable", say: FIXED_LINES.fallback.en, data: null });
    expect(writes()).toEqual([]);
  });

  it.each([TOOL_BUDGET_MS, TOOL_BUDGET_MS + 500, null])("a booking answer that came too late to be said (duration_ms %s): nothing is recorded", async (duration_ms) => {
    toolCallRows = [askedRow({ duration_ms })];
    expect(await post(consent, { agreed: true })).toEqual({ status: "unavailable", say: FIXED_LINES.fallback.en, data: null });
    expect(writes()).toEqual([]);
  });

  it("a booking answer just inside the budget: recorded", async () => {
    toolCallRows = [askedRow({ duration_ms: TOOL_BUDGET_MS - 1 })];
    expect((await post(consent, { agreed: true })).status).toBe("ok");
    expect(writes()).toHaveLength(1);
  });

  const failOnce: [string, () => unknown][] = [
    ["errors", () => (broken = { [RECORD]: "error" })],
    ["throws", () => (broken = { [RECORD]: "throw" })],
    ["hangs", () => (broken = { [RECORD]: "hang" })],
    ["answers an error", () => (refusals = 1)],
  ];
  it.each(failOnce)("a no whose save %s once is saved on the second try", async (_label, wrong) => {
    brokenOnce = true;
    wrong();
    expect(await post(consent, { agreed: false })).toEqual({ status: "ok", say: "No problem, we won't text you.", data: null });
    expect(writes().map((c) => c.args.p_granted)).toEqual([false, false]);
    expect(logged).toEqual([]);
  });

  it.each(failOnce.filter(([label]) => label !== "hangs"))("a yes whose save %s is not tried again", async (_label, wrong) => {
    brokenOnce = true;
    wrong();
    expect((await post(consent, { agreed: true })).status).toBe("error");
    expect(writes()).toHaveLength(1);
  });

  it.each([
    ["errors", () => (broken = { [RECORD]: "error" })],
    ["throws", () => (broken = { [RECORD]: "throw" })],
    ["answers an error", () => (recorded = { error: "invalid" })],
  ])("a no whose save %s twice: two tries, status error, and the log holds ids only", async (_label, wrong) => {
    wrong();
    expect(await post(consent, { agreed: false })).toEqual({ status: "error", say: FIXED_LINES.error.en, data: null });
    expect(writes()).toHaveLength(2);
    expect(logged.join("\n")).toContain("conv-1");
    expect(logged.join("\n")).not.toContain("5550100001");
    expect(logged.join("\n")).not.toContain(BUSINESS);
  });

  it.each(["error", "throw", "hang"] as const)("a no whose lookup fails once (%s) is saved on the second try; a yes is not tried again (Q172)", async (how) => {
    brokenOnce = true;
    broken = { tool_calls: how };
    expect(await post(consent, { agreed: false })).toEqual({ status: "ok", say: "No problem, we won't text you.", data: null });
    expect(writes().map((c) => c.args.p_granted)).toEqual([false]);
    if (how === "hang") return;
    broken = { tool_calls: how };
    expect((await post(consent, { agreed: true })).status).toBe("error");
    expect(writes()).toHaveLength(1);
  });

  it("an answer that starts after the budget: the caller heard something else, so a yes is not saved, a no still is (Q172)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      leadInMs = TOOL_BUDGET_MS;
      expect((await post(consent, { agreed: true })).status).toBe("error");
      expect(writes()).toEqual([]);
      expect((await post(consent, { agreed: false })).status).toBe("ok");
      expect(writes().map((c) => c.args.p_granted)).toEqual([false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a yes gets only the time that is left of the budget (Q172)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      leadInMs = TOOL_BUDGET_MS - 200;
      broken = { [RECORD]: "hang" };
      const from = performance.now();
      expect((await post(consent, { agreed: true })).status).toBe("error");
      expect(performance.now() - from).toBeLessThan(1_500);
    } finally {
      vi.useRealTimers();
    }
  });

  it("caller id withheld: nothing is recorded", async () => {
    expect((await post(consent, { agreed: true }, { from: null })).status).toBe("unavailable");
    expect(writes()).toEqual([]);
  });

  it("booking not approved: nothing is read or recorded", async () => {
    Object.assign(BOOKING_REVIEW, saved);
    expect((await post(consent, { agreed: true })).status).toBe("unavailable");
    expect(calls).toEqual([]);
  });

  it.each([
    ["the save errors", () => (broken = { [RECORD]: "error" })],
    ["the save throws", () => (broken = { [RECORD]: "throw" })],
    ["the database answers an error", () => (recorded = { error: "invalid" })],
    ["the question cannot be looked up", () => (broken = { tool_calls: "error" })],
  ])("%s: status error, no thanks said, and the log holds ids only", async (_label, wrong) => {
    wrong();
    expect(await post(consent, { agreed: true })).toEqual({ status: "error", say: FIXED_LINES.error.en, data: null });
    expect(logged.join("\n")).toContain("conv-1");
    expect(logged.join("\n")).not.toContain("5550100001");
    expect(logged.join("\n")).not.toContain(BUSINESS);
  });

  it("yes, no, yes, no: four saves, no stored answer stands in, and the last word is no", async () => {
    for (const [i, agreed] of [true, false, true, false].entries()) {
      // From the third answer on, the same body finds its finished record.
      if (i >= 2) begun = { id: "r1", existing_result: { status: "ok", say: "SYNTHETIC stored answer", data: null }, is_new: false };
      expect((await post(consent, { agreed })).say).toBe(agreed ? "Great, thanks." : "No problem, we won't text you.");
    }
    expect(writes().map((c) => c.args.p_granted)).toEqual([true, false, true, false]);
  });
});
