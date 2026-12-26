import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { UNCONFIRMED_BOOKING } from "./booking-claim";
import { countCallers, type CallbackRequest } from "./group";
import { sinceCutoff, type OutcomeFilter, type Since } from "./outcome-filter";
import { SIGNED_URL_SECONDS } from "./recording";
import { parseCallSearch } from "./search";
import { HANDLED_FILTER, needsOwnerFilter } from "./triage";
import type { CallDisposition, CallStatus, CallUrgency, FollowUpStatus, Speaker } from "./types";

export interface CallListItem {
  id: string;
  callerE164: string | null;
  callerWithheld: boolean;
  startedAt: string | null;
  sortAt: string;
  durationSeconds: number | null;
  status: CallStatus;
  disposition: CallDisposition;
  followUpStatus: FollowUpStatus;
  urgency: CallUrgency;
  summary: string | null;
  hasFullSnapshot: boolean;
  /** Q88: the caller refused recording, so there is no transcript or summary to wait for. */
  refused?: boolean;
  /** The linked customer's name, when the call is linked and the name is known. List only. */
  customerName?: string | null;
  /** The call-back request made on this call, if any. Today and the detail only. */
  callback?: CallbackRequest | null;
}

export interface CallListPage {
  items: CallListItem[];
  nextCursor: string | null;
}

export const CALL_PAGE_SIZE = 25;

interface Cursor {
  s: string;
  i: string;
}

export function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c)).toString("base64url");
}

export function decodeCursor(raw: string | null | undefined): Cursor | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Partial<Cursor>;
    const isUuid = /^[0-9a-f-]{36}$/.test(v.i ?? "");
    if (typeof v.s !== "string" || Number.isNaN(Date.parse(v.s)) || !isUuid) return null;
    return { s: new Date(v.s).toISOString(), i: v.i as string };
  } catch {
    return null;
  }
}

const LIST_COLUMNS = "id, caller_e164, caller_withheld, started_at, sort_at, duration_seconds, status, disposition, urgency, follow_up_status, summary, has_full_snapshot, contact_id, consent_state";

interface ListRow {
  id: string;
  caller_e164: string | null;
  caller_withheld: boolean;
  started_at: string | null;
  sort_at: string;
  duration_seconds: number | null;
  status: string;
  disposition: string;
  urgency: string;
  follow_up_status: string;
  summary: string | null;
  has_full_snapshot: boolean;
  contact_id: string | null;
  consent_state: string;
}

function toListItem(r: ListRow): CallListItem {
  return {
    id: r.id,
    callerE164: r.caller_e164,
    callerWithheld: r.caller_withheld,
    startedAt: r.started_at,
    sortAt: r.sort_at,
    durationSeconds: r.duration_seconds,
    status: r.status as CallStatus,
    disposition: r.disposition as CallDisposition,
    followUpStatus: r.follow_up_status as FollowUpStatus,
    urgency: r.urgency as CallUrgency,
    summary: r.summary,
    hasFullSnapshot: r.has_full_snapshot,
    refused: r.consent_state === "refused",
  };
}

export interface CallFilters {
  /** One outcome chip. "needs" is the triage rule; any other value is one disposition. */
  outcome?: OutcomeFilter;
  /** "7d": only calls in the last 7 days. With no outcome chosen this means the answered calls (see `onlyAnswered`). */
  since?: Since | null;
  q?: string;
  cursor?: string | null;
  /** The clock for `since`, in milliseconds. Tests only; the strip and its links pass the same reading. */
  now?: number;
}

interface CallsFilterChain {
  eq(column: string, value: string): this;
  neq(column: string, value: string): this;
}

/**
 * Answered: the call finished and was not spam. Today's "answered in the last 7 days" line, the strip's "answered"
 * count and the list behind that count (`since=7d` with no outcome) all use this one predicate.
 */
function onlyAnswered<Q>(query: Q): Q {
  // The query builders' own types are too deep for a constraint here; the two filters are the whole rule.
  return (query as unknown as CallsFilterChain).eq("status", "completed").neq("disposition", "spam") as unknown as Q;
}

/** RLS-scoped list. tenantId narrows to the ACTIVE tenant among the user's memberships. */
export async function listCalls(tenantId: string, filters: CallFilters): Promise<CallListPage> {
  return queryCallsPage(await createClient(), tenantId, filters);
}

