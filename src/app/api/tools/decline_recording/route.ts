import { z } from "zod";
import { createBillingNotifier } from "@/modules/billing/notifier";
import { line } from "@/modules/receptionist/say";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { toolRoute, type ToolCtx, type ToolDef, type ToolOutcome } from "@/server/tool-handler";

/** Inside the tool budget, so a database that hangs is an error we hear about. */
const SAVE_TIMEOUT_MS = 3_000;

/** Q88: the caller said no to the recording. The database makes it final and drops the transcript, summary and audio. */
async function run(ctx: ToolCtx): Promise<ToolOutcome> {
  const { error } = await ctx.db
    .rpc(SERVICE_RPC.recordingRefuse, { p_tenant_id: ctx.tenantId, p_conversation_id: ctx.conversationId, p_source: "tool" })
    .abortSignal(AbortSignal.timeout(SAVE_TIMEOUT_MS));
  if (error) return { status: "error", say: line("error", ctx.lang) };
  return { status: "ok", say: line("recording_declined", ctx.lang) };
}

/** The staff alert (platform admin, emailed by the billing job), one per conversation. Ids only. */
const notSaved: ToolDef<z.ZodType>["notSaved"] = async ({ db, tenantId, conversationId }) => {
  console.error("recording_refusal_not_saved", tenantId, conversationId ?? "no_conversation");
  const which = conversationId ?? `no_conversation:${new Date().toISOString().slice(0, 13)}`;
  await createBillingNotifier(db).notify({
    kind: "recording_refusal_not_saved",
    tenantId,
    subjectId: null,
    dedupeKey: `recording_refusal_not_saved:${tenantId}:${which}`.slice(0, 200),
  });
};

export const POST = toolRoute({ tool: "decline_recording", schema: z.object({}), run, notSaved });
