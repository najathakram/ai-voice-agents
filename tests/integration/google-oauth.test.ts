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
  const jar = new Map<string, string>();
  process.env.GOOGLE_CLIENT_ID = "client-id.example";
  process.env.GOOGLE_CLIENT_SECRET = "SYNTHETIC-client-secret";
  process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  process.env.APP_BASE_URL = "https://oiee.example";
  return { client: null as unknown, jar };
});

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// connection() needs a request scope; the route only awaits it to stay dynamic (L-065).
vi.mock("next/server", async () => ({ ...(await vi.importActual<typeof import("next/server")>("next/server")), connection: async () => undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined), getAll: () => [], set: () => undefined }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.client }));

const { POST: startRoute } = await import("@/app/api/integrations/google/start/route");
const { GET: callbackRoute } = await import("@/app/api/integrations/google/callback/route");
const { setGoogleHttpForTests, STATE_COOKIE, hashNonce } = await import("@/modules/scheduling/connect");
const { resetServerEnvForTests } = await import("@/server/env");
const { disconnectGoogle, checkGoogleNow } = await import("@/modules/scheduling/connect-actions");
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
let multi: Member; // owner of A and of B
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
  if (url === "https://oauth2.googleapis.com/revoke") return json(200, {});
  return json(404, {});
}) as typeof fetch;

// ---------------------------------------------------------------- helpers
let T = ""; // the business the signed-in person's page is for
const as = (m: Member) => {
  h.client = m.client;
  h.jar.clear();
  T = m === ownerB ? b.tenantId : a.tenantId;
};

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

/**
 * A browser form post from the usual address carries `Sec-Fetch-Site: same-origin`; a test names other headers to replace it
 * (null removes it). The form carries the page stamp, the business the page was rendered for (Q98): by default the open one.
 */
