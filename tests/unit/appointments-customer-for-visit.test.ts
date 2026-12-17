import { beforeEach, describe, expect, it, vi } from "vitest";

/** New visit for "Someone new": a number already saved is never booked under another name without a second press. */

type Row = { id: string; tenant_id: string; name: string | null; phone_e164: string; merged_into_id: string | null };
const T = "11111111-1111-4111-8111-111111111111";
let rows: Row[] = [];
let role = "owner";
const saveContact = vi.fn();

/** Just enough of the query builder: eq, is(null), order(merged_into_id, nulls first), limit, maybeSingle. */
function table() {
  const eqs: Array<[string, unknown]> = [];
  let liveOnly = false;
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => (eqs.push([c, v]), q),
    is: () => ((liveOnly = true), q),
    order: () => q,
    limit: () => q,
    maybeSingle: async () => {
      const hit = rows
        .filter((r) => eqs.every(([c, v]) => (r as Record<string, unknown>)[c] === v) && (!liveOnly || r.merged_into_id === null))
        .sort((a, b) => Number(a.merged_into_id !== null) - Number(b.merged_into_id !== null))[0];
      return { data: hit ?? null, error: null };
    },
  };
  return q;
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: () => table() }) }));
vi.mock("@/modules/tenancy/context", () => {
  class AuthorizationError extends Error {
    constructor(readonly reason: string) {
      super(reason);
    }
  }
  return {
    AuthorizationError,
    requireMembership: async () => ({ active: { tenantId: T, role } }),
    requireRole: async (allowed: string[], sent: string) => {
      if (sent !== T) throw new AuthorizationError("stale_tenant");
      if (!allowed.includes(role)) throw new AuthorizationError("forbidden");
      return { active: { tenantId: T, role } };
    },
  };
});
vi.mock("@/modules/customers/actions", () => ({ saveContact: (...a: unknown[]) => saveContact(...a) }));
vi.mock("@/server/supabase-admin", () => ({ createServiceClient: () => ({}) }));
vi.mock("@/server/config", () => ({ getConfig: async () => ({}) }));
vi.mock("@/integrations/google/tokens", () => ({ googleConfigFrom: () => null }));
vi.mock("@/modules/scheduling/resolver", () => ({ googleResolver: () => ({}) }));
vi.mock("@/modules/scheduling/queries", () => ({ freeSlots: async () => ({}) }));

const { customerForVisit } = await import("@/app/(app)/appointments/actions");

const WANDA = "c0000000-0000-4000-8000-000000000001";
const NONAME = "c0000000-0000-4000-8000-000000000002";
const OLD = "c0000000-0000-4000-8000-000000000003";
const PHONE = "(555) 010-9411";
const E164 = "+15550109411";
const row = (id: string, name: string | null, phone: string, merged: string | null = null): Row => ({ id, tenant_id: T, name, phone_e164: phone, merged_into_id: merged });

beforeEach(() => {
  rows = [row(WANDA, "Wanda Walker", E164), row(NONAME, null, "+15550109412")];
  role = "owner";
  saveContact.mockReset();
  saveContact.mockResolvedValue({ ok: true, contactId: "new-id", version: 1 });
});

describe("customerForVisit", () => {
  it("books under the saved customer when the name is the same, in other letters or around spaces, or left empty", async () => {
    for (const name of ["Wanda Walker", "  wANDA walker ", ""]) expect(await customerForVisit({ tenantId: T, name, phone: PHONE })).toEqual({ ok: true, contactId: WANDA });
    expect(saveContact).not.toHaveBeenCalled();
  });

  it("asks, and books nothing, when the typed name differs", async () => {
    expect(await customerForVisit({ tenantId: T, name: "Wanda Again", phone: PHONE })).toEqual({ ok: false, code: "confirm", contactId: WANDA, name: "Wanda Walker" });
    expect(saveContact).not.toHaveBeenCalled();
  });

  it("asks when the saved customer has no name, even if no name was typed", async () => {
    for (const name of ["Someone", ""]) expect(await customerForVisit({ tenantId: T, name, phone: "555 010 9412" })).toEqual({ ok: false, code: "confirm", contactId: NONAME, name: null });
  });

  it("books on the second press, which carries the id the server found", async () => {
    expect(await customerForVisit({ tenantId: T, name: "Wanda Again", phone: PHONE, confirmId: WANDA })).toEqual({ ok: true, contactId: WANDA });
    expect(saveContact).not.toHaveBeenCalled();
  });

  it("does not trust the client: a confirmed id that is not the holder of this number asks again, and the holder is never swapped", async () => {
    expect(await customerForVisit({ tenantId: T, name: "Wanda Again", phone: PHONE, confirmId: NONAME })).toEqual({ ok: false, code: "confirm", contactId: WANDA, name: "Wanda Walker" });
    // The number was changed after the question: the old yes is for someone else.
    expect(await customerForVisit({ tenantId: T, name: "Wanda Again", phone: "555 010 9412", confirmId: WANDA })).toMatchObject({ code: "confirm", contactId: NONAME });
  });

  it("a double press asks twice and writes nothing", async () => {
    const [a, b] = await Promise.all([customerForVisit({ tenantId: T, name: "Other", phone: PHONE }), customerForVisit({ tenantId: T, name: "Other", phone: PHONE })]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ code: "confirm" });
    expect(saveContact).not.toHaveBeenCalled();
  });

  it("a number held by a merged customer leads to the one it was merged into, through the same question", async () => {
    rows.push(row(OLD, "Wanda Old", "+15550109413", WANDA));
    saveContact.mockResolvedValue({ ok: false, code: "phone_in_use", kept: "Wanda Walker" });
    expect(await customerForVisit({ tenantId: T, name: "Wanda Old", phone: "555 010 9413" })).toEqual({ ok: false, code: "confirm", contactId: WANDA, name: "Wanda Walker" });
    expect(await customerForVisit({ tenantId: T, name: "Wanda Old", phone: "555 010 9413", confirmId: WANDA })).toEqual({ ok: true, contactId: WANDA });
  });

  it("saves a new customer for a number nobody holds, and says failed when the save fails another way", async () => {
    expect(await customerForVisit({ tenantId: T, name: "Brand New", phone: "555 010 9499" })).toEqual({ ok: true, contactId: "new-id" });
    saveContact.mockResolvedValue({ ok: false, code: "failed" });
    expect(await customerForVisit({ tenantId: T, name: "Brand New", phone: "555 010 9499" })).toEqual({ ok: false, code: "failed" });
  });

  it("a page left open for another business is refused, and nothing is looked up or saved", async () => {
    expect(await customerForVisit({ tenantId: "22222222-2222-4222-8222-222222222222", name: "Brand New", phone: "555 010 9499" })).toEqual({ ok: false, code: "stale_tenant" });
    expect(saveContact).not.toHaveBeenCalled();
  });

  it("works the same for a staff user and refuses a bad number", async () => {
    role = "staff";
    expect(await customerForVisit({ tenantId: T, name: "Wanda Again", phone: PHONE })).toMatchObject({ code: "confirm", contactId: WANDA });
    expect(await customerForVisit({ tenantId: T, name: "x", phone: "12" })).toEqual({ ok: false, code: "invalid_phone" });
  });
});
