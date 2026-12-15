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
import { requireMembership } from "@/modules/tenancy/context";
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
      applyLeadTime: true,
      ...(parsed.data.visitId ? { ignoreAppointmentId: parsed.data.visitId } : {}),
    });
    return { ok: true, slots: report.slots[parsed.data.staffId] ?? [], externalUnavailable: report.externalUnavailable };
  } catch {
    return { ok: false };
  }
}

/** The customers a new visit can be for (RLS read, this business only; the first 200 by name). Never a raw error. */
export async function customerChoices(): Promise<{ ok: true; customers: Array<{ id: string; label: string }> } | { ok: false }> {
  const ctx = await requireMembership();
  try {
    const r = await (await createClient()).from("contacts").select("id, name, phone_e164").eq("tenant_id", ctx.active.tenantId).is("merged_into_id", null).order("name", { nullsFirst: false }).limit(200);
    if (r.error) return { ok: false };
    const customers = (r.data as Array<{ id: string; name: string | null; phone_e164: string | null }>).flatMap((c) => {
      const label = c.name ?? (c.phone_e164 ? formatPhone(c.phone_e164) : null);
      return label ? [{ id: c.id, label }] : [];
    });
    return { ok: true, customers };
  } catch {
    return { ok: false };
  }
}

/**
 * The customer for a visit booked for someone who is not in the list: the live customer who already has this number
 * (RLS read), else a new one saved through the Customers action (role check and audit are there). Never a raw error.
 */
export async function customerForVisit(input: { name: string; phone: string }): Promise<{ ok: true; contactId: string } | { ok: false; code: "invalid_phone" | "failed" }> {
  const phone = normalizePhone(input.phone);
  if (!phone) return { ok: false, code: "invalid_phone" };
  const ctx = await requireMembership();
  try {
    const found = await (await createClient()).from("contacts").select("id").eq("tenant_id", ctx.active.tenantId).eq("phone_e164", phone).is("merged_into_id", null).limit(1).maybeSingle();
    if (found.error) return { ok: false, code: "failed" };
    if (found.data) return { ok: true, contactId: found.data.id as string };
    const saved = await saveContact({ name: input.name, phone });
    return saved.ok ? { ok: true, contactId: saved.contactId } : { ok: false, code: "failed" };
  } catch {
    return { ok: false, code: "failed" };
  }
}