async function start(who: Member, staffId: string | null, headers: Record<string, string | null> = {}, stamp: string | null | undefined = undefined, open?: string) {
  as(who);
  if (open) h.jar.set("active_tenant", open);
  const form = new FormData();
  if (staffId) form.set("staffId", staffId);
  const sentStamp = stamp === undefined ? T : stamp;
  if (sentStamp) form.set("tenantId", sentStamp);
  const sent: Record<string, string> = { "sec-fetch-site": "same-origin" };
  for (const [k, v] of Object.entries(headers)) {
    if (v === null) delete sent[k];
    else sent[k] = v;
  }
  const res = await startRoute(new NextRequest(`${BASE}/api/integrations/google/start`, { method: "POST", body: form, headers: sent }));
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
  multi = await mk(a, "owner");
  const extra = await db.from("memberships").insert({ tenant_id: b.tenantId, user_id: multi.userId, role: "owner", active: true });
  if (extra.error) throw extra.error;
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
    // m6: a browser form lands on a small plain page with a way back, never JSON.
    expect(s.res.headers.get("content-type")).toMatch(/^text\/html/i);
    const page = await s.res.text();
    expect(page).toContain("That person is no longer on your team.");
    expect(page).toContain('href="/settings/scheduling"');
    expect(() => JSON.parse(page)).toThrow();
    expect(((await db.from("oauth_states").select("id").eq("staff_id", staffB.zed)).data ?? []).length).toBe(0);
    expect(((await db.from("oauth_states").select("id").eq("tenant_id", b.tenantId)).data ?? []).length).toBe(before);
    // A malformed or missing staff id is the same 404.
    expect((await start(ownerA, "not-a-uuid")).status).toBe(404);
    expect((await start(ownerA, null)).status).toBe(404);
    // A forged or missing stamp is stale_tenant, never a guess: no 404 page, no state row, no cookie.
    for (const stamp of [b.tenantId, null]) {
      const forged = await start(ownerA, staffB.zed, {}, stamp);
      expect(forged.status).toBe(303);
      expect(forged.location).toBe("/settings/scheduling?google=stale_tenant");
      expect(forged.setCookie).toBeNull();
    }
    expect(((await db.from("oauth_states").select("id").eq("staff_id", staffB.zed)).data ?? []).length).toBe(0);
  });

  it("[Q98] Connect from a tab left on business A after switching to B answers stale_tenant, with no state row and no cookie", async () => {
    const staffA = await newStaff(a.tenantId, "Stale");
    // L-086: with A open and A's stamp the same post must work (a 303 to Google), so the refusal below is the stamp and nothing else.
    const ok = await start(multi, staffA, {}, a.tenantId, a.tenantId);
    expect(ok.status).toBe(303);
    expect(ok.location).toMatch(/^https:\/\/accounts\.google\.com/);
    await db.from("oauth_states").delete().eq("staff_id", staffA);
    // B is open now (the cookie jar), the tab still says A.
    const stale = await start(multi, staffA, {}, a.tenantId, b.tenantId);
    expect(stale.status).toBe(303);
    expect(stale.location).toBe("/settings/scheduling?google=stale_tenant");
    expect(stale.setCookie).toBeNull();
    expect(((await db.from("oauth_states").select("id").eq("staff_id", staffA)).data ?? []).length).toBe(0);
  });

  it("only an owner starts: a manager is refused with no state row", async () => {
    const staff = await newStaff(a.tenantId, "Mgr");
    const s = await start(managerA, staff);
    expect(s.status).toBe(303);
    expect(new URL(s.location!, BASE).searchParams.get("google")).toBe("refused");
    expect(s.setCookie).toBeNull();
    expect((await statesOf(staff)).length).toBe(0);
  });

  it("m4: a post whose Origin is not the usual address is wrong_address (never the owner-only sentence) with no state row", async () => {
    const staff = await newStaff(a.tenantId, "Cross");
    for (const origin of ["https://evil.example", "https://www.oiee.example"]) {
      const s = await start(ownerA, staff, { origin });
      expect(new URL(s.location!, BASE).searchParams.get("google")).toBe("wrong_address");
      expect(s.setCookie).toBeNull();
    }
    // Even when the browser calls it same-origin (a second host of ours): the flow can only finish at the usual address.
    const second = await start(ownerA, staff, { origin: "https://www.oiee.example", "sec-fetch-site": "same-origin" });
    expect(new URL(second.location!, BASE).searchParams.get("google")).toBe("wrong_address");
    expect((await statesOf(staff)).length).toBe(0);
  });

  it("m7: the post is accepted with the usual Origin, or with Sec-Fetch-Site same-origin and no Origin; with neither it is refused", async () => {
    const withOrigin = await newStaff(a.tenantId, "OriginOk");
    expect((await start(ownerA, withOrigin, { origin: BASE, "sec-fetch-site": null })).status).toBe(303);
    expect((await statesOf(withOrigin)).length).toBe(1);
    const sameOrigin = await newStaff(a.tenantId, "FetchOk");
    const ok = await start(ownerA, sameOrigin, { "sec-fetch-site": "same-origin" });
    expect(ok.location!.startsWith("https://accounts.google.com")).toBe(true);
    const neither = await newStaff(a.tenantId, "Neither");
    for (const h of [{ "sec-fetch-site": null }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }]) {
      const s = await start(ownerA, neither, h);
      expect(new URL(s.location!, BASE).searchParams.get("google")).toBe("refused");
      expect(s.setCookie).toBeNull();
    }
    expect((await statesOf(neither)).length).toBe(0);
  });

  it("m4: a malformed or non-https APP_BASE_URL is not_set_up on both routes, never a Google failure", async () => {
    const staff = await newStaff(a.tenantId, "BadBase");
    const saved = process.env.APP_BASE_URL;
    try {
      for (const bad of ["not a url", "http://evil.example"]) {
        process.env.APP_BASE_URL = bad;
        resetServerEnvForTests();
        expect((await start(ownerA, staff)).location).toBe("/settings/scheduling?google=not_set_up");
        expect((await callback(ownerA, { state: "whatever" })).location).toBe("/settings/scheduling?google=not_set_up");
      }
      expect((await statesOf(staff)).length).toBe(0);
    } finally {
      process.env.APP_BASE_URL = saved;
      resetServerEnvForTests();
    }
  });

  it("m7: the state cookie carries the __Secure- prefix", async () => {
    const staff = await newStaff(a.tenantId, "Prefix");
    const s = await start(ownerA, staff);
    expect(s.setCookie).toMatch(/^__Secure-oiee_google_state=/);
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
    const visit = async (staffId: string, status: string, startMs: number, extra: Record<string, unknown> = {}) => {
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
          ...extra,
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
    // A visit in progress: started ten minutes ago, ends in twenty. It is still ahead of now, so it is copied.
    const inProgress = await visit(alice, "confirmed", -10 * 60_000);
    // A visit that lost its calendar earlier and still carries the no_calendar problem (the pgTAP file reaches this state through the real
    // functions; this row is seeded because the private write functions are not callable from here).
    const noCalendar = await visit(alice, "confirmed", 6 * day, { sync_problem: "no_calendar", sync_problem_at: new Date().toISOString() });
    // A visit waiting on a person, with no calendar: not touched. (A pending_external visit with no calendar cannot exist: the database refuses it.)
    const waiting = await visit(alice, "reconciliation_required", 7 * day);
    const read = async (id: string) =>
      (await db.from("appointments").select("calendar_connection_id, sync_version, calendar_event_gen, sync_problem, sync_problem_at, status").eq("id", id).single()).data!;
    const all = [upcoming, past, held, cancelled, bobs, inProgress, noCalendar, waiting];
    const before = new Map<string, Awaited<ReturnType<typeof read>>>();
    for (const id of all) before.set(id, await read(id));

    expect((await connect(ownerA, alice)).result).toBe("connected");
    const [conn] = await connectionsOf(alice);
    const moved = await read(upcoming);
    expect(moved.calendar_connection_id).toBe(conn!.id);
    expect(moved.sync_version).toBeGreaterThan(before.get(upcoming)!.sync_version);
    expect(moved.calendar_event_gen).toBeGreaterThan(before.get(upcoming)!.calendar_event_gen);
    // A visit in progress is copied.
    const progress = await read(inProgress);
    expect(progress.calendar_connection_id).toBe(conn!.id);
    expect(progress.sync_version).toBeGreaterThan(before.get(inProgress)!.sync_version);
    // The no_calendar problem is cleared on the visit that is copied.
    expect(before.get(noCalendar)!.sync_problem).toBe("no_calendar");
    const cleared = await read(noCalendar);
    expect(cleared.calendar_connection_id).toBe(conn!.id);
    expect(cleared.sync_problem).toBeNull();
    expect(cleared.sync_problem_at).toBeNull();
    for (const id of [past, held, cancelled, bobs, waiting]) expect(await read(id)).toEqual(before.get(id));
    expect((await read(waiting)).status).toBe("reconciliation_required");
    const audit = await db.from("audit_log").select("metadata").eq("tenant_id", a.tenantId).eq("action", "calendar.connected").eq("resource_id", conn!.id as string);
    expect((audit.data?.[0]?.metadata as { visits_copied?: number })?.visits_copied).toBe(3);
    // The database refuses a pending_external visit with no calendar, so there is none for the copy to leave alone.
    const starts = at(9 * day);
    const refused = await db.from("appointments").insert({
      tenant_id: a.tenantId, staff_id: alice, appointment_type_id: typeId, starts_at: starts, ends_at: at(9 * day + 30 * 60_000), block_start: starts,
      block_end: at(9 * day + 30 * 60_000), status: "pending_external", created_by_kind: "user",
    });
    expect(refused.error?.code).toBe("23514");
  });
});

