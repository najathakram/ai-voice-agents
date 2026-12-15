import type { EventKind, Stage } from "@/modules/customers/types";

/** What the Customers screens show, already formatted on the server (no Intl or Date on the client). */

export interface RowVM {
  id: string;
  href: string;
  title: string;
  nameKnown: boolean;
  /** Formatted number, shown under a known name. */
  phone: string | null;
  stage: Stage | null;
  nextStep: string | null;
  nextStepDue: string | null;
  /** Display name of who looks after the current job; null when nobody does. */
  owner: string | null;
  needs: boolean;
  /** Why it needs you: "No next step yet", "Overdue since Dec 4" or "Due today". Null when it does not. */
  needsWhy: string | null;
}

export interface JobVM {
  id: string;
  stage: Stage;
  scope: string | null;
  siteAddress: string | null;
  timeline: string | null;
  budgetNote: string | null;
  nextStep: string | null;
  nextStepDue: string | null;
  assignedUserId: string | null;
  started: string;
  /** The job's work text, or "Job started <date>" when it has none. Names the job in the switcher. */
  label: string;
  /** The version of the job this screen loaded. */
  version: number;
  /** Who wrote the work, site, timeline and budget text. Null when the record does not say. */
  source: string | null;
}

export interface HistoryVM {
  id: string;
  kind: EventKind;
  when: string;
  /** The system sentence, or "Note". */
  text: string;
  body: string | null;
  author: string | null;
  edited: boolean;
  /** The signed-in person may edit and delete this note. */
  canChange: boolean;
  /** Set on a call line: opens /calls/<id>. */
  callId: string | null;
  /** On the newest merge line of a customer who is still merged into this one, for an owner or manager: the customer to separate. */
  undoMerge: { fromId: string; label: string } | null;
  /** On a merge line whose customer has been separated since. */
  mergeUndone: boolean;
}

export interface PhoneVM {
  e164: string;
  display: string;
  /** The customer's own number. Others came with a merge. */
  primary: boolean;
}

export interface MemberVM {
  userId: string;
  name: string;
}

export interface DetailVM {
  id: string;
  title: string;
  nameKnown: boolean;
  name: string | null;
  phoneE164: string | null;
  phone: string | null;
  /** Every number: the customer's own first, then the numbers that came with merges. */
  phones: PhoneVM[];
  email: string | null;
  address: string | null;
  since: string;
  /** The version of the customer this screen loaded. */
  version: number;
  today: string;
  current: JobVM | null;
  /** Every open job of this customer, newest first. More than one means the card shows a switcher. */
  openJobs: JobVM[];
  /** Closed jobs other than the one shown. */
  older: JobVM[];
  history: HistoryVM[];
  members: MemberVM[];
  canMerge: boolean;
  /** Owner only: the "Delete this customer's records" action (UC20). */
  canDelete: boolean;
}
