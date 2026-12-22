import { createClient } from "@supabase/supabase-js";
import { connection, NextResponse } from "next/server";
import { publicEnv } from "@/lib/env.public";

const TIMEOUT_MS = 3_000;
const OK_REUSE_MS = 5_000;

/** Per instance, so a flood costs one query per 5 seconds while ok and one at a time otherwise. An error is never kept. */
let okUntil = 0;
let pending: Promise<boolean> | undefined;

/**
 * One query for no rows with the publishable key. The signed-out role has no grant on tenants, so the normal answer
 * is "permission denied" (42501): only the database can say that, so it counts as reachable.
 */
async function databaseAnswers(): Promise<boolean> {
  try {
    const env = publicEnv();
    const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    // No retries: the library would repeat a 503 or a network failure, and the monitor asks again anyway.
    const { error } = await db.from("tenants").select("id").limit(0).retry(false).abortSignal(AbortSignal.timeout(TIMEOUT_MS));
    return !error || error.code === "42501";
  } catch {
    return false;
  }
}

const answer = (status: "ok" | "error", code: number) =>
  NextResponse.json({ status }, { status: code, headers: { "Cache-Control": "no-store" } });

/** Public: says only whether this server code runs and the database answers. No configuration or tenant details. */
export async function GET() {
  // Without this the build runs the handler once and serves that answer as a static file.
  await connection();
  if (Date.now() >= okUntil) {
    pending ??= databaseAnswers().finally(() => (pending = undefined));
    if (!(await pending)) {
      console.error("health_db_unreachable");
      return answer("error", 503);
    }
    okUntil = Date.now() + OK_REUSE_MS;
  }
  return answer("ok", 200);
}
