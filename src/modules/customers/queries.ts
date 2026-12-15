import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatPhone } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { searchClauses } from "./search";
import { needsFilter } from "./triage";
import type {
  Authorship,
  ContactRow,
  CustomerDetail,
  CustomerListItem,
  EventKind,
  HistoryEvent,
  LeadRow,
  LinkedCall,
  MemberName,
  Stage,
} from "./types";

export const CUSTOMER_LIMIT = 50;
/** Rows per request: under the API's own 1,000-row answer limit, so a short page always means the end. */
const PAGE_SIZE = 500;
const HISTORY_LIMIT = 200;
const CALLS_LIMIT = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface CustomerListData {
  items: CustomerListItem[];
  truncated: boolean;
  /** Customers whose current job needs the owner today, whatever the filter or search. */
  needsCount: number;
  /** True when q was long enough to count as a search; a search ignores the filter. */
  searching: boolean;
}

interface ViewRow {
  id: string;
  name: string | null;
  phone_e164: string | null;
  email: string | null;
  address: string | null;
  last_activity_at: string;
  lead_id: string | null;
  stage: Stage | null;
  next_step: string | null;
  next_step_due: string | null;
  assigned_user_id: string | null;
}

const VIEW_COLUMNS = "id, name, phone_e164, email, address, last_activity_at, lead_id, stage, next_step, next_step_due, assigned_user_id";

function toItem(r: ViewRow): CustomerListItem {
  return {
    id: r.id,
    name: r.name,
    phoneE164: r.phone_e164,
    email: r.email,
    address: r.address,
    lastActivityAt: r.last_activity_at,
    current:
      r.lead_id && r.stage
        ? { id: r.lead_id, stage: r.stage, nextStep: r.next_step, nextStepDue: r.next_step_due, assignedUserId: r.assigned_user_id }
        : null,
  };
}

/**
 * The Customers list. RLS scopes every read; tenantId narrows to the active tenant.
 * Merged contacts never appear (the view leaves them out). Newest activity first.
 */
export async function listCustomers(
  client: SupabaseClient,
  tenantId: string,
  opts: { filter: "needs" | "all"; q?: string; today: string; limit?: number },
): Promise<CustomerListData> {
  const limit = opts.limit ?? CUSTOMER_LIMIT;
  const needs = needsFilter(opts.today);
  const search = searchClauses(opts.q ?? "");
  const searching = search !== null;

  // One request holds at most PAGE rows (the API answers at most 1,000), so a long export reads page after page. Each page
  // starts after the last row of the one before in (last_activity_at, id) order: id is unique, so no customer is skipped or
  // repeated even when many share one time.
  const page = (after: ViewRow | null, size: number) => {
    let q = client
      .from("customer_list")
      .select(VIEW_COLUMNS)
      .eq("tenant_id", tenantId)
      .order("last_activity_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(size);
    if (search !== null) q = q.or(search);
    else if (opts.filter === "needs") q = q.or(needs);
    if (after) q = q.or(`last_activity_at.lt.${after.last_activity_at},and(last_activity_at.eq.${after.last_activity_at},id.lt.${after.id})`);
    return q;
  };
  const readRows = async (): Promise<ViewRow[]> => {
    const rows: ViewRow[] = [];
    while (rows.length < limit + 1) {
      const size = Math.min(PAGE_SIZE, limit + 1 - rows.length);
      const { data, error } = await page(rows.at(-1) ?? null, size);
      if (error) throw new Error("customers_list_failed");
      rows.push(...((data ?? []) as ViewRow[]));
      if ((data ?? []).length < size) break;
    }
    return rows;
  };

  const [data, count] = await Promise.all([
    readRows(),
    client.from("customer_list").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).or(needs),
  ]);
  if (count.error) throw new Error("customers_list_failed");
  return {
    items: data.slice(0, limit).map(toItem),
    truncated: data.length > limit,
    needsCount: count.count ?? 0,
    searching,
  };
}

