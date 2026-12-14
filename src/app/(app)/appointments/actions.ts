"use server";

import "server-only";
import { z } from "zod";
import { rangeFor } from "@/components/appointments/range";
import { googleConfigFrom } from "@/integrations/google/tokens";
import { createClient } from "@/lib/supabase/server";
import { freeSlots } from "@/modules/scheduling/queries";
import { googleResolver } from "@/modules/scheduling/resolver";
import { requireMembership } from "@/modules/tenancy/context";
import { getConfig } from "@/server/config";
import { createServiceClient } from "@/server/supabase-admin";

/**
 * The free times for the "Move to another time" dialog: one person, one visit type, one day (tenant zone), with the
 * visit's own block ignored so it can move onto an overlapping time. Answers times or `{ok: false}`; never a raw error.
 */

const Input = z.object({
  visitId: z.uuid(),
  staffId: z.uuid(),
  appointmentTypeId: z.uuid(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export async function freeTimes(input: {
  visitId: string;
  staffId: string;
  appointmentTypeId: string;
  day: string;
}): Promise<{ ok: true; slots: string[]; externalUnavailable: boolean } | { ok: false }> {
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false };
  const ctx = await requireMembership();
  try {
    const { from, to } = rangeFor("day", parsed.data.day, ctx.active.tenant.timezone);
    const service = createServiceClient();
    const report = await freeSlots(await createClient(), googleResolver(service, googleConfigFrom(await getConfig())), ctx.active.tenantId, {
      appointmentTypeId: parsed.data.appointmentTypeId,
      staffId: parsed.data.staffId,
      from,
      to,
      applyLeadTime: true,
      ignoreAppointmentId: parsed.data.visitId,
    });
    return { ok: true, slots: report.slots[parsed.data.staffId] ?? [], externalUnavailable: report.externalUnavailable };
  } catch {
    return { ok: false };
  }
}
