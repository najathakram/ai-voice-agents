import { NextResponse } from "next/server";

/** Liveness only. Reports no configuration, dependency or tenant details. */
export function GET() {
  return NextResponse.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}
