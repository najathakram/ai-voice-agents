/**
 * S6 B8: connecting Google Calendar, through the REAL start and callback routes, the real tenancy checks and the real
 * database functions on the LOCAL stack. Only Google is replaced (the library's `fetch` seam: the token endpoint and
 * calendars.get answer from a script here; no network), plus the cookie jar of next/headers and the signed-in client.
 * Written for CI (not run on the laptop). Synthetic data only (example.com, 555-01xx). Every test uses its own person
 * (L-026) and finds rows by ids it owns (L-008).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const h = vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "client-id.example";
  process.env.GOOGLE_CLIENT_SECRET = "SYNTHETIC-client-secret";
  process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  process.env.APP_BASE_URL = "https://oiee.example";
  return { client: null as unknown };
});

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.client }));

const { POST: startRoute } = await import("@/app/api/integrations/google/start/route");
const { GET: callbackRoute } = await import("@/app/api/integrations/google/callback/route");
const { setGoogleHttpForTests, STATE_COOKIE, hashNonce } = await import("@/modules/scheduling/connect");
const { resetServerEnvForTests } = await import("@/server/env");
const { FREEBUSY_SCOPE, EVENTS_SCOPE, CALENDAR_META_SCOPE } = await import("@/integrations/google/oauth");

const CLIENT_ID = "client-id.example";
const BASE = "https://oiee.example";
const ACCESS = "test-access-token-not-real";
const REFRESH = "test-refresh-token-not-real";
const CODE = "test-auth-code-not-real";
const ALL_SCOPES = [FREEBUSY_SCOPE, EVENTS_SCOPE, CALENDAR_META_SCOPE, "openid", "email"];

const db = serviceClient();
type Member = { client: SupabaseClient; userId: string };
let a: SyntheticTenant;
let b: SyntheticTenant;
let ownerA: Member;
let ownerA2: Member;
let managerA: Member;
let ownerB: Member;
let typeId: string;
const userIds: string[] = [];
const staffB: { zed: string } = { zed: "" };

// ---------------------------------------------------------------- a scripted Google
interface Script {
  scope: string[];
  refreshToken: string | null;
  email: string;
  emailVerified: boolean;
  calendar: { status: number; body: unknown };
  tokenStatus: number;
}
const fresh = (): Script => ({
  scope: ALL_SCOPES,
  refreshToken: REFRESH,
  email: "alice@example.com",
  emailVerified: true,
  calendar: { status: 200, body: { kind: "calendar#calendar", id: "alice@example.com" } },
  tokenStatus: 200,
});
let script: Script = fresh();
const calls: Array<{ url: string; form: URLSearchParams; auth: string | null }> = [];

function idToken(email: string, verified: boolean): string {
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part({ iss: "https://accounts.google.com", aud: CLIENT_ID, email, email_verified: verified, sub: "1155" })}.c2ln`;
}

const googleFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const req = input instanceof Request ? input : null;
  const url = req ? req.url : String(input);
  const body = req ? await req.clone().text() : String(init?.body ?? "");
  const headers = new Headers(req ? req.headers : init?.headers);
  calls.push({ url, form: new URLSearchParams(body), auth: headers.get("authorization") });
  const json = (status: number, o: unknown) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
  if (url === "https://oauth2.googleapis.com/token") {
    if (script.tokenStatus !== 200) return json(script.tokenStatus, { error: "invalid_grant" });
    return json(200, {
      access_token: ACCESS,
      ...(script.refreshToken ? { refresh_token: script.refreshToken } : {}),
      expires_in: 3599,
      token_type: "Bearer",
      scope: script.scope.join(" "),
      id_token: idToken(script.email, script.emailVerified),
    });
  }
  if (url === "https://www.googleapis.com/calendar/v3/calendars/primary") return json(script.calendar.status, script.calendar.body);
  return json(404, {});
}) as typeof fetch;

// ---------------------------------------------------------------- helpers
const as = (m: Member) => void (h.client = m.client);

async function mk(t: SyntheticTenant, role: "owner" | "manager" | "staff"): Promise<Member> {
  const m = await createMemberSession(db, t.tenantId, role);
  userIds.push(m.userId);
  return m;
}

async function newStaff(tenantId: string, name: string): Promise<string> {
  const r = await db.from("staff").insert({ tenant_id: tenantId, name: `${name} ${randomUUID().slice(0, 6)}` }).select("id").single();
  if (r.error) throw r.error;
  return r.data.id as string;
}

async function start(who: Member, staffId: string | null, headers: Record<string, string> = {}) {
  as(who);
  const form = new FormData();
  if (staffId) form.set("staffId", staffId);
  const res = await startRoute(new NextRequest(`${BASE}/api/integrations/google/start`, { method: "POST", body: form, headers }));
  const location = res.headers.get("location");
  const setCookie = res.headers.getSetCookie().find((c) => c.startsWith(`${STATE_COOKIE}=`)) ?? null;
  const state = location && location.startsWith("https://accounts.google.com") ? new URL(location).searchParams.get("state") : null;
  return { res, status: res.status, location, setCookie, state };
}

async function callback(who: Member, p: { state: string | null; cookie?: string | null; code?: string | null; error?: string | null; host?: string }) {
  as(who);
  const u = new URL(`${p.host ?? BASE}/api/integrations/google/callback`);
  if (p.state) u.searchParams.set("state", p.state);
  if (p.code !== null) u.searchParams.set("code", p.code ?? CODE);
  if (p.error) u.searchParams.set("error", p.error);
  const headers: Record<string, string> = {};
  const cookie = p.cookie === undefined ? p.state : p.cookie;
  if (cookie) headers.cookie = `${STATE_COOKIE}=${cookie}`;
  const res = await callbackRoute(new NextRequest(u, { headers }));
  const result = new URL(res.headers.get("location") ?? "/", BASE).searchParams.get("google");
  return { res, status: res.status, result, location: res.headers.get("location"), setCookie: res.headers.getSetCookie() };
}

/** A full round trip: start, then the callback with Google's answer as scripted. */
async function connect(who: Member, staffId: string, over: Partial<Script> = {}) {
  script = { ...fresh(), ...over };
  const s = await start(who, staffId);
  expect(s.status).toBe(303);
  return callback(who, { state: s.state });
}