/** One list page with the linked customers' names (25 rows, so the id list stays short). The export never reads names. */
export function queryCallsPage(supabase: SupabaseClient, tenantId: string, filters: CallFilters): Promise<CallListPage> {
  return fetchCallsPage(supabase, tenantId, filters, CALL_PAGE_SIZE, true);
}

/**
 * The linked customers' names for one page of rows: the same tenant-scoped contacts read the detail view makes, once for the whole
 * page. The id list is the page size (25 on Calls, 50 on Today), well under the 200 an `in()` list may hold (L-074); the export (500 rows) never calls it.
 */
async function customerNames(supabase: SupabaseClient, tenantId: string, rows: readonly { contact_id: string | null }[]): Promise<Map<string, string | null>> {
  const names = new Map<string, string | null>();
  const contactIds = [...new Set(rows.map((r) => r.contact_id).filter((id): id is string => Boolean(id)))];
  if (contactIds.length === 0) return names;
  const { data: people, error } = await supabase.from("contacts").select("id, name").eq("tenant_id", tenantId).in("id", contactIds);
  if (error) throw new Error(`calls_customer_lookup_failed:${error.code ?? "unknown"}`);
  for (const c of people ?? []) names.set(c.id as string, (c.name as string | null) ?? null);
  return names;
}

/**
 * Q174: with no summary, the call-back reason stands in for it. Never for a caller who declined recording.
 * Q185: an unconfirmed booking goes in front, as the summary itself may say the visit is booked.
 */
function shownSummary(summary: string | null, refused: boolean | undefined, callback: CallbackRequest | undefined): string | null {
  const reason = refused ? null : (callback?.reason ?? null);
  if (reason?.startsWith(UNCONFIRMED_BOOKING)) return [reason, summary].filter(Boolean).join(" · ");
  return summary ?? reason;
}

const withReason = (item: CallListItem, callback: CallbackRequest | undefined): CallListItem => ({
  ...item,
  summary: shownSummary(item.summary, item.refused, callback),
});

/**
 * The call-back requests of these calls: one tenant-scoped read under the member's own row level policy, for at most the
 * page's ids (50, L-074). A failed read gives none, so the screens keep showing the number the caller rang from.
 */
async function callbackRequests(supabase: SupabaseClient, tenantId: string, callIds: string[]): Promise<Map<string, CallbackRequest>> {
  const found = new Map<string, CallbackRequest>();
  if (callIds.length === 0) return found;
  const { data, error } = await supabase
    .from("conversation_intents")
    .select("call_id, callback_e164, best_time, reason")
    .eq("tenant_id", tenantId)
    .eq("kind", "callback")
    .in("call_id", callIds);
  if (error) console.error("call_callback_lookup_failed", error.code ?? "unknown"); // the error code only, no caller data
  for (const i of data ?? []) found.set(i.call_id as string, { number: i.callback_e164 as string | null, bestTime: i.best_time as string | null, reason: i.reason as string | null });
  return found;
}

