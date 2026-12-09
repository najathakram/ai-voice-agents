import "server-only";
import { createClient } from "@/lib/supabase/server";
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

export interface CallFilters {
  followUp?: "needs_action";
  q?: string;
  cursor?: string | null;
}

/** RLS-scoped list. tenantId narrows to the ACTIVE tenant among the user's memberships. */
export async function listCalls(tenantId: string, filters: CallFilters): Promise<CallListPage> {
  const supabase = await createClient();
  let query = supabase
    .from("calls")
    .select("id, caller_e164, caller_withheld, started_at, sort_at, duration_seconds, status, disposition, follow_up_status, summary")
    .eq("tenant_id", tenantId)
    .order("sort_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(CALL_PAGE_SIZE + 1);

  if (filters.followUp === "needs_action") query = query.eq("follow_up_status", "needs_action");
  const digits = (filters.q ?? "").replace(/\D/g, "").slice(0, 15);
  if (digits.length >= 3) query = query.like("caller_e164", `%${digits}%`);
  const cursor = decodeCursor(filters.cursor);
  if (cursor) query = query.or(`sort_at.lt.${cursor.s},and(sort_at.eq.${cursor.s},id.lt.${cursor.i})`);

  const { data, error } = await query;
  if (error) throw new Error("calls_list_failed");
  const rows = data ?? [];
  const page = rows.slice(0, CALL_PAGE_SIZE);
  const last = page.at(-1);
  return {
    items: page.map((r) => ({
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
    })),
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
    const { data: signed } = await supabase.storage.from("recordings").createSignedUrl(r.audio_object_key, 300);
    audioUrl = signed?.signedUrl ?? null;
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
  };
}

export interface OverviewStats {
  handled7d: number;
  needsFollowUp: number;
  recent: CallListItem[];
}

/** "Calls handled" = completed AI conversation records in the last 7 days (docs/24 metric). */
export async function getOverview(tenantId: string): Promise<OverviewStats> {
  const supabase = await createClient();
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const [handled, followUp, recent] = await Promise.all([
    supabase.from("calls").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("status", "completed").gte("sort_at", since),
    supabase.from("calls").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("follow_up_status", "needs_action"),
    listCalls(tenantId, {}),
  ]);
  if (handled.error || followUp.error) throw new Error("overview_failed");
  return { handled7d: handled.count ?? 0, needsFollowUp: followUp.count ?? 0, recent: recent.items.slice(0, 5) };
}
