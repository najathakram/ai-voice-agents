import "server-only";
import { loadBillingPage, loadBillingState, type PlanView } from "@/modules/billing/queries";
import type { BillingState } from "@/modules/billing/types";
import type { MemberRole } from "@/modules/tenancy/model";
import { createServiceClient } from "@/server/supabase-admin";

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
