import { describe, expect, it } from "vitest";
import { withCallBudget, type CalendarProvider } from "@/modules/scheduling/provider";
import { createGoogleCalendar, type AccessTokenSource } from "@/integrations/google/calendar";

/** Adapter contract tests: a scripted fetch, no network. Shapes follow docs/contracts/provider-contracts.md 4.1, 4.2, 6 and 13; anything those sections do not record is `unknown`. */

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
const envelope = (status: number, reason: string) => json(status, { error: { code: status, message: "m", errors: [{ domain: "global", reason, message: "m" }] } });
const rate403 = () => envelope(403, "rateLimitExceeded");
const backend500 = () => envelope(500, "backendError");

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

  it("accepts any 2xx whose body is the event we sent (the success code is not recorded)", async () => {
    expect((await make(script(json(201, { id: event.id })).fetchStub).createEvent("primary", event)).kind).toBe("ok");
  });

  it("H2: a 2xx whose body is not our event is `unknown`, not success", async () => {
    expect(await make(script(json(200, { id: "someotherid" })).fetchStub).createEvent("primary", event)).toEqual({ kind: "unknown" });
    expect(await make(script(json(200, {})).fetchStub).createEvent("primary", event)).toEqual({ kind: "unknown" });
    expect(await make(script(new Response("<html>", { status: 200 })).fetchStub).createEvent("primary", event)).toEqual({ kind: "unknown" });
  });

  it("409 duplicate means an event with this id already exists; a 409 with another reason is `unknown`", async () => {
    expect(await make(script(envelope(409, "duplicate")).fetchStub).createEvent("primary", event)).toEqual({ kind: "duplicate" });
    expect(await make(script(envelope(409, "conflict")).fetchStub).createEvent("primary", event)).toEqual({ kind: "unknown" });
  });

  it("H2: a dropped connection or timeout is `unknown` and is never retried by the adapter", async () => {
    const { fetchStub, calls } = script("throw", json(200, {}));
    expect(await make(fetchStub).createEvent("primary", event)).toEqual({ kind: "unknown", timedOut: true });
    expect(calls).toHaveLength(1);
  });

  it("H2: ANY 5xx on a write is `unknown` (the event may have been written), with or without the documented envelope, and never retried", async () => {
    for (const res of [backend500(), envelope(500, "somethingElse"), json(502, {}), new Response("Bad gateway", { status: 503 }), json(500, { weird: true })]) {
      const { fetchStub, calls } = script(res, json(200, { id: event.id }));
      expect(await make(fetchStub).createEvent("primary", event)).toEqual({ kind: "unknown" });
      expect(calls).toHaveLength(1);
    }
  });

  it("H6: a 4xx the contracts do not record is `unknown`; a recorded refusal is `failed`", async () => {
    expect(await make(script(json(418, {})).fetchStub).createEvent("primary", event)).toEqual({ kind: "unknown" });
    expect(await make(script(envelope(403, "forbidden")).fetchStub).createEvent("primary", event)).toEqual({ kind: "unknown", denied: true });
    expect(await make(script(envelope(400, "invalid")).fetchStub).createEvent("primary", event)).toEqual({ kind: "unknown" });
    expect(await make(script(envelope(400, "timeRangeEmpty")).fetchStub).createEvent("primary", event)).toEqual({ kind: "failed", status: 400, reason: "timeRangeEmpty" });
    expect(await make(script(envelope(403, "forbiddenForNonOrganizer")).fetchStub).createEvent("primary", event)).toEqual({ kind: "failed", status: 403, reason: "forbiddenForNonOrganizer" });
  });

  it("denied: a plain 403 (no rate reason, no documented refusal) is unknown and marked denied on every call; other unclear 4xx are not", async () => {
    // Guard: the 403 mapping in the adapter. The resolver counts a denied answer as a failed attempt toward a dead connection.
    for (const call of [
      (c: ReturnType<typeof make>) => c.getEvent("primary", event.id),
      (c: ReturnType<typeof make>) => c.patchEvent("primary", event.id, { startsAt: event.startsAt, endsAt: event.endsAt, timeZone: event.timeZone }),
      (c: ReturnType<typeof make>) => c.deleteEvent("primary", event.id),
    ]) {
      expect(await call(make(script(envelope(403, "forbidden")).fetchStub))).toEqual({ kind: "unknown", denied: true });
      expect(await call(make(script(envelope(409, "conflict")).fetchStub))).toEqual({ kind: "unknown" });
    }
  });

  it("retries a rate limit (403 or 429 rateLimitExceeded) with backoff up to the bound, then reports rate_limited", async () => {
    const { fetchStub, calls } = script(envelope(429, "rateLimitExceeded"), rate403(), rate403());
    expect(await make(fetchStub).createEvent("primary", event)).toEqual({ kind: "rate_limited" });
    expect(calls).toHaveLength(3);
    const quota = script(envelope(403, "quotaExceeded"), envelope(403, "userRateLimitExceeded"), json(200, { id: event.id }));
    expect((await make(quota.fetchStub).createEvent("primary", event)).kind).toBe("ok");
  });

  it("401 refreshes the token once, then reports auth_revoked", async () => {
    const t = tokens();
    const ok = script(envelope(401, "authError"), json(200, { id: event.id }));
    expect((await createGoogleCalendar({ tokens: t, fetch: ok.fetchStub, sleep: async () => {} }).createEvent("primary", event)).kind).toBe("ok");
    expect(ok.calls.map((c) => c.auth)).toEqual(["Bearer tok-0", "Bearer tok-1"]);
    const dead = script(json(401, {}), json(401, {}));
    expect(await make(dead.fetchStub).createEvent("primary", event)).toEqual({ kind: "auth_revoked" });
    expect(dead.calls).toHaveLength(2);
  });

  it("H3: a token source that cannot give a token ends the call without a request, with the kind it gave", async () => {
    for (const kind of ["auth_revoked", "unavailable", "rate_limited"] as const) {
      const { fetchStub, calls } = script();
      const cal = createGoogleCalendar({ tokens: { get: async () => ({ ok: false, kind }), invalidate: () => {} }, fetch: fetchStub });
      expect(await cal.createEvent("primary", event)).toEqual({ kind });
      expect(calls).toHaveLength(0);
    }
  });
});

