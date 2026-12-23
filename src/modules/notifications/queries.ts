import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CallAlertReason, NotificationKind, SubjectType, TextProgress, UrgentReasonCode } from "./present";
import { callAlertReason, showsCallBack } from "./present";
import { isNotificationKind } from "./types";

/**
 * Reads for the bell, the Alerts page and Settings. Every read goes through the signed-in client, so RLS decides:
 * a person sees only their own notifications, deliveries and phone; only owners and managers see caller texts.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PAGE_LIMIT = 100;
export const TROUBLE_LIMIT = 20;
const TROUBLE_DAYS = 14;

export interface NotificationItem {
  id: string;
  kind: NotificationKind;
  subjectType: SubjectType;
  subjectId: string | null;
  urgent: boolean;
  reason: UrgentReasonCode | null;
  /** Call alerts only: why the call needs you, read from the call itself. Null keeps the general words. */
  callReason: CallAlertReason | null;
  occurrences: number;
  /** A new job's customer, and a visit's start: where the alert opens. Null when the row is gone or not readable. */
  contactId: string | null;
  visitAt: string | null;
  /** The number to call back. Filled for owners and managers only, and only on kinds that say to call. */
  phoneE164: string | null;
  read: boolean;
  createdAt: string;
}

interface NoteRow {
  id: string;
  event_id: string;
  read_at: string | null;
  created_at: string;
}
interface EventRow {
  id: string;
  kind: string;
  subject_type: string;
  subject_id: string | null;
  urgent: boolean;
  reason: string | null;
  occurrences: number;
  phone_e164: string | null;
}

/** Why each call alert was raised, by call id. One batched read, only when a call alert is on the page. A failed read keeps the general words. */
async function readCallReasons(client: SupabaseClient, tenantId: string, events: { kind: string; subject_type: string; subject_id: string | null }[]): Promise<Map<string, CallAlertReason | null>> {
  const callIds = [...new Set(events.filter((e) => e.kind === "call_needs_you" && e.subject_type === "call" && e.subject_id).map((e) => e.subject_id as string))];
  const reasons = new Map<string, CallAlertReason | null>();
  if (callIds.length === 0) return reasons;
  const calls = await client.from("calls").select("id, status, disposition, follow_up_status").eq("tenant_id", tenantId).in("id", callIds);
  for (const c of (calls.error ? [] : calls.data ?? []) as { id: string; status: string; disposition: string; follow_up_status: string }[]) {
    reasons.set(c.id, callAlertReason({ status: c.status, disposition: c.disposition, followUpStatus: c.follow_up_status }));
  }
  return reasons;
}

async function withEvents(client: SupabaseClient, tenantId: string, notes: NoteRow[], lead: boolean): Promise<NotificationItem[]> {
  if (notes.length === 0) return [];
  const ids = [...new Set(notes.map((n) => n.event_id))];
  const { data, error } = await client
    .from("notification_events")
    .select("id, kind, subject_type, subject_id, urgent, reason, occurrences, phone_e164")
    .eq("tenant_id", tenantId)
    .in("id", ids);
  if (error) throw new Error("notification events lookup failed");
  const byId = new Map((data as EventRow[] | null ?? []).map((e) => [e.id, e]));
  const callReasons = await readCallReasons(client, tenantId, [...byId.values()]);
  // The same kind of batched read for the job and visit alerts: a failed read keeps the list pages as the link.
  const idsOf = (type: string) => [...new Set([...byId.values()].filter((e) => e.subject_type === type && e.subject_id).map((e) => e.subject_id as string))];
  const contactOf = new Map<string, string>();
  const visitAt = new Map<string, string>();
  const [leads, visits] = await Promise.all([
    idsOf("lead").length ? client.from("leads").select("id, contact_id").eq("tenant_id", tenantId).in("id", idsOf("lead")) : null,
    idsOf("appointment").length ? client.from("appointments").select("id, starts_at").eq("tenant_id", tenantId).in("id", idsOf("appointment")) : null,
  ]);
  for (const l of (leads?.error ? [] : leads?.data ?? []) as { id: string; contact_id: string }[]) contactOf.set(l.id, l.contact_id);
  for (const a of (visits?.error ? [] : visits?.data ?? []) as { id: string; starts_at: string }[]) visitAt.set(a.id, a.starts_at);
  const items: NotificationItem[] = [];
  for (const n of notes) {
    const e = byId.get(n.event_id);
    // A kind this build does not know is skipped rather than shown as a blank row.
    if (!e || !isNotificationKind(e.kind)) continue;
    items.push({
      id: n.id,
      kind: e.kind,
      subjectType: e.subject_type as SubjectType,
      subjectId: e.subject_id,
      urgent: e.urgent,
      reason: (e.reason as UrgentReasonCode | null) ?? null,
      callReason: (e.subject_id && callReasons.get(e.subject_id)) || null,
      occurrences: e.occurrences,
      contactId: (e.subject_type === "lead" && e.subject_id && contactOf.get(e.subject_id)) || null,
      visitAt: (e.subject_type === "appointment" && e.subject_id && visitAt.get(e.subject_id)) || null,
      phoneE164: lead && showsCallBack(e.kind, e.phone_e164) ? e.phone_e164 : null,
      read: n.read_at !== null,
      createdAt: n.created_at,
    });
  }
  return items;
}

