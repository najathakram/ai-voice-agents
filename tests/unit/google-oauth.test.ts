import { describe, expect, it } from "vitest";
import { buildAuthorizationUrl, exchangeCode, hasRequiredScopes, refreshAccessToken, revokeToken, EVENTS_SCOPE, FREEBUSY_SCOPE } from "@/integrations/google/oauth";

const cfg = { clientId: "client-id.example", clientSecret: "SYNTHETIC-secret" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function stub(res: Response | "throw") {
  const seen: Array<{ url: string; form: URLSearchParams }> = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), form: new URLSearchParams(String(init?.body)) });
    if (res === "throw") throw new DOMException("t", "TimeoutError");
    return res;
  }) as typeof fetch;
  return { f, seen };
}

describe("authorization url", () => {
  it("asks for the narrow scopes, offline access, consent and a state", () => {
    const u = new URL(buildAuthorizationUrl({ clientId: "c", redirectUri: "https://app.example/cb", state: "st4te", loginHint: "a@synthetic.test" }));
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("scope")).toBe(`${FREEBUSY_SCOPE} ${EVENTS_SCOPE}`);
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("state")).toBe("st4te");
    expect(u.searchParams.get("response_type")).toBe("code");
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
    const out = await exchangeCode(cfg, { code: "the-code", redirectUri: "https://app.example/cb" }, { fetch: f });
    expect(out).toEqual({ kind: "ok", value: { accessToken: "at", refreshToken: "rt", expiresInSeconds: 3599, scope: `${FREEBUSY_SCOPE} ${EVENTS_SCOPE}` } });
    expect(seen[0]!.url).toBe("https://oauth2.googleapis.com/token");
    expect(seen[0]!.form.get("grant_type")).toBe("authorization_code");
    expect(seen[0]!.form.get("code_verifier")).toBeNull();
  });

  it("refresh answers without a refresh token: the caller keeps the stored one", async () => {
    const { f, seen } = stub(json(200, { access_token: "at2", expires_in: 3599, scope: "s" }));
    const out = await refreshAccessToken(cfg, "rt", { fetch: f });
    expect(out).toMatchObject({ kind: "ok", value: { accessToken: "at2", refreshToken: null } });
    expect(seen[0]!.form.get("grant_type")).toBe("refresh_token");
  });

  it("invalid_grant is its own outcome (the person must connect again)", async () => {
    expect(await refreshAccessToken(cfg, "rt", { fetch: stub(json(400, { error: "invalid_grant" })).f })).toEqual({ kind: "invalid_grant" });
    expect(await exchangeCode(cfg, { code: "used", redirectUri: "x" }, { fetch: stub(json(400, { error: "invalid_grant" })).f })).toEqual({ kind: "invalid_grant" });
  });

  it("timeouts, rate limits and other failures are told apart, and never echo secrets", async () => {
    expect(await refreshAccessToken(cfg, "rt", { fetch: stub("throw").f })).toEqual({ kind: "timeout" });
    expect(await refreshAccessToken(cfg, "rt", { fetch: stub(json(429, {})).f })).toEqual({ kind: "rate_limited" });
    const failed = await refreshAccessToken(cfg, "SYNTHETIC-refresh", { fetch: stub(json(500, {})).f });
    expect(failed).toEqual({ kind: "failed", status: 500 });
    expect(JSON.stringify(failed)).not.toContain("SYNTHETIC");
  });

  it("an answer with no access token is a failure, not a success", async () => {
    expect((await refreshAccessToken(cfg, "rt", { fetch: stub(json(200, { expires_in: 3 })).f })).kind).toBe("failed");
  });

  it("revokes with the token in the form body (never the url)", async () => {
    const { f, seen } = stub(new Response(null, { status: 200 }));
    expect(await revokeToken("rt-secret", { fetch: f })).toEqual({ kind: "ok", value: null });
    expect(seen[0]!.url).toBe("https://oauth2.googleapis.com/revoke");
    expect(seen[0]!.url).not.toContain("rt-secret");
    expect(seen[0]!.form.get("token")).toBe("rt-secret");
  });
});
