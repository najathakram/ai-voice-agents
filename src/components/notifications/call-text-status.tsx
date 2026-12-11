import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { callTextLine } from "@/modules/notifications/present";
import { callTextFor } from "@/modules/notifications/queries";
import { requireMembership } from "@/modules/tenancy/context";

/**
 * "Did we text the customer?" for one call. Only owners and managers can read caller texts (RLS), so staff and calls
 * with no text show nothing. "Customer texted" appears only once the text is sent or delivered; otherwise the line says
 * why it did not go in plain words. A text that may have been sent says so and offers no Try again.
 */
export async function CallTextStatus({ callId }: { callId: string }) {
  let row = null;
  try {
    const ctx = await requireMembership();
    row = await callTextFor(await createClient(), ctx.active.tenantId, callId);
  } catch {
    return null;
  }
  if (!row) return null;
  const line = callTextLine(row.status, row.skipReason);
  return (
    <p
      data-testid="call-text-status"
      className={cn("mt-3 rounded-md px-3 py-2 text-sm", line.tone === "good" ? "bg-success-soft text-success" : line.tone === "warn" ? "bg-warning-soft text-warning" : "bg-muted text-muted-foreground")}
    >
      {line.text}
    </p>
  );
}
