"use server";

import "server-only";
import { z } from "zod";
import { rangeFor } from "@/components/appointments/range";
import { formatPhone, normalizePhone } from "@/lib/format";
import { googleConfigFrom } from "@/integrations/google/tokens";
import { createClient } from "@/lib/supabase/server";
import { saveContact } from "@/modules/customers/actions";
import { freeSlots } from "@/modules/scheduling/queries";
import { googleResolver } from "@/modules/scheduling/resolver";
import { AuthorizationError, requireMembership, requireRole } from "@/modules/tenancy/context";
import { getConfig } from "@/server/config";
import { createServiceClient } from "@/server/supabase-admin";

/**
 * The free times for the "Move to another time" dialog: one person, one visit type, one day (tenant zone), with the
 * visit's own block ignored so it can move onto an overlapping time. Answers times or `{ok: false}`; never a raw error.
 */

const Input = z.object({
  /** Absent for a new visit: nothing of its own to ignore. */
  visitId: z.uuid().optional(),
  staffId: z.uuid(),
  appointmentTypeId: z.uuid(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export async function freeTimes(input: {
  visitId?: string;
  staffId: string;
  appointmentTypeId: string;
  day: string;
}): Promise<{ ok: true; slots: string[]; externalUnavailable: boolean } | { ok: false }> {
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false };
  const ctx = await requireMembership();
  try {
    const { from, to } = rangeFor("day", parsed.data.day, ctx.active.tenant.timezone);
    const service = createServiceClient();
    const report = await freeSlots(await createClient(), googleResolver(service, googleConfigFrom(await getConfig())), ctx.active.tenantId, {
      appointmentTypeId: parsed.data.appointmentTypeId,
      staffId: parsed.data.staffId,
      from,
      to,
      applyLeadTime: false, // the type's notice is for the receptionist: staff may book today
      ...(parsed.data.visitId ? { ignoreAppointmentId: parsed.data.visitId } : {}),
    });
    return { ok: true, slots: report.slots[parsed.data.staffId] ?? [], externalUnavailable: report.externalUnavailable };
  } catch {
    return { ok: false };
  }
}

/** The customers a new visit can be for (RLS read, this business only; the 200 most recently active, shown A to Z). Never a raw error. */
export async function customerChoices(): Promise<{ ok: true; customers: Array<{ id: string; label: string }> } | { ok: false }> {
  const ctx = await requireMembership();
  try {
    const r = await (await createClient()).from("contacts").select("id, name, phone_e164").eq("tenant_id", ctx.active.tenantId).is("merged_into_id", null).order("last_activity_at", { ascending: false }).limit(200);
    if (r.error) return { ok: false };
    const customers = (r.data as Array<{ id: string; name: string | null; phone_e164: string | null }>).flatMap((c) => {
      const label = c.name ?? (c.phone_e164 ? formatPhone(c.phone_e164) : null);
      return label ? [{ id: c.id, label }] : [];
    });
    customers.sort((a, b) => a.label.localeCompare(b.label));
    return { ok: true, customers };
  } catch {
    return { ok: false };
  }
}

type Holder = { id: string; name: string | null };
type Row = { id: string; name: string | null; merged_into_id: string | null };

/** The live customer who holds `phone`, following a merge to the customer it went into (RLS reads, at most 10 hops). */
async function holderOf(tenantId: string, phone: string): Promise<Holder | null> {
  const supabase = await createClient();
  const cols = "id, name, merged_into_id";
  let r = await supabase.from("contacts").select(cols).eq("tenant_id", tenantId).eq("phone_e164", phone).order("merged_into_id", { nullsFirst: true }).limit(1).maybeSingle();
  for (let hop = 0; hop < 10 && !r.error && r.data && (r.data as Row).merged_into_id; hop += 1) {
    r = await supabase.from("contacts").select(cols).eq("tenant_id", tenantId).eq("id", (r.data as Row).merged_into_id!).maybeSingle();
  }
  const row = r.data as Row | null;
  return r.error || !row || row.merged_into_id ? null : { id: row.id, name: row.name };
}

/**
 * The customer for a visit booked for someone who is not in the list: the live customer who already has this number
 * (a merged number leads to the customer it went into), else a new one saved through the Customers action (role check
 * and audit are there). A number saved under another name (or none) is never booked silently: answer `confirm` with the
 * holder, and book on the repeat that carries `confirmId`. The server takes the customer from the number, never from the
 * client: `confirmId` only counts when it is the id the server finds. Never a raw error.
 */
export async function customerForVisit(input: { tenantId: string; name: string; phone: string; confirmId?: string }): Promise<
  { ok: true; contactId: string } | { ok: false; code: "invalid_phone" | "stale_tenant" | "failed" } | { ok: false; code: "confirm"; contactId: string; name: string | null }
> {
  const phone = normalizePhone(input.phone);
  if (!phone) return { ok: false, code: "invalid_phone" };
  let ctx;
  try {
    ctx = await requireRole(["owner", "manager", "staff"], input.tenantId);
  } catch (e) {
    if (e instanceof AuthorizationError && e.reason === "stale_tenant") return { ok: false, code: "stale_tenant" };
    await requireMembership(); // signed out or no business: redirect, as before
    return { ok: false, code: "failed" };
  }
  try {
    const tenantId = ctx.active.tenantId;
    const typed = input.name.trim().toLowerCase();
    const decide = (h: Holder) =>
      input.confirmId === h.id || (h.name !== null && (typed === "" || typed === h.name.trim().toLowerCase()))
        ? ({ ok: true, contactId: h.id } as const)
        : ({ ok: false, code: "confirm", contactId: h.id, name: h.name } as const);
    const found = await (await createClient()).from("contacts").select("id, name").eq("tenant_id", tenantId).eq("phone_e164", phone).is("merged_into_id", null).limit(1).maybeSingle();
    if (found.error) return { ok: false, code: "failed" };
    if (found.data) return decide(found.data as Holder);
    const saved = await saveContact({ tenantId: input.tenantId, name: input.name, phone });
    if (saved.ok) return { ok: true, contactId: saved.contactId };
    const holder = saved.code === "phone_in_use" ? await holderOf(tenantId, phone) : null;
    return holder ? decide(holder) : { ok: false, code: "failed" };
  } catch {
    return { ok: false, code: "failed" };
  }
}