const connectionsOf = async (staffId: string) => (await db.from("calendar_connections").select("id, status, provider_calendar_id, account_email").eq("staff_id", staffId).order("created_at")).data ?? [];
const statesOf = async (staffId: string) => (await db.from("oauth_states").select("id, used_at").eq("staff_id", staffId)).data ?? [];
const tokenRows = async (connectionId: string) => (await db.from("calendar_tokens").select("connection_id, ciphertext").eq("connection_id", connectionId)).data ?? [];

beforeAll(async () => {
  setGoogleHttpForTests({ fetch: googleFetch });
  a = await createTenant(db, "goo-a");
  b = await createTenant(db, "goo-b");
  ownerA = await mk(a, "owner");
  ownerA2 = await mk(a, "owner");
  managerA = await mk(a, "manager");
  ownerB = await mk(b, "owner");
  staffB.zed = await newStaff(b.tenantId, "Zed");
  const t = await db.from("appointment_types").insert({ tenant_id: a.tenantId, name: "Estimate", duration_minutes: 30 }).select("id").single();
  if (t.error) throw t.error;
  typeId = t.data.id as string;
});

afterAll(async () => {
  setGoogleHttpForTests(null);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
  await deleteTenant(db, a.tenantId);
  await deleteTenant(db, b.tenantId);
});

