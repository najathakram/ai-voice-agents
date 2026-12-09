/** Customers (contacts) and jobs (leads). The screens say Customers and Jobs; the database says contacts and leads. */

export const STAGES = ["new", "contacted", "visit_booked", "quoted", "won", "lost"] as const;
export type Stage = (typeof STAGES)[number];

/** The main line, in order. `lost` is off the line. */
export const MAIN_LINE: readonly Stage[] = ["new", "contacted", "visit_booked", "quoted", "won"];

export const STAGE_LABEL: Record<Stage, string> = {
  new: "New",
  contacted: "Contacted",
  visit_booked: "Visit booked",
  quoted: "Quoted",
  won: "Won",
  lost: "Lost",
};

export function isOpenStage(stage: Stage): boolean {
  return stage !== "won" && stage !== "lost";
}

export const EVENT_KINDS = [
  "note",
  "stage_changed",
  "details_changed",
  "next_step_set",
  "next_step_done",
  "assigned",
  "merged",
  "unmerged",
  "call_linked",
  "job_created",
  "visit_booked",
  "visit_moved",
  "visit_cancelled",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** The job fields the triage rule reads. */
export interface LeadTriageInput {
  stage: Stage;
  nextStep: string | null;
  nextStepDue: string | null;
}

export interface LeadRow extends LeadTriageInput {
  id: string;
  contactId: string;
  sourceCallId: string | null;
  scope: string | null;
  siteAddress: string | null;
  timeline: string | null;
  budgetNote: string | null;
  assignedUserId: string | null;
  closedAt: string | null;
  createdAt: string;
}

export interface CustomerListItem {
  id: string;
  name: string | null;
  phoneE164: string | null;
  email: string | null;
  address: string | null;
  lastActivityAt: string;
  /** The current job, if the customer has any. */
  current: (LeadTriageInput & { id: string; assignedUserId: string | null }) | null;
}

export interface ContactRow {
  id: string;
  name: string | null;
  phoneE164: string | null;
  email: string | null;
  address: string | null;
  mergedIntoId: string | null;
  lastActivityAt: string;
  createdAt: string;
}

export interface HistoryEvent {
  id: string;
  kind: EventKind;
  leadId: string | null;
  body: string | null;
  meta: Record<string, unknown>;
  actorUserId: string | null;
  editedAt: string | null;
  createdAt: string;
}

export interface LinkedCall {
  id: string;
  sortAt: string;
  durationSeconds: number | null;
  status: string;
  disposition: string;
  callerE164: string | null;
}

export interface MemberName {
  userId: string;
  displayName: string;
}

export interface CustomerDetail {
  contact: ContactRow;
  /** Newest first. Use currentLead() for the one the screen leads with. */
  leads: LeadRow[];
  history: HistoryEvent[];
  calls: LinkedCall[];
  members: MemberName[];
}
