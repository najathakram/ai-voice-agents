/**
 * Which customers need the owner today. Pure and client-safe (no server-only).
 * needsFilter() builds the PostgREST filter over the `customer_list` view (current job columns) and MUST
 * select exactly what customerNeedsYou() says (tests/integration/customers.test.ts proves it over a table).
 */
import { isOpenStage, type LeadTriageInput } from "./types";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** True when the job is open and either its next step is due today or earlier, or it is new with no next step. */
export function customerNeedsYou(lead: LeadTriageInput | null | undefined, todayIso: string): boolean {
  if (!lead || !isOpenStage(lead.stage)) return false;
  if (lead.nextStepDue !== null && lead.nextStepDue <= todayIso) return true;
  return lead.stage === "new" && lead.nextStep === null;
}

/**
 * How much an open job needs the owner: 0 its next step is overdue, 1 it has no next step, 2 it is planned.
 * The same three-way rule is written in SQL in the `customer_list` view (supabase/migrations/..._customers.sql);
 * tests/integration/customers.test.ts keeps the two in step.
 */
function attention(l: LeadTriageInput, today: string): 0 | 1 | 2 {
  if (l.nextStepDue !== null && l.nextStepDue < today) return 0;
  if (l.nextStep === null) return 1;
  return 2;
}

/**
 * The current job is the open job that most needs attention: next step overdue, then no next step, then next
 * step due soonest (overdue ones oldest first), then the newest job. If every job is closed, the newest job.
 * Input in any order. `today` is the tenant's calendar date (YYYY-MM-DD).
 */
export function currentLead<T extends LeadTriageInput & { createdAt: string; id?: string }>(leads: readonly T[], today: string): T | null {
  const newestFirst = (a: T, b: T) => {
    const byTime = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    if (byTime !== 0) return byTime;
    return (b.id ?? "") < (a.id ?? "") ? -1 : (b.id ?? "") > (a.id ?? "") ? 1 : 0;
  };
  const open = leads.filter((l) => isOpenStage(l.stage));
  if (open.length === 0) return [...leads].sort(newestFirst)[0] ?? null;
  const needMost = (a: T, b: T) => {
    const ra = attention(a, today);
    const rb = attention(b, today);
    if (ra !== rb) return ra - rb;
    if (ra !== 1 && a.nextStepDue !== b.nextStepDue) {
      if (a.nextStepDue === null) return 1;
      if (b.nextStepDue === null) return -1;
      return a.nextStepDue < b.nextStepDue ? -1 : 1;
    }
    return newestFirst(a, b);
  };
  return [...open].sort(needMost)[0] ?? null;
}

/** PostgREST `or=` filter over customer_list columns (stage, next_step, next_step_due). */
export function needsFilter(todayIso: string): string {
  if (!ISO_DATE.test(todayIso)) throw new Error("invalid_today");
  return `and(stage.not.in.(won,lost),or(next_step_due.lte.${todayIso},and(stage.eq.new,next_step.is.null)))`;
}
