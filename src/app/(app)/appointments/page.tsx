import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import { Suspense } from "react";
import { AppointmentsScreen } from "@/components/appointments/appointments-screen";
import type { ScreenData } from "@/components/appointments/model";
import { parseQuery, rangeFor } from "@/components/appointments/range";
import { AppointmentsSkeleton, LoadError } from "@/components/appointments/screen-states";
import { SCREEN } from "@/components/appointments/words";
import { ScreenRefresh } from "@/components/refresh/screen-refresh";
import { formatClock, formatPhone } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { listAppointments, listCalendarLeftovers, listOpenItems, loadSetup } from "@/modules/scheduling/queries";
import { requireMembership } from "@/modules/tenancy/context";

export const metadata = { title: "Appointments" };

type Search = Promise<Record<string, string | string[] | undefined>>;

const CHUNK = 100;

/** Customer names for the visible visits: one RLS read per hundred ids (a long list of ids would not fit in the request). */
async function customerNames(db: Awaited<ReturnType<typeof createClient>>, tenantId: string, ids: string[]): Promise<{ names: Record<string, string>; phones: Record<string, string> }> {
  const names: Record<string, string> = {};
  const phones: Record<string, string> = {};
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
  const answers = await Promise.all(chunks.map((c) => db.from("contacts").select("id, name, phone_e164").eq("tenant_id", tenantId).in("id", c)));
  for (const a of answers) {
    if (a.error) throw new Error("customer names read failed");
    for (const r of (a.data ?? []) as Array<{ id: string; name: string | null; phone_e164: string | null }>) {
      const label = r.name ?? (r.phone_e164 ? formatPhone(r.phone_e164) : null);
      if (label) names[r.id] = label;
      if (r.phone_e164) phones[r.id] = formatPhone(r.phone_e164);
    }
  }
  return { names, phones };
}

async function AppointmentsContent({ searchParams }: { searchParams: Search }) {
  const ctx = await requireMembership();
  const { tenantId, role, tenant } = ctx.active;
  const timeZone = tenant.timezone;
  const now = new Date();
  const query = parseQuery(await searchParams, timeZone, now);
  const range = rangeFor(query.view, query.date, timeZone);

  let data: ScreenData;
  try {
    const db = await createClient();
    const [visits, openRows, setup, leftovers] = await Promise.all([
      listAppointments(db, tenantId, range),
      listOpenItems(db, tenantId),
      loadSetup(db, tenantId),
      listCalendarLeftovers(db, tenantId),
    ]);
    const ids = [...new Set([...visits.items, ...openRows].map((a) => a.contactId).filter((x): x is string => x !== null))];
    const { names: customers, phones } = await customerNames(db, tenantId, ids);
    data = {
      role,
      nowIso: now.toISOString(),
      timeZone,
      query,
      rows: visits.items,
      truncated: visits.truncated,
      openRows,
      leftovers,
      staff: setup.staff,
      types: setup.types,
      customers,
      phones,
    };
  } catch {
    return <LoadError />;
  }

  return (
    <TenantStamp id={ctx.active.tenantId}>
    <div className="flex flex-col gap-3">
      <ScreenRefresh updatedAt={formatClock(now.toISOString(), timeZone)} />
      <AppointmentsScreen data={data} />
    </div>
    </TenantStamp>
  );
}

export default function AppointmentsPage({ searchParams }: { searchParams: Search }) {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">{SCREEN.title}</h1>
      <Suspense fallback={<AppointmentsSkeleton />}>
        <AppointmentsContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