async function fetchCallsPage(supabase: SupabaseClient, tenantId: string, filters: CallFilters, pageSize: number, withNames = false): Promise<CallListPage> {
  let query = supabase
    .from("calls")
    .select(LIST_COLUMNS)
    .eq("tenant_id", tenantId)
    .order("sort_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(pageSize + 1);

  const outcome = filters.outcome ?? "all";
  const cutoff = filters.since ? sinceCutoff(filters.now ?? Date.now()) : null;
  if (outcome === "needs") query = query.or(needsOwnerFilter(filters.now));
  else if (outcome === "done") query = query.or(HANDLED_FILTER);
  else if (outcome !== "all") query = query.eq("disposition", outcome);
  else if (cutoff) query = onlyAnswered(query);
  if (cutoff) query = query.gte("sort_at", cutoff);
  const search = parseCallSearch(filters.q);
  // Too short to search: the page says so and never calls this; an empty answer keeps a direct caller honest too.
  if (search.kind === "short") return { items: [], nextCursor: null };
  if (search.kind === "search") {
    const clauses: string[] = [];
    if (search.digits) clauses.push(`caller_e164.like.*${search.digits}*`);
    if (search.text) {
      // The caller's name lives on the customer record the call is linked to.
      const { data: people, error: peopleError } = await supabase
        .from("contacts")
        .select("id")
        .eq("tenant_id", tenantId)
        .ilike("name", `%${search.text}%`)
        .limit(200);
      if (peopleError) throw new Error("calls_search_failed");
      const ids = (people ?? []).map((c) => c.id as string).filter((id) => /^[0-9a-f-]{36}$/.test(id));
      if (ids.length > 0) clauses.push(`contact_id.in.(${ids.join(",")})`);
    }
    if (clauses.length === 0) return { items: [], nextCursor: null };
    query = query.or(clauses.join(","));
  }
  const cursor = decodeCursor(filters.cursor);
  if (cursor) query = query.or(`sort_at.lt.${cursor.s},and(sort_at.eq.${cursor.s},id.lt.${cursor.i})`);

  const { data, error } = await query;
  if (error) throw new Error("calls_list_failed");
  const rows = data ?? [];
  const page = rows.slice(0, pageSize);
  const last = page.at(-1);
  const names = withNames ? await customerNames(supabase, tenantId, page) : new Map<string, string | null>();
  const callbacks = withNames ? await callbackRequests(supabase, tenantId, page.map((r) => r.id as string)) : new Map<string, CallbackRequest>();
  return {
    items: page.map((r) => ({ ...withReason(toListItem(r), callbacks.get(r.id)), customerName: (r.contact_id && names.get(r.contact_id)) || null })),
    nextCursor: rows.length > pageSize && last ? encodeCursor({ s: last.sort_at, i: last.id }) : null,
  };
}

export interface TranscriptTurn {
  seq: number;
  speaker: Speaker;
  startedAt: string | null;
  text: string;
}

export interface CallDetail extends CallListItem {
  endedAt: string | null;
  endedBy: string | null;
  dialedE164: string | null;
  transferredToE164: string | null;
  consentState: "unknown" | "granted" | "refused";
  recordingState: "none" | "pending" | "available" | "failed" | "deleted" | "withheld";
  hasFullSnapshot: boolean;
  turns: TranscriptTurn[];
  audioUrl: string | null;
  /** The customer this call is linked to, if any. The name is null when it is not known yet. */
  customer: { id: string; name: string | null; phoneE164: string | null } | null;
}

export async function getCall(tenantId: string, callId: string): Promise<CallDetail | null> {
  if (!/^[0-9a-f-]{36}$/.test(callId)) return null;
  const supabase = await createClient();
  const { data: r, error } = await supabase
    .from("calls")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("id", callId)
    .maybeSingle();
  if (error) throw new Error("call_lookup_failed");
  if (!r) return null;

  const { data: turns, error: turnsError } = await supabase
    .from("transcript_turns")
    .select("seq, speaker, started_at, text")
    .eq("tenant_id", tenantId)
    .eq("call_id", callId)
    .order("seq");
  if (turnsError) throw new Error("transcript_lookup_failed");

  let audioUrl: string | null = null;
  if (r.recording_state === "available" && r.audio_object_key && r.consent_state !== "refused") {
    // Signed with the USER's client: storage RLS re-checks membership. Short-lived by design.
    const { data: signed } = await supabase.storage.from("recordings").createSignedUrl(r.audio_object_key, SIGNED_URL_SECONDS);
    audioUrl = signed?.signedUrl ?? null;
  }

  let customer: CallDetail["customer"] = null;
  if (r.contact_id) {
    const { data: c, error: contactError } = await supabase
      .from("contacts")
      .select("id, name, phone_e164")
      .eq("tenant_id", tenantId)
      .eq("id", r.contact_id)
      .maybeSingle();
    if (contactError) throw new Error("call_customer_lookup_failed");
    if (c) customer = { id: c.id, name: c.name, phoneE164: c.phone_e164 };
  }
  const callback = (await callbackRequests(supabase, tenantId, [r.id])).get(r.id);

  return {
    id: r.id,
    callerE164: r.caller_e164,
    callerWithheld: r.caller_withheld,
    startedAt: r.started_at,
    sortAt: r.sort_at,
    durationSeconds: r.duration_seconds,
    status: r.status,
    disposition: r.disposition,
    followUpStatus: r.follow_up_status,
    urgency: r.urgency,
    summary: shownSummary(r.summary, r.consent_state === "refused", callback),
    endedAt: r.ended_at,
    endedBy: r.ended_by,
    dialedE164: r.dialed_e164,
    transferredToE164: r.transferred_to_e164,
    consentState: r.consent_state,
    recordingState: r.recording_state,
    hasFullSnapshot: r.has_full_snapshot,
    turns: (turns ?? []).map((t) => ({ seq: t.seq, speaker: t.speaker, startedAt: t.started_at, text: t.text })),
    audioUrl,
    customer,
    callback: callback ?? null,
  };
}

export type TodayTab = "needs" | "handled" | "all";
export const TODAY_LIMIT = 50;
/** Most rows the caller count looks at (the API returns at most 1000 anyway). */
const NEEDS_SCAN_LIMIT = 1000;

export interface TodayData {
  /** Calls that need a person. */
  needsCount: number;
  /** Callers behind those calls: one per number, withheld calls one each. This is what the headline says. */
  needsCallers: number;
  answered7d: number;
  items: CallListItem[];
  truncated: boolean;
  searching: boolean;
  /** The business has at least one call, whether or not a list here shows it. */
  anyCalls: boolean;
}

/** The Today queue. A number search (3+ digits) ignores the tab and spans all calls. */
export async function getToday(tenantId: string, opts: { tab: TodayTab; q?: string }): Promise<TodayData> {
  return queryToday(await createClient(), tenantId, opts);
}

/** getToday with the client and the clock injected, so it can be tested under a member session. */
export async function queryToday(
  supabase: SupabaseClient,
  tenantId: string,
  opts: { tab: TodayTab; q?: string; now?: number },
): Promise<TodayData> {
  const since = new Date((opts.now ?? Date.now()) - 7 * 24 * 3600 * 1000).toISOString();
  const digits = (opts.q ?? "").replace(/\D/g, "").slice(0, 15);
  const searching = digits.length >= 3;

  // Every row of the needs tab still needs a person, so urgent calls first ("urgent" sorts after "normal") keeps an emergency inside the 50 shown.
  const needsTab = !searching && opts.tab === "needs";
  let list = supabase.from("calls").select(LIST_COLUMNS).eq("tenant_id", tenantId);
  if (needsTab) list = list.order("urgency", { ascending: false });
  list = list.order("sort_at", { ascending: false }).order("id", { ascending: false }).limit(TODAY_LIMIT + 1);
  if (searching) {
    list = list.like("caller_e164", `%${digits}%`);
  } else if (opts.tab === "needs") {
    list = list.or(needsOwnerFilter(opts.now));
  } else if (opts.tab === "handled") {
    list = list.or(HANDLED_FILTER).gte("sort_at", since);
  }

  const [needs, answered, rows, any] = await Promise.all([
    supabase
      .from("calls")
      .select("id, caller_e164, caller_withheld", { count: "exact" })
      .eq("tenant_id", tenantId)
      .or(needsOwnerFilter(opts.now))
      .limit(NEEDS_SCAN_LIMIT),
    onlyAnswered(supabase.from("calls").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId)).gte("sort_at", since),
    list,
    supabase.from("calls").select("id").eq("tenant_id", tenantId).limit(1),
  ]);
  if (needs.error || answered.error || rows.error || any.error) throw new Error("today_failed");
  const data = rows.data ?? [];
  const needRows = (needs.data ?? []).map((r) => ({ id: r.id as string, callerE164: r.caller_e164 as string | null, callerWithheld: r.caller_withheld as boolean }));
  const needsCount = needs.count ?? needRows.length;
  const shown = data.slice(0, TODAY_LIMIT);
  // A failed name or call-back read must not take Today down: the cards fall back to the number.
  const [names, callbacks] = await Promise.all([
    customerNames(supabase, tenantId, shown).catch((e: unknown) => {
      console.error("today_customer_names_failed", e instanceof Error ? e.message : "unknown"); // the error code only, no caller data
      return new Map<string, string | null>();
    }),
    callbackRequests(supabase, tenantId, shown.map((r) => r.id as string)),
  ]);
  return {
    needsCount,
    // Past the scan limit the rows seen are all we can group; the calls we did not see count one caller each.
    needsCallers: countCallers(needRows) + Math.max(0, needsCount - needRows.length),
    answered7d: answered.count ?? 0,
    items: shown.map((r) => ({ ...withReason(toListItem(r), callbacks.get(r.id)), customerName: (r.contact_id && names.get(r.contact_id)) || null, callback: callbacks.get(r.id) ?? null })),
    truncated: data.length > TODAY_LIMIT,
    searching,
    anyCalls: (any.data?.length ?? 0) > 0,
  };
}

