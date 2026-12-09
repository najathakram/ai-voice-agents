import { describe, expect, it } from "vitest";
import { createGoogleCalendar, type AccessTokenSource } from "@/integrations/google/calendar";

/** Adapter contract tests: a scripted fetch, no network. Shapes follow docs/contracts/provider-contracts.md 4.1, 4.2, 6. */

interface Call {
  method: string;
  url: URL;
  body: unknown;
  auth: string | null;
}

function script(...responses: Array<Response | "throw">) {
  const calls: Call[] = [];
  const queue = [...responses];
  const fetchStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      method: String(init?.method),
      url: new URL(String(input)),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init?.headers).get("authorization"),
    });
    const next = queue.shift();
    if (next === undefined) throw new Error("unscripted request");
    if (next === "throw") throw new DOMException("timed out", "TimeoutError");
    return next;
  }) as typeof fetch;
  return { fetchStub, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const rate403 = () => json(403, { error: { code: 403, errors: [{ domain: "usageLimits", reason: "rateLimitExceeded" }] } });

function tokens(): AccessTokenSource & { invalidated: number } {
  let n = 0;
  const t = {
    invalidated: 0,
    get: async () => ({ ok: true as const, accessToken: `tok-${n}` }),
    invalidate: () => {
      t.invalidated += 1;
      n += 1;
    },
  };
  return t;
}

const make = (fetchStub: typeof fetch, over: Partial<Parameters<typeof createGoogleCalendar>[0]> = {}) =>
  createGoogleCalendar({ tokens: tokens(), fetch: fetchStub, sleep: async () => {}, ...over });

const event = { id: "0123456789abcdef0123456789abcdef", summary: "Estimate: Pat", startsAt: "2026-12-10T15:00:00.000Z", endsAt: "2026-12-10T16:00:00.000Z", timeZone: "America/New_York" };

describe("events.insert", () => {
  it("sends the client id, no notifications, and times only", async () => {
    const { fetchStub, calls } = script(json(200, { id: event.id, start: { dateTime: "2026-12-10T10:00:00-05:00" }, end: { dateTime: "2026-12-10T11:00:00-05:00" } }));
    const out = await make(fetchStub).createEvent("primary", { ...event, location: "1 Elm St" });
    expect(out).toEqual({ kind: "ok", value: { eventId: event.id, startsAt: event.startsAt, endsAt: event.endsAt } });
    const c = calls[0]!;
    expect(c.method).toBe("POST");
    expect(c.url.pathname).toBe("/calendar/v3/calendars/primary/events");
    expect(c.url.searchParams.get("sendUpdates")).toBe("none");
    expect(c.auth).toBe("Bearer tok-0");
    expect(c.body).toMatchObject({ id: event.id, summary: "Estimate: Pat", location: "1 Elm St", start: { dateTime: event.startsAt, timeZone: "America/New_York" } });
    expect(Object.keys(c.body as object)).not.toContain("attendees");
  });

  it("409 means an event with this id already exists", async () => {
    const { fetchStub } = script(json(409, { error: { errors: [{ reason: "duplicate" }] } }));
    expect(await make(fetchStub).createEvent("primary", event)).toEqual({ kind: "duplicate" });
  });

  it("a dropped connection or timeout is `timeout` and is never retried by the adapter", async () => {
    const { fetchStub, calls } = script("throw", json(200, {}));
    expect(await make(fetchStub).createEvent("primary", event)).toEqual({ kind: "timeout" });
    expect(calls).toHaveLength(1);
  });

  it("retries a rate limit with backoff up to the bound, then reports rate_limited", async () => {
    const { fetchStub, calls } = script(json(429, {}), rate403(), rate403());
    expect(await make(fetchStub).createEvent("primary", event)).toEqual({ kind: "rate_limited" });
    expect(calls).toHaveLength(3);
  });

  it("recovers when a retry succeeds; 500 backendError is retried, other 500s are not", async () => {
    const backend = () => json(500, { error: { errors: [{ reason: "backendError" }] } });
    const a = script(backend(), json(200, { id: event.id }));
    expect((await make(a.fetchStub).createEvent("primary", event)).kind).toBe("ok");
    expect(a.calls).toHaveLength(2);
    const b = script(json(500, { error: { errors: [{ reason: "other" }] } }), json(200, {}));
    expect(await make(b.fetchStub).createEvent("primary", event)).toEqual({ kind: "failed", status: 500, reason: "other" });
    expect(b.calls).toHaveLength(1);
  });

  it("401 refreshes the token once, then reports auth_revoked", async () => {
    const t = tokens();
    const ok = script(json(401, {}), json(200, { id: event.id }));
    expect((await createGoogleCalendar({ tokens: t, fetch: ok.fetchStub, sleep: async () => {} }).createEvent("primary", event)).kind).toBe("ok");
    expect(ok.calls.map((c) => c.auth)).toEqual(["Bearer tok-0", "Bearer tok-1"]);
    const dead = script(json(401, {}), json(401, {}));
    expect(await make(dead.fetchStub).createEvent("primary", event)).toEqual({ kind: "auth_revoked" });
    expect(dead.calls).toHaveLength(2);
  });

  it("a token source that cannot give a token ends the call without a request", async () => {
    const { fetchStub, calls } = script();
    const cal = createGoogleCalendar({ tokens: { get: async () => ({ ok: false, kind: "auth_revoked" }), invalidate: () => {} }, fetch: fetchStub });
    expect(await cal.createEvent("primary", event)).toEqual({ kind: "auth_revoked" });
    expect(calls).toHaveLength(0);
  });
});

describe("events.get, patch, delete", () => {
  it("get: 404 and 410 are not_found; a cancelled event is not_found too", async () => {
    expect(await make(script(json(404, {})).fetchStub).getEvent("primary", event.id)).toEqual({ kind: "not_found" });
    expect(await make(script(json(410, {})).fetchStub).getEvent("primary", event.id)).toEqual({ kind: "not_found" });
    expect(await make(script(json(200, { id: event.id, status: "cancelled" })).fetchStub).getEvent("primary", event.id)).toEqual({ kind: "not_found" });
  });

  it("patch changes start and end only, with no notifications and no If-Match", async () => {
    const { fetchStub, calls } = script(json(200, { id: event.id, start: { dateTime: "2026-12-10T11:00:00-05:00" }, end: { dateTime: "2026-12-10T12:00:00-05:00" } }));
    const out = await make(fetchStub).patchEvent("primary", event.id, { startsAt: "2026-12-10T16:00:00.000Z", endsAt: "2026-12-10T17:00:00.000Z", timeZone: "America/New_York" });
    expect(out.kind).toBe("ok");
    const c = calls[0]!;
    expect(c.method).toBe("PATCH");
    expect(c.url.searchParams.get("sendUpdates")).toBe("none");
    expect(Object.keys(c.body as object).sort()).toEqual(["end", "start"]);
  });

  it("delete: success, an already-deleted event (410) and a rate limit are told apart", async () => {
    expect(await make(script(new Response(null, { status: 204 })).fetchStub).deleteEvent("primary", event.id)).toEqual({ kind: "ok", value: null });
    expect(await make(script(json(410, { error: { errors: [{ reason: "deleted" }] } })).fetchStub).deleteEvent("primary", event.id)).toEqual({ kind: "ok", value: null });
    expect((await make(script(json(404, {})).fetchStub).deleteEvent("primary", event.id)).kind).toBe("not_found");
    expect(await make(script(json(429, {}), json(429, {}), json(429, {})).fetchStub).deleteEvent("primary", event.id)).toEqual({ kind: "rate_limited" });
  });
});

describe("freeBusy.query", () => {
  const range = { from: "2026-12-10T00:00:00Z", to: "2026-12-11T00:00:00Z" };

  it("posts the range, zone and calendar, and returns the busy list", async () => {
    const { fetchStub, calls } = script(json(200, { calendars: { primary: { busy: [{ start: "2026-12-10T15:00:00Z", end: "2026-12-10T16:00:00Z" }] } } }));
    const out = await make(fetchStub).freeBusy("primary", range, "America/New_York");
    expect(out).toEqual({ kind: "ok", value: { busy: [{ start: "2026-12-10T15:00:00Z", end: "2026-12-10T16:00:00Z" }] } });
    expect(calls[0]!.url.pathname).toBe("/calendar/v3/freeBusy");
    expect(calls[0]!.body).toEqual({ timeMin: range.from, timeMax: range.to, timeZone: "America/New_York", items: [{ id: "primary" }] });
  });

  it("a per-calendar error in a 200 answer is a failure, never an empty (free) calendar", async () => {
    const { fetchStub } = script(json(200, { calendars: { primary: { errors: [{ domain: "global", reason: "notFound" }], busy: [] } } }));
    expect(await make(fetchStub).freeBusy("primary", range, "UTC")).toEqual({ kind: "failed", status: 200, reason: "notFound" });
  });

  it("a missing calendar in the answer is a failure too", async () => {
    expect((await make(script(json(200, { calendars: {} })).fetchStub).freeBusy("primary", range, "UTC")).kind).toBe("failed");
  });
});
