"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { rangeFor } from "@/components/appointments/range";
import { googleConfigFrom } from "@/integrations/google/tokens";
import { createClient } from "@/lib/supabase/server";
import { AuthorizationError, requireRole, requireRoleNoPageCheck } from "@/modules/tenancy/context";
import { type MemberRole, sentTenantId } from "@/modules/tenancy/model";
import { createServiceClient } from "@/server/supabase-admin";
import { getConfig } from "@/server/config";
import { answerCard, cancelVisit, confirmVisit, type Deps, finishVisit, holdVisit, moveVisit, resolveVisit } from "./book";
import { googleResolver } from "./resolver";
import { type SettingsActionResult, settingsResult, type VisitActionResult } from "./result";
import { HoursSchema } from "./hours";
import { STAFF_COLORS } from "./types";

/**
 * Server actions for the calendar and settings screens. Same shape as the Customers actions: Zod first, then the
 * role check (the active workspace comes from the verified session, never from the caller), then the database
 * function. Booking actions are open to every member; settings actions to owners and managers.
 */

const ANY: readonly MemberRole[] = ["owner", "manager", "staff"];
const MANAGE: readonly MemberRole[] = ["owner", "manager"];

const id = z.uuid();
const text = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((v) => (v == null || v.trim() === "" ? null : v.trim()));
const instant = z.iso.datetime({ offset: true }).transform((v) => new Date(v).toISOString());
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const HoldSchema = z.object({
  staffId: id,
  appointmentTypeId: id,
  startsAt: instant,
  contactId: id.nullish().transform((v) => v ?? null),
  leadId: id.nullish().transform((v) => v ?? null),
  siteAddress: text(300),
  notes: text(1000),
  holdMinutes: z.number().int().min(1).max(4320).optional(),
  idempotencyKey: z.string().min(8).max(128).nullish().transform((v) => v ?? null),
});
const VisitIdSchema = z.object({ id });
const MoveSchema = z.object({
  id,
  startsAt: instant,
  staffId: id.nullish().transform((v) => v ?? null),
  expectedStartsAt: instant.nullish().transform((v) => v ?? null),
  expectedStaffId: id.nullish().transform((v) => v ?? null),
});
const CancelSchema = z.object({ id, reason: text(200) });
const ResolveSchema = z.object({ id, choice: z.enum(["keep", "cancel"]) });
const CardSchema = z.object({ id, action: z.enum(["put_back", "keep", "cancel"]) });
const FinishSchema = z.object({ id, outcome: z.enum(["completed", "no_show", "confirmed"]) });

async function tenantFor(roles: readonly MemberRole[], raw: unknown): Promise<{ tenantId: string } | { code: "forbidden" | "stale_tenant" | "failed" }> {
  try {
    return { tenantId: (await requireRole(roles, sentTenantId(raw))).active.tenantId };
  } catch (e) {
    if (e instanceof AuthorizationError) return { code: e.reason === "stale_tenant" ? "stale_tenant" : "forbidden" };
    return { code: "failed" };
  }
}

async function deps(): Promise<Deps> {
  const service = createServiceClient();
  return { user: await createClient(), service, resolve: googleResolver(service, googleConfigFrom(await getConfig())) };
}

/** A deadlock or a visit that someone else is settling answers `busy`: try once more, then say so. */
async function withBusyRetry(call: () => Promise<VisitActionResult>): Promise<VisitActionResult> {
  const first = await call();
  if (first.ok || first.code !== "busy") return first;
  await new Promise((resolve) => setTimeout(resolve, 150));
  return call();
}

async function visitAction<S extends z.ZodType>(
  schema: S,
  raw: unknown,
  call: (d: Deps, tenantId: string, input: z.output<S>) => Promise<VisitActionResult>,
  roles: readonly MemberRole[] = ANY,
): Promise<VisitActionResult> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const t = await tenantFor(roles, raw);
  if ("code" in t) return { ok: false, code: t.code };
  try {
    const d = await deps();
    // No revalidatePath here (P59): it made every action render the whole visits page inside its own answer, and the only
    // caller (appointments-screen.tsx) calls router.refresh() after every action, which fetches the page again.
    return await withBusyRetry(() => call(d, t.tenantId, parsed.data));
  } catch {
    return { ok: false, code: "failed" };
  }
}

