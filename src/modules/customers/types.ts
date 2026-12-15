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
  /** What a form loaded; sent back with a save so a change made meanwhile is never overwritten. */
  version: number;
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
  version: number;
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

/** Who touched a job's text: its creation, or a save of its details. Ids and field names only. */
export interface Authorship {
  leadId: string;
  kind: "job_created" | "details_changed";
  actorUserId: string | null;
  /** For details_changed: which of scope, site_address, timeline, budget_note changed. */
  fields: string[];
  at: string;
}

export interface CustomerDetail {
  contact: ContactRow;
  /** Newest first. Use currentLead() for the one the screen leads with. */
  leads: LeadRow[];
  history: HistoryEvent[];
  calls: LinkedCall[];
  members: MemberName[];
  /** Numbers of the customers merged into this one, nearest merge first. Empty when none. */
  otherPhones: string[];
  /** For each customer named in a merge line of the history: the customer it is merged into now, or null when it is separate. */
  mergedStates: Record<string, string | null>;
  /** Newest first. Not capped by the history limit, so an old edit is never lost. */
  authorship: Authorship[];
  /** For each visit named in a visit line of the history: when that visit starts now (ISO). */
  visitStarts: Record<string, string>;
}
