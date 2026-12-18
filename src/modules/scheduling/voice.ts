import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Temporal } from "temporal-polyfill";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { confirmVoiceVisit, holdVoiceVisit, type VisitResult } from "./book";
import { type CalendarResolver, sameInstant } from "./provider";
import { loadSetup, slotInputFor, tenantZone } from "./queries";
import { computeSlots, nextFreeSlotsReport } from "./slots";

/**
 * Voice booking (Q45, docs/adr/ADR-q45-voice-booking.md): what the receptionist may offer and book during a call. No framework
 * imports; the dependencies are injected so the tests drive it with the fake calendar. Wording lives in the routes.
 *
 * The caller's model never chooses a person, a visit type or a time: the offer is computed here and stored by the tool wrapper
 * (`tool_calls.result`); a booking is accepted only for a start that appears in an offer made on this same call in the last
 * 30 minutes, and the visit type is the one that offer carried. A visit counts as booked only when the database says
 * `confirmed` (the calendar write is recorded, or there is no calendar at all).
 */

export interface VoiceDeps {
  service: SupabaseClient;
  /** Free/busy reads before any write: a short per-call budget (the request is waiting on a caller). */
  read: CalendarResolver;
  /** The calendar write after the hold: the engine's own budget; it may finish after the answer has gone. */
  write: CalendarResolver;
  now?: () => Date;
}

const OFFER_COUNT = 3;
const OFFER_DAYS = 14;
/** A start must have been offered this recently on this call. */
export const OFFER_FRESH_MS = 30 * 60_000;
const MIN = 60_000;

type Json = Record<string, unknown>;

export type Offer =
  | { ok: true; visitTypeId: string; timeZone: string; starts: string[] }
  | { ok: false; reason: "which_visit"; names: string[] }
  | { ok: false; reason: "no_slots" | "calendar_unavailable" | "unavailable" };

/** The first instant to offer from: the start of `dateFrom` (a business-local day), never earlier than now. */
function offerFrom(dateFrom: string | null, zone: string, now: Date): Date {
  if (dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
    try {
      const start = Temporal.PlainDate.from(dateFrom).toZonedDateTime(zone).epochMilliseconds;
      if (start > now.getTime()) return new Date(start);
    } catch {
      // Not a real date: offer from now.
    }
  }
  return now;
}

