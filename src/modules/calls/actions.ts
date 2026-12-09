"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";

const Input = z.object({
  callId: z.uuid(),
  status: z.enum(["none", "needs_action", "done"]),
});

export type FollowUpActionState = { ok: boolean; message: string } | null;

/** SRS-10: any member may set follow-up status on their tenant's calls. Audited. */
export async function setFollowUpStatus(_prev: FollowUpActionState, form: FormData): Promise<FollowUpActionState> {
  const parsed = Input.safeParse({ callId: form.get("callId"), status: form.get("status") });
  if (!parsed.success) return { ok: false, message: "That change could not be saved." };

  let ctx;
  try {
    ctx = await requireRole(["owner", "manager", "staff"]);
  } catch (e) {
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