/**
 * Active members of the tenant with a display name, for "Looked after by". One database function
 * (tenant_member_names) answers through the caller's own client: it returns nothing unless the caller is an
 * active member, and it never returns a role or an email.
 */
export async function listMembers(client: SupabaseClient, tenantId: string): Promise<MemberName[]> {
  const { data, error } = await client.rpc("tenant_member_names", { p_tenant_id: tenantId });
  if (error) throw new Error("members_failed");
  const rows = (data ?? []) as { user_id: string; display_name: string }[];
  return rows.map((r) => ({ userId: r.user_id, displayName: r.display_name })).sort((x, y) => x.displayName.localeCompare(y.displayName));
}

/** One customer with jobs, history (deleted notes left out), linked calls and member names. Null when unknown. */
export async function getCustomer(client: SupabaseClient, tenantId: string, contactId: string): Promise<CustomerDetail | null> {
  if (!UUID.test(contactId)) return null;
  const { data: c, error } = await client
    .from("contacts")
    .select("id, name, phone_e164, email, address, merged_into_id, last_activity_at, created_at, version")
    .eq("tenant_id", tenantId)
    .eq("id", contactId)
    .maybeSingle();
  if (error) throw new Error("customer_lookup_failed");
  if (!c) return null;

  const [leads, events, calls, members, authorship, others] = await Promise.all([
    client
      .from("leads")
      .select("id, contact_id, source_call_id, stage, scope, site_address, timeline, budget_note, assigned_user_id, next_step, next_step_due, closed_at, created_at, version")
      .eq("tenant_id", tenantId)
      .eq("contact_id", contactId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false }),
    client
      .from("contact_events")
      .select("id, kind, lead_id, body, meta, actor_user_id, edited_at, created_at")
      .eq("tenant_id", tenantId)
      .eq("contact_id", contactId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(HISTORY_LIMIT),
    client
      .from("calls")
      .select("id, sort_at, duration_seconds, status, disposition, caller_e164")
      .eq("tenant_id", tenantId)
      .eq("contact_id", contactId)
      .order("sort_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(CALLS_LIMIT),
    listMembers(client, tenantId),
    client
      .from("contact_events")
      .select("lead_id, kind, actor_user_id, meta, created_at")
      .eq("tenant_id", tenantId)
      .eq("contact_id", contactId)
      .in("kind", ["job_created", "details_changed"])
      .not("lead_id", "is", null)
      .order("created_at", { ascending: false })
      .limit(1000),
    client.from("customer_list").select("other_phones").eq("tenant_id", tenantId).eq("id", contactId).maybeSingle(),
  ]);
  if (leads.error || events.error || calls.error || authorship.error || others.error) throw new Error("customer_lookup_failed");

  const contact: ContactRow = {
    id: c.id,
    name: c.name,
    phoneE164: c.phone_e164,
    email: c.email,
    address: c.address,
    mergedIntoId: c.merged_into_id,
    lastActivityAt: c.last_activity_at,
    createdAt: c.created_at,
    version: c.version,
  };
  // Who each merge line is about, and whether they are still merged into this customer (the Undo merge button).
  const fromIds = [
    ...new Set(
      (events.data ?? [])
        .filter((e) => e.kind === "merged" && typeof (e.meta as { from_id?: unknown } | null)?.from_id === "string")
        .map((e) => (e.meta as { from_id: string }).from_id)
        .filter((v) => UUID.test(v)),
    ),
  ];
  const mergedStates: Record<string, string | null> = {};
  if (fromIds.length > 0) {
    const { data: states, error: statesError } = await client.from("contacts").select("id, merged_into_id").eq("tenant_id", tenantId).in("id", fromIds);
    if (statesError) throw new Error("customer_lookup_failed");
    for (const s of states ?? []) mergedStates[s.id as string] = (s.merged_into_id as string | null) ?? null;
  }
  // When each visit named in a visit line starts now: one batched read of this business's own rows (at most 200 ids).
  const visitIds = [
    ...new Set(
      (events.data ?? [])
        .filter((e) => e.kind === "visit_booked" || e.kind === "visit_moved" || e.kind === "visit_cancelled")
        .map((e) => (e.meta as { appointment_id?: unknown } | null)?.appointment_id)
        .filter((v): v is string => typeof v === "string" && UUID.test(v)),
    ),
  ];
  const visitStarts: Record<string, string> = {};
  if (visitIds.length > 0) {
    const { data: visits, error: visitsError } = await client.from("appointments").select("id, starts_at").eq("tenant_id", tenantId).in("id", visitIds);
    if (visitsError) throw new Error("customer_lookup_failed");
    for (const v of visits ?? []) visitStarts[v.id as string] = v.starts_at as string;
  }
  const otherPhones = ((others.data as { other_phones: string | null } | null)?.other_phones ?? "").split(" ").filter(Boolean);
  return {
    contact,
    otherPhones,
    mergedStates,
    visitStarts,
    leads: (leads.data ?? []).map(
      (l): LeadRow => ({
        id: l.id,
        contactId: l.contact_id,
        sourceCallId: l.source_call_id,
        stage: l.stage as Stage,
        scope: l.scope,
        siteAddress: l.site_address,
        timeline: l.timeline,
        budgetNote: l.budget_note,
        assignedUserId: l.assigned_user_id,
        nextStep: l.next_step,
        nextStepDue: l.next_step_due,
        closedAt: l.closed_at,
        createdAt: l.created_at,
        version: l.version,
      }),
    ),
    history: (events.data ?? []).map(
      (e): HistoryEvent => ({
        id: e.id,
        kind: e.kind as EventKind,
        leadId: e.lead_id,
        body: e.body,
        meta: (e.meta ?? {}) as Record<string, unknown>,
        actorUserId: e.actor_user_id,
        editedAt: e.edited_at,
        createdAt: e.created_at,
      }),
    ),
    calls: (calls.data ?? []).map(
      (k): LinkedCall => ({
        id: k.id,
        sortAt: k.sort_at,
        durationSeconds: k.duration_seconds,
        status: k.status,
        disposition: k.disposition,
        callerE164: k.caller_e164,
      }),
    ),
    members,
    authorship: (authorship.data ?? []).map(
      (e): Authorship => ({
        leadId: e.lead_id as string,
        kind: e.kind as Authorship["kind"],
        actorUserId: e.actor_user_id,
        fields: Array.isArray((e.meta as { fields?: unknown } | null)?.fields) ? ((e.meta as { fields: unknown[] }).fields.filter((f) => typeof f === "string") as string[]) : [],
        at: e.created_at,
      }),
    ),
  };
}

/** Display labels (name, else formatted number) for contact ids named in history lines. Unknown ids are left out. */
export async function contactLabels(client: SupabaseClient, tenantId: string, ids: readonly string[]): Promise<Record<string, string>> {
  const unique = [...new Set(ids.filter((i) => UUID.test(i)))].slice(0, 50);
  if (unique.length === 0) return {};
  const { data, error } = await client.from("contacts").select("id, name, phone_e164").eq("tenant_id", tenantId).in("id", unique);
  if (error) throw new Error("customer_labels_failed");
  const out: Record<string, string> = {};
  for (const c of data ?? []) out[c.id as string] = (c.name as string | null) ?? formatPhone(c.phone_e164 as string | null);
  return out;
}

/** Thin wrappers for pages: everything runs as the signed-in user, under RLS. */
export async function listCustomersForUser(tenantId: string, opts: { filter: "needs" | "all"; q?: string; today: string }) {
  return listCustomers(await createClient(), tenantId, opts);
}

export async function getCustomerForUser(tenantId: string, contactId: string) {
  return getCustomer(await createClient(), tenantId, contactId);
}

export async function listMembersForUser(tenantId: string) {
  return listMembers(await createClient(), tenantId);
}

export async function contactLabelsForUser(tenantId: string, ids: readonly string[]) {
  return contactLabels(await createClient(), tenantId, ids);
}
