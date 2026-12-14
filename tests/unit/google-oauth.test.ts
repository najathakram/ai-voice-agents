import { afterEach, describe, expect, it, vi } from "vitest";

// The library builds its debug loggers when it is first loaded, so the switch must be on before the import below.
vi.hoisted(() => {
  process.env.GOOGLE_SDK_NODE_LOGGING = "all";
});

import * as mod from "@/integrations/google/oauth";
import {
  accountEmailFromIdToken,
  buildAuthorizationUrl,
  CALENDAR_META_SCOPE,
  exchangeCode,
  hasRequiredScopes,
  primaryCalendarId,
  refreshAccessToken,
  revokeToken,
  EVENTS_SCOPE,
  FREEBUSY_SCOPE,
} from "@/integrations/google/oauth";

const cfg = { clientId: "client-id.example", clientSecret: "SYNTHETIC-secret" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** The transport the library calls instead of the network. Records what it was asked and answers `res`. */
function stub(res: Response | "throw") {
  const seen: Array<{ url: string; form: URLSearchParams }> = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = input instanceof Request ? await input.clone().text() : String(init?.body ?? "");
    seen.push({ url, form: new URLSearchParams(body) });
    if (res === "throw") throw new DOMException("t", "TimeoutError");
    return res.clone();
  }) as typeof fetch;
  return { f, seen };
}

describe("authorization url (the official OAuth2 client)", () => {
  it("asks for the narrow scopes, offline access, consent and a state; no PKCE (section 7 records none)", () => {
    const u = new URL(buildAuthorizationUrl(cfg, { redirectUri: "https://app.example/cb", state: "st4te", loginHint: "a@synthetic.test" }));
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("scope")).toBe(`${FREEBUSY_SCOPE} ${EVENTS_SCOPE} ${CALENDAR_META_SCOPE} openid email`);
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("state")).toBe("st4te");
    expect(u.searchParams.get("response_type")).toBe("code");
    expect(u.searchParams.get("client_id")).toBe("client-id.example");
    expect(u.searchParams.get("redirect_uri")).toBe("https://app.example/cb");
    expect(u.searchParams.get("code_challenge")).toBeNull();
  });

  it("requires all five scopes after consent (people can untick one): three calendar scopes, openid, and email in either spelling", () => {
    const cal = `${FREEBUSY_SCOPE} ${EVENTS_SCOPE} ${CALENDAR_META_SCOPE}`;
    expect(hasRequiredScopes(`${cal} openid email`)).toBe(true);
    // Google may report the email scope as the full URL.
    expect(hasRequiredScopes(`${cal} openid https://www.googleapis.com/auth/userinfo.email`)).toBe(true);
    expect(hasRequiredScopes(`openid https://www.googleapis.com/auth/userinfo.email ${cal}`)).toBe(true);
    // Each one missing refuses.
    expect(hasRequiredScopes(`${EVENTS_SCOPE} ${CALENDAR_META_SCOPE} openid email`)).toBe(false);
    expect(hasRequiredScopes(`${FREEBUSY_SCOPE} ${CALENDAR_META_SCOPE} openid email`)).toBe(false);
    expect(hasRequiredScopes(`${FREEBUSY_SCOPE} ${EVENTS_SCOPE} openid email`)).toBe(false);
    expect(hasRequiredScopes(`${cal} email`)).toBe(false);
    expect(hasRequiredScopes(`${cal} openid`)).toBe(false);
    expect(hasRequiredScopes(cal)).toBe(false);
    expect(hasRequiredScopes("openid email")).toBe(false);
    expect(hasRequiredScopes("")).toBe(false);
  });
});

