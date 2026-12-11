import "server-only";
import type { calendar_v3 } from "@googleapis/calendar";
import type { BusyInterval, CalendarProvider, EventSnapshot, EventStamp, ListedEvent, ListPage, ProviderOutcome } from "@/modules/scheduling/provider";

/**
 * Google Calendar v3 over plain fetch (so we control retries of writes and can look an event up by id before any
 * retry). Request and response TYPES come from `@googleapis/calendar` (`import type` only, no runtime code).
 * Built only from docs/contracts/provider-contracts.md sections 4.1, 4.2, 6 and 13.
 *
 * What the contracts document records, and so what this adapter classifies by:
 *  - the error envelope `{ error: { code, message, errors: [{ domain, reason, message }] } }` (section 13): the
 *    adapter keys off `error.errors[].reason`, never the message;
 *  - 401 authError; 403/429 rate and quota reasons (`rateLimitExceeded` can be 403 or 429); 404 notFound; 409
 *    duplicate; 410 deleted; 400 timeRangeEmpty; 403 forbiddenForNonOrganizer; 412 conditionNotMet; 500 backendError;
 *  - `events.get` returns a deleted event with `status: "cancelled"`: that is the definite "not found";
 *  - a delete of an already deleted event is 410 `deleted`.
 *
 * What it is NOT told, so it is `unknown` (and the engine looks the event up by id):
 *  - ANY 5xx, a timeout, a dropped connection, an answer that is not the event with the id we sent, and any 4xx
 *    the document does not record. For a write the answer may well have landed;
 *  - `events.patch` on a cancelled event, reuse of an event id after a delete, the success status codes (any 2xx
 *    whose body parses as an event with the id we sent is accepted). `If-Match` on PATCH is UNVERIFIED: never sent.
 *
 * Retries: only for what the document says to retry with backoff and where nothing was written: a rate limit or
 * quota answer (any call), and a 500 on a READ. A write is never retried after a 5xx or a timeout here.
 *
 * The abort signal (J1): every call takes the caller's signal. It is checked before EVERY send: before the first, after
 * a token fetch or refresh, after a 401 and after a rate-limit wait. Once it has fired nothing more is sent, so a call
 * that ran out of time cannot create or change an event later. A request already on the wire is aborted too, but it
 * may still land at Google: that answer is `unknown` with `timedOut`, and the engine waits before trusting a lookup.
 */

const BASE = "https://www.googleapis.com/calendar/v3";

/** Where the adapter gets a bearer token, and how it learns that the one it has was refused. */
export interface AccessTokenSource {
  get(): Promise<{ ok: true; accessToken: string } | { ok: false; kind: "auth_revoked" | "unavailable" | "unknown" | "rate_limited" }>;
  /** Called after a 401: the next get() must fetch a fresh token. */
  invalidate(): void;
}

export interface GoogleCalendarOptions {
  tokens: AccessTokenSource;
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxAttempts?: number;
  /** Test seam; the default really waits. */
  sleep?: (ms: number) => Promise<void>;
  baseUrl?: string;
}

const RATE_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded"]);
/** 4xx answers the contracts document records as a refusal of the request itself (nothing was written). */
const REFUSALS: ReadonlyArray<{ status: number; reason: string }> = [
  { status: 400, reason: "timeRangeEmpty" },
  { status: 403, reason: "forbiddenForNonOrganizer" },
  { status: 412, reason: "conditionNotMet" },
];

type Json = Record<string, unknown>;

function asJson(v: unknown): Json | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
}

/** First `reason` of the documented error envelope (section 13), if the body has it. */
function reasonOf(body: Json | null): string | undefined {
  const err = asJson(body?.error);
  const list = err?.errors;
  if (Array.isArray(list)) {
    for (const item of list) {
      const reason = asJson(item)?.reason;
      if (typeof reason === "string") return reason;
    }
  }
  return undefined;
}

/** Our stamp as an event carries it: `rcpt_tenant` (a string) and `rcpt_v` (a whole number written as a string). */
function stampOf(ev: calendar_v3.Schema$Event | null): { tenant?: string; version?: number } {
  const p = ev?.extendedProperties?.private;
  return {
    ...(typeof p?.rcpt_tenant === "string" ? { tenant: p.rcpt_tenant } : {}),
    ...(typeof p?.rcpt_v === "string" && /^[0-9]{1,9}$/.test(p.rcpt_v) ? { version: Number(p.rcpt_v) } : {}),
  };
}

/** The private properties we write: strings only (Google keeps property values as strings). */
function privateOf(stamp: EventStamp | undefined): { extendedProperties: { private: Record<string, string> } } | Record<string, never> {
  return stamp ? { extendedProperties: { private: { rcpt_tenant: stamp.tenant, rcpt_v: String(stamp.version) } } } : {};
}