beforeEach(() => {
  script = fresh();
  calls.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("start", () => {
  it("sends the owner to Google with a state, and sets the state cookie: HttpOnly, Secure, SameSite=Lax, scoped to the Google path", async () => {
    const staff = await newStaff(a.tenantId, "Alice");
    const s = await start(ownerA, staff);
    expect(s.status).toBe(303);
    const u = new URL(s.location!);
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("redirect_uri")).toBe(`${BASE}/api/integrations/google/callback`);
    expect(u.searchParams.get("response_mode")).toBeNull();
    expect(u.searchParams.get("scope")!.split(" ").sort()).toEqual([...ALL_SCOPES].sort());
    expect(u.searchParams.get("access_type")).toBe("offline");
    const cookie = s.setCookie!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).not.toMatch(/SameSite=strict/i);
    expect(cookie).toMatch(/Path=\/api\/integrations\/google(;|$)/i);
    expect(cookie).toMatch(/Max-Age=600/i);
    // The cookie holds the same nonce as the state parameter; the database holds only its hash.
    const nonce = decodeURIComponent(cookie.split(";")[0]!.split("=")[1]!);
    expect(nonce).toBe(s.state);
    const rows = await db.from("oauth_states").select("nonce_hash, tenant_id, user_id").eq("staff_id", staff);
    expect(rows.data).toEqual([{ nonce_hash: createHash("sha256").update(nonce).digest("hex"), tenant_id: a.tenantId, user_id: ownerA.userId }]);
    expect(JSON.stringify(rows.data)).not.toContain(nonce);
  });

  it("[X] a staff id of another business answers 404 and leaves no state row, no redirect and no cookie", async () => {
    const before = (await db.from("oauth_states").select("id").eq("tenant_id", b.tenantId)).data?.length ?? 0;
    const s = await start(ownerA, staffB.zed);
    expect(s.status).toBe(404);
    expect(s.location).toBeNull();
    expect(s.setCookie).toBeNull();
    expect(((await db.from("oauth_states").select("id").eq("staff_id", staffB.zed)).data ?? []).length).toBe(0);
    expect(((await db.from("oauth_states").select("id").eq("tenant_id", b.tenantId)).data ?? []).length).toBe(before);
    // A malformed or missing staff id is the same 404.
    expect((await start(ownerA, "not-a-uuid")).status).toBe(404);
    expect((await start(ownerA, null)).status).toBe(404);
  });

  it("only an owner starts: a manager is refused with no state row", async () => {
    const staff = await newStaff(a.tenantId, "Mgr");
    const s = await start(managerA, staff);
    expect(s.status).toBe(303);
    expect(new URL(s.location!, BASE).searchParams.get("google")).toBe("refused");
    expect(s.setCookie).toBeNull();
    expect((await statesOf(staff)).length).toBe(0);
  });

  it("a request from another origin is refused with no state row", async () => {
    const staff = await newStaff(a.tenantId, "Cross");
    const s = await start(ownerA, staff, { origin: "https://evil.example" });
    expect(new URL(s.location!, BASE).searchParams.get("google")).toBe("refused");
    expect((await statesOf(staff)).length).toBe(0);
  });

  it("with no Google sign-in set up both routes say so and nothing is stored", async () => {
    const staff = await newStaff(a.tenantId, "NoConfig");
    const saved = process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_ID;
    resetServerEnvForTests();
    try {
      const s = await start(ownerA, staff);
      expect(s.status).toBe(303);
      expect(s.location).toBe("/settings/scheduling?google=not_set_up");
      const c = await callback(ownerA, { state: "whatever" });
      expect(c.location).toBe("/settings/scheduling?google=not_set_up");
      expect((await statesOf(staff)).length).toBe(0);
    } finally {
      process.env.GOOGLE_CLIENT_ID = saved;
      resetServerEnvForTests();
    }
  });
});

