/**
 * Plain-words presentation for the Customers screens. Pure and client-safe: the server calls these
 * (times and numbers are formatted on the server in the tenant time zone) and tests cover them.
 */
import { formatPhone } from "@/lib/format";
import { STAGE_LABEL, STAGES, type EventKind, type Stage } from "./types";

/** Today's date (YYYY-MM-DD) in the tenant time zone. */
export function tenantToday(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** "Dec 4" for a calendar date (no time zone shift: a due date is a plain date). */
export function formatDay(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(Date.UTC(y, m - 1, d)));
}

export type DueTone = "overdue" | "today" | "later";

export function dueLabel(due: string | null, today: string): { text: string; tone: DueTone } | null {
  if (!due) return null;
  if (due === today) return { text: "Due today", tone: "today" };
  if (due < today) return { text: `Overdue since ${formatDay(due)}`, tone: "overdue" };
  return { text: `Due ${formatDay(due)}`, tone: "later" };
}

/** What a list row or heading calls a customer. A number stands in for an unknown name. */
export function customerTitle(name: string | null, phoneE164: string | null): { title: string; nameKnown: boolean } {
  if (name) return { title: name, nameKnown: true };
  return { title: phoneE164 ? formatPhone(phoneE164) : "Unknown customer", nameKnown: false };
}

export function isStage(v: unknown): v is Stage {
  return typeof v === "string" && (STAGES as readonly string[]).includes(v);
}

const FIELD_LABEL: Record<string, string> = {
  name: "name",
  phone: "phone number",
  email: "email",
  address: "address",
  scope: "what they want",
  site_address: "site address",
  timeline: "timeline",
  budget_note: "budget",
};

function joinWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export interface VisitEvent {
  id: string;
  kind: EventKind;
  meta: Record<string, unknown>;
  createdAt: string;
}

const VISIT_KINDS: readonly EventKind[] = ["visit_booked", "visit_moved", "visit_cancelled"];

/**
 * Which visit lines may state the visit's time, and what it is: event id to the visit's start. The visit row holds only
 * its CURRENT start, so a line written before a later move of the same visit would state the new time as if it were the
 * old one: those get none. `history` is newest first.
 */
export function visitLineTimes(history: readonly VisitEvent[], starts: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  const moved = new Set<string>();
  for (const e of history) {
    const appt = VISIT_KINDS.includes(e.kind) ? str(e.meta.appointment_id) : null;
    const at = appt ? starts[appt] : undefined;
    if (!appt || !at) continue;
    if (!moved.has(appt)) out[e.id] = at;
    if (e.kind === "visit_moved") moved.add(appt);
  }
  return out;
}

export interface SentenceContext {
  /** Display label (name or formatted number) for contact ids named in event meta. */
  contactLabels: Readonly<Record<string, string>>;
  /** Display names for user ids. */
  memberNames: Readonly<Record<string, string>>;
  /** The visit's own date and time, already formatted in the business zone, for a visit line that may state it. */
  visitAt?: string | null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

/** One history line for a system event. Notes are not sentences; they show their text. */
export function eventSentence(kind: EventKind, meta: Record<string, unknown>, ctx: SentenceContext): string {
  switch (kind) {
    case "note":
      return "Note";
    case "stage_changed": {
      const from = isStage(meta.from) ? STAGE_LABEL[meta.from] : null;
      const to = isStage(meta.to) ? STAGE_LABEL[meta.to] : null;
      return from && to ? `Stage changed from ${from} to ${to}` : "Stage changed";
    }
    case "details_changed": {
      if (meta.created === true) return "Customer added";
      const fields = Array.isArray(meta.fields) ? meta.fields.map((f) => FIELD_LABEL[String(f)]).filter((x): x is string => Boolean(x)) : [];
      return fields.length ? `Changed ${joinWords(fields)}` : "Details changed";
    }
    case "next_step_set": {
      if (meta.cleared === true) return "Next step cleared";
      const due = str(meta.due);
      return due ? `Next step set, due ${formatDay(due)}` : "Next step set";
    }
    case "next_step_done":
      return "Next step done";
    case "assigned": {
      const to = str(meta.to_user_id);
      return to ? `Now looked after by ${ctx.memberNames[to] ?? "a team member"}` : "Nobody looks after this job now";
    }
    case "merged": {
      const from = str(meta.from_id);
      return `Merged with ${(from && ctx.contactLabels[from]) || "another customer"}`;
    }
    case "unmerged": {
      const into = str(meta.into_id);
      return `Separated from ${(into && ctx.contactLabels[into]) || "another customer"}`;
    }
    case "call_linked":
      return "Call linked";
    case "job_created":
      return "New job started";
    case "visit_booked":
      return ctx.visitAt ? `Visit booked for ${ctx.visitAt}` : "Visit booked";
    case "visit_moved":
      return ctx.visitAt ? `Visit moved to ${ctx.visitAt}` : "Visit moved";
    case "visit_cancelled":
      return ctx.visitAt ? `Visit cancelled for ${ctx.visitAt}` : "Visit cancelled";
  }
}