/** The unread count (not dismissed) and the latest rows for the bell. */
export async function bellData(client: SupabaseClient, tenantId: string, userId: string, lead: boolean, limit = 10): Promise<{ unread: number; items: NotificationItem[] }> {
  const [count, list] = await Promise.all([
    client
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .eq("user_id", userId)
      .is("read_at", null)
      .is("dismissed_at", null),
    client
      .from("notifications")
      .select("id, event_id, read_at, created_at")
      .eq("tenant_id", tenantId)
      .eq("user_id", userId)
      .is("dismissed_at", null)
      .order("created_at", { ascending: false })
      .limit(limit),
  ]);
  if (count.error || list.error) throw new Error("notification lookup failed");
  return { unread: count.count ?? 0, items: await withEvents(client, tenantId, (list.data ?? []) as NoteRow[], lead) };
}

export interface NotificationPage {
  items: NotificationItem[];
  truncated: boolean;
}

/** The Alerts page: everything not dismissed, or only the unread. Newest first. */
export async function listNotifications(client: SupabaseClient, tenantId: string, userId: string, opts: { unreadOnly: boolean; lead: boolean }): Promise<NotificationPage> {
  let q = client
    .from("notifications")
    .select("id, event_id, read_at, created_at")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId)
    .is("dismissed_at", null);
  if (opts.unreadOnly) q = q.is("read_at", null);
  const { data, error } = await q.order("created_at", { ascending: false }).limit(PAGE_LIMIT + 1);
  if (error) throw new Error("notification lookup failed");
  const rows = (data ?? []) as NoteRow[];
  return { items: await withEvents(client, tenantId, rows.slice(0, PAGE_LIMIT), opts.lead), truncated: rows.length > PAGE_LIMIT };
}

export interface TroubleRow {
  id: string;
  /** "mine" is an owner alert (Try again may apply); "customer" is a caller text (never Try again). */
  source: "mine" | "customer";
  channel: "email" | "sms";
  status: TextProgress;
  skipReason: string | null;
  kind: NotificationKind | null;
  reason: UrgentReasonCode | null;
  callReason: CallAlertReason | null;
  /** Caller texts: the call it was about and the number to call (owners and managers only). */
  callId: string | null;
  phoneE164: string | null;
  createdAt: string;
  /** The alert's own time (an email's age limit is held to it); the delivery's when the alert is unknown, and for caller texts. */
  alertCreatedAt: string;
}

const TROUBLE_STATUSES = ["failed", "undelivered", "unknown"];