function toIso(v: calendar_v3.Schema$EventDateTime | null | undefined): string | null {
  const dt = v?.dateTime;
  if (typeof dt !== "string") return null;
  const ms = Date.parse(dt);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function createGoogleCalendar(opts: GoogleCalendarOptions): CalendarProvider {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 3);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const base = opts.baseUrl ?? BASE;

  interface Raw {
    status: number;
    body: Json | null;
  }
  type RawOutcome = { kind: "response"; res: Raw } | { kind: "stop"; outcome: ProviderOutcome<never> };

  /** One logical request: token, auth refresh on 401, bounded retries on rate limits (and on 500 for reads). */
  async function send(method: string, path: string, query: Record<string, string>, body?: unknown, signal?: AbortSignal): Promise<RawOutcome> {
    const gaveUp: RawOutcome = { kind: "stop", outcome: { kind: "unknown", timedOut: true } };
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const isRead = method === "GET" || path === "/freeBusy";
    let refreshedOnce = false;
    for (let attempt = 1; ; attempt += 1) {
      if (signal?.aborted) return gaveUp;
      const token = await opts.tokens.get();
      if (!token.ok) return { kind: "stop", outcome: { kind: token.kind } };
      // The token fetch or refresh may have been slow: if the caller gave up meanwhile, nothing is sent.
      if (signal?.aborted) return gaveUp;

      let response: Response;
      try {
        response = await doFetch(url.toString(), {
          method,
          headers: {
            Authorization: `Bearer ${token.accessToken}`,
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
        });
      } catch {
        // Timeout or a dropped connection: for a write this is ambiguous. Never retried here.
        return gaveUp;
      }

      let parsed: Json | null = null;
      try {
        const text = await response.text();
        parsed = text ? asJson(JSON.parse(text)) : null;
      } catch {
        parsed = null;
      }
      const res: Raw = { status: response.status, body: parsed };

      if (res.status === 401) {
        opts.tokens.invalidate();
        if (!refreshedOnce) {
          refreshedOnce = true;
          continue;
        }
        // A fresh token was refused too: the request was not applied.
        return { kind: "stop", outcome: { kind: "auth_revoked" } };
      }

      const reason = reasonOf(parsed);
      const rate = res.status === 429 || (res.status === 403 && reason !== undefined && RATE_REASONS.has(reason));
      const backendRead = isRead && res.status === 500 && reason === "backendError";
      if ((rate || backendRead) && attempt < maxAttempts) {
        await sleep(250 * 2 ** (attempt - 1));
        continue;
      }
      if (rate) return { kind: "stop", outcome: { kind: "rate_limited" } };
      return { kind: "response", res };
    }
  }

  /** What an answer that is not a success means. Only recorded facts decide; everything else is `unknown`. */
  function other(res: Raw): ProviderOutcome<never> {
    const reason = reasonOf(res.body);
    if (reason !== undefined && REFUSALS.some((r) => r.status === res.status && r.reason === reason)) {
      return { kind: "failed", status: res.status, reason };
    }
    // A 403 that is neither a rate reason nor a documented refusal: still unknown for a write (section 13), but marked
    // so the resolver counts it as a failed attempt toward "dead" (the grant may have been withdrawn).
    return res.status === 403 ? { kind: "unknown", denied: true } : { kind: "unknown" };
  }

  const isOk = (status: number) => status >= 200 && status < 300;
  const asEvent = (body: Json | null): calendar_v3.Schema$Event | null => (body ? (body as calendar_v3.Schema$Event) : null);

  /** The event we asked about, if the body really is that event (any 2xx is accepted on that evidence). */
  function snapshotOf(body: Json | null, expectedId: string): EventSnapshot | null {
    const ev = asEvent(body);
    if (!ev || ev.id !== expectedId || ev.status === "cancelled") return null;
    return { eventId: ev.id, startsAt: toIso(ev.start), endsAt: toIso(ev.end), ...stampOf(ev) };
  }

  const eventPath = (calendarId: string, eventId?: string) =>
    `/calendars/${encodeURIComponent(calendarId)}/events${eventId ? `/${encodeURIComponent(eventId)}` : ""}`;

  return {
    async freeBusy(calendarId, range, timeZone, signal): Promise<ProviderOutcome<{ busy: BusyInterval[] }>> {
      const request: calendar_v3.Schema$FreeBusyRequest = {
        timeMin: range.from,
        timeMax: range.to,
        timeZone,
        items: [{ id: calendarId }],
      };
      const r = await send("POST", "/freeBusy", {}, request, signal);
      if (r.kind === "stop") return r.outcome;
      if (r.res.status !== 200) return other(r.res);
      const answer = r.res.body as calendar_v3.Schema$FreeBusyResponse | null;
      const cal = answer?.calendars?.[calendarId];
      if (!cal) return { kind: "unknown" };
      if (Array.isArray(cal.errors) && cal.errors.length > 0) {
        // Documented per-calendar reasons (notFound, internalError, ...): the busy list cannot be trusted.
        return { kind: "failed", status: 200, reason: cal.errors[0]?.reason ?? "calendar_error" };
      }
      const busy: BusyInterval[] = [];
      for (const b of cal.busy ?? []) {
        if (typeof b.start === "string" && typeof b.end === "string") busy.push({ start: b.start, end: b.end });
      }
      return { kind: "ok", value: { busy } };
    },

    async createEvent(calendarId, event, signal) {
      const body: calendar_v3.Schema$Event = {
        id: event.id,
        summary: event.summary,
        ...(event.location ? { location: event.location } : {}),
        start: { dateTime: event.startsAt, timeZone: event.timeZone },
        end: { dateTime: event.endsAt, timeZone: event.timeZone },
        ...privateOf(event.stamp),
      };
      const r = await send("POST", eventPath(calendarId), { sendUpdates: "none" }, body, signal);
      if (r.kind === "stop") return r.outcome;
      if (r.res.status === 409 && reasonOf(r.res.body) === "duplicate") return { kind: "duplicate" };
      if (isOk(r.res.status)) {
        const snap = snapshotOf(r.res.body, event.id);
        return snap ? { kind: "ok", value: snap } : { kind: "unknown" };
      }
      return other(r.res);
    },

    async getEvent(calendarId, eventId, signal) {
      const r = await send("GET", eventPath(calendarId, eventId), {}, undefined, signal);
      if (r.kind === "stop") return r.outcome;
      if (r.res.status === 404 && reasonOf(r.res.body) === "notFound") return { kind: "not_found" };
      if (r.res.status !== 200) return other(r.res);
      const ev = asEvent(r.res.body);
      // A deleted event comes back with status "cancelled" (section 13): that is the definite "not found".
      if (ev?.status === "cancelled") return { kind: "not_found", cancelled: true };
      const snap = snapshotOf(r.res.body, eventId);
      return snap ? { kind: "ok", value: snap } : { kind: "unknown" };
    },

    async patchEvent(calendarId, eventId, change, signal) {
      const body: calendar_v3.Schema$Event = {
        start: { dateTime: change.startsAt, timeZone: change.timeZone },
        end: { dateTime: change.endsAt, timeZone: change.timeZone },
        ...privateOf(change.stamp),
      };
      const r = await send("PATCH", eventPath(calendarId, eventId), { sendUpdates: "none" }, body, signal);
      if (r.kind === "stop") return r.outcome;
      if (isOk(r.res.status)) {
        // An answer that is not the live event (a cancelled one, another id) is not success: the caller looks it up.
        const snap = snapshotOf(r.res.body, eventId);
        return snap ? { kind: "ok", value: snap } : { kind: "unknown" };
      }
      if (r.res.status === 404 && reasonOf(r.res.body) === "notFound") return { kind: "not_found" };
      return other(r.res);
    },

    async listEvents(calendarId, query, signal): Promise<ProviderOutcome<ListPage>> {
      // Contracts section 14: ONE privateExtendedProperty (repeats are OR-ed), no syncToken (it forbids these filters),
      // no showDeleted (a cancelled event is only an id). singleEvents is off: our events are never recurring.
      const params: Record<string, string> = {
        timeMin: query.timeMin,
        timeMax: query.timeMax,
        privateExtendedProperty: query.privateProperty,
        maxResults: String(Math.min(Math.max(query.maxResults ?? 250, 1), 2500)),
        showDeleted: "false",
        singleEvents: "false",
        ...(query.pageToken ? { pageToken: query.pageToken } : {}),
      };
      const r = await send("GET", eventPath(calendarId), params, undefined, signal);
      if (r.kind === "stop") return r.outcome;
      if (r.res.status !== 200) return other(r.res);
      const items = Array.isArray(r.res.body?.items) ? (r.res.body.items as calendar_v3.Schema$Event[]) : null;
      if (!items) return { kind: "unknown" };
      const events: ListedEvent[] = [];
      for (const ev of items) {
        if (typeof ev.id !== "string") continue;
        const cancelled = ev.status === "cancelled";
        const stamp = stampOf(ev);
        events.push({ id: ev.id, cancelled, startsAt: cancelled ? null : toIso(ev.start), endsAt: cancelled ? null : toIso(ev.end), tenant: stamp.tenant ?? null, version: stamp.version ?? null });
      }
      const next = r.res.body?.nextPageToken;
      return { kind: "ok", value: { events, nextPageToken: typeof next === "string" && next ? next : null } };
    },

    async deleteEvent(calendarId, eventId, signal) {
      const r = await send("DELETE", eventPath(calendarId, eventId), { sendUpdates: "none" }, undefined, signal);
      if (r.kind === "stop") return r.outcome;
      // 410 `deleted` is "no further action is necessary" (section 6.3). The success status is not recorded: any 2xx.
      if (isOk(r.res.status) || (r.res.status === 410 && reasonOf(r.res.body) === "deleted")) return { kind: "ok", value: null };
      if (r.res.status === 404 && reasonOf(r.res.body) === "notFound") return { kind: "not_found" };
      return other(r.res);
    },
  };
}
