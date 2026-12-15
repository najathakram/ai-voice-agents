import { z } from "zod";
import { evaluatePrice, localDate } from "@/modules/pricing/evaluate";
import { serviceKeyOf } from "@/modules/pricing/service-key";
import { line, priceSentence, spanishAllowed } from "@/modules/receptionist/say";
import { PRICE_UNITS, type PriceRule, type ToolReason } from "@/modules/receptionist/types";
import { toolRoute, type ToolCtx, type ToolOutcome } from "@/server/tool-handler";

const Params = z.object({
  service_key: z.string().trim().min(1).max(60),
  quantity: z.number().positive().max(1_000_000).optional(),
  ask: z.enum(["range", "discount", "price_match"]).optional(),
});

type Row = Record<string, unknown>;
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** A rule row, or null when it cannot be quoted (an unknown unit is never turned into another unit). */
function toRule(r: Row): PriceRule | null {
  if (!(PRICE_UNITS as readonly string[]).includes(String(r.unit))) return null;
  return {
    id: String(r.id),
    serviceKey: String(r.service_key),
    label: String(r.label),
    labelEs: r.label_es === null || r.label_es === undefined ? null : String(r.label_es),
    unit: String(r.unit) as PriceRule["unit"],
    minCents: Number(r.min_cents),
    maxCents: Number(r.max_cents),
    minQuantity: num(r.min_quantity),
    maxQuantity: num(r.max_quantity),
    assumptions: r.assumptions === null || r.assumptions === undefined ? null : String(r.assumptions),
    assumptionsEs: r.assumptions_es === null || r.assumptions_es === undefined ? null : String(r.assumptions_es),
    validFrom: String(r.valid_from),
    validTo: r.valid_to === null || r.valid_to === undefined ? null : String(r.valid_to),
    status: String(r.status) as PriceRule["status"],
  };
}

/** Most names listed when the service asked about is not one we have a price for. */
const NAME_LIST_MAX = 20;

/** Names (labels only, never figures) of the services with an approved price that is valid today, for the model to ask again. */
async function quotableNames(ctx: ToolCtx, timeZone: string): Promise<string[] | null> {
  const today = localDate(ctx.now, timeZone);
  const { data, error } = await ctx.db
    .from("pricing_rules")
    .select("label")
    .eq("tenant_id", ctx.tenantId)
    .eq("status", "approved")
    .lte("valid_from", today)
    .or(`valid_to.is.null,valid_to.gte.${today}`)
    .order("label")
    .limit(100);
  if (error) return null;
  return [...new Set((data ?? []).map((r) => String(r.label)))].slice(0, NAME_LIST_MAX);
}

async function run(ctx: ToolCtx, p: z.output<typeof Params>): Promise<ToolOutcome> {
  const serviceKey = serviceKeyOf(p.service_key); // rules are stored under the slug of their label; the model never sees it
  if (p.ask === "discount" || p.ask === "price_match") {
    return { status: "unavailable", reason: "discount_request", say: line("price_estimator", ctx.lang) };
  }
  // Spanish fixed text is not spoken until a person has reviewed it: no figure is given in Spanish before then.
  if (ctx.lang === "es" && !spanishAllowed()) {
    return { status: "unavailable", reason: "no_translation", say: line("fallback", "en") };
  }
  const [tenant, rules] = await Promise.all([
    ctx.db.from("tenants").select("timezone").eq("id", ctx.tenantId).maybeSingle(),
    ctx.db
      .from("pricing_rules")
      .select(
        "id, service_key, label, label_es, unit, min_cents, max_cents, min_quantity, max_quantity, assumptions, assumptions_es, valid_from, valid_to, status",
      )
      .eq("tenant_id", ctx.tenantId)
      .eq("service_key", serviceKey)
      .limit(100),
  ]);
  if (tenant.error || rules.error || !tenant.data) return { status: "error", say: line("error", ctx.lang) };

  const result = evaluatePrice((rules.data ?? []).map(toRule).filter((r): r is PriceRule => r !== null), serviceKey, p.quantity, ctx.now, String(tenant.data.timezone), ctx.lang);
  if (!result.ok) {
    const reason: ToolReason = result.reason;
    // Nothing is stored under that name: say which names do have a price. Never a guess and never a figure.
    const services = reason === "no_rule" && (rules.data ?? []).length === 0 ? await quotableNames(ctx, String(tenant.data.timezone)) : null;
    // Spanish without reviewed Spanish gets the fixed Spanish fallback; every other gap is the estimator line.
    return {
      status: "unavailable",
      reason,
      say: reason === "no_translation" ? line("fallback", "es") : line("price_estimator", ctx.lang),
      ...(services && services.length > 0 ? { data: { services } } : {}),
    };
  }
  return {
    status: "ok",
    say: priceSentence(ctx.lang, result.minCents, result.maxCents, result.unit, result.assumptions),
    // No raw numbers in data: the agent speaks `say`, never a figure it could misread.
    data: { label: result.label, unit: result.unit },
  };
}

export const POST = toolRoute({ tool: "pricing", schema: Params, run });