describe("events.get, patch, delete", () => {
  it("get: 404 notFound and a cancelled event are not_found; nothing else is", async () => {
    expect(await make(script(envelope(404, "notFound")).fetchStub).getEvent("primary", event.id)).toEqual({ kind: "not_found" });
    expect(await make(script(json(200, { id: event.id, status: "cancelled" })).fetchStub).getEvent("primary", event.id)).toEqual({ kind: "not_found", cancelled: true });
    // A 404 or 410 with no recorded envelope is not a recorded fact.
    expect(await make(script(json(404, {})).fetchStub).getEvent("primary", event.id)).toEqual({ kind: "unknown" });
    expect(await make(script(envelope(410, "deleted")).fetchStub).getEvent("primary", event.id)).toEqual({ kind: "unknown" });
  });

  it("get: a live event with the times is ok; another id is unknown; a 500 is retried (a read) then unknown", async () => {
    const live = { id: event.id, start: { dateTime: "2026-12-10T10:00:00-05:00" }, end: { dateTime: "2026-12-10T11:00:00-05:00" } };
    expect(await make(script(json(200, live)).fetchStub).getEvent("primary", event.id)).toEqual({ kind: "ok", value: { eventId: event.id, startsAt: event.startsAt, endsAt: event.endsAt } });
    expect(await make(script(json(200, { ...live, id: "other" })).fetchStub).getEvent("primary", event.id)).toEqual({ kind: "unknown" });
    const flaky = script(backend500(), json(200, live));
    expect((await make(flaky.fetchStub).getEvent("primary", event.id)).kind).toBe("ok");
    expect(flaky.calls).toHaveLength(2);
    const down = script(backend500(), backend500(), backend500());
    expect(await make(down.fetchStub).getEvent("primary", event.id)).toEqual({ kind: "unknown" });
    expect(down.calls).toHaveLength(3);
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

  it("H6: a patch answer for a cancelled event is not success; a 5xx on a patch is unknown and not retried; 404 notFound is not_found", async () => {
    const change = { startsAt: "2026-12-10T16:00:00.000Z", endsAt: "2026-12-10T17:00:00.000Z", timeZone: "UTC" };
    expect(await make(script(json(200, { id: event.id, status: "cancelled" })).fetchStub).patchEvent("primary", event.id, change)).toEqual({ kind: "unknown" });
    const five = script(json(503, {}), json(200, { id: event.id }));
    expect(await make(five.fetchStub).patchEvent("primary", event.id, change)).toEqual({ kind: "unknown" });
    expect(five.calls).toHaveLength(1);
    expect(await make(script(envelope(404, "notFound")).fetchStub).patchEvent("primary", event.id, change)).toEqual({ kind: "not_found" });
    expect(await make(script(envelope(412, "conditionNotMet")).fetchStub).patchEvent("primary", event.id, change)).toEqual({ kind: "failed", status: 412, reason: "conditionNotMet" });
  });

  it("delete: success, an already-deleted event (410 deleted), not found and a rate limit are told apart; a 5xx is unknown and not retried", async () => {
    expect(await make(script(new Response(null, { status: 204 })).fetchStub).deleteEvent("primary", event.id)).toEqual({ kind: "ok", value: null });
    expect(await make(script(envelope(410, "deleted")).fetchStub).deleteEvent("primary", event.id)).toEqual({ kind: "ok", value: null });
    expect((await make(script(envelope(404, "notFound")).fetchStub).deleteEvent("primary", event.id)).kind).toBe("not_found");
    expect(await make(script(json(429, {}), json(429, {}), json(429, {})).fetchStub).deleteEvent("primary", event.id)).toEqual({ kind: "rate_limited" });
    const five = script(backend500(), new Response(null, { status: 204 }));
    expect(await make(five.fetchStub).deleteEvent("primary", event.id)).toEqual({ kind: "unknown" });
    expect(five.calls).toHaveLength(1);
    // A bare 410 with no recorded reason is not a recorded fact.
    expect(await make(script(json(410, {})).fetchStub).deleteEvent("primary", event.id)).toEqual({ kind: "unknown" });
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

  it("a missing calendar in the answer is `unknown`, and a 5xx is retried (a read) then `unknown`", async () => {
    expect((await make(script(json(200, { calendars: {} })).fetchStub).freeBusy("primary", range, "UTC")).kind).toBe("unknown");
    expect((await make(script(backend500(), backend500(), backend500()).fetchStub).freeBusy("primary", range, "UTC")).kind).toBe("unknown");
  });
});

describe("J1: the abort signal is checked before every send", () => {
  const range = { from: "2026-12-10T00:00:00Z", to: "2026-12-11T00:00:00Z" };
  const change = { startsAt: event.startsAt, endsAt: event.endsAt, timeZone: "UTC" };

  it("a signal that fires while the token is being fetched or refreshed: nothing is sent", async () => {
    const controller = new AbortController();
    const slow: AccessTokenSource = {
      get: async () => {
        controller.abort(); // the budget ran out during a slow refresh
        return { ok: true as const, accessToken: "tok" };
      },
      invalidate: () => {},
    };
    const { fetchStub, calls } = script(json(200, { id: event.id }));
    const out = await make(fetchStub, { tokens: slow }).createEvent("primary", event, controller.signal);
    expect(out).toEqual({ kind: "unknown", timedOut: true });
    expect(calls).toHaveLength(0);
  });

  it("a signal that is already fired: not even a token is asked for", async () => {
    const controller = new AbortController();
    controller.abort();
    let asked = 0;
    const t: AccessTokenSource = { get: async () => ((asked += 1), { ok: true as const, accessToken: "t" }), invalidate: () => {} };
    const { fetchStub, calls } = script(json(200, {}));
    expect(await make(fetchStub, { tokens: t }).getEvent("primary", event.id, controller.signal)).toEqual({ kind: "unknown", timedOut: true });
    expect(asked).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("after a 401 the retry is not sent once the signal has fired", async () => {
    const controller = new AbortController();
    const t = tokens();
    const original = t.invalidate;
    t.invalidate = () => {
      original();
      controller.abort(); // the refresh after the 401 took too long
    };
    const { fetchStub, calls } = script(envelope(401, "authError"), json(200, { id: event.id }));
    const out = await make(fetchStub, { tokens: t }).patchEvent("primary", event.id, change, controller.signal);
    expect(out).toEqual({ kind: "unknown", timedOut: true });
    expect(calls).toHaveLength(1);
  });

  it("after a rate limit the retry is not sent once the signal has fired", async () => {
    const controller = new AbortController();
    const { fetchStub, calls } = script(rate403(), json(200, { calendars: {} }));
    const out = await make(fetchStub, { sleep: async () => controller.abort() }).freeBusy("primary", range, "UTC", controller.signal);
    expect(out).toEqual({ kind: "unknown", timedOut: true });
    expect(calls).toHaveLength(1);
  });

  it("a request already on the wire is aborted with the signal", async () => {
    const controller = new AbortController();
    let aborted = false;
    const hang = (async (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("aborted", "AbortError"));
        });
      })) as typeof fetch;
    const pending = make(hang).deleteEvent("primary", event.id, controller.signal);
    await new Promise((r) => setTimeout(r, 10)); // the request is out
    controller.abort();
    expect(await pending).toEqual({ kind: "unknown", timedOut: true });
    expect(aborted).toBe(true);
  });

  it("withCallBudget fires the signal when the call runs out of time, and answers `unknown` with timedOut", async () => {
    let seen: AbortSignal | undefined;
    const slow = {
      createEvent: (_c: string, _e: unknown, signal?: AbortSignal) => {
        seen = signal;
        return new Promise(() => {});
      },
    } as unknown as CalendarProvider;
    const out = await withCallBudget(slow, 30).createEvent("primary", event);
    expect(out).toEqual({ kind: "unknown", timedOut: true });
    expect(seen?.aborted).toBe(true);
  });
});

describe("P26: private properties and events.list (provider-contracts.md section 14)", () => {
  const stamp = { tenant: "11111111-2222-3333-4444-555555555555", version: 7 };
  const live = { id: event.id, start: { dateTime: "2026-12-10T10:00:00-05:00" }, end: { dateTime: "2026-12-10T11:00:00-05:00" } };

  it("writes send sendUpdates=none and no attendees; insert and patch carry our stamp as strings, and a reply carries it back", async () => {
    const { fetchStub, calls } = script(
      json(200, { ...live, extendedProperties: { private: { rcpt_tenant: stamp.tenant, rcpt_v: "7" } } }),
      json(200, { ...live, extendedProperties: { private: { rcpt_tenant: stamp.tenant, rcpt_v: "8" } } }),
      new Response(null, { status: 204 }),
    );
    const g = make(fetchStub);
    const created = await g.createEvent("primary", { ...event, stamp });
    expect(created).toEqual({ kind: "ok", value: { eventId: event.id, startsAt: event.startsAt, endsAt: event.endsAt, tenant: stamp.tenant, version: 7 } });
    await g.patchEvent("primary", event.id, { startsAt: event.startsAt, endsAt: event.endsAt, timeZone: event.timeZone, stamp: { ...stamp, version: 8 } });
    await g.deleteEvent("primary", event.id);
    for (const c of calls) {
      expect(c.url.searchParams.get("sendUpdates")).toBe("none");
      expect(JSON.stringify(c.body ?? {})).not.toMatch(/attendees/);
    }
    expect((calls[0]!.body as { extendedProperties: unknown }).extendedProperties).toEqual({ private: { rcpt_tenant: stamp.tenant, rcpt_v: "7" } });
    expect((calls[1]!.body as { extendedProperties: unknown }).extendedProperties).toEqual({ private: { rcpt_tenant: stamp.tenant, rcpt_v: "8" } });
  });

  it("list: ONE privateExtendedProperty, bounded by time, no syncToken and no showDeleted; a page maps to events and a token", async () => {
    const { fetchStub, calls } = script(
      json(200, {
        items: [
          { ...live, extendedProperties: { private: { rcpt_tenant: stamp.tenant, rcpt_v: "3" } } },
          { id: "cancelledid", status: "cancelled" },
          { id: "nostamp", start: { dateTime: "2026-12-10T10:00:00-05:00" }, end: { dateTime: "2026-12-10T11:00:00-05:00" } },
        ],
        nextPageToken: "tok-2",
      }),
    );
    const out = await make(fetchStub).listEvents("primary", { timeMin: "2026-12-09T00:00:00.000Z", timeMax: "2027-06-01T00:00:00.000Z", privateProperty: `rcpt_tenant=${stamp.tenant}` });
    const c = calls[0]!;
    expect(c.method).toBe("GET");
    expect(c.url.searchParams.getAll("privateExtendedProperty")).toEqual([`rcpt_tenant=${stamp.tenant}`]);
    expect(c.url.searchParams.has("syncToken")).toBe(false);
    expect(c.url.searchParams.get("showDeleted")).toBe("false");
    expect(c.url.searchParams.get("maxResults")).toBe("250");
    expect(out.kind).toBe("ok");
    if (out.kind !== "ok") return;
    expect(out.value.nextPageToken).toBe("tok-2");
    expect(out.value.events.map((e) => [e.id, e.cancelled, e.tenant, e.version])).toEqual([
      [event.id, false, stamp.tenant, 3],
      ["cancelledid", true, null, null],
      ["nostamp", false, null, null],
    ]);
  });

  it("list: a body without items is unknown, a 500 on a read is retried, a refusal is not invented", async () => {
    const q = { timeMin: "2026-12-09T00:00:00.000Z", timeMax: "2027-06-01T00:00:00.000Z", privateProperty: "rcpt_tenant=x" };
    expect(await make(script(json(200, {})).fetchStub).listEvents("primary", q)).toEqual({ kind: "unknown" });
    expect((await make(script(backend500(), json(200, { items: [] })).fetchStub).listEvents("primary", q)).kind).toBe("ok");
    expect(await make(script(envelope(403, "forbidden")).fetchStub).listEvents("primary", q)).toEqual({ kind: "unknown", denied: true });
  });
});