export async function holdSlot(input: {
  tenantId: string;
  staffId: string;
  appointmentTypeId: string;
  startsAt: string;
  contactId?: string | null;
  leadId?: string | null;
  siteAddress?: string | null;
  notes?: string | null;
  holdMinutes?: number;
  idempotencyKey?: string | null;
}): Promise<VisitActionResult> {
  return visitAction(HoldSchema, input, (d, tenantId, v) => holdVisit(d, { tenantId, ...v }));
}

/** Confirms a held visit. The answer's `status` is the truth: "confirmed" only after the calendar (if any) has it. */
export async function confirmSlot(input: { tenantId: string; id: string }): Promise<VisitActionResult> {
  return visitAction(VisitIdSchema, input, (d, tenantId, v) => confirmVisit(d, tenantId, v.id));
}

export async function moveSlot(input: {
  tenantId: string;
  id: string;
  startsAt: string;
  staffId?: string | null;
  expectedStartsAt?: string | null;
  expectedStaffId?: string | null;
}): Promise<VisitActionResult> {
  return visitAction(MoveSchema, input, (d, tenantId, v) => moveVisit(d, { tenantId, ...v }));
}

export async function cancelSlot(input: { tenantId: string; id: string; reason?: string | null }): Promise<VisitActionResult> {
  return visitAction(CancelSchema, input, (d, tenantId, v) => cancelVisit(d, tenantId, v.id, v.reason));
}

export async function finishSlot(input: { tenantId: string; id: string; outcome: "completed" | "no_show" | "confirmed" }): Promise<VisitActionResult> {
  return visitAction(FinishSchema, input, (d, tenantId, v) => finishVisit(d, tenantId, v.id, v.outcome));
}

/**
 * An owner or manager decides a visit that needs checking: `keep` (it becomes confirmed and the calendar is brought in
 * line) or `cancel`. Audited as a manual decision.
 */
export async function resolveSlot(input: { tenantId: string; id: string; choice: "keep" | "cancel" }): Promise<VisitActionResult> {
  return visitAction(ResolveSchema, input, (d, tenantId, v) => resolveVisit(d, tenantId, v.id, v.choice), MANAGE);
}

/**
 * An owner or manager answers a calendar card (see `listCalendarLeftovers`): `put_back` (the visit's time is right, Google
 * Calendar is corrected, or a deleted event is written again), `keep` ("Keep, not on Google": nothing more is written) or
 * `cancel` (the visit is cancelled). One answer clears every ask on the visit. Audited.
 */
export async function answerCalendarCard(input: { tenantId: string; id: string; action: "put_back" | "keep" | "cancel" }): Promise<VisitActionResult> {
  return visitAction(CardSchema, input, (d, tenantId, v) => answerCard(d, tenantId, v.id, v.action), MANAGE);
}

// ---------------------------------------------------------------- settings (owner and manager)

async function settings<S extends z.ZodType>(
  schema: S,
  raw: unknown,
  call: (rpc: Awaited<ReturnType<typeof createClient>>["rpc"], tenantId: string, input: z.output<S>) => PromiseLike<{ data: unknown; error: { code?: string | null } | null }>,
): Promise<SettingsActionResult<{ data: Record<string, unknown> }>> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const t = await tenantFor(MANAGE, raw);
  if ("code" in t) return { ok: false, code: t.code };
  try {
    const supabase = await createClient();
    const result = settingsResult(await call(supabase.rpc.bind(supabase), t.tenantId, parsed.data));
    if (result.ok) {
      revalidatePath("/settings/scheduling");
    }
    return result;
  } catch {
    return { ok: false, code: "failed" };
  }
}

const StaffSchema = z.object({
  staffId: id.nullish().transform((v) => v ?? null),
  name: z.string().trim().min(1).max(80),
  roleLabel: text(80),
  color: z.enum(STAFF_COLORS),
  userId: id.nullish().transform((v) => v ?? null),
});
const TypeSchema = z.object({
  typeId: id.nullish().transform((v) => v ?? null),
  name: z.string().trim().min(1).max(80),
  durationMinutes: z.number().int(),
  bufferBeforeMinutes: z.number().int(),
  bufferAfterMinutes: z.number().int(),
  minLeadMinutes: z.number().int(),
  horizonDays: z.number().int(),
});
const ActiveSchema = z.object({ id, active: z.boolean() });
const StaffTypesSchema = z.object({ staffId: id, typeIds: z.array(id).max(50) });
const ClosedAddSchema = z.object({ day, reason: text(200) });
const ClosedRemoveSchema = z.object({ day });

