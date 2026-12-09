import { formatDateTime, formatPhone } from "@/lib/format";
import { customerTitle, eventSentence } from "@/modules/customers/present";
import { currentLead, customerNeedsYou } from "@/modules/customers/triage";
import type { MemberRole } from "@/modules/tenancy/model";
import type { CustomerDetail, CustomerListItem, LeadRow, MemberName } from "@/modules/customers/types";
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
    };
  });
}

function toJob(l: LeadRow, tz: string): JobVM {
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
    started: formatDateTime(l.createdAt, tz),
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
    contactLabels: Readonly<Record<string, string>>;
  },
): DetailVM {
  const tz = opts.timeZone;
  const { title, nameKnown } = customerTitle(d.contact.name, d.contact.phoneE164);
  const memberNames = Object.fromEntries(d.members.map((m) => [m.userId, m.displayName]));
  const leadRole = opts.viewerRole === "owner" || opts.viewerRole === "manager";
  const callsById = new Map(d.calls.map((c) => [c.id, c]));
  const current = currentLead(d.leads);

  const history: HistoryVM[] = d.history.map((e) => {
    const callId = e.kind === "call_linked" && typeof e.meta.call_id === "string" ? e.meta.call_id : null;
    const call = callId ? callsById.get(callId) : undefined;
    const sentence = eventSentence(e.kind, e.meta, { contactLabels: opts.contactLabels, memberNames });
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
    };
  });

  return {
    id: d.contact.id,
    title,
    nameKnown,
    name: d.contact.name,
    phoneE164: d.contact.phoneE164,
    phone: d.contact.phoneE164 ? formatPhone(d.contact.phoneE164) : null,
    email: d.contact.email,
    address: d.contact.address,
    since: formatDateTime(d.contact.createdAt, tz),
    today: opts.today,
    current: current ? toJob(current, tz) : null,
    older: d.leads.filter((l) => l.id !== current?.id).map((l) => toJob(l, tz)),
    history,
    members: d.members.map((m) => ({ userId: m.userId, name: m.displayName })),
    canMerge: opts.canMerge,
  };
}
