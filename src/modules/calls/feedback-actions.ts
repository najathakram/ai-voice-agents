"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { type ActionResult, resultFromRpc } from "@/modules/customers/result";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";
import { sentTenantId } from "@/modules/tenancy/model";
import { FEEDBACK_REASONS } from "./feedback";

const SetInput = z.object({ callId: z.uuid(), reason: z.enum(FEEDBACK_REASONS) });
const CallOnly = z.object({ callId: z.uuid() });

type Rpc = (supabase: Awaited<ReturnType<typeof createClient>>, tenantId: string) => PromiseLike<{
  data: unknown;
  error: { code?: string | null; message?: string | null } | null;
}>;

/** Role check, then one audited RPC. The business comes from the verified session, never from the caller. */
async function perform(pageTenantId: string | null, callId: string, call: Rpc): Promise<ActionResult> {
  let openTenantId: string;
  try {
    openTenantId = (await requireRole(["owner", "manager", "staff"], pageTenantId)).active.tenantId;
  } catch (e) {
    if (e instanceof AuthorizationError) return { ok: false, code: e.reason === "stale_tenant" ? "stale_tenant" : "forbidden" };
    return { ok: false, code: "failed" };
  }
  let answer;
  try {
    answer = await call(await createClient(), openTenantId);
  } catch {
    return { ok: false, code: "failed" };
  }
  const result = resultFromRpc(answer, () => ({}));
  if (result.ok) {
    revalidatePath(`/calls/${callId}`);
    revalidatePath("/calls");
    revalidatePath("/");
  }
  return result;
}

/** Say what was wrong with a call, or change what you said. A call with no follow-up now needs one (same transaction). */
export async function setCallFeedback(input: { tenantId: string; callId: string; reason: string }): Promise<ActionResult> {
  const parsed = SetInput.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const { callId, reason } = parsed.data;
  return perform(sentTenantId(input), callId, (supabase, tenantId) =>
    supabase.rpc("call_feedback_set", { p_tenant_id: tenantId, p_call_id: callId, p_reason: reason }),
  );
}

/** Take your feedback back (the Undo, and "Remove"). */
export async function withdrawCallFeedback(input: { tenantId: string; callId: string }): Promise<ActionResult> {
  const parsed = CallOnly.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const { callId } = parsed.data;
  return perform(sentTenantId(input), callId, (supabase, tenantId) =>
    supabase.rpc("call_feedback_withdraw", { p_tenant_id: tenantId, p_call_id: callId }),
  );
}
