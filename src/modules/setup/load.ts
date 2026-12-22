import "server-only";
import { loadBillingPage, loadBillingState, type PlanView } from "@/modules/billing/queries";
import type { BillingState } from "@/modules/billing/types";
import type { MemberRole } from "@/modules/tenancy/model";
import { createClient } from "@/lib/supabase/server";
import { bookingApproved } from "@/modules/receptionist/compile";
import { googleConfigured } from "@/modules/scheduling/connect";
import { forwardingNumber } from "@/modules/settings/forwarding";
import { createServiceClient } from "@/server/supabase-admin";
import type { SetupCalendar, SetupProgress } from "./steps";

export interface SetupData {
  state: BillingState;
  firstPaymentRecorded: boolean;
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
    const { state, firstPaymentRecorded, plan } = await readers.full(tenantId);
    return { state, firstPaymentRecorded, plan };
  }
  return readers.stateOnly(tenantId, { client: readers.serviceClient() });
}

/**
 * The Google Calendar facts for /setup, read with their own client (RLS decides): whether any active person in the business has a
 * connected calendar, and the signed-in person's own connection. A failed read
 * throws: the page shows its "Setup could not load" state rather than a step that tells the owner something untrue.
 */
export async function loadSetupCalendar(tenantId: string, userId: string): Promise<SetupCalendar> {
  const configured = await googleConfigured();
  const bookingOn = bookingApproved();
  const db = await createClient();
  const any = await db.from("calendar_connections").select("id, staff!inner(active)").eq("tenant_id", tenantId).eq("status", "connected").eq("staff.active", true).limit(1);
  if (any.error) throw new Error("setup calendar read failed");
  const anyConnected = (any.data?.length ?? 0) > 0;
  const staff = await db.from("staff").select("id").eq("tenant_id", tenantId).eq("user_id", userId).eq("active", true).limit(1).maybeSingle();
  if (staff.error) throw new Error("setup calendar read failed");
  const staffId = (staff.data?.id as string | undefined) ?? null;
  if (!staffId) return { configured, bookingOn, staffId: null, connection: null, anyConnected };
  const conn = await db
    .from("calendar_connections")
    .select("status, account_email, last_error_code")
    .eq("tenant_id", tenantId)
    .eq("staff_id", staffId)
    .in("status", ["connected", "error"])
    .limit(1)
    .maybeSingle();
  if (conn.error) throw new Error("setup calendar read failed");
  const c = conn.data;
  return {
    configured,
    bookingOn,
    staffId,
    anyConnected,
    connection: c ? { status: c.status as "connected" | "error", accountEmail: (c.account_email as string | null) ?? null, lastErrorCode: (c.last_error_code as string | null) ?? null } : null,
  };
}

/**
 * Three facts that mark a step done, each read the way its own screen reads it, through the signed-in person's client (RLS decides):
 * opening hours are set (Scheduling), the oiee number is connected (Forwarding), callers hear a published version (the agent row).
 * A failed read throws, like the calendar read: the page then says it could not load rather than show a step wrongly done or not done.
 */
export async function loadSetupProgress(tenantId: string): Promise<SetupProgress> {
  const db = await createClient();
  const [hours, numbers, agent] = await Promise.all([
    db.from("business_hours").select("weekday").eq("tenant_id", tenantId).limit(1),
    db.from("phone_numbers").select("forwarding_did").eq("tenant_id", tenantId).order("created_at"),
    db.from("agents").select("published_version").eq("tenant_id", tenantId).eq("provider", "phonic").order("created_at").limit(1).maybeSingle(),
  ]);
  if (hours.error || numbers.error || agent.error) throw new Error("setup progress read failed");
  return {
    hours: (hours.data?.length ?? 0) > 0,
    number: forwardingNumber(numbers.data ?? []) !== null,
    published: agent.data?.published_version != null,
  };
}
