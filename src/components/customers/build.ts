import { formatDateTime, formatPhone } from "@/lib/format";
import { customerTitle, dueLabel, eventSentence, visitLineTimes } from "@/modules/customers/present";
import { currentLead, customerNeedsYou } from "@/modules/customers/triage";
import { isOpenStage } from "@/modules/customers/types";
import type { MemberRole } from "@/modules/tenancy/model";
import type { Authorship, CustomerDetail, CustomerListItem, LeadRow, MemberName } from "@/modules/customers/types";
import { customersHref, type CustomerFilter } from "./href";
import type { DetailVM, HistoryVM, JobVM, RowVM } from "./model";

export function buildRows(
  items: readonly CustomerListItem[],
  members: readonly MemberName[],
  today: string,
  nav: { filter: CustomerFilter; q: string },
): RowVM[] {
  const names = new Map(members.map((m) => [m.userId, m.displayName]));
  return items.map((c) => {
    const { title, nameKnown } = customerTitle(c.name, c.phoneE164);
    return {
      id: c.id,
      href: customersHref({ ...nav, c: c.id }),
      title,
      nameKnown,
      phone: nameKnown && c.phoneE164 ? formatPhone(c.phoneE164) : null,
      stage: c.current?.stage ?? null,
      nextStep: c.current?.nextStep ?? null,
      nextStepDue: c.current?.nextStepDue ?? null,
      owner: c.current?.assignedUserId ? (names.get(c.current.assignedUserId) ?? "A team member") : null,
      needs: customerNeedsYou(c.current, today),
      needsWhy: needsWhy(c.current, today),
    };
  });
}

/** Why a row needs the owner, in the row's own words: no next step yet, overdue since a date, or due today. */
function needsWhy(current: CustomerListItem["current"], today: string): string | null {
  if (!customerNeedsYou(current, today) || !current) return null;
  if (current.nextStepDue !== null) return dueLabel(current.nextStepDue, today)?.text ?? null;
  return "No next step yet";
}

const DETAIL_FIELDS = ["scope", "site_address", "timeline", "budget_note"];

/**
 * Who wrote the job text. "Written as the caller said it" only for text that came from a call and that no person
 * has edited; a person's edit or typed text names that person; with no known person and no call, no line at all.
 */
export function jobSource(l: LeadRow, authorship: readonly Authorship[], names: Readonly<Record<string, string>>): string | null {
  if (![l.scope, l.siteAddress, l.timeline, l.budgetNote].some((v) => v !== null && v.trim() !== "")) return null;
  const mine = authorship
    .filter((a) => a.leadId === l.id)
    .sort((x, y) => Date.parse(y.at) - Date.parse(x.at));
  const edit = mine.find((a) => a.kind === "details_changed" && a.fields.some((f) => DETAIL_FIELDS.includes(f)));
  if (edit) {
    const name = edit.actorUserId ? names[edit.actorUserId] : undefined;
    return name ? `Edited by ${name}.` : null;
  }
  const created = mine.find((a) => a.kind === "job_created");
  if (created?.actorUserId) {
    const name = names[created.actorUserId];
    return name ? `Written by ${name}.` : null;
  }
  return l.sourceCallId ? "Written as the caller said it." : null;
}

function toJob(l: LeadRow, tz: string, source: string | null): JobVM {
  const started = formatDateTime(l.createdAt, tz);
  return {
    id: l.id,
    stage: l.stage,
    scope: l.scope,
    siteAddress: l.siteAddress,
    timeline: l.timeline,
    budgetNote: l.budgetNote,
    nextStep: l.nextStep,
    nextStepDue: l.nextStepDue,
    assignedUserId: l.assignedUserId,
    started,
    label: l.scope?.trim() ? l.scope.trim() : `Job started ${started}`,
    version: l.version,
    source,
  };
}

