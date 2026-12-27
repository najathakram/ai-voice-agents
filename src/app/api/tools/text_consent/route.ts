import { z } from "zod";
import { bookingApproved } from "@/modules/receptionist/compile";
import { line } from "@/modules/receptionist/say";
import { SERVICE_RPC, TOOL_BUDGET_MS } from "@/modules/receptionist/types";
import { CONSENT_REPLIES } from "@/modules/texts/consent-script";
import { toolRoute, type ToolCtx, type ToolDef, type ToolOutcome } from "@/server/tool-handler";

/** Inside the tool budget, so a database that hangs is an error we hear about. */
const SAVE_TIMEOUT_MS = 3_000;
/** The second try for a "no": after the first one it still ends inside the tool budget. */
const RETRY_TIMEOUT_MS = 1_000;

// Only JSON true is a yes: a string, a number or a missing value is recorded as a no.
const Params = z.object({ agreed: z.unknown().optional() }); // zod 4: a bare z.unknown() makes a missing key an error

/** Q54: the caller's answer to the question book_visit asked. The number is always the caller id, never one that was said. */
async function run(ctx: ToolCtx, p: z.output<typeof Params>): Promise<ToolOutcome> {
  const unavailable: ToolOutcome = { status: "unavailable", say: line("fallback", ctx.lang) };
  const failed: ToolOutcome = { status: "error", say: line("error", ctx.lang) };
  if (!ctx.callerE164) return unavailable;
  const phone = ctx.callerE164;
  const granted = p.agreed === true;

  const attempt = async (signal: AbortSignal): Promise<ToolOutcome> => {
    try {
      // Nothing is recorded unless the question was asked on this call, by this business.
      const booked = await ctx.db
        .from("tool_calls")
        .select("result")
        .eq("tenant_id", ctx.tenantId)
        .eq("provider_conversation_id", ctx.conversationId)
        .eq("tool", "book_visit")
        .eq("status", "ok")
        .lt("duration_ms", TOOL_BUDGET_MS) // a later answer was stored but never said: the caller got "pending"
        .order("completed_at", { ascending: false })
        .limit(10)
        .abortSignal(signal);
      if (booked.error) return failed;
      const rows = (booked.data ?? []) as { result: { data?: { text_consent?: unknown } | null } | null }[];
      const version = rows.map((r) => r.result?.data?.text_consent).find((v) => typeof v === "string");
      if (!version) return unavailable;

      const { data, error } = await ctx.db
        .rpc(SERVICE_RPC.textConsentRecord, {
          p_tenant_id: ctx.tenantId,
          p_provider_conversation_id: ctx.conversationId,
          p_phone_e164: phone,
          p_granted: granted,
          p_language: "en", // the question is only asked in English
          p_script_version: version,
        })
        .abortSignal(signal);
      if (error || (data as { error?: string } | null)?.error) return failed;
      return { status: "ok", say: CONSENT_REPLIES[granted ? "granted" : "refused"] };
    } catch {
      return failed;
    }
  };
  // A lost "no" could leave an earlier yes standing, so it is tried once more, the lookup too (Q172). A yes is not.
  // And past the budget the caller has heard the fallback line, so a yes gets only the time left: it must not land after a later no.
  const left = TOOL_BUDGET_MS - (Date.now() - ctx.now.getTime());
  if (granted && left <= 0) return failed;
  const first = await attempt(AbortSignal.timeout(granted ? Math.min(SAVE_TIMEOUT_MS, left) : SAVE_TIMEOUT_MS));
  return first.status === "error" && !granted ? attempt(AbortSignal.timeout(RETRY_TIMEOUT_MS)) : first;
}

/**
 * With this set the save runs on every request: a stored answer never stands in for it, so after yes, no, yes, no the last
 * word is no. Ids only.
 */
const notSaved: ToolDef<z.ZodType>["notSaved"] = async ({ tenantId, conversationId }) => {
  console.error("text_consent_not_saved", tenantId, conversationId ?? "no_conversation");
};

export const POST = toolRoute({ tool: "text_consent", schema: Params, enabled: bookingApproved, run, notSaved });
