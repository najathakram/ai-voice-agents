import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { callsCsvFileName, callsToCsv } from "@/lib/csv";
import { createClient } from "@/lib/supabase/server";
import { parseOutcome, parseSince } from "@/modules/calls/outcome-filter";
import { listCallsForExport } from "@/modules/calls/queries";
import { parseCallSearch, SEARCH_MAX } from "@/modules/calls/search";
import { AuthorizationError, requireRoleNoPageCheck } from "@/modules/tenancy/context";

/**
 * The calls CSV (UC20, UC21): the list the person is looking at (outcome, search, last 7 days), newest first, up to
 * 5,000 rows. Owner and manager only. The rows are read through the member's own session (RLS), the export is
 * recorded through the audited RPC, and only then is the file sent. No transcript, recording or summary text.
 */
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
  const outcome = parseOutcome({ outcome: params.get("outcome") ?? undefined });
  const since = parseSince({ since: params.get("since") ?? undefined });
  const q = (params.get("q") ?? "").slice(0, SEARCH_MAX);
  // The page shows nothing for a search that is too short, so an export of it is a mistake, not an empty file.
  if (parseCallSearch(q).kind === "short") return refuse(400, "search_too_short");

  const { tenantId } = ctx.active;
  const now = Date.now();
  let exported;
  try {
    exported = await listCallsForExport(tenantId, { outcome, since, q, now });
  } catch {
    return refuse(500, "export_failed");
  }

  // Audit first: no file leaves without its row. The row holds the outcome and the count, never the search words.
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("calls_export_record", {
    p_tenant_id: tenantId,
    p_outcome: outcome,
    p_count: exported.items.length,
    p_since: since,
  });
  const answer = Answer.safeParse(data);
  if (error || !answer.success) return refuse(500, "export_failed");
  if ("error" in answer.data) return answer.data.error === "not_found" ? refuse(403, "forbidden") : refuse(500, "export_failed");

  const timeZone = ctx.active.tenant.timezone;
  return new NextResponse(callsToCsv(exported.items, timeZone), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${callsCsvFileName(now, timeZone)}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(exported.truncated ? { "X-Export-Truncated": "true" } : {}),
    },
  });
}
