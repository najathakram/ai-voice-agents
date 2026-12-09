import "server-only";
import type { BusyInterval, CalendarProvider, EventSnapshot, ProviderOutcome } from "@/modules/scheduling/provider";

/**
 * Google Calendar v3 over plain fetch. Built only from docs/contracts/provider-contracts.md sections 4.1, 4.2, 6.1 to
 * 6.3: freeBusy.query, events.insert with a client-supplied id, events.get, events.patch (times only), events.delete.
 * No Google SDK.
 *
 * Retries are bounded (default 3 attempts, exponential backoff) and only for the documented retryable errors:
 * 429, 403 with a rate-limit reason, and 500 with reason backendError. A timeout or a dropped connection is never
 * retried here: for a write it is ambiguous, so it is returned as `timeout` and the booking engine looks the
 * event up by its id before doing anything else.
 *
 * Two things this file ASSUMES that the contracts document does not record, kept in one place each:
 *  - the error body shape `{"error":{"errors":[{"reason":"..."}]}}` (the document records the `reason` values and
 *    the `{domain, reason}` item shape, not the envelope): see `reasonOf`.
 *  - that a deleted event may still be returned with status "cancelled" (the document says UNVERIFIED): a cancelled
 *    event is treated as not found, never as booked.
 * Whether If-Match is honoured on PATCH is UNVERIFIED, so it is never sent.
 */

const BASE = "https://www.googleapis.com/calendar/v3";

/** Where the adapter gets a bearer token, and how it learns that the one it has was refused. */
export interface AccessTokenSource {
  get(): Promise<{ ok: true; accessToken: string } | { ok: false; kind: "auth_revoked" | "timeout" | "rate_limited" | "failed" }>;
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

type Json = Record<string, unknown>;

function asJson(v: unknown): Json | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
}

/** First `reason` of the error body, if any. */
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

function toIso(v: unknown): string | null {
  const o = asJson(v);
  const dt = o?.dateTime;
  if (typeof dt !== "string") return null;
  const ms = Date.parse(dt);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function snapshot(body: Json | null, fallbackId: string): EventSnapshot {
  return {
    eventId: typeof body?.id === "string" ? body.id : fallbackId,
    startsAt: toIso(body?.start),
    endsAt: toIso(body?.end),
  };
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

  /** One logical request with auth refresh on 401 and bounded retries on the documented retryable errors. */
  async function send(method: string, path: string, query: Record<string, string>, body?: unknown): Promise<RawOutcome> {
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    let refreshedOnce = false;
    for (let attempt = 1; ; attempt += 1) {
      const token = await opts.tokens.get();
      if (!token.ok) return { kind: "stop", outcome: token.kind === "failed" ? { kind: "failed" } : { kind: token.kind } };

      let response: Response;
      try {
        response = await doFetch(url.toString(), {
          method,
          headers: {
            Authorization: `Bearer ${token.accessToken}`,
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        // Timeout or a dropped connection: for a write this is ambiguous. Never retried here.
        return { kind: "stop", outcome: { kind: "timeout" } };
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
        return { kind: "stop", outcome: { kind: "auth_revoked" } };
      }

      const reason = reasonOf(parsed);
      const rate = res.status === 429 || (res.status === 403 && reason !== undefined && RATE_REASONS.has(reason));
      const backend = res.status === 500 && reason === "backendError";
      if ((rate || backend) && attempt < maxAttempts) {
        await sleep(250 * 2 ** (attempt - 1));
        continue;
      }
      if (rate) return { kind: "stop", outcome: { kind: "rate_limited" } };
      return { kind: "response", res };
    }
  }

  function failed(res: Raw): ProviderOutcome<never> {
    return { kind: "failed", status: res.status, reason: reasonOf(res.body) };
  }

  const eventPath = (calendarId: string, eventId?: string) =>
    `/calendars/${encodeURIComponent(calendarId)}/events${eventId ? `/${encodeURIComponent(eventId)}` : ""}`;

  return {
    async freeBusy(calendarId, range, timeZone): Promise<ProviderOutcome<{ busy: BusyInterval[] }>> {
      const r = await send("POST", "/freeBusy", {}, {
        timeMin: range.from,
        timeMax: range.to,
        timeZone,
        items: [{ id: calendarId }],
      });
      if (r.kind === "stop") return r.outcome;
      if (r.res.status !== 200) return failed(r.res);
      const cal = asJson(asJson(r.res.body?.calendars)?.[calendarId]);
      if (!cal) return { kind: "failed", status: 200, reason: "no_calendar_in_answer" };
      const errors = cal.errors;
      if (Array.isArray(errors) && errors.length > 0) {
        const first = asJson(errors[0]);
        return { kind: "failed", status: 200, reason: typeof first?.reason === "string" ? first.reason : "calendar_error" };
      }
      const busy: BusyInterval[] = [];
      if (Array.isArray(cal.busy)) {
        for (const b of cal.busy) {
          const o = asJson(b);
          if (typeof o?.start === "string" && typeof o.end === "string") busy.push({ start: o.start, end: o.end });
        }
      }
      return { kind: "ok", value: { busy } };
    },

    async createEvent(calendarId, event) {
      const r = await send("POST", eventPath(calendarId), { sendUpdates: "none" }, {
        id: event.id,
        summary: event.summary,
        ...(event.location ? { location: event.location } : {}),
        start: { dateTime: event.startsAt, timeZone: event.timeZone },
        end: { dateTime: event.endsAt, timeZone: event.timeZone },
      });
      if (r.kind === "stop") return r.outcome;
      if (r.res.status === 409) return { kind: "duplicate" };
      if (r.res.status >= 200 && r.res.status < 300) return { kind: "ok", value: snapshot(r.res.body, event.id) };
      return failed(r.res);
    },

    async getEvent(calendarId, eventId) {
      const r = await send("GET", eventPath(calendarId, eventId), {});
      if (r.kind === "stop") return r.outcome;
      if (r.res.status === 404 || r.res.status === 410) return { kind: "not_found" };
      if (r.res.status !== 200) return failed(r.res);
      if (r.res.body?.status === "cancelled") return { kind: "not_found" };
      return { kind: "ok", value: snapshot(r.res.body, eventId) };
    },

    async patchEvent(calendarId, eventId, change) {
      const r = await send("PATCH", eventPath(calendarId, eventId), { sendUpdates: "none" }, {
        start: { dateTime: change.startsAt, timeZone: change.timeZone },
        end: { dateTime: change.endsAt, timeZone: change.timeZone },
      });
      if (r.kind === "stop") return r.outcome;
      if (r.res.status === 404 || r.res.status === 410) return { kind: "not_found" };
      if (r.res.status !== 200) return failed(r.res);
      return { kind: "ok", value: snapshot(r.res.body, eventId) };
    },

    async deleteEvent(calendarId, eventId) {
      const r = await send("DELETE", eventPath(calendarId, eventId), { sendUpdates: "none" });
      if (r.kind === "stop") return r.outcome;
      // 410 reason `deleted` is "no further action is necessary" (section 6.3). Success status is not recorded: any 2xx.
      if (r.res.status === 410 || (r.res.status >= 200 && r.res.status < 300)) return { kind: "ok", value: null };
      if (r.res.status === 404) return { kind: "not_found" };
      return failed(r.res);
    },
  };
}
