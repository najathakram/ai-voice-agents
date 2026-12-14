import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type AccessTokenSource, createGoogleCalendar } from "@/integrations/google/calendar";
import { createTokenSource, type GoogleConfig } from "@/integrations/google/tokens";
import { withCallBudget, type CalendarLookup, type CalendarProvider, type CalendarResolver, type ProviderOutcome } from "./provider";

/** One provider call may take this long before the engine treats the answer as `unknown`. */
export const CALL_BUDGET_MS = 8000;

interface ConnectionRow {
  id: string;
  provider_calendar_id: string;
  status: string;
  unavailable_since: string | null;
}

/** Test seam: the provider the handle talks through. The default is the real Google adapter. */
export interface ResolverOptions {
  provider?: (tokens: AccessTokenSource) => CalendarProvider;
  /** The time one provider call may take; the default is CALL_BUDGET_MS. A request that is waiting on a caller uses a shorter one for reads. */
  budgetMs?: number;
}

const COLUMNS = "id, provider_calendar_id, status, unavailable_since";

/**
 * The real calendar resolver, bound to a person's (or a connection's) encrypted tokens.
 *  - `none`: the person has no connection row at all (the outside calendar is not part of their bookings).
 *  - `ready`: a handle that can be used now.
 *  - `unavailable`: a connection exists but nothing can be sent: Google is not configured here, the row cannot be
 *    read, or the connection is in `error`. This is NOT `none`. Never read as "no calendar".
 * A withdrawn (revoked) or replaced connection is `none` for a person (they disconnected or reconnected on purpose)
 * and `unavailable` when asked for by id: a visit that still points at it has an event nobody can write to.
 *
 * Unavailability is recorded for EVERY reason this returns `unavailable` (missing configuration included): each one is a
 * failed attempt, the first starts the clock. A successful provider call through a handle clears both. A connection
 * counts as dead only after 30 minutes of continuous trouble and three failed attempts (J3).
 */
export function googleResolver(service: SupabaseClient, config: GoogleConfig | null, options: ResolverOptions = {}): CalendarResolver {
  const note = async (tenantId: string, connectionId: string, available: boolean): Promise<void> => {
    try {
      await service.rpc("calendar_connection_note_available_service", { p_tenant_id: tenantId, p_connection_id: connectionId, p_available: available });
    } catch {
      // Best effort: the booking path must never fail because bookkeeping did.
    }
  };

  /**
   * Keeps the connection's health honest after every call. A 401 that survived a refresh (auth_revoked), a request that
   * could not be sent (unavailable) and a 403 that is neither a rate limit nor a documented refusal (unknown with
   * denied) are failed attempts toward "dead"; any other real answer clears the trouble. A timeout or 5xx says nothing.
   */
  function reporting(tenantId: string, connectionId: string, trouble: boolean, inner: CalendarProvider): CalendarProvider {
    let hurt = trouble;
    let clearing: Promise<void> | null = null;
    const watch = async <T>(call: () => Promise<ProviderOutcome<T>>): Promise<ProviderOutcome<T>> => {
      const out = await call();
      if (out.kind === "auth_revoked" || out.kind === "unavailable" || (out.kind === "unknown" && out.denied === true)) {
        hurt = true;
        clearing = null;
        await note(tenantId, connectionId, false);
        return out;
      }
      const answered = out.kind !== "unknown";
      if (answered && hurt && !clearing) clearing = note(tenantId, connectionId, true);
      if (clearing) await clearing;
      return out;
    };
    return {
      freeBusy: (c, r, z, signal) => watch(() => inner.freeBusy(c, r, z, signal)),
      createEvent: (c, e, signal) => watch(() => inner.createEvent(c, e, signal)),
      getEvent: (c, e, signal) => watch(() => inner.getEvent(c, e, signal)),
      patchEvent: (c, e, ch, signal) => watch(() => inner.patchEvent(c, e, ch, signal)),
      deleteEvent: (c, e, signal) => watch(() => inner.deleteEvent(c, e, signal)),
      listEvents: (c, q, signal) => watch(() => inner.listEvents(c, q, signal)),
    };
  }

  async function handleFor(tenantId: string, row: ConnectionRow): Promise<CalendarLookup> {
    if (!config || row.status !== "connected") {
      await note(tenantId, row.id, false);
      return { kind: "unavailable", connectionId: row.id };
    }
    const tokens = createTokenSource(service, config, tenantId, { id: row.id });
    const make = options.provider ?? ((t: AccessTokenSource) => createGoogleCalendar({ tokens: t }));
    return {
      kind: "ready",
      handle: {
        connectionId: row.id,
        calendarId: row.provider_calendar_id,
        provider: reporting(tenantId, row.id, row.unavailable_since !== null, withCallBudget(make(tokens), options.budgetMs ?? CALL_BUDGET_MS)),
      },
    };
  }

  return {
    async forStaff(tenantId, staffId) {
      const { data, error } = await service
        .from("calendar_connections")
        .select(COLUMNS)
        .eq("tenant_id", tenantId)
        .eq("staff_id", staffId)
        .not("status", "in", "(revoked,replaced)")
        .maybeSingle();
      // A read error is not "no connection": we do not know. No connection id, so nothing to record.
      if (error) return { kind: "unavailable", connectionId: null };
      if (!data) return { kind: "none" };
      return handleFor(tenantId, data as ConnectionRow);
    },
    async forConnection(tenantId, connectionId) {
      const { data, error } = await service.from("calendar_connections").select(COLUMNS).eq("tenant_id", tenantId).eq("id", connectionId).maybeSingle();
      if (error || !data) return { kind: "unavailable", connectionId };
      return handleFor(tenantId, data as ConnectionRow);
    },
  };
}
