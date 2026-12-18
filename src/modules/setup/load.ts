import "server-only";
import { loadBillingPage, loadBillingState, type PlanView } from "@/modules/billing/queries";
import type { BillingState } from "@/modules/billing/types";
import type { MemberRole } from "@/modules/tenancy/model";
import { createClient } from "@/lib/supabase/server";
import { googleConfigured } from "@/modules/scheduling/connect";
import { createServiceClient } from "@/server/supabase-admin";
import type { SetupCalendar } from "./steps";

export interface SetupData {
  state: BillingState;
  plan: PlanView;
}

export interface SetupReaders {
  full: typeof loadBillingPage;
  stateOnly: typeof loadBillingState;
  serviceClient: typeof createServiceClient;
}

/**
 * The billing facts /setup needs. An owner reads with their own client (RLS decides). A manager cannot read billing rows
 * (RLS), so only the subscription rows are read with the service client, scoped to the server-verified tenant id.
 */
export async function loadSetupData(
  tenantId: string,
  role: MemberRole,
  readers: SetupReaders = { full: loadBillingPage, stateOnly: loadBillingState, serviceClient: createServiceClient },
): Promise<SetupData> {
  if (role === "owner") {
    const { state, plan } = await readers.full(tenantId);
    return { state, plan };
  }
  return readers.stateOnly(tenantId, { client: readers.serviceClient() });
}

/**
 * The signed-in person's own Google Calendar facts for /setup, read with their own client (RLS decides). A failed read
 * reads as "not connected, no person": the step then points at Scheduling instead of showing a button that cannot work.
 */
export async function loadSetupCalendar(tenantId: string, userId: string): Promise<SetupCalendar> {
  const configured = await googleConfigured();
  try {
    const db = await createClient();
    const staff = await db.from("staff").select("id").eq("tenant_id", tenantId).eq("user_id", userId).eq("active", true).limit(1).maybeSingle();
    const staffId = (staff.data?.id as string | undefined) ?? null;
    if (staff.error || !staffId) return { configured, staffId: null, connection: null };
    const conn = await db
      .from("calendar_connections")
      .select("status, account_email, last_error_code")
      .eq("tenant_id", tenantId)
      .eq("staff_id", staffId)
      .in("status", ["connected", "error"])
      .limit(1)
      .maybeSingle();
    const c = conn.data;
    return {
      configured,
      staffId,
      connection: c ? { status: c.status as "connected" | "error", accountEmail: (c.account_email as string | null) ?? null, lastErrorCode: (c.last_error_code as string | null) ?? null } : null,
    };
  } catch {
    return { configured, staffId: null, connection: null };
  }
}
