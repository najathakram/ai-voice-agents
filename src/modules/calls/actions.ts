"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import type { FollowUpStatus } from "./types";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";

const Input = z.object({
  callId: z.uuid(),
  status: z.enum(["none", "needs_action", "done"]),
});

export type FollowUpResult = { ok: boolean; message: string; signedOut?: true };
export type FollowUpActionState = FollowUpResult | null;

/** SRS-10: any member may set follow-up status on their tenant's calls. Audited. */
async function applyFollowUp(callId: unknown, status: unknown): Promise<FollowUpResult> {
  const parsed = Input.safeParse({ callId, status });
  if (!parsed.success) return { ok: false, message: "That change could not be saved." };

  let ctx;
  try {
    ctx = await requireRole(["owner", "manager", "staff"]);
  } catch (e) {
    if (e instanceof AuthorizationError && e.reason === "unauthenticated") {
      return { ok: false, message: "You have been signed out. Sign in to continue.", signedOut: true };
    }
    if (e instanceof AuthorizationError) return { ok: false, message: "You no longer have access to this business." };
    throw e;
  }

  // One RPC: membership check, update and audit row commit together (migration 0300, review F2).
  const supabase = await createClient();
  const { data: updated, error } = await supabase.rpc("set_follow_up_status", {
    p_tenant_id: ctx.active.tenantId,
    p_call_id: parsed.data.callId,
    p_status: parsed.data.status,
  });
  if (error || updated !== true) return { ok: false, message: "That change could not be saved. Try again." };

  revalidatePath(`/calls/${parsed.data.callId}`);
  revalidatePath("/calls");
  revalidatePath("/");
  return { ok: true, message: parsed.data.status === "done" ? "Marked as done." : parsed.data.status === "needs_action" ? "Marked as needing follow-up." : "Follow-up cleared." };
}

export async function setFollowUpStatus(_prev: FollowUpActionState, form: FormData): Promise<FollowUpActionState> {
  return applyFollowUp(form.get("callId"), form.get("status"));
}

/** Programmatic entry for client components (Today queue). Same validation, role check and RPC. */
export async function setFollowUp(callId: string, status: FollowUpStatus): Promise<FollowUpResult> {
  return applyFollowUp(callId, status);
}