/** "Could not deliver": the person's own alerts that did not arrive, and caller texts that did not go. Lead roles only. */
export async function listCouldNotDeliver(client: SupabaseClient, tenantId: string, userId: string): Promise<TroubleRow[]> {
  const since = new Date(Date.now() - TROUBLE_DAYS * 86_400_000).toISOString();
  const [mine, theirs] = await Promise.all([
    client
      .from("notification_deliveries")
      .select("id, notification_id, channel, status, skip_reason, created_at")
      .eq("tenant_id", tenantId)
      .eq("user_id", userId)
      .eq("kind", "alert")
      // Push is invisible here: a phone that could not be reached is not something the person can act on (P61).
      .in("channel", ["email", "sms"])
      .in("status", TROUBLE_STATUSES)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(TROUBLE_LIMIT),
    client
      .from("caller_texts")
      .select("id, status, skip_reason, call_id, to_e164, created_at")
      .eq("tenant_id", tenantId)
      .in("status", [...TROUBLE_STATUSES, "skipped"])
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(TROUBLE_LIMIT),
  ]);
  if (mine.error || theirs.error) throw new Error("delivery lookup failed");

  const noteIds = [...new Set((mine.data ?? []).map((d) => d.notification_id as string).filter((x) => UUID.test(x)))];
  const kindByNote = new Map<string, { kind: NotificationKind; reason: UrgentReasonCode | null; callReason: CallAlertReason | null; createdAt: string }>();
  if (noteIds.length > 0) {
    const { data: notes, error: noteError } = await client.from("notifications").select("id, event_id, created_at").eq("tenant_id", tenantId).in("id", noteIds);
    if (noteError) throw new Error("notification lookup failed");
    const eventIds = [...new Set((notes ?? []).map((n) => n.event_id as string))];
    const { data: events, error: eventError } = eventIds.length
      ? await client.from("notification_events").select("id, kind, reason, subject_type, subject_id").eq("tenant_id", tenantId).in("id", eventIds)
      : { data: [] as { id: string; kind: string; reason: string | null; subject_type: string; subject_id: string | null }[], error: null };
    if (eventError) throw new Error("notification lookup failed");
    const eventById = new Map((events ?? []).map((e) => [e.id as string, e]));
    const callReasons = await readCallReasons(client, tenantId, (events ?? []) as { kind: string; subject_type: string; subject_id: string | null }[]);
    for (const n of notes ?? []) {
      const e = eventById.get(n.event_id as string);
      if (e && isNotificationKind(e.kind as string)) kindByNote.set(n.id as string, { kind: e.kind as NotificationKind, reason: (e.reason as UrgentReasonCode | null) ?? null, callReason: callReasons.get(e.subject_id as string) ?? null, createdAt: n.created_at as string });
    }
  }

  const rows: TroubleRow[] = [];
  for (const d of mine.data ?? []) {
    const k = kindByNote.get(d.notification_id as string);
    rows.push({
      id: d.id as string,
      source: "mine",
      channel: d.channel as "email" | "sms",
      status: d.status as TextProgress,
      skipReason: (d.skip_reason as string | null) ?? null,
      kind: k?.kind ?? null,
      reason: k?.reason ?? null,
      callReason: k?.callReason ?? null,
      callId: null,
      phoneE164: null,
      createdAt: d.created_at as string,
      alertCreatedAt: k?.createdAt ?? (d.created_at as string),
    });
  }
  for (const t of theirs.data ?? []) {
    // A skipped caller text is only trouble when someone promised it: the database raises caller_text_not_sent for that.
    if (t.status === "skipped" && t.skip_reason === "superseded") continue;
    rows.push({
      id: t.id as string,
      source: "customer",
      channel: "sms",
      status: t.status as TextProgress,
      skipReason: (t.skip_reason as string | null) ?? null,
      kind: null,
      reason: null,
      callReason: null,
      callId: (t.call_id as string | null) ?? null,
      phoneE164: (t.to_e164 as string | null) ?? null,
      createdAt: t.created_at as string,
      alertCreatedAt: t.created_at as string,
    });
  }
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, TROUBLE_LIMIT);
}

export interface EffectivePref {
  kind: NotificationKind;
  email: boolean;
  sms: boolean;
}

export async function effectivePrefs(client: SupabaseClient, tenantId: string): Promise<EffectivePref[]> {
  const { data, error } = await client.rpc("notification_prefs_effective", { p_tenant_id: tenantId });
  if (error) throw new Error("preferences lookup failed");
  return ((data ?? []) as { kind: string; email: boolean; sms: boolean }[])
    .filter((r) => isNotificationKind(r.kind))
    .map((r) => ({ kind: r.kind as NotificationKind, email: Boolean(r.email), sms: Boolean(r.sms) }));
}

export interface MemberPhone {
  phoneE164: string;
  state: "unverified" | "verified" | "stopped";
  /** When the last code was sent is not readable by clients; the code expiry is, and a code lives 10 minutes. */
  codeExpiresAt: string | null;
}

export async function memberPhone(client: SupabaseClient, tenantId: string, userId: string): Promise<MemberPhone | null> {
  const { data, error } = await client
    .from("member_text_phones")
    .select("phone_e164, state, code_expires_at")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("phone lookup failed");
  return data ? { phoneE164: data.phone_e164 as string, state: data.state as MemberPhone["state"], codeExpiresAt: (data.code_expires_at as string | null) ?? null } : null;
}

/** The platform sender's state (owner alerts and codes go out from it). Anything missing reads as not set up. */
export async function platformSenderState(client: SupabaseClient): Promise<string> {
  const { data, error } = await client.from("text_senders").select("state").eq("scope", "platform").maybeSingle();
  if (error) throw new Error("sender lookup failed");
  return (data?.state as string | undefined) ?? "not_set_up";
}

export interface CallTextRow {
  status: TextProgress;
  skipReason: string | null;
}

/** The newest caller text for one call. Staff get nothing (RLS), which hides the line from them. */
export async function callTextFor(client: SupabaseClient, tenantId: string, callId: string): Promise<CallTextRow | null> {
  if (!UUID.test(callId)) return null;
  const { data, error } = await client
    .from("caller_texts")
    .select("status, skip_reason, created_at")
    .eq("tenant_id", tenantId)
    .eq("call_id", callId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !data) return null;
  return { status: data.status as TextProgress, skipReason: (data.skip_reason as string | null) ?? null };
}
