import { afterEach, describe, expect, it, vi } from "vitest";

// The library builds its debug loggers when it is first loaded, so the switch must be on before the import below.
vi.hoisted(() => {
  process.env.GOOGLE_SDK_NODE_LOGGING = "all";
});

import * as mod from "@/integrations/google/oauth";
import { buildAuthorizationUrl, exchangeCode, hasRequiredScopes, refreshAccessToken, revokeToken, EVENTS_SCOPE, FREEBUSY_SCOPE } from "@/integrations/google/oauth";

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
    expect(u.searchParams.get("scope")).toBe(`${FREEBUSY_SCOPE} ${EVENTS_SCOPE}`);
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("state")).toBe("st4te");
    expect(u.searchParams.get("response_type")).toBe("code");
    expect(u.searchParams.get("client_id")).toBe("client-id.example");
    expect(u.searchParams.get("redirect_uri")).toBe("https://app.example/cb");
    expect(u.searchParams.get("code_challenge")).toBeNull();
  });

  it("requires both scopes after consent (people can untick one)", () => {
    expect(hasRequiredScopes(`${FREEBUSY_SCOPE} ${EVENTS_SCOPE}`)).toBe(true);
    expect(hasRequiredScopes(FREEBUSY_SCOPE)).toBe(false);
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
