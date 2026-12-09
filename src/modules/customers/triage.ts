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

/** The current job: newest job that is not won or lost; if none, the newest job. Input in any order. */
export function currentLead<T extends LeadTriageInput & { createdAt: string; id?: string }>(leads: readonly T[]): T | null {
  const newestFirst = [...leads].sort((a, b) => {
    const byTime = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    if (byTime !== 0) return byTime;
    return (b.id ?? "") < (a.id ?? "") ? -1 : (b.id ?? "") > (a.id ?? "") ? 1 : 0;
  });
  return newestFirst.find((l) => isOpenStage(l.stage)) ?? newestFirst[0] ?? null;
}

/** PostgREST `or=` filter over customer_list columns (stage, next_step, next_step_due). */
export function needsFilter(todayIso: string): string {
  if (!ISO_DATE.test(todayIso)) throw new Error("invalid_today");
  return `and(stage.not.in.(won,lost),or(next_step_due.lte.${todayIso},and(stage.eq.new,next_step.is.null)))`;
}