const revokeCalls = () => calls.filter((c) => c.url === "https://oauth2.googleapis.com/revoke");
const tokenRowOf = async (connectionId: string) => (await tokenRows(connectionId)).length;
// A Google account no other test uses. The tenants are shared by the whole file and earlier tests leave people connected on the
// default account, so a test that counts revoke calls must own its account, or Disconnect rightly sees a colleague on it (L-026).
const ownAccount = (): Partial<Script> => {
  const email = `acct-${randomUUID().slice(0, 8)}@example.com`;
  return { email, calendar: { status: 200, body: { kind: "calendar#calendar", id: email } } };
};

describe("disconnect (M1: Google's revoke removes the grant for a whole account)", () => {
  it("one person on an account: Disconnect revokes at Google, ends the connection here and deletes its token", async () => {
    const staff = await newStaff(a.tenantId, "Solo");
    expect((await connect(ownerA, staff, ownAccount())).result).toBe("connected");
    const [conn] = await connectionsOf(staff);
    calls.length = 0;
    as(ownerA);
    expect(await disconnectGoogle({ tenantId: T, staffId: staff })).toEqual({ ok: true });
    expect(revokeCalls()).toHaveLength(1);
    expect(revokeCalls()[0]!.form.get("token")).toBe(REFRESH);
    expect((await connectionsOf(staff))[0]).toMatchObject({ id: conn!.id, status: "revoked" });
    expect(await tokenRowOf(conn!.id as string)).toBe(0);
  });

  it("two people on one Google account: disconnecting one makes NO revoke call and leaves the other connected with its token", async () => {
    const alice = await newStaff(a.tenantId, "Alice");
    const bob = await newStaff(a.tenantId, "Bob");
    const shared = ownAccount();
    expect((await connect(ownerA, alice, shared)).result).toBe("connected");
    expect((await connect(ownerA, bob, shared)).result).toBe("connected");
    const [ca] = await connectionsOf(alice);
    const [cb] = await connectionsOf(bob);
    expect(ca!.account_email).toBe(cb!.account_email);
    calls.length = 0;
    as(ownerA);
    expect(await disconnectGoogle({ tenantId: T, staffId: alice })).toEqual({ ok: true });
    // Google's grant is left alone: Bob's refresh token still works.
    expect(revokeCalls()).toHaveLength(0);
    // Alice's own connection ends here, and her token is deleted.
    expect((await connectionsOf(alice))[0]).toMatchObject({ id: ca!.id, status: "revoked" });
    expect(await tokenRowOf(ca!.id as string)).toBe(0);
    // Bob stays connected, with his token.
    expect((await connectionsOf(bob))[0]).toMatchObject({ id: cb!.id, status: "connected" });
    expect(await tokenRowOf(cb!.id as string)).toBe(1);
    // When Bob is the last person on the account, his Disconnect does revoke.
    calls.length = 0;
    expect(await disconnectGoogle({ tenantId: T, staffId: bob })).toEqual({ ok: true });
    expect(revokeCalls()).toHaveLength(1);
    expect((await connectionsOf(bob))[0]!.status).toBe("revoked");
  });

  it("two people on two different Google accounts: disconnecting one still revokes that account's grant", async () => {
    const alice = await newStaff(a.tenantId, "AliceTwo");
    const bob = await newStaff(a.tenantId, "BobTwo");
    expect((await connect(ownerA, alice, ownAccount())).result).toBe("connected");
    expect((await connect(ownerA, bob, ownAccount())).result).toBe("connected");
    const [cb] = await connectionsOf(bob);
    calls.length = 0;
    as(ownerA);
    expect(await disconnectGoogle({ tenantId: T, staffId: alice })).toEqual({ ok: true });
    expect(revokeCalls()).toHaveLength(1);
    expect((await connectionsOf(bob))[0]).toMatchObject({ id: cb!.id, status: "connected" });
    expect(await tokenRowOf(cb!.id as string)).toBe(1);
  });

  it("the same Google account connected in two businesses: disconnecting in A makes NO revoke call and business B keeps its connection and token (n2)", async () => {
    const inA = await newStaff(a.tenantId, "Contractor");
    const inB = await newStaff(b.tenantId, "Contractor");
    const shared = ownAccount();
    expect((await connect(ownerA, inA, shared)).result).toBe("connected");
    expect((await connect(ownerB, inB, shared)).result).toBe("connected");
    const [ca] = await connectionsOf(inA);
    const [cb] = await connectionsOf(inB);
    expect(ca!.account_email).toBe(cb!.account_email);
    calls.length = 0;
    as(ownerA);
    expect(await disconnectGoogle({ tenantId: T, staffId: inA })).toEqual({ ok: true });
    expect(revokeCalls()).toHaveLength(0);
    expect((await connectionsOf(inA))[0]).toMatchObject({ id: ca!.id, status: "revoked" });
    expect(await tokenRowOf(ca!.id as string)).toBe(0);
    expect((await connectionsOf(inB))[0]).toMatchObject({ id: cb!.id, status: "connected" });
    expect(await tokenRowOf(cb!.id as string)).toBe(1);
    // Once B is the last connection on the account, its Disconnect does revoke.
    calls.length = 0;
    as(ownerB);
    expect(await disconnectGoogle({ tenantId: T, staffId: inB })).toEqual({ ok: true });
    expect(revokeCalls()).toHaveLength(1);
    expect((await connectionsOf(inB))[0]!.status).toBe("revoked");
  });

  it("a manager cannot disconnect, and a person of another business is not found", async () => {
    const staff = await newStaff(a.tenantId, "Guarded");
    expect((await connect(ownerA, staff)).result).toBe("connected");
    as(managerA);
    expect(await disconnectGoogle({ tenantId: T, staffId: staff })).toEqual({ ok: false, code: "forbidden" });
    as(ownerB);
    expect(await disconnectGoogle({ tenantId: T, staffId: staff })).toEqual({ ok: false, code: "not_found" });
    expect((await connectionsOf(staff))[0]!.status).toBe("connected");
  });
});

describe("check now (m1: owner only)", () => {
  it("an owner asks for the next reconcile now; a manager is refused and nothing changes", async () => {
    const staff = await newStaff(a.tenantId, "Checked");
    expect((await connect(ownerA, staff)).result).toBe("connected");
    const [conn] = await connectionsOf(staff);
    const later = new Date(Date.now() + 10 * 60_000).toISOString();
    expect((await db.from("calendar_connections").update({ next_reconcile_at: later }).eq("id", conn!.id as string)).error).toBeNull();
    const nextOf = async () => new Date((await db.from("calendar_connections").select("next_reconcile_at").eq("id", conn!.id as string).single()).data!.next_reconcile_at as string).getTime();

    as(managerA);
    expect(await checkGoogleNow({ tenantId: T, staffId: staff })).toEqual({ ok: false, code: "forbidden" });
    expect(await nextOf()).toBe(new Date(later).getTime());

    as(ownerA);
    const r = await checkGoogleNow({ tenantId: T, staffId: staff });
    expect(r.ok).toBe(true);
    expect(await nextOf()).toBeLessThanOrEqual(Date.now() + 1000);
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
