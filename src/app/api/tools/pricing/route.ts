import { z } from "zod";
import { evaluatePrice, localDate } from "@/modules/pricing/evaluate";
import { nameKey } from "@/modules/pricing/service-key";
import { line, priceSentence, spanishAllowed } from "@/modules/receptionist/say";
import { PRICE_UNITS, type PriceRule, type ToolReason } from "@/modules/receptionist/types";
import { toolRoute, type ToolCtx, type ToolOutcome } from "@/server/tool-handler";

const Params = z.object({
  service_key: z.string().trim().min(1).max(120), // a service name as the caller said it, up to the longest label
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

async function run(ctx: ToolCtx, p: z.output<typeof Params>): Promise<ToolOutcome> {
  if (p.ask === "discount" || p.ask === "price_match") {
    return { status: "unavailable", reason: "discount_request", say: line("price_estimator", ctx.lang) };
  }
  // Spanish fixed text is not spoken until a person has reviewed it: no figure is given in Spanish before then.
  if (ctx.lang === "es" && !spanishAllowed()) {
    return { status: "unavailable", reason: "no_translation", say: line("fallback", "en") };
  }
  const tenant = await ctx.db.from("tenants").select("timezone").eq("id", ctx.tenantId).maybeSingle();
  if (tenant.error || !tenant.data) return { status: "error", say: line("error", ctx.lang) };
  const timeZone = String(tenant.data.timezone);
  const today = localDate(ctx.now, timeZone);
  // One read: this business's approved rules that are valid today. The name is compared with their labels, never with a key.
  const read = await ctx.db
    .from("pricing_rules")
    .select(
      "id, service_key, label, label_es, unit, min_cents, max_cents, min_quantity, max_quantity, assumptions, assumptions_es, valid_from, valid_to, status",
    )
    .eq("tenant_id", ctx.tenantId)
    .eq("status", "approved")
    .lte("valid_from", today)
    .or(`valid_to.is.null,valid_to.gte.${today}`)
    .order("label")
    .limit(500);
  if (read.error) return { status: "error", say: line("error", ctx.lang) };
  const rules = (read.data ?? []).map(toRule).filter((r): r is PriceRule => r !== null);

  const asked = nameKey(p.service_key);
  // Only the rules that carry this name are priced: a key shared by two labels never lends one name the other's price.
  let hits = asked === "" ? [] : rules.filter((r) => nameKey(r.label) === asked || (r.labelEs !== null && nameKey(r.labelEs) === asked));
  // nameKey drops symbols ("< 30 ft" and "> 30 ft" match alike), so the exact label wins; the service is decided by label, never by key.
  const said = p.service_key.trim().toLowerCase();
  const exact = hits.filter((r) => r.label.trim().toLowerCase() === said || r.labelEs?.trim().toLowerCase() === said);
  if (exact.length > 0) hits = exact;
  const labels = new Set(hits.map((r) => r.label.trim().toLowerCase()));
  const matched = new Set(hits.map((r) => r.serviceKey));
  // Exactly one service: quote it. Nothing, or two different services: no figure; the names let the model ask again. Never a guess.
  const result = labels.size === 1 && matched.size === 1 ? evaluatePrice(hits, [...matched][0]!, p.quantity, ctx.now, timeZone, ctx.lang) : null;
  if (result?.ok) {
    return {
      status: "ok",
      say: priceSentence(ctx.lang, result.label, result.minCents, result.maxCents, result.unit, result.assumptions),
      // No raw numbers in data: the agent speaks `say`, never a figure it could misread.
      data: { label: result.label, unit: result.unit },
    };
  }
  const reason: ToolReason = result ? result.reason : "no_rule";
  // Spanish without reviewed Spanish gets the fixed Spanish fallback; every other gap is the estimator line.
  const outcome: ToolOutcome = {
    status: "unavailable",
    reason,
    say: reason === "no_translation" ? line("fallback", "es") : line("price_estimator", ctx.lang),
  };
  if (result) return reason === "needs_info" ? { ...outcome, data: { needs: "quantity" } } : outcome; // size bands and no quantity: the model asks for it
  const services = [...new Set(rules.map((r) => r.label))].slice(0, NAME_LIST_MAX);
  return services.length > 0 ? { ...outcome, data: { services } } : outcome;
}

export const POST = toolRoute({ tool: "pricing", schema: Params, run });
