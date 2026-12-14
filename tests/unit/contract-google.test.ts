import { describe, expect, it } from "vitest";
import { createGoogleCalendar, type AccessTokenSource } from "@/integrations/google/calendar";
import { accountEmailFromIdToken, exchangeCode, primaryCalendarId, refreshAccessToken } from "@/integrations/google/oauth";
import { contractFixture } from "../support/contract-fixture";

/** The adapter against Google's own published shapes (tests/fixtures/contracts/google). No network. */
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const tokens: AccessTokenSource = { get: async () => ({ ok: true, accessToken: "tok" }), invalidate: () => {} };
const calendar = (...answers: Response[]) => {
  const queue = [...answers];
  const urls: URL[] = [];
  const f = (async (input: RequestInfo | URL) => {
    urls.push(new URL(String(input)));
    return queue.shift() ?? json(500, {});
  }) as typeof fetch;
  return { api: createGoogleCalendar({ tokens, fetch: f, sleep: async () => {}, maxAttempts: 2 }), urls };
};
const ev = contractFixture<{ id: string }>("google", "calendar-event");

describe("Google Calendar: success shapes", () => {
  it("events.get and events.insert read id, start, end and our private stamp from the Event resource", async () => {
    const expected = { eventId: ev.id, startsAt: "2026-12-20T21:00:00.000Z", endsAt: "2026-12-20T22:00:00.000Z", tenant: "tenant_synthetic_0001", version: 3 };
    expect(await calendar(json(200, ev)).api.getEvent("cal", ev.id)).toEqual({ kind: "ok", value: expected });
    const input = { id: ev.id, summary: "s", startsAt: expected.startsAt, endsAt: expected.endsAt, timeZone: "America/Chicago" };
    expect(await calendar(json(200, ev)).api.createEvent("cal", input)).toEqual({ kind: "ok", value: expected });
    expect(await calendar(json(200, ev)).api.patchEvent("cal", ev.id, { startsAt: expected.startsAt, endsAt: expected.endsAt, timeZone: "America/Chicago" })).toEqual({ kind: "ok", value: expected });
  });

  it("a cancelled event answers not_found with cancelled, in get and in patch it is not success", async () => {
    const cancelled = contractFixture<{ id: string }>("google", "calendar-event-cancelled");
    expect(await calendar(json(200, cancelled)).api.getEvent("cal", cancelled.id)).toEqual({ kind: "not_found", cancelled: true });
    expect((await calendar(json(200, cancelled)).api.patchEvent("cal", cancelled.id, { startsAt: "2026-12-20T21:00:00.000Z", endsAt: "2026-12-20T22:00:00.000Z", timeZone: "UTC" })).kind).toBe("unknown");
  });

  it("events.list reads items, the cancelled stub and nextPageToken", async () => {
    const { api, urls } = calendar(json(200, contractFixture("google", "calendar-events-list")));
    const out = await api.listEvents("cal", { timeMin: "2026-12-20T00:00:00Z", timeMax: "2026-12-21T00:00:00Z", privateProperty: "rcpt_tenant=tenant_synthetic_0001", pageToken: "p0" });
    expect(out).toEqual({
      kind: "ok",
      value: {
        events: [
          { id: ev.id, cancelled: false, startsAt: "2026-12-20T21:00:00.000Z", endsAt: "2026-12-20T22:00:00.000Z", tenant: "tenant_synthetic_0001", version: 3 },
          { id: "evsynthetic0002", cancelled: true, startsAt: null, endsAt: null, tenant: null, version: null },
        ],
        nextPageToken: "synthetic-page-token",
      },
    });
    // Query parameter names from the events.list reference.
    expect([...urls[0]!.searchParams.keys()].sort()).toEqual(["maxResults", "pageToken", "privateExtendedProperty", "showDeleted", "singleEvents", "timeMax", "timeMin"]);
  });

  it("freeBusy reads calendars[id].busy, and a per-calendar error makes the list untrustworthy", async () => {
    const body = contractFixture("google", "calendar-freebusy");
    const range = { from: "2026-12-20T00:00:00Z", to: "2026-12-21T00:00:00Z" };
    expect(await calendar(json(200, body)).api.freeBusy("synthetic-cal@group.calendar.google.com", range, "UTC")).toEqual({
      kind: "ok",
      value: { busy: [{ start: "2026-12-20T21:00:00Z", end: "2026-12-20T22:00:00Z" }] },
    });
    expect(await calendar(json(200, body)).api.freeBusy("missing-cal@group.calendar.google.com", range, "UTC")).toEqual({ kind: "failed", status: 200, reason: "notFound" });
  });

  it("calendars.get gives the primary calendar id", async () => {
    const body = contractFixture("google", "calendar-primary");
    expect(await primaryCalendarId("tok", null, { fetch: (async () => json(200, body)) as typeof fetch })).toBe("owner@synthetic.test");
  });
});

