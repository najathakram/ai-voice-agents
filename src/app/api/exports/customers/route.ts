import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { customersCsvFileName, customersToCsv } from "@/lib/csv";
import { createClient } from "@/lib/supabase/server";
import { parseFilter } from "@/components/customers/href";
import { tenantToday } from "@/modules/customers/present";
import { listCustomers } from "@/modules/customers/queries";
import { AuthorizationError, requireRoleNoPageCheck } from "@/modules/tenancy/context";

/**
 * The customers CSV: the list the person is looking at (filter, search), newest activity first, up to 5,000 rows, read page after page.
 * Owner and manager only. Read through the member's own session (RLS), recorded through the audited RPC, and only then
 * sent. Only the fields the Customers screen shows. Same shape as /api/exports/calls.
 */
const EXPORT_LIMIT = 5000;
const Answer = z.union([z.object({ ok: z.literal(true) }), z.object({ error: z.string() })]);

function refuse(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: NextRequest) {
  let ctx;
  try {
    ctx = await requireRoleNoPageCheck(["owner", "manager"]);
  } catch (e) {
    if (e instanceof AuthorizationError) return e.reason === "unauthenticated" ? refuse(401, "unauthorized") : refuse(403, "forbidden");
    throw e;
  }

  const params = request.nextUrl.searchParams;
  const filter = parseFilter(params.get("filter") ?? undefined);
  const q = (params.get("q") ?? "").slice(0, 60);
  const { tenantId } = ctx.active;
  const timeZone = ctx.active.tenant.timezone;
  const now = Date.now();

  const supabase = await createClient();
  let exported;
  try {
    exported = await listCustomers(supabase, tenantId, { filter, q, today: tenantToday(timeZone), limit: EXPORT_LIMIT });
  } catch {
    return refuse(500, "export_failed");
  }

  // Audit first: no file leaves without its row. The row holds the view and the count, never the search words.
  const { data, error } = await supabase.rpc("customers_export_record", {
    p_tenant_id: tenantId,
    p_view: exported.searching ? "search" : filter,
    p_count: exported.items.length,
  });
  const answer = Answer.safeParse(data);
  if (error || !answer.success) return refuse(500, "export_failed");
  if ("error" in answer.data) return answer.data.error === "not_found" ? refuse(403, "forbidden") : refuse(500, "export_failed");

  return new NextResponse(customersToCsv(exported.items, timeZone), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${customersCsvFileName(now, timeZone)}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(exported.truncated ? { "X-Export-Truncated": "true" } : {}),
    },
  });
}
