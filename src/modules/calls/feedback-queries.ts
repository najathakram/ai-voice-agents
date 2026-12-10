import "server-only";
import { createClient } from "@/lib/supabase/server";
import { type FeedbackReason, isFeedbackReason } from "./feedback";

export interface CallFeedbackView {
  /** The signed-in person's own live feedback on the call. */
  mine: FeedbackReason | null;
  /** The newest live feedback from anyone in the business (shown as the need line). */
  latest: FeedbackReason | null;
}

/**
 * Live feedback for some calls, read with the member's own client. user_id is not readable by members, so "mine"
 * comes from call_feedback_mine (the caller's own rows only) and "latest" from the column-granted table.
 */
export async function feedbackForCalls(
  tenantId: string,
  callIds: readonly string[],
): Promise<Map<string, CallFeedbackView>> {
  const out = new Map<string, CallFeedbackView>();
  if (callIds.length === 0) return out;
  const supabase = await createClient();
  const [all, own] = await Promise.all([
    supabase
      .from("call_feedback")
      .select("call_id, reason, created_at")
      .eq("tenant_id", tenantId)
      .in("call_id", [...callIds])
      .is("withdrawn_at", null)
      .order("created_at", { ascending: false }),
    supabase.rpc("call_feedback_mine", { p_tenant_id: tenantId, p_call_ids: [...callIds] }),
  ]);
  if (all.error || own.error) throw new Error("call_feedback_lookup_failed");
  for (const row of all.data ?? []) {
    if (!isFeedbackReason(row.reason)) continue;
    const view = out.get(row.call_id) ?? { mine: null, latest: null };
    view.latest ??= row.reason;
    out.set(row.call_id, view);
  }
  for (const row of own.data ?? []) {
    if (!isFeedbackReason(row.reason)) continue;
    const view = out.get(row.call_id) ?? { mine: null, latest: null };
    view.mine ??= row.reason;
    out.set(row.call_id, view);
  }
  return out;
}