describe("Google Calendar: the documented error bodies", () => {
  const errors = contractFixture<Array<{ error: { code: number; errors: Array<{ reason: string }> } }>>("google", "api-errors");
  const body = (code: number, reason: string) => errors.find((e) => e.error.code === code && e.error.errors[0]!.reason === reason)!;
  const range = { from: "2026-12-20T00:00:00Z", to: "2026-12-21T00:00:00Z" };
  const input = { id: ev.id, summary: "s", startsAt: "2026-12-20T21:00:00.000Z", endsAt: "2026-12-20T22:00:00.000Z", timeZone: "UTC" };

  it("each recorded refusal and definite answer maps to its outcome", async () => {
    const b400 = body(400, "timeRangeEmpty");
    expect(await calendar(json(400, b400)).api.freeBusy("c", range, "UTC")).toEqual({ kind: "failed", status: 400, reason: "timeRangeEmpty" });
    expect(await calendar(json(403, body(403, "forbiddenForNonOrganizer"))).api.patchEvent("c", ev.id, input)).toEqual({ kind: "failed", status: 403, reason: "forbiddenForNonOrganizer" });
    expect(await calendar(json(412, body(412, "conditionNotMet"))).api.patchEvent("c", ev.id, input)).toEqual({ kind: "failed", status: 412, reason: "conditionNotMet" });
    expect(await calendar(json(404, body(404, "notFound"))).api.getEvent("c", ev.id)).toEqual({ kind: "not_found" });
    expect(await calendar(json(409, body(409, "duplicate"))).api.createEvent("c", input)).toEqual({ kind: "duplicate" });
    expect(await calendar(json(410, body(410, "deleted"))).api.deleteEvent("c", ev.id)).toEqual({ kind: "ok", value: null });
  });

  it("rate and quota answers stop as rate_limited; a read retries a 500 backendError, a write does not", async () => {
    for (const [code, reason] of [[403, "userRateLimitExceeded"], [403, "rateLimitExceeded"], [403, "quotaExceeded"], [429, "rateLimitExceeded"]] as const) {
      expect(await calendar(json(code, body(code, reason)), json(code, body(code, reason))).api.getEvent("c", ev.id), `${code} ${reason}`).toEqual({ kind: "rate_limited" });
    }
    const read = calendar(json(500, body(500, "backendError")), json(200, ev));
    expect((await read.api.getEvent("c", ev.id)).kind).toBe("ok");
    const write = calendar(json(500, body(500, "backendError")), json(200, ev));
    expect(await write.api.createEvent("c", input)).toEqual({ kind: "unknown" });
    expect(write.urls).toHaveLength(1);
  });

  it("a 401 authError is refused after one refresh", async () => {
    expect(await calendar(json(401, body(401, "authError")), json(401, body(401, "authError"))).api.getEvent("c", ev.id)).toEqual({ kind: "auth_revoked" });
  });
});

describe("Google OAuth", () => {
  const cfg = { clientId: "1234987819200.apps.googleusercontent.com", clientSecret: "synthetic" };

  it("exchangeCode and refresh read access_token, expires_in, scope and refresh_token", async () => {
    const wire = contractFixture<{ access_token: string; refresh_token: string; scope: string; expires_in: number }>("google", "oauth-token-response");
    const before = Date.now();
    const out = await exchangeCode(cfg, { code: "c", redirectUri: "https://app.example.test/cb" }, { fetch: (async () => json(200, wire)) as typeof fetch });
    if (out.kind !== "ok") throw new Error(`expected ok, got ${out.kind}`);
    expect(out.value).toMatchObject({ accessToken: wire.access_token, refreshToken: wire.refresh_token, scope: wire.scope, idToken: null });
    expect(out.value.expiresAt).toBeGreaterThanOrEqual(before + wire.expires_in * 1000 - 1000);
    expect(out.value.expiresAt).toBeLessThanOrEqual(Date.now() + wire.expires_in * 1000 + 1000);
    // A refresh answer carries no refresh_token (Google only returns it on consent): the client keeps the one it was given.
    const { refresh_token: _drop, ...refreshAnswer } = wire;
    void _drop;
    const again = await refreshAccessToken(cfg, wire.refresh_token, { fetch: (async () => json(200, refreshAnswer)) as typeof fetch });
    expect(again).toMatchObject({ kind: "ok", value: { accessToken: wire.access_token, refreshToken: wire.refresh_token } });
  });

  it("the token endpoint's RFC 6749 error body is a refusal with its error string", async () => {
    const out = await refreshAccessToken(cfg, "r", { fetch: (async () => json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." })) as typeof fetch });
    expect(out).toEqual({ kind: "refused", status: 400, error: "invalid_grant" });
  });

  it("ID token claims: the docs example's email_verified is the STRING \"true\", which the adapter accepts (Q43)", () => {
    const claims = contractFixture<Record<string, unknown>>("google", "id-token-claims");
    const jwt = (c: unknown) => `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify(c)).toString("base64url")}.c2ln`;
    expect(accountEmailFromIdToken(jwt(claims), String(claims.aud))).toBe("jsmith@example.com");
    expect(accountEmailFromIdToken(jwt({ ...claims, email_verified: true }), String(claims.aud))).toBe("jsmith@example.com");
    expect(accountEmailFromIdToken(jwt({ ...claims, email_verified: "false" }), String(claims.aud))).toBeNull();
  });
});