/** Up to three open starts within two weeks, lead time applied, one entry per start (not per person). */
export async function offerSlots(deps: VoiceDeps, tenantId: string, input: { visitType: string | null; dateFrom: string | null }): Promise<Offer> {
  const now = (deps.now ?? (() => new Date()))();
  try {
    const setup = await loadSetup(deps.service, tenantId);
    const types = setup.types.filter((t) => t.active);
    if (types.length === 0) return { ok: false, reason: "unavailable" };
    const wanted = input.visitType?.trim().toLowerCase();
    const type = types.length === 1 ? types[0] : types.find((t) => t.name.trim().toLowerCase() === wanted);
    if (!type) return { ok: false, reason: "which_visit", names: types.map((t) => t.name) };

    const zone = await tenantZone(deps.service, tenantId);
    const from = offerFrom(input.dateFrom, zone, now);
    const to = new Date(from.getTime() + OFFER_DAYS * 24 * 60 * MIN);
    const slotInput = await slotInputFor(deps.service, deps.read, tenantId, { appointmentTypeId: type.id, from: from.toISOString(), to: to.toISOString(), applyLeadTime: true, now }, setup);
    // Times from our own records alone are never offered when someone's calendar could not be read.
    if (slotInput.externalUnavailable) return { ok: false, reason: "calendar_unavailable" };
    const report = nextFreeSlotsReport(slotInput, OFFER_COUNT * Math.max(slotInput.staff.length, 1));
    const starts = [...new Set(report.slots.map((s) => s.start))].slice(0, OFFER_COUNT);
    return starts.length === 0 ? { ok: false, reason: "no_slots" } : { ok: true, visitTypeId: type.id, timeZone: zone, starts };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

export interface BookRequest {
  tenantId: string;
  conversationId: string;
  /** The start the model passed back. It must equal an offered one. */
  start: string;
  callerName: string;
  /** Caller id as E.164; null when withheld. It alone decides which customer the job belongs to. */
  callerE164: string | null;
  /** The number the caller said, E.164: stored as the callback only; it fills in when the caller id is withheld. */
  callbackE164: string | null;
  siteAddress: string | null;
  notes: string | null;
}

export type Booking =
  | { kind: "booked"; start: string; timeZone: string }
  | { kind: "pending"; start: string; timeZone: string }
  | { kind: "refused"; reason: "not_offered" | "slot_taken" | "already_booked" | "calendar_unavailable" | "unavailable" }
  | { kind: "error" };

/** The offer on this call that carried `start`: its visit type. Null when no offer in the last 30 minutes had it. */
async function offeredType(deps: VoiceDeps, req: BookRequest, now: Date): Promise<{ visitTypeId: string } | null | "error"> {
  const { data, error } = await deps.service
    .from("tool_calls")
    .select("result")
    .eq("tenant_id", req.tenantId)
    .eq("provider_conversation_id", req.conversationId)
    .eq("tool", "check_availability")
    .eq("status", "ok")
    .gte("completed_at", new Date(now.getTime() - OFFER_FRESH_MS).toISOString())
    .order("completed_at", { ascending: false })
    .limit(10);
  if (error) return "error";
  for (const row of (data ?? []) as { result: Json | null }[]) {
    const d = row.result?.data as Json | null | undefined;
    const slots = Array.isArray(d?.slots) ? (d.slots as Json[]) : [];
    if (typeof d?.visit_type_id === "string" && slots.some((s) => typeof s.start === "string" && sameInstant(s.start, req.start))) return { visitTypeId: d.visit_type_id };
  }
  return null;
}

/** One hold key per call, type and start: a retry lands on the same visit. */
function holdKey(req: BookRequest, visitTypeId: string, startIso: string): string {
  return `v1:${createHash("sha256").update([req.tenantId, req.conversationId, visitTypeId, startIso].join("|")).digest("hex")}`;
}

/** A hold is refused when the time is no longer good: taken, too soon, outside the hours. */
const TIME_GONE = new Set(["slot_taken", "too_soon", "in_past", "outside_hours", "closed_day", "too_far", "staff_unavailable"]);

export async function bookOffered(deps: VoiceDeps, req: BookRequest): Promise<Booking> {
  const now = (deps.now ?? (() => new Date()))();
  const offered = await offeredType(deps, req, now);
  if (offered === "error") return { kind: "error" };
  if (offered === null) return { kind: "refused", reason: "not_offered" };
  const startIso = new Date(Date.parse(req.start)).toISOString();
  // The job comes first, before any wait on a calendar: whatever happens next, the call has a customer and a callback path.
  const lead = await deps.service.rpc(SERVICE_RPC.leadUpsertForConversation, {
    p_tenant_id: req.tenantId,
    p_conversation_id: req.conversationId,
    p_caller_e164: req.callerE164,
    p_fields: { name: req.callerName, ...(req.callbackE164 ? { callback_e164: req.callbackE164 } : {}), ...(req.siteAddress ? { site_address: req.siteAddress } : {}) },
  });
  if (lead.error || typeof lead.data !== "string") return { kind: "error" };
  const key = holdKey(req, offered.visitTypeId, startIso);
  const zone = await tenantZone(deps.service, req.tenantId).catch(() => null);
  if (!zone) return { kind: "error" };

  // Layer 2 (ADR 6): a visit already made for this call, type and start goes straight to confirm; it blocks its own time, so no recheck.
  const known = await deps.service.from("appointments").select("id").eq("tenant_id", req.tenantId).eq("idempotency_key", key).maybeSingle();
  if (known.error) return { kind: "error" };
  let visitId = (known.data as { id: string } | null)?.id ?? null;

  if (!visitId) {
    // A fresh look: our visits, the hours and every calendar, now. The person is chosen here, never by the model.
    let staffId: string | undefined;
    try {
      const input = await slotInputFor(deps.service, deps.read, req.tenantId, {
        appointmentTypeId: offered.visitTypeId,
        from: startIso,
        to: new Date(Date.parse(startIso) + MIN).toISOString(),
        applyLeadTime: true,
        now,
      });
      if (input.externalUnavailable) return { kind: "refused", reason: "calendar_unavailable" };
      const free = computeSlots(input);
      staffId = input.staff.find((id) => free[id]?.includes(startIso));
    } catch {
      return { kind: "refused", reason: "unavailable" };
    }
    if (!staffId) return { kind: "refused", reason: "slot_taken" };

    const held = await holdVoiceVisit(deps, {
      tenantId: req.tenantId,
      conversationId: req.conversationId,
      staffId,
      appointmentTypeId: offered.visitTypeId,
      startsAt: startIso,
      leadId: lead.data,
      siteAddress: req.siteAddress,
      notes: req.notes,
      idempotencyKey: key,
    });
    if (!held.ok) {
      if (held.code === "already_booked") return alreadyOnThisCall(deps, req, startIso, zone);
      if (TIME_GONE.has(held.code)) return { kind: "refused", reason: "slot_taken" };
      return { kind: "error" };
    }
    visitId = held.id;
  }

  return say(startIso, zone, await confirmedOrWaiting(deps, req, visitId));
}

/**
 * The call already has a live visit. "Already booked" is true only when that visit is confirmed; a held, pending or
 * reconciliation visit is a request that is not confirmed yet, so the caller hears the pending words (never "booked").
 */
async function alreadyOnThisCall(deps: VoiceDeps, req: BookRequest, start: string, timeZone: string): Promise<Booking> {
  const live = await deps.service
    .from("appointments")
    .select("status")
    .eq("tenant_id", req.tenantId)
    .eq("source_conversation_id", req.conversationId)
    .in("status", ["held", "pending_external", "confirmed", "reconciliation_required"])
    .maybeSingle();
  if (live.error || !live.data) return { kind: "error" };
  return (live.data as { status: string }).status === "confirmed" ? { kind: "refused", reason: "already_booked" } : { kind: "pending", start, timeZone };
}

/** Confirms (once more after a deadlock), then reports the visit as the database now shows it. */
async function confirmedOrWaiting(deps: VoiceDeps, req: BookRequest, visitId: string): Promise<VisitResult> {
  const confirm = () => confirmVoiceVisit({ service: deps.service, resolve: deps.write }, req.tenantId, req.conversationId, visitId);
  const first = await confirm();
  if (first.ok || first.code !== "busy") return first;
  await new Promise((resolve) => setTimeout(resolve, 150));
  return confirm();
}

function say(start: string, timeZone: string, r: VisitResult): Booking {
  if (r.ok) return r.status === "confirmed" ? { kind: "booked", start, timeZone } : { kind: "pending", start, timeZone };
  // The calendar has not answered yet (the job finishes it, a person looks after 30 minutes): the request is in, not confirmed.
  if (r.code === "calendar_unavailable") return { kind: "pending", start, timeZone };
  return { kind: "error" };
}
