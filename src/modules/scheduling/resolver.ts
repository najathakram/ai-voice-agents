import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createGoogleCalendar } from "@/integrations/google/calendar";
import { createTokenSource, type GoogleConfig } from "@/integrations/google/tokens";
import type { CalendarResolver } from "./provider";

/**
 * The real calendar resolver: a person's usable Google connection (connected, or in error but not withdrawn),
 * bound to their encrypted tokens. Returns null when Google is not configured for this workspace or the person
 * has no usable connection; the booking engine treats null as "no calendar" for new visits and as a refusal for
 * a visit that already has an outside event.
 */
export function googleResolver(service: SupabaseClient, config: GoogleConfig | null): CalendarResolver {
  return async (tenantId, staffId) => {
    if (!config) return null;
    const { data, error } = await service
      .from("calendar_connections")
      .select("id, staff_id, provider_calendar_id, status")
      .eq("tenant_id", tenantId)
      .eq("staff_id", staffId)
      .in("status", ["connected", "error"])
      .maybeSingle();
    if (error || !data) return null;
    const tokens = createTokenSource(service, config, tenantId, { id: String(data.id), staffId: String(data.staff_id) });
    return {
      connectionId: String(data.id),
      calendarId: String(data.provider_calendar_id),
      provider: createGoogleCalendar({ tokens }),
    };
  };
}
