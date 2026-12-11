import { NextResponse } from "next/server";
import { loadBellData } from "@/modules/notifications/bell";

/**
 * The bell's count and latest alerts for the signed-in member (session cookie; the proxy sends anyone signed out to
 * sign in). Read-only and never cached: it holds the member's own alerts.
 */
export async function GET() {
  const result = await loadBellData();
  return NextResponse.json(result, { status: result.ok ? 200 : 403, headers: { "Cache-Control": "no-store" } });
}
