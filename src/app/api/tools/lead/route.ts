import { z } from "zod";
import { line } from "@/modules/receptionist/say";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { spokenToE164, toolRoute, type ToolCtx, type ToolOutcome } from "@/server/tool-handler";

const text = (max: number) => z.string().trim().max(max).optional();

const Params = z.object({
  caller_name: text(120),
  callback_number: text(40),
  scope: text(600),
  site_address: text(240),
  timeline: text(200),
  budget_said: text(200),
});

async function run(ctx: ToolCtx, p: z.output<typeof Params>): Promise<ToolOutcome> {
  // Only what the caller said this time; the database fills blanks and never overwrites a value with null.
  const raw: Record<string, string | null | undefined> = {
    name: p.caller_name,
    callback_e164: spokenToE164(p.callback_number),
    scope: p.scope,
    site_address: p.site_address,
    timeline: p.timeline,
    budget_note: p.budget_said,
  };
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (v) fields[k] = v;

  const { data, error } = await ctx.db.rpc(SERVICE_RPC.leadUpsertForConversation, {
    p_tenant_id: ctx.tenantId,
    p_conversation_id: ctx.conversationId,
    p_caller_e164: ctx.callerE164,
    p_fields: fields,
  });
  if (error) return { status: "error", say: line("error", ctx.lang) };
  // No lead came back: the caller id is withheld and no usable callback number was given. Ask for one.
  if (data === null || data === undefined) return { status: "needs_info", reason: "needs_info", say: line("need_number", ctx.lang) };
  return { status: "ok", say: line("lead_saved", ctx.lang) };
}

export const POST = toolRoute({ tool: "lead", schema: Params, run });