// ---------------------------------------------------------------- CSV export

/** Most rows one export holds. The dialog promises "up to 5,000"; the route sets X-Export-Truncated and the dialog says so when it was cut. */
export const CALLS_EXPORT_CAP = 5000;
/** Rows per request: under the API's own 1000-row limit, so a page never looks short by mistake. */
const EXPORT_PAGE_SIZE = 500;

export interface CallsExport {
  items: CallListItem[];
  /** True when more calls matched than the cap allowed. */
  truncated: boolean;
}

/** The current list filters, read page after page (newest first) up to the cap. The same filter code as the list. */
export async function listCallsForExport(tenantId: string, filters: Omit<CallFilters, "cursor">, cap = CALLS_EXPORT_CAP): Promise<CallsExport> {
  return queryCallsForExport(await createClient(), tenantId, filters, cap);
}

export async function queryCallsForExport(
  supabase: SupabaseClient,
  tenantId: string,
  filters: Omit<CallFilters, "cursor">,
  cap = CALLS_EXPORT_CAP,
  pageSize = EXPORT_PAGE_SIZE,
): Promise<CallsExport> {
  // One clock reading for every page, so a call cannot slide out of the window between two pages.
  const pinned = { ...filters, now: filters.now ?? Date.now() };
  const items: CallListItem[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page: CallListPage = await fetchCallsPage(supabase, tenantId, { ...pinned, cursor }, Math.min(pageSize, cap - items.length));
    items.push(...page.items);
    if (!page.nextCursor) return { items, truncated: false };
    if (items.length >= cap) return { items, truncated: true };
    cursor = page.nextCursor;
  }
}

