import { z } from "zod";

/**
 * Pure rules for the pilot review page (no I/O): the Zod parser for `platform_pilot_review`, how a number is shown
 * (counts below 20 cases, percentages from 20, one fixed sentence for a hidden cell) and the week list.
 * Shared by the page, the loader and the unit tests. docs/26-measurement.md principle 3.
 */

/** Below this many cases a ratio is shown as "3 of 7", never as a percentage (docs/26 principle 3). */
export const RATIO_MIN_CASES = 20;
/**
 * What a hidden cell shows instead of its number, and the page legend. One sentence for every hidden cell: the database hides
 * a cell for its own people (fewer than 3) or to keep a hidden number from being worked out from the ones shown, and does not
 * say which (docs/26, red finding).
 */
export const SUPPRESSED_TEXT = "Hidden so no one person's answers can be worked out.";

// ---------------------------------------------------------------- the answer
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * One measured cell. Keys the database does not name are dropped by the parser, so even a mistaken extra field (a user id)
 * could never reach the page. A suppressed cell carries no number; any other cell must.
 */
const Metric = z
  .object({
    key: z.string().min(1),
    uc: z.string(),
    kind: z.enum(["success", "counter", "info"]),
    label: z.string().min(1),
    definition: z.string().min(1),
    window: z.enum(["week", "now"]),
    shape: z.enum(["count", "ratio"]),
    suppressed: z.boolean(),
    value: z.number().int().nonnegative().nullable(),
    n: z.number().int().nonnegative().nullable(),
  })
  .refine((m) => (m.suppressed ? m.value === null && m.n === null : m.value !== null && (m.shape === "count" || m.n !== null)), {
    message: "a cell has a number unless it is suppressed",
  });
export type PilotMetric = z.infer<typeof Metric>;

const NotMeasured = z.object({ key: z.string().min(1), uc: z.string(), label: z.string().min(1), needs: z.string().min(1) });
export type NotMeasured = z.infer<typeof NotMeasured>;

const Report = z.object({
  ok: z.literal(true),
  tenant: z.object({ id: z.string(), name: z.string(), timezone: z.string(), status: z.enum(["onboarding", "active", "suspended"]) }),
  week: z.object({ start: IsoDate, end: IsoDate, current_start: IsoDate, today: IsoDate }),
  metrics: z.array(Metric),
  not_measured: z.array(NotMeasured),
});

export interface PilotReport {
  tenant: { id: string; name: string; timezone: string; status: "onboarding" | "active" | "suspended" };
  week: { start: string; end: string; currentStart: string; today: string };
  metrics: PilotMetric[];
  notMeasured: NotMeasured[];
}

export type PilotAnswer = { ok: true; report: PilotReport } | { ok: false; code: "not_found" | "invalid" | "failed" };

const ErrorAnswer = z.object({ error: z.enum(["not_found", "invalid"]) });

/** Reads what `platform_pilot_review` returned. Anything unexpected is `failed`, which the page treats like not found. */
export function parsePilotAnswer(data: unknown): PilotAnswer {
  const ok = Report.safeParse(data);
  if (ok.success) {
    const r = ok.data;
    return {
      ok: true,
      report: {
        tenant: r.tenant,
        week: { start: r.week.start, end: r.week.end, currentStart: r.week.current_start, today: r.week.today },
        metrics: r.metrics,
        notMeasured: r.not_measured,
      },
    };
  }
  const err = ErrorAnswer.safeParse(data);
  return { ok: false, code: err.success ? err.data.error : "failed" };
}

// ---------------------------------------------------------------- how a cell reads
export interface CellText {
  /** The headline: "12", "3 of 7", "43%" or the suppression words. */
  text: string;
  /** Under a percentage, the counts it came from ("13 of 30"). */
  detail: string | null;
}

/** Counts below 20 cases are shown as counts; a percentage appears only from 20 cases. */
export function formatCell(m: Pick<PilotMetric, "shape" | "suppressed" | "value" | "n">): CellText {
  if (m.suppressed || m.value === null) return { text: SUPPRESSED_TEXT, detail: null };
  if (m.shape === "count" || m.n === null) return { text: String(m.value), detail: null };
  if (m.n === 0) return { text: "No cases", detail: null };
  if (m.n < RATIO_MIN_CASES) return { text: `${m.value} of ${m.n}`, detail: null };
  return { text: `${Math.round((m.value / m.n) * 100)}%`, detail: `${m.value} of ${m.n}` };
}

export function notMeasuredText(needs: string): string {
  return `Not measured yet (needs ${needs})`;
}

export const WINDOW_LABEL: Record<PilotMetric["window"], string> = { week: "This week", now: "Right now" };

export interface MetricGroup {
  id: "results" | "watch" | "activity";
  title: string;
  note: string;
  metrics: PilotMetric[];
}

/** Results first, then the counter-measures to read beside them, then plain activity counts. Order inside a group is kept. */
export function groupMetrics(metrics: readonly PilotMetric[]): MetricGroup[] {
  const groups: MetricGroup[] = [
    { id: "results", title: "Results", note: "What the receptionist produced.", metrics: metrics.filter((m) => m.kind === "success") },
    { id: "watch", title: "Watch for problems", note: "If a result rises while one of these gets worse, treat it as a problem.", metrics: metrics.filter((m) => m.kind === "counter") },
    { id: "activity", title: "Activity", note: "Plain counts for the whole business.", metrics: metrics.filter((m) => m.kind === "info") },
  ];
  return groups.filter((g) => g.metrics.length > 0);
}

// ---------------------------------------------------------------- weeks
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function parseIso(iso: string): { y: number; m: number; d: number } | null {
  const hit = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!hit) return null;
  const y = Number(hit[1]);
  const m = Number(hit[2]);
  const d = Number(hit[3]);
  const date = new Date(Date.UTC(y, m - 1, d));
  // Reject 2026-02-31 and the like: the round trip must give the same day.
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return { y, m, d };
}

export function addDays(iso: string, days: number): string {
  const p = parseIso(iso);
  if (!p) throw new Error("not a date");
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/** The `week` address parameter: a real calendar date that is a Monday, or null (the database then picks the last full week). */
export function parseWeekParam(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const p = parseIso(raw);
  if (!p) return null;
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() === 1 ? raw : null;
}

/** "Dec 7 to Dec 13, 2026". The year is on the first date too when the week crosses a year end. */
export function weekLabel(start: string, end: string): string {
  const a = parseIso(start);
  const b = parseIso(end);
  if (!a || !b) return `${start} to ${end}`;
  const first = `${MONTHS[a.m - 1]} ${a.d}${a.y === b.y ? "" : `, ${a.y}`}`;
  return `${first} to ${MONTHS[b.m - 1]} ${b.d}, ${b.y}`;
}

export interface WeekOption {
  /** Monday, in the business's time zone. */
  start: string;
  label: string;
  isCurrent: boolean;
}

/** The current week and the weeks before it, newest first. `currentStart` is the Monday the database reported. */
export function weekOptions(currentStart: string, count = 8): WeekOption[] {
  const out: WeekOption[] = [];
  for (let i = 0; i < count; i += 1) {
    const start = addDays(currentStart, -7 * i);
    out.push({ start, label: weekLabel(start, addDays(start, 6)), isCurrent: i === 0 });
  }
  return out;
}
