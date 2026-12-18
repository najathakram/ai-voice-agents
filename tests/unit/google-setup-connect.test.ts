import { describe, expect, it } from "vitest";
import { setupView, type SetupCalendar } from "@/modules/setup/steps";
import { googleOutcomeSentence } from "@/modules/scheduling/google-words";
import { CALENDAR_META_SCOPE, EVENTS_SCOPE, FREEBUSY_SCOPE } from "@/integrations/google/oauth";
import { createTokenSource } from "@/integrations/google/tokens";
import { finishConnect, hashNonce, startRequestGate } from "@/modules/scheduling/connect";
import { googleRowModel } from "@/components/settings/scheduling/google-model";
import { encryptToken } from "@/server/crypto";

/** The "Connect Google Calendar" slice (2026-12-17 ruling, tests 1, 2, 3 and 6). Synthetic ids and keys only. */

const T = "11111111-1111-4111-8111-111111111111";
const S = "22222222-2222-4222-8222-222222222222";
const U = "33333333-3333-4333-8333-333333333333";
const C = "44444444-4444-4444-8444-444444444444";
const KEY = Buffer.alloc(32, 7).toString("base64");
const config = { clientId: "client-id.example", clientSecret: "SYNTHETIC-secret", encryptionKey: KEY };
const FIVE = [FREEBUSY_SCOPE, EVENTS_SCOPE, CALENDAR_META_SCOPE, "openid", "email"];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("1. the Connect form from the production address while APP_BASE_URL is the staging address", () => {
  it("is wrong_address, never ok", () => {
    expect(startRequestGate({ origin: "https://app.oiee.io", secFetchSite: "same-origin", appBaseUrl: "https://staging.oiee.example" })).toBe("wrong_address");
  });
  it("is ok once APP_BASE_URL is app.oiee.io", () => {
    expect(startRequestGate({ origin: "https://app.oiee.io", secFetchSite: "same-origin", appBaseUrl: "https://app.oiee.io" })).toBe("ok");
  });
});

describe("2. the callback refuses a grant missing any ONE of the five scopes", () => {
  const idToken = () => {
    const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    return `${part({ alg: "none" })}.${part({ aud: config.clientId, iss: "https://accounts.google.com", email: "owner@example.test", email_verified: true })}.x`;
  };
  function run(scopes: string[]) {
    const nonce = "n".repeat(43);
    const rows = { data: { tenants: { status: "active" }, id: S }, error: null };
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq"]) chain[m] = () => chain;
    chain.maybeSingle = async () => rows;
    const service = {
      rpc: async () => ({ data: { tenant_id: T, staff_id: S, user_id: U }, error: null }),
      from: () => chain,
    };
    const fetchStub = (async () => json(200, { access_token: "at", refresh_token: "rt", expires_in: 3599, scope: scopes.join(" "), id_token: idToken() })) as typeof fetch;
    return finishConnect(
      { service: service as never, config, redirectUri: "https://app.example/api/integrations/google/callback", http: { fetch: fetchStub } },
      { cookie: nonce, state: nonce, code: "c", googleError: null, userId: U },
    );
  }
  it("all five: passes the scope check (stops later, at the calendar lookup)", async () => {
    expect(await run(FIVE)).not.toBe("missing_scope");
  });
  it.each(FIVE)("without %s: missing_scope", async (gone) => {
    expect(await run(FIVE.filter((s) => s !== gone))).toBe("missing_scope");
  });
  void hashNonce;
});

describe("3. a stored connection whose grant lacks a required scope says Reconnect", () => {
  const base = { configured: true, isOwner: true, personName: "Sam", missingVisits: 0, sharedWith: [], now: new Date("2026-12-17T10:00:00Z") };
  const conn = { status: "error" as const, accountEmail: "owner@example.test", lastCheckedAt: null, lastErrorCode: "missing_scope" };
  it("the row offers Reconnect and tells the person to tick every box", () => {
    const v = googleRowModel({ ...base, connection: conn });
    expect(v.connect).toBe("Reconnect");
    expect(v.text).toContain("Google needs all 3 boxes ticked. Press Connect Google Calendar and tick every box.");
  });
  it("a refresh that comes back with a narrower grant marks the connection error (missing_scope) at once", async () => {
    const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const blob = encryptToken(JSON.stringify({ accessToken: "old", refreshToken: "rt", scope: FIVE.join(" ") }), KEY, `${T}:${C}`);
    const row = { data: { ciphertext: blob.ciphertext, iv: blob.iv, auth_tag: blob.authTag, expires_at: new Date(0).toISOString() }, error: null };
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq"]) chain[m] = () => chain;
    chain.maybeSingle = async () => row;
    const service = {
      from: () => chain,
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args });
        return { data: fn === "calendar_refresh_claim_service" || fn === "calendar_token_rotate_service" ? true : {}, error: null };
      },
    };
    const narrow = (async () => json(200, { access_token: "new", expires_in: 3599, scope: `${FREEBUSY_SCOPE} openid email` })) as typeof fetch;
    const src = createTokenSource(service as never, config, T, { id: C }, { fetch: narrow });
    expect(await src.get()).toEqual({ ok: false, kind: "auth_revoked" });
    expect(calls.find((c) => c.fn === "calendar_connection_set_status_service")?.args).toMatchObject({ p_status: "error", p_error_code: "missing_scope" });
  });
});