describe("token endpoint", () => {
  it("exchanges a code and returns the token set", async () => {
    const { f, seen } = stub(json(200, { access_token: "at", refresh_token: "rt", expires_in: 3599, scope: `${FREEBUSY_SCOPE} ${EVENTS_SCOPE}`, token_type: "Bearer" }));
    const before = Date.now();
    const out = await exchangeCode(cfg, { code: "the-code", redirectUri: "https://app.example/cb" }, { fetch: f });
    expect(out.kind).toBe("ok");
    if (out.kind !== "ok") return;
    expect(out.value).toMatchObject({ accessToken: "at", refreshToken: "rt", scope: `${FREEBUSY_SCOPE} ${EVENTS_SCOPE}` });
    expect(out.value.expiresAt).toBeGreaterThanOrEqual(before + 3_500_000);
    expect(seen[0]!.url).toBe("https://oauth2.googleapis.com/token");
    expect(seen[0]!.form.get("grant_type")).toBe("authorization_code");
    expect(seen[0]!.form.get("code")).toBe("the-code");
    expect(seen[0]!.form.get("code_verifier")).toBeNull();
  });

  it("keeps the id token the token endpoint sent, and says null when there is none", async () => {
    const withId = await exchangeCode(cfg, { code: "c", redirectUri: "https://app.example/cb" }, { fetch: stub(json(200, { access_token: "at", refresh_token: "rt", expires_in: 3599, scope: "s", id_token: "a.b.c" })).f });
    expect(withId).toMatchObject({ kind: "ok", value: { idToken: "a.b.c" } });
    const without = await exchangeCode(cfg, { code: "c", redirectUri: "https://app.example/cb" }, { fetch: stub(json(200, { access_token: "at", expires_in: 3599, scope: "s" })).f });
    expect(without).toMatchObject({ kind: "ok", value: { idToken: null, refreshToken: null } });
  });

  it("a refresh answer carries no new refresh token: the one we sent stays the refresh token", async () => {
    const { f, seen } = stub(json(200, { access_token: "at2", expires_in: 3599, scope: "s", token_type: "Bearer" }));
    const out = await refreshAccessToken(cfg, "rt", { fetch: f });
    expect(out).toMatchObject({ kind: "ok", value: { accessToken: "at2", refreshToken: "rt" } });
    expect(seen[0]!.form.get("grant_type")).toBe("refresh_token");
    expect(seen[0]!.form.get("refresh_token")).toBe("rt");
  });

  it("H12: HTTP 400 and 401 are `refused`; an `error` string is carried when the body has one, and nothing depends on it", async () => {
    expect(await refreshAccessToken(cfg, "rt", { fetch: stub(json(400, { error: "invalid_grant" })).f })).toEqual({ kind: "refused", status: 400, error: "invalid_grant" });
    expect(await refreshAccessToken(cfg, "rt", { fetch: stub(json(401, { error: "invalid_client" })).f })).toEqual({ kind: "refused", status: 401, error: "invalid_client" });
    // No body at all, or a body of another shape: still refused, with no error string.
    expect(await refreshAccessToken(cfg, "rt", { fetch: stub(new Response("nope", { status: 400 })).f })).toEqual({ kind: "refused", status: 400 });
    expect(await exchangeCode(cfg, { code: "used", redirectUri: "x" }, { fetch: stub(json(400, { error: { nested: true } })).f })).toEqual({ kind: "refused", status: 400 });
  });

  it("timeouts, 5xx and rate limits are told apart, are never retried by the library, and never echo secrets", async () => {
    const t = stub("throw");
    expect(await refreshAccessToken(cfg, "rt", { fetch: t.f })).toEqual({ kind: "unknown" });
    expect(t.seen).toHaveLength(1);
    const limited = stub(json(429, {}));
    expect(await refreshAccessToken(cfg, "rt", { fetch: limited.f })).toEqual({ kind: "rate_limited" });
    expect(limited.seen).toHaveLength(1);
    const broken = stub(json(500, {}));
    const failed = await refreshAccessToken(cfg, "SYNTHETIC-refresh", { fetch: broken.f });
    expect(failed).toEqual({ kind: "unknown" });
    expect(broken.seen).toHaveLength(1);
    expect(JSON.stringify(failed)).not.toContain("SYNTHETIC");
  });

  it("an answer with no access token is not a success", async () => {
    expect((await refreshAccessToken(cfg, "rt", { fetch: stub(json(200, { expires_in: 3 })).f })).kind).toBe("unknown");
  });

  it("revokes at the revoke endpoint with the token in the POST form body, never in the URL", async () => {
    const { f, seen } = stub(new Response(null, { status: 200 }));
    expect(await revokeToken("test-refresh-token-not-real", cfg, { fetch: f })).toEqual({ kind: "ok", value: null });
    const u = new URL(seen[0]!.url);
    expect(u.origin + u.pathname).toBe("https://oauth2.googleapis.com/revoke");
    expect(seen[0]!.url).not.toContain("test-refresh-token-not-real");
    expect(u.search).toBe("");
    expect(seen[0]!.form.get("token")).toBe("test-refresh-token-not-real");
  });
});