export async function saveStaff(input: { tenantId: string; staffId?: string | null; name: string; roleLabel?: string | null; color: string; userId?: string | null }) {
  return settings(StaffSchema, input, (rpc, tenantId, v) =>
    rpc("staff_save", { p_tenant_id: tenantId, p_staff_id: v.staffId, p_name: v.name, p_role_label: v.roleLabel, p_color: v.color, p_user_id: v.userId }),
  );
}
export async function setStaffActive(input: { tenantId: string; id: string; active: boolean }) {
  return settings(ActiveSchema, input, (rpc, tenantId, v) => rpc("staff_set_active", { p_tenant_id: tenantId, p_staff_id: v.id, p_active: v.active }));
}
export async function saveAppointmentType(input: z.input<typeof TypeSchema> & { tenantId: string }) {
  return settings(TypeSchema, input, (rpc, tenantId, v) =>
    rpc("appointment_type_save", {
      p_tenant_id: tenantId,
      p_type_id: v.typeId,
      p_name: v.name,
      p_duration_minutes: v.durationMinutes,
      p_buffer_before_minutes: v.bufferBeforeMinutes,
      p_buffer_after_minutes: v.bufferAfterMinutes,
      p_min_lead_minutes: v.minLeadMinutes,
      p_horizon_days: v.horizonDays,
    }),
  );
}
export async function setAppointmentTypeActive(input: { tenantId: string; id: string; active: boolean }) {
  return settings(ActiveSchema, input, (rpc, tenantId, v) => rpc("appointment_type_set_active", { p_tenant_id: tenantId, p_type_id: v.id, p_active: v.active }));
}
/** The answer's `data.previous_type_ids` is what the screen passes back for Undo. */
export async function setStaffTypes(input: { tenantId: string; staffId: string; typeIds: string[] }) {
  return settings(StaffTypesSchema, input, (rpc, tenantId, v) => rpc("staff_types_set", { p_tenant_id: tenantId, p_staff_id: v.staffId, p_type_ids: v.typeIds }));
}
/** The answer's `data.previous` is the old hours, for Undo. Weekday 0 = Sunday. */
export async function setBusinessHours(input: { tenantId: string; hours: Array<{ weekday: number; opens: string; closes: string }> }) {
  return settings(HoursSchema, input, (rpc, tenantId, v) => rpc("business_hours_set", { p_tenant_id: tenantId, p_hours: v.hours }));
}
export async function addClosedDate(input: { tenantId: string; day: string; reason?: string | null }) {
  return settings(ClosedAddSchema, input, (rpc, tenantId, v) => rpc("closed_date_add", { p_tenant_id: tenantId, p_day: v.day, p_reason: v.reason }));
}
/**
 * How many visits are still booked (confirmed) on a plain day in the business time zone, so closing that day can say so.
 * Read through the member's own client (RLS); owners and managers only. `ok: false` means "could not tell", never zero.
 */
export async function countBookedVisits(input: { day: string }): Promise<{ ok: true; count: number } | { ok: false }> {
  const parsed = ClosedRemoveSchema.safeParse(input);
  if (!parsed.success) return { ok: false };
  try {
    const { active } = await requireRoleNoPageCheck(MANAGE);
    const range = rangeFor("day", parsed.data.day, active.tenant.timezone);
    const { count, error } = await (await createClient())
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", active.tenantId)
      .eq("status", "confirmed")
      .lt("starts_at", range.to)
      // Closing today: visits that already ended are not "still booked".
      .gt("ends_at", new Date(Math.max(Date.parse(range.from), Date.now())).toISOString());
    return error || count === null ? { ok: false } : { ok: true, count };
  } catch {
    return { ok: false };
  }
}
/** The answer's `data.reason` lets the screen put the date back on Undo. */
export async function removeClosedDate(input: { tenantId: string; day: string }) {
  return settings(ClosedRemoveSchema, input, (rpc, tenantId, v) => rpc("closed_date_remove", { p_tenant_id: tenantId, p_day: v.day }));
}