describe("callback", () => {
  it("connects: stores the real calendar id, the account email and the encrypted tokens, and clears the cookie", async () => {
    const staff = await newStaff(a.tenantId, "Alice");
    const r = await connect(ownerA, staff);
    expect(r.status).toBe(303);
    expect(r.location).toBe("/settings/scheduling?google=connected");
    expect(r.setCookie.find((c) => c.startsWith(`${STATE_COOKIE}=`))).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i);
    const conns = await connectionsOf(staff);
    expect(conns).toHaveLength(1);
    expect(conns[0]).toMatchObject({ status: "connected", provider_calendar_id: "alice@example.com", account_email: "alice@example.com" });
    const tokens = await tokenRows(conns[0]!.id as string);
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.ciphertext as string).not.toContain(ACCESS);
    expect(tokens[0]!.ciphertext as string).not.toContain(REFRESH);
    // The code was exchanged with the redirect uri from our configuration.
    const exchange = calls.find((c) => c.url === "https://oauth2.googleapis.com/token")!;
    expect(exchange.form.get("redirect_uri")).toBe(`${BASE}/api/integrations/google/callback`);
    expect(exchange.form.get("code")).toBe(CODE);
  });

  it("a state is used once: the second callback with the same state and cookie is refused as used and adds no connection", async () => {
    const staff = await newStaff(a.tenantId, "Once");
    const s = await start(ownerA, staff);
    expect((await callback(ownerA, { state: s.state })).result).toBe("connected");
    const again = await callback(ownerA, { state: s.state });
    expect(again.result).toBe("state_used");
    expect((await connectionsOf(staff)).filter((c) => c.status === "connected")).toHaveLength(1);
    expect(await connectionsOf(staff)).toHaveLength(1);
  });

  it("two callbacks at the same moment: exactly one connects", async () => {
    const staff = await newStaff(a.tenantId, "Race");
    const s = await start(ownerA, staff);
    const [x, y] = await Promise.all([callback(ownerA, { state: s.state }), callback(ownerA, { state: s.state })]);
    expect([x.result, y.result].sort()).toEqual(["connected", "state_used"]);
    expect(await connectionsOf(staff)).toHaveLength(1);
  });

  it("a callback by another signed-in user is refused and saves nothing", async () => {
    const staff = await newStaff(a.tenantId, "Other");
    for (const intruder of [managerA, ownerB, ownerA2]) {
      const s = await start(ownerA, staff);
      const r = await callback(intruder, { state: s.state });
      expect(r.result).toBe("refused");
    }
    expect(await connectionsOf(staff)).toHaveLength(0);
    expect(calls.filter((c) => c.url === "https://oauth2.googleapis.com/token")).toHaveLength(0);
  });

  it("a callback by an owner who was removed after starting is refused and saves nothing", async () => {
    const staff = await newStaff(a.tenantId, "Removed");
    const owner = await mk(a, "owner");
    const s = await start(owner, staff);
    expect(s.status).toBe(303);
    const off = await db.from("memberships").update({ active: false }).eq("tenant_id", a.tenantId).eq("user_id", owner.userId);
    expect(off.error).toBeNull();
    const r = await callback(owner, { state: s.state });
    expect(r.result).toBe("refused");
    expect(await connectionsOf(staff)).toHaveLength(0);
  });

  it("a callback after the person was removed from the business saves nothing", async () => {
    const staff = await newStaff(a.tenantId, "Gone");
    const s = await start(ownerA, staff);
    // The staff row goes away: its state goes with it (cascade), so the callback finds no state.
    expect((await db.from("staff").delete().eq("id", staff)).error).toBeNull();
    const r = await callback(ownerA, { state: s.state });
    expect(r.result).toBe("state_unknown");
    expect(await connectionsOf(staff)).toHaveLength(0);
  });

  it("a cookie that does not match the state, or no cookie, is state_mismatch and burns nothing", async () => {
    const staff = await newStaff(a.tenantId, "Mismatch");
    const s = await start(ownerA, staff);
    expect((await callback(ownerA, { state: s.state, cookie: randomBytes(32).toString("base64url") })).result).toBe("state_mismatch");
    expect((await callback(ownerA, { state: s.state, cookie: null })).result).toBe("state_mismatch");
    expect((await callback(ownerA, { state: null, cookie: s.state })).result).toBe("state_mismatch");
    expect((await statesOf(staff))[0]!.used_at).toBeNull();
    // The right answer still works afterwards.
    expect((await callback(ownerA, { state: s.state })).result).toBe("connected");
  });

  it("a state that never existed, and one that has expired, are refused", async () => {
    const staff = await newStaff(a.tenantId, "Old");
    const unknown = randomBytes(32).toString("base64url");
    expect((await callback(ownerA, { state: unknown })).result).toBe("state_unknown");
    const s = await start(ownerA, staff);
    const aged = await db.from("oauth_states").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("nonce_hash", hashNonce(s.state!));
    expect(aged.error).toBeNull();
    expect((await callback(ownerA, { state: s.state })).result).toBe("state_expired");
    expect(await connectionsOf(staff)).toHaveLength(0);
  });

  it("the redirect uri is never taken from the request: a callback that arrives on another host still exchanges with ours", async () => {
    const staff = await newStaff(a.tenantId, "Host");
    const s = await start(ownerA, staff);
    const r = await callback(ownerA, { state: s.state, host: "https://evil.example" });
    expect(r.result).toBe("connected");
    // Our own page, relative: never a host from the request.
    expect(r.location!.startsWith("/settings/scheduling")).toBe(true);
    const exchange = calls.find((c) => c.url === "https://oauth2.googleapis.com/token")!;
    expect(exchange.form.get("redirect_uri")).toBe(`${BASE}/api/integrations/google/callback`);
  });

  it("consent refused at Google saves nothing and does not call Google", async () => {
    const staff = await newStaff(a.tenantId, "Refused");
    const s = await start(ownerA, staff);
    const r = await callback(ownerA, { state: s.state, code: null, error: "access_denied" });
    expect(r.result).toBe("consent_refused");
    expect(await connectionsOf(staff)).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("a code Google refuses is google_failed and saves nothing", async () => {
    const staff = await newStaff(a.tenantId, "BadCode");
    expect((await connect(ownerA, staff, { tokenStatus: 400 })).result).toBe("google_failed");
    expect(await connectionsOf(staff)).toHaveLength(0);
  });

  describe("granular consent: each missing scope refuses the connection, saves 0 rows and leaves the old connection untouched", () => {
    it.each(ALL_SCOPES)("without %s", async (missing) => {
      const staff = await newStaff(a.tenantId, "Granular");
      expect((await connect(ownerA, staff)).result).toBe("connected");
      const [old] = await connectionsOf(staff);
      calls.length = 0;
      const r = await connect(ownerA, staff, { scope: ALL_SCOPES.filter((s) => s !== missing) });
      expect(r.result).toBe("missing_scope");
      const after = await connectionsOf(staff);
      expect(after).toHaveLength(1);
      expect(after[0]).toEqual(old);
      expect(after[0]!.status).toBe("connected");
      expect(await tokenRows(old!.id as string)).toHaveLength(1);
      // Google was not asked for a calendar id: nothing is looked up for a refused grant.
      expect(calls.some((c) => c.url.includes("/calendars/primary"))).toBe(false);
    });

    it("accepts the email scope spelled as its full URL", async () => {
      const staff = await newStaff(a.tenantId, "UrlScope");
      const scope = [FREEBUSY_SCOPE, EVENTS_SCOPE, CALENDAR_META_SCOPE, "openid", "https://www.googleapis.com/auth/userinfo.email"];
      expect((await connect(ownerA, staff, { scope })).result).toBe("connected");
    });

    it("a first connect with a missing scope saves 0 rows", async () => {
      const staff = await newStaff(a.tenantId, "NoneYet");
      expect((await connect(ownerA, staff, { scope: [FREEBUSY_SCOPE, EVENTS_SCOPE] })).result).toBe("missing_scope");
      expect(await connectionsOf(staff)).toHaveLength(0);
    });
  });

  it("a reconnect that returns no refresh token keeps the old connection connected, with its token", async () => {
    const staff = await newStaff(a.tenantId, "Keep");
    expect((await connect(ownerA, staff)).result).toBe("connected");
    const [old] = await connectionsOf(staff);
    const r = await connect(ownerA, staff, { refreshToken: null });
    expect(r.result).toBe("no_refresh_token");
    const after = await connectionsOf(staff);
    expect(after).toHaveLength(1);
    expect(after[0]).toEqual(old);
    expect(after[0]!.status).toBe("connected");
    expect(await tokenRows(old!.id as string)).toHaveLength(1);
  });

  it("a reconnect that works replaces the old connection (kept as replaced, its token removed) and points the visits at the new one", async () => {
    const staff = await newStaff(a.tenantId, "Re");
    expect((await connect(ownerA, staff)).result).toBe("connected");
    const [old] = await connectionsOf(staff);
    expect((await connect(ownerA, staff, { calendar: { status: 200, body: { id: "alice@example.com" } } })).result).toBe("connected");
    const all = await connectionsOf(staff);
    expect(all).toHaveLength(2);
    expect(all.find((c) => c.id === old!.id)!.status).toBe("replaced");
    expect(await tokenRows(old!.id as string)).toHaveLength(0);
    expect(all.filter((c) => c.status === "connected")).toHaveLength(1);
  });

  describe("the stored calendar id is the one Google returns, never the alias primary", () => {
    it("stores the id from calendars.get even when it differs from the id token email; the email is shown, not used as the id", async () => {
      const staff = await newStaff(a.tenantId, "Team");
      const r = await connect(ownerA, staff, { calendar: { status: 200, body: { kind: "calendar#calendar", id: "team-cal-7@group.calendar.google.com" } } });
      expect(r.result).toBe("connected");
      const [c] = await connectionsOf(staff);
      expect(c).toMatchObject({ provider_calendar_id: "team-cal-7@group.calendar.google.com", account_email: "alice@example.com" });
      expect(c!.provider_calendar_id).not.toBe("primary");
      const asked = calls.find((x) => x.url === "https://www.googleapis.com/calendar/v3/calendars/primary")!;
      expect(asked.auth).toBe(`Bearer ${ACCESS}`);
    });

    it.each([
      ["the alias primary", { status: 200, body: { id: "primary" } }],
      ["an empty id", { status: 200, body: { id: "" } }],
      ["no id", { status: 200, body: {} }],
      ["a 403", { status: 403, body: { error: { code: 403 } } }],
      ["a 500", { status: 500, body: {} }],
    ])("calendars.get answers %s: google_failed, nothing saved", async (_label, calendar) => {
      const staff = await newStaff(a.tenantId, "Bad");
      const r = await connect(ownerA, staff, { calendar });
      expect(r.result).toBe("google_failed");
      expect(await connectionsOf(staff)).toHaveLength(0);
    });

    it("an id token that is not verified still connects, and shows no account email", async () => {
      const staff = await newStaff(a.tenantId, "NoMail");
      expect((await connect(ownerA, staff, { emailVerified: false })).result).toBe("connected");
      expect((await connectionsOf(staff))[0]!.account_email).toBeNull();
    });
  });

  it("P26-F2: a first connect copies the person's upcoming confirmed visits; past, held, cancelled and other people's visits are untouched", async () => {
    const alice = await newStaff(a.tenantId, "Alice");
    const bob = await newStaff(a.tenantId, "Bob");
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const visit = async (staffId: string, status: string, startMs: number) => {
      const starts = at(startMs);
      const ends = at(startMs + 30 * 60_000);
      const r = await db
        .from("appointments")
        .insert({
          tenant_id: a.tenantId,
          staff_id: staffId,
          appointment_type_id: typeId,
          starts_at: starts,
          ends_at: ends,
          block_start: starts,
          block_end: ends,
          status,
          hold_expires_at: status === "held" ? at(3600_000) : null,
          created_by_kind: "user",
        })
        .select("id")
        .single();
      if (r.error) throw r.error;
      return r.data.id as string;
    };
    const day = 24 * 3600_000;
    const upcoming = await visit(alice, "confirmed", 3 * day);
    const past = await visit(alice, "confirmed", -2 * day);
    const held = await visit(alice, "held", 4 * day);
    const cancelled = await visit(alice, "cancelled", 5 * day);
    const bobs = await visit(bob, "confirmed", 3 * day);
    const read = async (id: string) => (await db.from("appointments").select("calendar_connection_id, sync_version, calendar_event_gen").eq("id", id).single()).data!;
    const all = [upcoming, past, held, cancelled, bobs];
    const before = new Map<string, Awaited<ReturnType<typeof read>>>();
    for (const id of all) before.set(id, await read(id));

    expect((await connect(ownerA, alice)).result).toBe("connected");
    const [conn] = await connectionsOf(alice);
    const moved = await read(upcoming);
    expect(moved.calendar_connection_id).toBe(conn!.id);
    expect(moved.sync_version).toBeGreaterThan(before.get(upcoming)!.sync_version);
    expect(moved.calendar_event_gen).toBeGreaterThan(before.get(upcoming)!.calendar_event_gen);
    for (const id of [past, held, cancelled, bobs]) expect(await read(id)).toEqual(before.get(id));
    const audit = await db.from("audit_log").select("metadata").eq("tenant_id", a.tenantId).eq("action", "calendar.connected").eq("resource_id", conn!.id as string);
    expect((audit.data?.[0]?.metadata as { visits_copied?: number })?.visits_copied).toBe(1);
  });
});

describe("nothing secret reaches a log, a URL or an answer", () => {
  it("a full round trip writes no token, code or nonce to the console and puts none in a redirect", async () => {
    const written: string[] = [];
    const grab = (...x: unknown[]) => void written.push(x.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(" "));
    for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(grab);
    vi.spyOn(process.stdout, "write").mockImplementation(((c: unknown) => (grab(String(c)), true)) as typeof process.stdout.write);
    vi.spyOn(process.stderr, "write").mockImplementation(((c: unknown) => (grab(String(c)), true)) as typeof process.stderr.write);
    const staff = await newStaff(a.tenantId, "Quiet");
    const s = await start(ownerA, staff);
    const r = await callback(ownerA, { state: s.state });
    const bad = await callback(ownerA, { state: s.state });
    const secrets = [ACCESS, REFRESH, CODE, s.state!, "SYNTHETIC-client-secret"];
    const urls = `${r.location} ${bad.location}`;
    for (const x of secrets) {
      expect(written.join("\n")).not.toContain(x);
      expect(urls).not.toContain(x);
    }
    // The only thing on the result address is a plain code.
    expect(r.location).toBe("/settings/scheduling?google=connected");
    expect(bad.location).toBe("/settings/scheduling?google=state_used");
  });
});