export function buildDetail(
  d: CustomerDetail,
  opts: {
    timeZone: string;
    today: string;
    viewerId: string;
    /** The viewer's role in this business (from the verified session). */
    viewerRole: MemberRole;
    canMerge: boolean;
    /** The job named in the URL (j=), if any. */
    jobId?: string | null;
    contactLabels: Readonly<Record<string, string>>;
  },
): DetailVM {
  const tz = opts.timeZone;
  const { title, nameKnown } = customerTitle(d.contact.name, d.contact.phoneE164);
  const memberNames = Object.fromEntries(d.members.map((m) => [m.userId, m.displayName]));
  const leadRole = opts.viewerRole === "owner" || opts.viewerRole === "manager";
  const callsById = new Map(d.calls.map((c) => [c.id, c]));
  // The job in the URL wins when it is one of the customer's open jobs; otherwise the one that most needs attention.
  const requested = opts.jobId ? d.leads.find((l) => l.id === opts.jobId && isOpenStage(l.stage)) : undefined;
  const current = requested ?? currentLead(d.leads, opts.today);
  const openJobs = d.leads.filter((l) => isOpenStage(l.stage));

  // Only the newest merge line of a customer carries the button: the database undoes the latest merge of that customer.
  const newestMergeFor = new Map<string, string>();
  for (const e of d.history) {
    const from = e.kind === "merged" && typeof e.meta.from_id === "string" ? e.meta.from_id : null;
    if (from && !newestMergeFor.has(from)) newestMergeFor.set(from, e.id);
  }

  const visitTimes = visitLineTimes(d.history, d.visitStarts);
  const history: HistoryVM[] = d.history.map((e) => {
    const mergeFrom = e.kind === "merged" && typeof e.meta.from_id === "string" ? e.meta.from_id : null;
    const mergeNewest = mergeFrom !== null && newestMergeFor.get(mergeFrom) === e.id;
    const stillMerged = mergeFrom !== null && d.mergedStates[mergeFrom] === d.contact.id;
    const callId = e.kind === "call_linked" && typeof e.meta.call_id === "string" ? e.meta.call_id : null;
    const call = callId ? callsById.get(callId) : undefined;
    const sentence = eventSentence(e.kind, e.meta, {
      contactLabels: opts.contactLabels,
      memberNames,
      visitAt: visitTimes[e.id] ? formatDateTime(visitTimes[e.id]!, tz) : null,
    });
    return {
      id: e.id,
      kind: e.kind,
      when: formatDateTime(e.createdAt, tz),
      text: call ? `Call on ${formatDateTime(call.sortAt, tz)}` : sentence,
      body: e.kind === "note" ? e.body : null,
      author: e.actorUserId ? (memberNames[e.actorUserId] ?? null) : null,
      edited: e.editedAt !== null,
      canChange: e.kind === "note" && (leadRole || e.actorUserId === opts.viewerId),
      callId: call ? callId : null,
      undoMerge: mergeFrom && mergeNewest && stillMerged && opts.canMerge ? { fromId: mergeFrom, label: opts.contactLabels[mergeFrom] ?? "the other customer" } : null,
      // Undone: separate now, merged into a different customer since, or an older merge of one merged into this customer again.
      mergeUndone: mergeFrom !== null && mergeFrom in d.mergedStates && (!mergeNewest || d.mergedStates[mergeFrom] !== d.contact.id),
    };
  });

  return {
    id: d.contact.id,
    title,
    nameKnown,
    name: d.contact.name,
    phoneE164: d.contact.phoneE164,
    phone: d.contact.phoneE164 ? formatPhone(d.contact.phoneE164) : null,
    phones: [
      ...(d.contact.phoneE164 ? [{ e164: d.contact.phoneE164, display: formatPhone(d.contact.phoneE164), primary: true }] : []),
      ...d.otherPhones.filter((p) => p !== d.contact.phoneE164).map((p) => ({ e164: p, display: formatPhone(p), primary: false })),
    ],
    email: d.contact.email,
    address: d.contact.address,
    since: formatDateTime(d.contact.createdAt, tz),
    version: d.contact.version,
    today: opts.today,
    current: current ? toJob(current, tz, jobSource(current, d.authorship, memberNames)) : null,
    openJobs: openJobs.map((l) => toJob(l, tz, jobSource(l, d.authorship, memberNames))),
    older: d.leads.filter((l) => !isOpenStage(l.stage) && l.id !== current?.id).map((l) => toJob(l, tz, jobSource(l, d.authorship, memberNames))),
    history,
    members: d.members.map((m) => ({ userId: m.userId, name: m.displayName })),
    canMerge: opts.canMerge,
    canDelete: opts.viewerRole === "owner",
  };
}