describe("J4: nothing the library logs or throws carries a token, a code or the client secret", () => {
  const TOKEN = "test-refresh-token-not-real";
  const CODE = "test-auth-code-not-real";
  const ACCESS = "test-access-token-not-real";
  const SECRET = "test-client-secret-not-real";
  const secrets = [TOKEN, CODE, ACCESS, SECRET];
  const conf = { clientId: "client-id.example", clientSecret: SECRET };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function load() {
    const written: string[] = [];
    const grab = (...a: unknown[]) => void written.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
    for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(grab);
    vi.spyOn(process.stdout, "write").mockImplementation(((c: unknown) => (grab(String(c)), true)) as typeof process.stdout.write);
    vi.spyOn(process.stderr, "write").mockImplementation(((c: unknown) => (grab(String(c)), true)) as typeof process.stderr.write);
    return { mod, written };
  }
  const expectClean = (written: string[], extra: unknown = null) => {
    const all = written.join(" | ") + JSON.stringify(extra);
    for (const s of secrets) expect(all).not.toContain(s);
  };

  it("a code exchange, a refresh and a revoke write nothing that contains a secret, even with SDK logging on", async () => {
    const { mod, written } = load();
    const ok = json(200, { access_token: ACCESS, refresh_token: TOKEN, expires_in: 3599, scope: "s", token_type: "Bearer" });
    expect((await mod.exchangeCode(conf, { code: CODE, redirectUri: "https://app.example/cb" }, { fetch: stub(ok).f })).kind).toBe("ok");
    expect((await mod.refreshAccessToken(conf, TOKEN, { fetch: stub(ok).f })).kind).toBe("ok");
    expect((await mod.revokeToken(TOKEN, conf, { fetch: stub(new Response(null, { status: 200 })).f })).kind).toBe("ok");
    expectClean(written);
    // Guard against a vacuous pass: the switch really is on, so the library's own logger does speak when it can.
    expect(process.env.GOOGLE_SDK_NODE_LOGGING).toBe("all");
  });

  it("an error from each carries no token, code or raw response body, and logs nothing secret", async () => {
    const { mod, written } = load();
    const body = { error: "invalid_grant", error_description: `bad ${TOKEN} ${CODE} ${SECRET}`, access_token: ACCESS };
    const outs = [
      await mod.exchangeCode(conf, { code: CODE, redirectUri: "x" }, { fetch: stub(json(400, body)).f }),
      await mod.refreshAccessToken(conf, TOKEN, { fetch: stub(json(400, body)).f }),
      await mod.revokeToken(TOKEN, conf, { fetch: stub(json(400, body)).f }),
      await mod.exchangeCode(conf, { code: CODE, redirectUri: "x" }, { fetch: stub(json(500, body)).f }),
      await mod.refreshAccessToken(conf, TOKEN, { fetch: stub("throw").f }),
      await mod.revokeToken(TOKEN, conf, { fetch: stub("throw").f }),
    ];
    for (const o of outs) expect(o.kind).not.toBe("ok");
    expect(outs[0]).toEqual({ kind: "refused", status: 400, error: "invalid_grant" });
    expect(JSON.stringify(outs)).not.toContain("error_description");
    expectClean(written, outs);
  });
});

