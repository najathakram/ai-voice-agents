import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { countCallers } from "./group";
import type { OutcomeFilter } from "./outcome-filter";
import { SIGNED_URL_SECONDS } from "./recording";
import { parseCallSearch } from "./search";
import { HANDLED_FILTER, NEEDS_OWNER_FILTER } from "./triage";
import type { CallDisposition, CallStatus, FollowUpStatus, Speaker } from "./types";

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
  summary: string | null;
  hasFullSnapshot: boolean;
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

const LIST_COLUMNS = "id, caller_e164, caller_withheld, started_at, sort_at, duration_seconds, status, disposition, follow_up_status, summary, has_full_snapshot";

interface ListRow {
  id: string;
  caller_e164: string | null;
  caller_withheld: boolean;
  started_at: string | null;
  sort_at: string;
  duration_seconds: number | null;
  status: string;
  disposition: string;
  follow_up_status: string;
  summary: string | null;
  has_full_snapshot: boolean;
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
    summary: r.summary,
    hasFullSnapshot: r.has_full_snapshot,
  };
}

export interface CallFilters {
  /** Calls that need the owner (the older way to ask; the same as outcome "needs"). */
  needs?: boolean;
  /** One outcome chip. "needs" is the triage rule; any other value is one disposition. */
  outcome?: OutcomeFilter;
  q?: string;
  cursor?: string | null;
}

/** RLS-scoped list. tenantId narrows to the ACTIVE tenant among the user's memberships. */
export async function listCalls(tenantId: string, filters: CallFilters): Promise<CallListPage> {
  const supabase = await createClient();
  let query = supabase
    .from("calls")
    .select(LIST_COLUMNS)
    .eq("tenant_id", tenantId)
    .order("sort_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(CALL_PAGE_SIZE + 1);

  const outcome = filters.outcome ?? (filters.needs ? "needs" : "all");
  if (outcome === "needs") query = query.or(NEEDS_OWNER_FILTER);
  else if (outcome !== "all") query = query.eq("disposition", outcome);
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
  const page = rows.slice(0, CALL_PAGE_SIZE);
  const last = page.at(-1);
  return {
    items: page.map(toListItem),
    nextCursor: rows.length > CALL_PAGE_SIZE && last ? encodeCursor({ s: last.sort_at, i: last.id }) : null,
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
    summary: r.summary,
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

  let list = supabase
    .from("calls")
    .select(LIST_COLUMNS)
    .eq("tenant_id", tenantId)
    .order("sort_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(TODAY_LIMIT + 1);
  if (searching) {
    list = list.like("caller_e164", `%${digits}%`);
  } else if (opts.tab === "needs") {
    list = list.or(NEEDS_OWNER_FILTER);
  } else if (opts.tab === "handled") {
    list = list.or(HANDLED_FILTER).gte("sort_at", since);
  }

  const [needs, answered, rows] = await Promise.all([
    supabase
      .from("calls")
      .select("id, caller_e164, caller_withheld", { count: "exact" })
      .eq("tenant_id", tenantId)
      .or(NEEDS_OWNER_FILTER)
      .limit(NEEDS_SCAN_LIMIT),
    supabase.from("calls").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("status", "completed").neq("disposition", "spam").gte("sort_at", since),
    list,
  ]);
  if (needs.error || answered.error || rows.error) throw new Error("today_failed");
  const data = rows.data ?? [];
  const needRows = (needs.data ?? []).map((r) => ({ id: r.id as string, callerE164: r.caller_e164 as string | null, callerWithheld: r.caller_withheld as boolean }));
  const needsCount = needs.count ?? needRows.length;
  return {
    needsCount,
    // Past the scan limit the rows seen are all we can group; the calls we did not see count one caller each.
    needsCallers: countCallers(needRows) + Math.max(0, needsCount - needRows.length),
    answered7d: answered.count ?? 0,
    items: data.slice(0, TODAY_LIMIT).map(toListItem),
    truncated: data.length > TODAY_LIMIT,
    searching,
  };
}
