import { z } from "zod";
import { line } from "@/modules/receptionist/say";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { spokenToE164, toolRoute, type ToolCtx, type ToolOutcome } from "@/server/tool-handler";

const Params = z.object({
  reason: z.string().trim().min(1).max(300),
  caller_name: z.string().trim().max(120).optional(),
  best_time: z.string().trim().max(100).optional(),
  callback_number: z.string().trim().max(40).optional(),
});

async function run(ctx: ToolCtx, p: z.output<typeof Params>): Promise<ToolOutcome> {
  const spoken = spokenToE164(p.callback_number);
  const number = spoken ?? ctx.callerE164; // the number to call back on: a spoken one beats caller id
  // A withheld caller id and no number given: nobody could call back. Ask, and write nothing.
  if (!number) return { status: "needs_info", reason: "needs_info", say: line("need_number", ctx.lang) };
  // The caller id decides whose job this is (L-081); a spoken number is only the callback number. The job is made first, on the
  // caller id, so the callback request below finds it. With the caller id withheld the spoken number stands in, as in the lead tool;
  // the route then makes the job only to carry a name (Q174), else callback_request_service makes it.
  if (ctx.callerE164 || p.caller_name) {
    const job = await ctx.db.rpc(SERVICE_RPC.leadUpsertForConversation, {
      p_tenant_id: ctx.tenantId,
      p_conversation_id: ctx.conversationId,
      p_caller_e164: ctx.callerE164,
      p_fields: { callback_e164: number, ...(p.caller_name && { name: p.caller_name }) }, // the database only fills a blank name
    });
    if (job.error) return { status: "error", say: line("error", ctx.lang) };
  }
  const { error } = await ctx.db.rpc(SERVICE_RPC.callbackRequest, {
    p_tenant_id: ctx.tenantId,
    p_conversation_id: ctx.conversationId,
    p_reason: p.reason,
    p_best_time: p.best_time ?? null,
    p_callback_e164: spoken, // only a spoken number: a later request without one must not replace it with the caller id (Q148)
  });
  if (error) return { status: "error", say: line("error", ctx.lang) };
  return { status: "ok", say: line("callback_saved", ctx.lang) };
}

export const POST = toolRoute({ tool: "callback", schema: Params, run });
