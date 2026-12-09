"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/server/supabase-admin";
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

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("calls")
    .update({ follow_up_status: parsed.data.status })
    .eq("tenant_id", ctx.active.tenantId)
    .eq("id", parsed.data.callId)
    .select("id");
  if (error || !data?.length) return { ok: false, message: "That change could not be saved. Try again." };

  await createServiceClient().from("audit_log").insert({
    tenant_id: ctx.active.tenantId,
    actor_user_id: ctx.userId,
    actor_kind: "user",
    action: "call.follow_up_status_set",
    resource_type: "call",
    resource_id: parsed.data.callId,
    metadata: { status: parsed.data.status },
  });

  revalidatePath(`/calls/${parsed.data.callId}`);
  revalidatePath("/calls");
  revalidatePath("/");
  return { ok: true, message: parsed.data.status === "done" ? "Marked as done." : parsed.data.status === "needs_action" ? "Marked as needing follow-up." : "Follow-up cleared." };
}
