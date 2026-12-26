/**
 * P49: the Receptionist settings actions, through the real server actions and the real tenancy context, on the
 * signed-in member's own client (RLS). Synthetic tenants; only this file's own rows are asserted on (L-008).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const h = vi.hoisted(() => ({ client: null as unknown, jar: new Map<string, string>() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined),
    getAll: () => [],
    set: () => undefined,
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.client }));

const A = await import("@/modules/receptionist/agent-actions");
const Q = await import("@/modules/receptionist/agent-queries");

const db = serviceClient();
type Member = { client: SupabaseClient; userId: string };
let T = ""; // the business the current caller's page is for
let a: SyntheticTenant;
let b: SyntheticTenant;
let owner: Member;
let manager: Member;
let staff: Member;
let otherOwner: Member;
const userIds: string[] = [];
const as = (m: Member, tenant: SyntheticTenant) => {
  h.client = m.client;
  h.jar.set("active_tenant", tenant.tenantId);
  T = tenant.tenantId;
};
const faqIds = async (t: SyntheticTenant, status: string) => {
  const { data } = await db.from("knowledge_versions").select("content").eq("tenant_id", t.tenantId).eq("status", status).maybeSingle();
  return ((data?.content as { faqs: { id: string }[] } | undefined)?.faqs ?? []).map((f) => f.id);
};
const RULE = { label: "Drain clearing (synthetic)", unit: "job", minDollars: "100", maxDollars: "250.50", assumptions: "Standard drain", validFrom: "2026-12-15" };

beforeAll(async () => {
  a = await createTenant(db, "agent-a");
  b = await createTenant(db, "agent-b");
  const mk = async (t: SyntheticTenant, role: "owner" | "manager" | "staff"): Promise<Member> => {
    const m = await createMemberSession(db, t.tenantId, role);
    userIds.push(m.userId);
    return m;
  };
  owner = await mk(a, "owner");
  manager = await mk(a, "manager");
  staff = await mk(a, "staff");
  otherOwner = await mk(b, "owner");
});
afterAll(async () => {
  for (const t of [a, b]) await deleteTenant(db, t.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("FAQ facts", () => {
  it("a manager adds a question: it lands as a draft, not live; staff cannot", async () => {
    as(staff, a);
    expect(await A.saveFaq({ tenantId: T, id: "free-estimates", question: "Free estimates?", answer: "Yes.", revision: null, baseId: null })).toEqual({ ok: false, code: "forbidden" });
    as(manager, a);
    expect(await A.saveFaq({ tenantId: T, id: "free-estimates", question: "Free estimates?", answer: "Yes, free.", revision: null, baseId: null })).toEqual({ ok: true });
    expect(await faqIds(a, "draft")).toEqual(["free-estimates"]);
    expect(await faqIds(a, "published")).toEqual([]);
  });

  it("a stale revision is refused; the right one edits in place; remove works", async () => {
    as(owner, a);
    expect(await A.saveFaq({ tenantId: T, id: "hours", question: "Open Sundays?", answer: "No.", revision: null, baseId: null })).toEqual({ ok: false, code: "stale" });
    const k = await Q.loadKnowledge(a.tenantId);
    expect(k).toMatchObject({ hasDraft: true, isLive: false, revision: 1 });
    expect(await A.saveFaq({ tenantId: T, id: "free-estimates", question: "Free estimates?", answer: "Always free.", revision: 1, baseId: k!.baseId })).toEqual({ ok: true });
    expect((await Q.loadKnowledge(a.tenantId))!.content!.faqs).toEqual([{ id: "free-estimates", question: "Free estimates?", answer: "Always free." }]);
    expect(await A.saveFaq({ tenantId: T, id: "sundays", question: "Open Sundays?", answer: "No.", revision: 2, baseId: k!.baseId })).toEqual({ ok: true });
    expect(await A.removeFaq({ tenantId: T, id: "sundays", revision: 3, baseId: k!.baseId })).toEqual({ ok: true });
    expect(await A.removeFaq({ tenantId: T, id: "nope", revision: 4, baseId: k!.baseId })).toEqual({ ok: false, code: "not_found" });
    expect(await A.saveFaq({ tenantId: T, id: "x", question: "", answer: "y", revision: 4, baseId: k!.baseId })).toEqual({ ok: false, code: "invalid" });
  });

  it("only an owner publishes, and then the question is live", async () => {
    as(manager, a);
    expect(await A.publishKnowledge(T, 1, null)).toEqual({ ok: false, code: "forbidden" });
    as(owner, a);
    const { revision, draftId } = (await Q.loadKnowledge(a.tenantId))!;
    expect(await A.publishKnowledge(T, revision! - 1, draftId)).toEqual({ ok: false, code: "changed" }); // the draft was saved again since the screen showed it
    expect(await A.publishKnowledge(T, revision, draftId)).toEqual({ ok: true });
    expect(await faqIds(a, "published")).toEqual(["free-estimates"]);
    expect(await A.publishKnowledge(T, null, null)).toEqual({ ok: false, code: "no_draft" });
    // Editing live content starts a draft from it; live stays as it was.
    const live = (await Q.loadKnowledge(a.tenantId))!.baseId;
    expect(await A.saveFaq({ tenantId: T, id: "deposit", question: "Deposit?", answer: "No.", revision: null, baseId: live })).toEqual({ ok: true });
    expect(await faqIds(a, "draft")).toEqual(["free-estimates", "deposit"]);
    expect(await faqIds(a, "published")).toEqual(["free-estimates"]);
  });

  it("another business's owner sees nothing of this business", async () => {
    as(otherOwner, b);
    expect((await Q.loadKnowledge(b.tenantId))!.content).toBeNull();
    h.jar.set("active_tenant", a.tenantId); // a cookie naming a business they are not in picks their own
    expect(await A.removeFaq({ tenantId: T, id: "deposit", revision: null, baseId: null })).toMatchObject({ ok: false });
    expect(await faqIds(a, "draft")).toContain("deposit");
  });
});

describe("price rules", () => {
  it("a manager saves a draft; only an owner approves; approved edits start a new draft", async () => {
    as(manager, a);
    expect(await A.savePriceRule(T, RULE)).toEqual({ ok: true });
    let rules = (await Q.loadPriceRules(a.tenantId))!;
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ status: "draft", minCents: 10000, maxCents: 25050, serviceKey: "drain-clearing-synthetic" });
    expect(await A.approvePriceRule(T, rules[0]!.id, rules[0]!.updatedAt)).toEqual({ ok: false, code: "forbidden" });
    as(staff, a);
    expect(await A.savePriceRule(T, RULE)).toEqual({ ok: false, code: "forbidden" });
    as(owner, a);
    // A manager changes the figures after the owner's screen loaded: approving the old view is refused, and nothing is approved.
    as(manager, a);
    expect(await A.savePriceRule(T, { ...RULE, id: rules[0]!.id, maxDollars: "251" })).toEqual({ ok: true });
    as(owner, a);
    expect(await A.approvePriceRule(T, rules[0]!.id, rules[0]!.updatedAt)).toEqual({ ok: false, code: "changed" });
    expect((await Q.loadPriceRules(a.tenantId))![0]!.status).toBe("draft");
    rules = (await Q.loadPriceRules(a.tenantId))!;
    expect(await A.savePriceRule(T, { ...RULE, id: rules[0]!.id })).toEqual({ ok: true }); // back to the original figures
    rules = (await Q.loadPriceRules(a.tenantId))!;
    expect(await A.approvePriceRule(T, rules[0]!.id, rules[0]!.updatedAt)).toEqual({ ok: true });
    expect((await Q.loadPriceRules(a.tenantId))![0]!.status).toBe("approved");
    expect(await A.savePriceRule(T, { ...RULE, id: rules[0]!.id, maxDollars: "300" })).toEqual({ ok: true });
    rules = (await Q.loadPriceRules(a.tenantId))!;
    expect(rules.map((r) => [r.status, r.maxCents]).sort()).toEqual([["approved", 25050], ["draft", 30000]]);
    expect(rules[0]!.serviceKey).toBe(rules[1]!.serviceKey);
  });

  it("approving an edited price retires the old rule: evaluatePrice quotes the new price", async () => {
    as(owner, a);
    const key = "water-heater-synthetic";
    const form = { ...RULE, label: "Water heater (synthetic)" };
    expect(await A.savePriceRule(T, form)).toEqual({ ok: true });
    const first = (await Q.loadPriceRules(a.tenantId))!.find((r) => r.serviceKey === key)!;
    expect(await A.approvePriceRule(T, first.id, first.updatedAt)).toEqual({ ok: true });
    expect(await A.savePriceRule(T, { ...form, id: first.id, minDollars: "400", maxDollars: "500" })).toEqual({ ok: true });
    const draft = (await Q.loadPriceRules(a.tenantId))!.find((r) => r.serviceKey === key && r.status === "draft")!;
    expect(await A.approvePriceRule(T, draft.id, draft.updatedAt)).toEqual({ ok: true });
    const { data } = await db.from("pricing_rules").select("id, status, min_cents, max_cents, valid_from").eq("tenant_id", a.tenantId).eq("service_key", key);
    expect(data!.find((r) => r.id === first.id)!.status).toBe("retired");
    expect(data!.filter((r) => r.status === "approved")).toHaveLength(1);
    const { evaluatePrice } = await import("@/modules/pricing/evaluate");
    const rules = data!.map((r) => ({
      id: r.id as string, serviceKey: key, label: "x", labelEs: null, unit: "job" as const, minCents: Number(r.min_cents), maxCents: Number(r.max_cents),
      minQuantity: null, maxQuantity: null, assumptions: null, assumptionsEs: null, validFrom: r.valid_from as string, validTo: null, status: r.status as "approved" | "retired",
    }));
    expect(evaluatePrice(rules, key, null, new Date("2026-12-20T15:00:00Z"), "America/New_York")).toMatchObject({ ok: true, minCents: 40000, maxCents: 50000 });
  });

  it("bad input and another business's rule id are refused", async () => {
    as(owner, a);
    expect(await A.savePriceRule(T, { ...RULE, maxDollars: "50" })).toMatchObject({ ok: false, code: "invalid", field: "max" });
    const [mine] = (await Q.loadPriceRules(a.tenantId))!;
    as(otherOwner, b);
    expect(await A.approvePriceRule(T, mine!.id, mine!.updatedAt)).toEqual({ ok: false, code: "not_found" });
    expect(await A.savePriceRule(T, { ...RULE, id: mine!.id })).toEqual({ ok: false, code: "not_found" });
  });
});

describe("transfer number", () => {
  it("owner saves, then changes it; bad formats and our own numbers are refused; manager cannot", async () => {
    as(manager, a);
    expect(await A.saveTransfer({ tenantId: T, label: "Office", phone: "+14155550101", expectedPhone: null })).toEqual({ ok: false, code: "forbidden" });
    as(owner, a);
    const refused = { ok: false, code: "invalid", field: "phone", message: "Enter a US or Canada phone number, such as (512) 555-0190. Premium-rate numbers (900 and 976) cannot be used." };
    for (const phone of ["555-0101", "(900) 555-0190", "+442071838750", "+12129760190"]) expect(await A.saveTransfer({ tenantId: T, label: "Office", phone, expectedPhone: null })).toEqual(refused);
    expect(await A.saveTransfer({ tenantId: T, label: " ", phone: "+14155550101", expectedPhone: null })).toEqual({ ok: false, code: "invalid", field: "label", message: "Enter a name, up to 80 characters." });
    expect(await Q.loadTransfer(a.tenantId)).toBeNull();
    expect(await A.saveTransfer({ tenantId: T, label: "Office", phone: "+14155550101", expectedPhone: null })).toEqual({ ok: true });
    expect(await Q.loadTransfer(a.tenantId)).toMatchObject({ label: "Office", phone: "+14155550101" });
    expect(await A.saveTransfer({ tenantId: T, label: "Mobile", phone: "+14155550102", expectedPhone: "+14155550101" })).toEqual({ ok: true });
    expect(await Q.loadTransfer(a.tenantId)).toMatchObject({ label: "Mobile", phone: "+14155550102" });

    await db.from("phone_numbers").insert({ tenant_id: a.tenantId, public_number: "+14155550131", forwarding_did: "+14155550132" });
    expect(await A.saveTransfer({ tenantId: T, label: "Loop", phone: "+14155550132", expectedPhone: "+14155550102" })).toEqual({ ok: false, code: "number_unavailable" });
    // The failed change did not leave the business without a number.
    expect(await Q.loadTransfer(a.tenantId)).toMatchObject({ phone: "+14155550102" });
    const { data } = await db.from("transfer_destinations").select("phone_e164").eq("tenant_id", a.tenantId).eq("active", true);
    expect(data).toEqual([{ phone_e164: "+14155550102" }]);
    // Wrong types are refused, not a 500.
    expect(await A.saveTransfer({ label: 5, phone: null } as never)).toEqual({ ok: false, code: "invalid" });
    expect(await A.savePriceRule(T, { label: 5 } as never)).toMatchObject({ ok: false, code: "invalid" });
  });

  it("Q179: only an owner turns it off, a stale page is refused, another business's row is untouched, saving again works", async () => {
    as(otherOwner, b);
    expect(await A.saveTransfer({ tenantId: T, label: "Theirs", phone: "+14155550103", expectedPhone: null })).toEqual({ ok: true });
    as(manager, a);
    const saved = (await Q.loadTransfer(a.tenantId))!.phone;
    expect(await A.turnOffTransfer({ tenantId: T, expectedPhone: saved })).toEqual({ ok: false, code: "forbidden" });
    as(owner, a);
    expect(await A.turnOffTransfer({ tenantId: T, expectedPhone: "+14155550199" })).toEqual({ ok: false, code: "stale" });
    expect(await Q.loadTransfer(a.tenantId)).toMatchObject({ phone: saved });
    expect(await A.turnOffTransfer({ tenantId: T, expectedPhone: saved })).toEqual({ ok: true });
    expect(await Q.loadTransfer(a.tenantId)).toBeNull();
    expect(await A.turnOffTransfer({ tenantId: T, expectedPhone: saved })).toEqual({ ok: false, code: "stale" });
    const { data } = await db.from("transfer_destinations").select("active").eq("tenant_id", b.tenantId);
    expect(data).toEqual([{ active: true }]);
    expect(await A.saveTransfer({ tenantId: T, label: "Back on", phone: saved, expectedPhone: null })).toEqual({ ok: true });
    expect(await Q.loadTransfer(a.tenantId)).toMatchObject({ label: "Back on", phone: saved });
  });

  it("P58-b: a save from a stale page is refused, so renaming the number never puts an older number back", async () => {
    as(owner, a);
    // Another owner changes the number while this person's page still shows +14155550102.
    expect(await A.saveTransfer({ tenantId: T, label: "Cell", phone: "+14155550103", expectedPhone: "+14155550102" })).toEqual({ ok: true });
    // The stale page saves only a new name: it sends back the old number it loaded.
    expect(await A.saveTransfer({ tenantId: T, label: "Renamed", phone: "+14155550102", expectedPhone: "+14155550102" })).toEqual({ ok: false, code: "stale" });
    // A page that saw no number at all is just as stale.
    expect(await A.saveTransfer({ tenantId: T, label: "First", phone: "+14155550104", expectedPhone: null })).toEqual({ ok: false, code: "stale" });
    expect(await Q.loadTransfer(a.tenantId)).toMatchObject({ label: "Cell", phone: "+14155550103" });
    const { data } = await db.from("transfer_destinations").select("phone_e164").eq("tenant_id", a.tenantId).eq("active", true);
    expect(data).toEqual([{ phone_e164: "+14155550103" }]);
    // The current page saves a new name fine.
    expect(await A.saveTransfer({ tenantId: T, label: "Renamed", phone: "+14155550103", expectedPhone: "+14155550103" })).toEqual({ ok: true });
    expect(await A.saveTransfer({ label: "Odd", phone: "+14155550103", expectedPhone: 5 } as never)).toEqual({ ok: false, code: "invalid" });
  });
});
