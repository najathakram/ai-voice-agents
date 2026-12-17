"use server";

import "server-only";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { requireRoleNoPageCheck } from "@/modules/tenancy/context";
import { SIGNAL_ACTIONS, SIGNAL_AREAS, SIGNALS } from "./signals";

const Input = z.object({
  signal: z.enum(SIGNALS),
  area: z.enum(SIGNAL_AREAS),
  action: z.enum(SIGNAL_ACTIONS),
});

/**
 * Records one aggregate signal for the active business. Never throws and never says why it did not record:
 * a missing session, a bad value, the hourly cap and a database error all end the same way.
 */
export async function recordSignalAction(input: unknown): Promise<void> {
  try {
    const parsed = Input.safeParse(input);
    if (!parsed.success) return;
    const ctx = await requireRoleNoPageCheck(["owner", "manager", "staff"]);
    const supabase = await createClient();
    await supabase.rpc("record_signal", {
      p_tenant_id: ctx.active.tenantId,
      p_signal: parsed.data.signal,
      p_area: parsed.data.area,
      p_action: parsed.data.action,
    });
  } catch {
    // Telemetry must never change what a person sees.
  }
}