// ---------------------------------------------------------------- Last 7 days strip

export interface Last7 {
  /** Calls answered (finished, not spam). The list `/calls?since=7d` has exactly this many rows. */
  answered: number;
  /** Calls that need the owner, in the window. `/calls?outcome=needs&since=7d`. */
  needsYou: number;
  /** Calls that are done (handled), in the window. `/calls?outcome=done&since=7d`. */
  done: number;
  /** Jobs (leads) made from a call in the window. No list has this filter, so no link. */
  jobs: number;
  /** Visits the receptionist booked (ever confirmed, whatever became of them) in the window: public.visits_booked, the pilot review's rule. No list has this filter, so no link. */
  visits: number;
  /** The clock reading every count used (milliseconds). */
  now: number;
}

export async function loadLast7(tenantId: string, now?: number): Promise<Last7> {
  return queryLast7(await createClient(), tenantId, now);
}

/**
 * The strip: five exact counts over the same window, from the same filter constants the lists use (needsOwnerFilter(),
 * HANDLED_FILTER and `onlyAnswered`). There is no second copy of the triage rule in SQL. RLS scopes every read.
 */
export async function queryLast7(supabase: SupabaseClient, tenantId: string, now: number = Date.now()): Promise<Last7> {
  const since = sinceCutoff(now);
  const head = (table: string) => supabase.from(table).select("id", { count: "exact", head: true }).eq("tenant_id", tenantId);
  const [answeredRes, needsRes, doneRes, jobsRes, visitsRes] = await Promise.all([
    onlyAnswered(head("calls")).gte("sort_at", since),
    head("calls").or(needsOwnerFilter(now)).gte("sort_at", since),
    head("calls").or(HANDLED_FILTER).gte("sort_at", since),
    head("leads").not("source_call_id", "is", null).gte("created_at", since),
    supabase.rpc("visits_booked", { p_tenant_id: tenantId, p_from: since, p_to: new Date(now).toISOString() }),
  ]);
  for (const r of [answeredRes, needsRes, doneRes, jobsRes, visitsRes]) if (r.error) throw new Error("last7_failed");
  return {
    answered: answeredRes.count ?? 0,
    needsYou: needsRes.count ?? 0,
    done: doneRes.count ?? 0,
    jobs: jobsRes.count ?? 0,
    visits: Number(visitsRes.data ?? 0),
    now,
  };
}
