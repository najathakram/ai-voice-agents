/**
 * S4 integration: GET /api/notifications/bell answers only the signed-in member's own alerts in their own business.
 * The real route, the real membership check (requireRole through the USER's client, so RLS decides) and real sessions run
 * against the LOCAL Supabase stack; only the request's cookie store and client lookup are replaced by the caller under
 * test. Written for CI (not run on the laptop). Synthetic data only.
 */
import { createClient as createSupabase, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ACTIVE_TENANT_COOKIE } from "@/modules/tenancy/model";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const state: { client: SupabaseClient | null; activeCookie: string | null } = { client: null, activeCookie: null };

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client! }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === ACTIVE_TENANT_COOKIE && state.activeCookie ? { name, value: state.activeCookie } : undefined),
  }),
}));

// Outside a Next request there is no request scope; the route's per-request marker is a no-op here.
vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>("next/server");
  return { ...actual, connection: async () => undefined };
});

const { GET } = await import("@/app/api/notifications/bell/route");

const db = serviceClient();
let a: SyntheticTenant;
let b: SyntheticTenant;
let ownerA: { client: SupabaseClient; userId: string };
let ownerB: { client: SupabaseClient; userId: string };
let removed: { client: SupabaseClient; userId: string };
const userIds: string[] = [];
const noteOf = new Map<string, string>(); // userId -> that user's notification id

/** One unread alert for this member, written as the service role (the way the outbox writes them). */
async function seedAlert(tenantId: string, userId: string) {
  const { data: ev, error } = await db
    .from("notification_events")
    .insert({ tenant_id: tenantId, kind: "new_job", subject_type: "system", dedupe_key: `bell-route-${userId}` })
    .select("id")
    .single();
  if (error) throw error;
  const { data: note, error: nError } = await db
    .from("notifications")
    .insert({ tenant_id: tenantId, event_id: ev.id, user_id: userId })
    .select("id")
    .single();
  if (nError) throw nError;
  noteOf.set(userId, note.id as string);
}

beforeAll(async () => {
  a = await createTenant(db, "bell-a");
  b = await createTenant(db, "bell-b");
  ownerA = await createMemberSession(db, a.tenantId, "owner");
  ownerB = await createMemberSession(db, b.tenantId, "owner");
  removed = await createMemberSession(db, a.tenantId, "staff");
  userIds.push(ownerA.userId, ownerB.userId, removed.userId);
  await seedAlert(a.tenantId, ownerA.userId);
  await seedAlert(b.tenantId, ownerB.userId);
  await seedAlert(a.tenantId, removed.userId);
  // The member is removed after the alert was written: the row stays, the membership is no longer active.
  const { error } = await db.from("memberships").update({ active: false }).eq("tenant_id", a.tenantId).eq("user_id", removed.userId);
  if (error) throw error;
});

afterAll(async () => {
  for (const id of userIds) await db.auth.admin.deleteUser(id);
  await deleteTenant(db, a.tenantId);
  await deleteTenant(db, b.tenantId);
});

async function call(client: SupabaseClient, activeCookie: string | null = null) {
  state.client = client;
  state.activeCookie = activeCookie;
  const res = await GET();
  return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as Record<string, unknown> };
}

describe("GET /api/notifications/bell", () => {
  it("a member gets their own alert, never cached", async () => {
    const r = await call(ownerA.client);
    expect(r.status).toBe(200);
    expect(r.cache).toBe("no-store");
    expect(r.body.ok).toBe(true);
    expect(r.body.unread).toBe(1);
    expect((r.body.items as Array<{ id: string }>).map((i) => i.id)).toEqual([noteOf.get(ownerA.userId)]);
  });

  it("a cookie naming another business does not open it: the member still sees only their own business", async () => {
    const r = await call(ownerA.client, b.tenantId);
    expect(r.status).toBe(200);
    const ids = (r.body.items as Array<{ id: string }>).map((i) => i.id);
    expect(ids).toEqual([noteOf.get(ownerA.userId)]);
    expect(ids).not.toContain(noteOf.get(ownerB.userId));
  });

  it("another business's member never sees this business's alerts", async () => {
    const r = await call(ownerB.client, a.tenantId);
    const ids = (r.body.items as Array<{ id: string }>).map((i) => i.id);
    expect(ids).toEqual([noteOf.get(ownerB.userId)]);
    expect(ids).not.toContain(noteOf.get(ownerA.userId));
  });

  it("a removed member gets 403 and no data, even with their old business in the cookie", async () => {
    const r = await call(removed.client, a.tenantId);
    expect(r.status).toBe(403);
    expect(r.cache).toBe("no-store");
    expect(r.body).toEqual({ ok: false });
  });

  it("a request with no session gets 403 and no data", async () => {
    const anon = createSupabase(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const r = await call(anon, a.tenantId);
    expect(r.status).toBe(403);
    expect(r.body).toEqual({ ok: false });
  });
});
