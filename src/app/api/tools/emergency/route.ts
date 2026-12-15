import { z } from "zod";
import { FIXED_LINES, type FixedLineKey } from "@/modules/receptionist/fixed-lines";
import { resolveLang } from "@/modules/receptionist/i18n";
import { spanishAllowed } from "@/modules/receptionist/say";
import { EMERGENCY_KINDS, SERVICE_RPC, URGENT_REASON_BY_KIND, type EmergencyKind, type Lang } from "@/modules/receptionist/types";
import { later, toolRoute, type ToolCtx, type ToolOutcome } from "@/server/tool-handler";

const Params = z.object({ kind: z.enum(EMERGENCY_KINDS).catch("other") });

const LINE_BY_KIND: Record<EmergencyKind, FixedLineKey> = {
  gas: "safety_gas",
  carbon_monoxide: "safety_co",
  // Any other emergency, and a missing or unknown kind, gets the fixed "call 911 if in danger" line.
  other: "safety_other",
};

function kindOf(body: Record<string, unknown>): EmergencyKind {
  return Params.parse({ kind: body.kind }).kind;
}

/**
 * Which languages to say. Spanish only after a person has reviewed the Spanish fixed text; until then the
 * English line alone, even when no lang was given. With no lang (or a bad one) and Spanish reviewed: both,
 * English first. `sticky` Spanish says Spanish only.
 */
function langsToSay(raw: unknown, sticky: boolean): Lang[] {
  if (!spanishAllowed()) return ["en"];
  if (sticky) return ["es"];
  const choice = resolveLang(raw);
  if (choice.ok && choice.reason === null) return [choice.lang];
  return ["en", "es"];
}

/** The constant lines only: used when anything else has failed, so the caller still hears the safety line. */
function constantAnswer(body: Record<string, unknown>): string {
  const key = LINE_BY_KIND[kindOf(body)];
  return langsToSay(body.lang, false)
    .map((l) => FIXED_LINES[key][l])
    .join(" ");
}

type Lines = Record<string, Partial<Record<Lang, unknown>>> | undefined;
type Snapshot = { lines?: Lines } | null | undefined;

/** The agent's published release snapshot, or null (none published, or the read failed: then the constants answer). */
async function publishedSnapshot(ctx: ToolCtx): Promise<Snapshot> {
  const { data, error } = await ctx.db
    .from("agent_releases")
    .select("fixed_lines")
    .eq("tenant_id", ctx.tenantId)
    .eq("agent_id", ctx.agentId)
    .eq("status", "published")
    .maybeSingle();
  if (error) {
    console.error("tool_release_snapshot_failed");
    return null;
  }
  return data?.fixed_lines as Snapshot;
}

/** A snapshot line for English. Spanish is always the reviewed constant: a snapshot's label does not prove its text. */
function pick(snapshot: Snapshot, key: FixedLineKey, lang: Lang): string {
  const fromSnapshot = lang === "en" ? snapshot?.lines?.[key]?.en : undefined;
  return typeof fromSnapshot === "string" && fromSnapshot.trim() !== "" ? fromSnapshot : FIXED_LINES[key][lang];
}

async function run(ctx: ToolCtx, p: z.output<typeof Params>): Promise<ToolOutcome> {
  const key = LINE_BY_KIND[p.kind];
  // One urgent intent per conversation and reason. Safety first: the line is spoken even if recording fails.
  const recorded = await ctx.db.rpc(SERVICE_RPC.urgentIntent, {
    p_tenant_id: ctx.tenantId,
    p_conversation_id: ctx.conversationId,
    p_reason: URGENT_REASON_BY_KIND[p.kind],
  });
  if (recorded.error) console.error("tool_urgent_intent_failed");
  // Tell the owner now, after the answer is on its way: the line never waits for the alert or fails because of it. One alert
  // per conversation and reason in the database, so a repeat is a no-op; if this fails, ingest raises it from the intent.
  void later(async () => {
    try {
      const r = await ctx.db.rpc(SERVICE_RPC.notifyUrgentCall, {
        p_tenant_id: ctx.tenantId,
        p_provider_conversation_id: ctx.conversationId,
        p_call_id: null,
        p_reason: URGENT_REASON_BY_KIND[p.kind],
        p_callback_e164: ctx.callerE164,
      });
      if (r.error || (r.data as { error?: string } | null)?.error) console.error("tool_urgent_alert_failed");
    } catch {
      console.error("tool_urgent_alert_failed");
    }
  }).catch(() => undefined);

  const snapshot = await publishedSnapshot(ctx);
  const langs: Lang[] = !spanishAllowed() ? ["en"] : ctx.langSticky ? ["es"] : ctx.langMissing ? ["en", "es"] : [ctx.lang];
  return { status: "ok", say: langs.map((l) => pick(snapshot, key, l)).join(" "), data: { kind: p.kind } };
}

export const POST = toolRoute({ tool: "emergency", schema: Params, safetyAnswer: constantAnswer, run });