/** An id token as Google sends it: three dot-separated parts, the middle one the base64url JSON payload. */
function idToken(claims: Record<string, unknown>): string {
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${part({ alg: "RS256", typ: "JWT" })}.${part(claims)}.c2lnbmF0dXJl`;
}
const goodClaims = { iss: "https://accounts.google.com", aud: cfg.clientId, email: "alice@example.com", email_verified: true, sub: "1155" };

describe("accountEmailFromIdToken (shown to people and used by P26 to tell calendars apart, never a sign-in identity; provider-contracts.md section 19)", () => {
  it("returns the email of a token for this client from Google, with a verified address", () => {
    expect(accountEmailFromIdToken(idToken(goodClaims), cfg.clientId)).toBe("alice@example.com");
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, iss: "accounts.google.com" }), cfg.clientId)).toBe("alice@example.com");
  });

  it("returns null for another audience, another issuer, an unverified or missing flag, or a missing email", () => {
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, aud: "someone-else.example" }), cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, aud: [cfg.clientId] }), cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, iss: "https://evil.example" }), cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, iss: undefined }), cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, email_verified: false }), cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, email_verified: "true" }), cfg.clientId)).toBe("alice@example.com");
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, email_verified: "false" }), cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, email_verified: "yes" }), cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, email_verified: undefined }), cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, email: undefined }), cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, email: 42 }), cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, email: "" }), cfg.clientId)).toBeNull();
  });

  it("returns null for an email longer than 254 characters and accepts one of exactly 254", () => {
    const at254 = `${"a".repeat(254 - "@example.com".length)}@example.com`;
    expect(at254).toHaveLength(254);
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, email: at254 }), cfg.clientId)).toBe(at254);
    expect(accountEmailFromIdToken(idToken({ ...goodClaims, email: `a${at254}` }), cfg.clientId)).toBeNull();
  });

  it("returns null for a token that is missing, malformed, not JSON, or not an object", () => {
    expect(accountEmailFromIdToken(null, cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken("", cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken("one-part", cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken("a.b", cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken("a.@@@.c", cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken(`a.${Buffer.from("not json").toString("base64url")}.c`, cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken(`a.${Buffer.from("[1,2]").toString("base64url")}.c`, cfg.clientId)).toBeNull();
    expect(accountEmailFromIdToken(`a.${Buffer.from("null").toString("base64url")}.c`, cfg.clientId)).toBeNull();
  });
});

describe("primaryCalendarId (the one lookup behind the stored calendar id; never the alias primary)", () => {
  const ACCESS = "test-access-token-not-real";
  function calendarStub(res: Response | "throw") {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
      seen.push({ url, auth: headers.get("authorization") });
      if (res === "throw") throw new DOMException("t", "TimeoutError");
      return res.clone();
    }) as typeof fetch;
    return { f, seen };
  }

  it("asks Google for the primary calendar with the bearer token (never in the URL) and returns the id Google gives", async () => {
    const { f, seen } = calendarStub(json(200, { kind: "calendar#calendar", id: "alice@example.com", summary: "Alice" }));
    expect(await primaryCalendarId(ACCESS, "alice@example.com", { fetch: f })).toBe("alice@example.com");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("https://www.googleapis.com/calendar/v3/calendars/primary");
    expect(seen[0]!.auth).toBe(`Bearer ${ACCESS}`);
    expect(seen[0]!.url).not.toContain(ACCESS);
  });

  it("never returns the alias: an answer of primary, an empty id, a long id, a non-string or no id is null", async () => {
    for (const body of [{ id: "primary" }, { id: "" }, { id: "x".repeat(1025) }, { id: 7 }, {}, [], null, "text"]) {
      expect(await primaryCalendarId(ACCESS, "alice@example.com", { fetch: calendarStub(json(200, body)).f })).toBeNull();
    }
    expect(await primaryCalendarId(ACCESS, "alice@example.com", { fetch: calendarStub(json(200, { id: "x".repeat(1024) })).f })).toBe("x".repeat(1024));
  });

  it("is null for any non-200 answer, a body that is not JSON and a timeout, and asks exactly once", async () => {
    for (const res of [json(401, { error: { code: 401 } }), json(403, {}), json(404, {}), json(429, {}), json(500, {}), new Response("<html>", { status: 200 })]) {
      const s = calendarStub(res);
      expect(await primaryCalendarId(ACCESS, "alice@example.com", { fetch: s.f })).toBeNull();
      expect(s.seen).toHaveLength(1);
    }
    const t = calendarStub("throw");
    expect(await primaryCalendarId(ACCESS, "alice@example.com", { fetch: t.f })).toBeNull();
    expect(t.seen).toHaveLength(1);
  });
});
