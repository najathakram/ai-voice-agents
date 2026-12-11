import { NextResponse, connection } from "next/server";
import { loadBellData } from "@/modules/notifications/bell";

/**
 * The bell's count and latest alerts for the signed-in member (session cookie; the proxy sends anyone signed out to
 * sign in). Read-only and never cached: it holds the member's own alerts. 403 when the caller may not read them, 500
 * when the lookup failed; neither carries data.
 */
export async function GET() {
  await connection(); // always rendered per request, never at build time
  const { status, body } = await loadBellData();
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
