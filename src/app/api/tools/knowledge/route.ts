import { z } from "zod";
import { hoursTargets, findFacts } from "@/modules/receptionist/lookup";
import { line, hoursSentence, spanishAllowed } from "@/modules/receptionist/say";
import {
  KNOWLEDGE_TOPICS,
  KnowledgeContentSchema,
  type KnowledgeContent,
  type Lang,
  SERVICE_RPC,
  type TranslationRow,
} from "@/modules/receptionist/types";
import { toolRoute, type ToolCtx, type ToolOutcome } from "@/server/tool-handler";

const Params = z.object({
  topic: z.enum(KNOWLEDGE_TOPICS),
  question: z.string().max(300).optional(),
});

async function hours(ctx: ToolCtx, question: string): Promise<ToolOutcome> {
  const [tenant, schedule, closed] = await Promise.all([
    ctx.db.from("tenants").select("timezone").eq("id", ctx.tenantId).maybeSingle(),
    ctx.db.from("business_hours").select("weekday, opens, closes").eq("tenant_id", ctx.tenantId),
    ctx.db.from("closed_dates").select("day").eq("tenant_id", ctx.tenantId).gte("day", new Date(ctx.now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10))
      .limit(400),
  ]);
  if (tenant.error || schedule.error || closed.error || !tenant.data) return { status: "error", say: line("error", ctx.lang) };

  const tz = String(tenant.data.timezone);
  const byDay = new Map<number, { opens: string; closes: string }>();
  for (const h of schedule.data ?? []) byDay.set(Number(h.weekday), { opens: String(h.opens), closes: String(h.closes) });
  const closedDays = new Set((closed.data ?? []).map((c) => String(c.day)));

  const days = hoursTargets(question, ctx.now, tz).map((t) => {
    const row = closedDays.has(t.date) ? null : (byDay.get(t.weekday) ?? null);
    return { date: t.date, weekday: t.weekday, open: row !== null, opens: row?.opens ?? null, closes: row?.closes ?? null };
  });
  const say = days
    .map((d) => hoursSentence(ctx.lang, d.weekday, d.open ? { opens: d.opens!, closes: d.closes! } : null))
    .join(" ");
  return { status: "ok", say, data: { topic: "hours", days } };
}

async function facts(ctx: ToolCtx, topic: Exclude<(typeof KNOWLEDGE_TOPICS)[number], "hours">, question: string): Promise<ToolOutcome> {
  const none: ToolOutcome = { status: "unavailable", reason: "no_match", say: line("fallback", ctx.lang) };

  // The facts of the version this agent's published release was made from (the published knowledge row only while the agent
  // has no published release), for the authenticated tenant: facts published in the dashboard reach callers at Publish.
  const { data: rows, error } = await ctx.db.rpc(SERVICE_RPC.toolKnowledge, { p_tenant_id: ctx.tenantId, p_agent_id: ctx.agentId });
  if (error) return { status: "error", say: line("error", ctx.lang) };
  const version = (rows as { version: number; content: unknown; published_at: string }[] | null)?.[0];
  if (!version) return none;
  // Q131: the notice is not a fact, so a stored one the check now refuses must not silence the facts.
  if (!KnowledgeContentSchema.omit({ recordingNotice: true }).safeParse(version.content).success) return none;
  // The stored text, not the parsed copy: the database hashed it exactly as stored (no trimming).
  const content = version.content as KnowledgeContent;

  let translations: TranslationRow[] = [];
  if (ctx.lang === "es") {
    const { data, error: tError } = await ctx.db
      .from("knowledge_translations")
      .select("path, en_sha256, es_text, reviewed_by, reviewed_at")
      .eq("tenant_id", ctx.tenantId)
      .order("reviewed_at", { ascending: false })
      .limit(5000);
    if (tError) return { status: "error", say: line("error", ctx.lang) };
    translations = (data ?? []).map((r) => ({
      path: String(r.path),
      enSha256: String(r.en_sha256),
      esText: String(r.es_text),
      reviewedBy: String(r.reviewed_by ?? ""),
      reviewedAt: String(r.reviewed_at),
    }));
  }

  const found = findFacts(content, topic, question, ctx.lang as Lang, translations, String(version.published_at));
  if (found.kind === "no_match") return none;
  if (found.kind === "no_translation") return { status: "unavailable", reason: "no_translation", say: line("fallback", "es") };
  return {
    status: "ok",
    say: found.facts.map((f) => f.text).join(" "),
    data: { topic, version: version.version, facts: found.facts },
  };
}

export const POST = toolRoute({
  tool: "knowledge",
  schema: Params,
  topic: (p) => p.topic,
  run: (ctx, p) =>
    // Spanish fixed text (hours wording, fallback line) is not spoken until a person has reviewed it.
    ctx.lang === "es" && !spanishAllowed()
      ? Promise.resolve<ToolOutcome>({ status: "unavailable", reason: "no_translation", say: line("fallback", "en") })
      : p.topic === "hours" ? hours(ctx, p.question ?? "")
        : facts(ctx, p.topic, p.question ?? ""),
});