describe("6. a token that stops refreshing reaches the owner alert", () => {
  it("a refused refresh is counted by the database; when the database says error the caller is told auth_revoked", async () => {
    const calls: string[] = [];
    const blob = encryptToken(JSON.stringify({ accessToken: "old", refreshToken: "rt", scope: FIVE.join(" ") }), KEY, `${T}:${C}`);
    const row = { data: { ciphertext: blob.ciphertext, iv: blob.iv, auth_tag: blob.authTag, expires_at: new Date(0).toISOString() }, error: null };
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq"]) chain[m] = () => chain;
    chain.maybeSingle = async () => row;
    const service = {
      from: () => chain,
      rpc: async (fn: string) => {
        calls.push(fn);
        return { data: fn === "calendar_refresh_claim_service" ? true : fn === "calendar_refresh_failed_service" ? { status: "error" } : {}, error: null };
      },
    };
    const dead = (async () => json(400, { error: "invalid_grant" })) as typeof fetch;
    const src = createTokenSource(service as never, config, T, { id: C }, { fetch: dead });
    expect(await src.get()).toEqual({ ok: false, kind: "auth_revoked" });
    // The owner alert itself is the database trigger on a status change to error (supabase/tests/database/007_notifications.test.sql).
    expect(calls).toContain("calendar_refresh_failed_service");
  });
});

describe("4 and 5. the /setup Connect step", () => {
  const plan = { setupCents: 59900, monthlyCents: 29900, allowanceMinutes: 1000 };
  const step = (role: "owner" | "manager" | "staff", calendar: SetupCalendar) => setupView({ billingState: "none", role, plan, calendar }).steps.find((s) => s.title === "Your calendar")!;
  const ready: SetupCalendar = { configured: true, staffId: S, connection: null };

  it("owner with Google configured: the plain words and a Connect button for their own person row", () => {
    const s = step("owner", ready);
    expect(s.body).toBe("Google will ask you to tick 3 boxes. Tick them all so oiee can see when you're free and add bookings.");
    expect(s.connect).toEqual({ staffId: S, label: "Connect Google Calendar" });
  });
  it("Google not configured: 'Calendar connect opens soon.' and no button, for every role", () => {
    for (const role of ["owner", "manager", "staff"] as const) {
      const s = step(role, { ...ready, configured: false });
      expect(s.body).toBe("Calendar connect opens soon.");
      expect(s.connect).toBeUndefined();
    }
  });
  it("manager and staff: told to ask an owner, no button", () => {
    for (const role of ["manager", "staff"] as const) {
      const s = step(role, ready);
      expect(s.body).toBe("Ask an owner to connect Google Calendar.");
      expect(s.connect).toBeUndefined();
    }
  });
  it("an owner with no person row of their own: pointed at Scheduling, no button that cannot work", () => {
    const s = step("owner", { ...ready, staffId: null });
    expect(s.connect).toBeUndefined();
    expect(s.links.map((l) => l.href)).toEqual(["/settings/scheduling"]);
  });
  it("5. success text carries the email of the stored connection, whatever it is", () => {
    for (const email of ["a@example.test", "someone.else@example.test"]) {
      const s = step("owner", { ...ready, connection: { status: "connected", accountEmail: email, lastErrorCode: null } });
      expect(s.body).toBe(`Connected as ${email}. Bookings go to your main calendar.`);
      expect(s.connect).toBeUndefined();
    }
    expect(step("owner", { ...ready, connection: { status: "connected", accountEmail: null, lastErrorCode: null } }).body).toBe("Google Calendar is connected. Bookings go to your main calendar.");
  });
  it("a connection in error: Reconnect; missing_scope says tick every box", () => {
    const s = step("owner", { ...ready, connection: { status: "error", accountEmail: "a@example.test", lastErrorCode: "missing_scope" } });
    expect(s.body).toBe("Google needs all 3 boxes ticked. Press Connect Google Calendar and tick every box.");
    expect(s.connect?.label).toBe("Reconnect Google Calendar");
    expect(step("owner", { ...ready, connection: { status: "error", accountEmail: null, lastErrorCode: "auth_revoked" } }).body).toBe("Access was withdrawn. Connect again.");
  });
  it("the outcome words are the ruling's", () => {
    expect(googleOutcomeSentence("consent_refused")).toBe("Nothing was connected. You can try again any time.");
    expect(googleOutcomeSentence("google_failed")).toBe("Google didn't finish. Nothing was changed. Try again in a minute.");
  });
});
