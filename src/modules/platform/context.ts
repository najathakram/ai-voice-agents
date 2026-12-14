import "server-only";
import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { adminAccess, parseAccess, type AdminAccess } from "./model";

export interface AdminState {
  access: AdminAccess | "signed_out";
  /** A verified TOTP factor of this person, for the code check. */
  factorId: string | null;
}

/**
 * Where the signed-in person stands for /admin. The database decides (`platform_access()` reads
 * `private.is_platform_admin()`: admin row, aal2, a totp sign-in under 8 hours old); this only adds the Auth factor list so
 * the right page can be shown. Runs on the person's OWN client: the one service-client path under /admin is `getConfig()` (the stored provider values: billing health, /admin/keys tests).
 */
export const loadAdminState = cache(async (): Promise<AdminState> => {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims?.sub) return { access: "signed_out", factorId: null };
  const { data, error } = await supabase.rpc("platform_access");
  const row = error ? null : parseAccess(data);
  // An unreadable answer fails closed, and looks the same as "not an admin".
  if (!row || !row.adminRow) return { access: "not_admin", factorId: null };
  let factorId: string | null = null;
  if (!row.active) {
    const factors = await supabase.auth.mfa.listFactors();
    factorId = factors.data?.totp?.[0]?.id ?? null;
  }
  return { access: adminAccess({ adminRow: row.adminRow, active: row.active, hasVerifiedTotp: factorId !== null }), factorId };
});

/**
 * For /admin pages. Someone who is not an admin gets the ordinary not-found page (no hint the console exists); an admin
 * whose session is not at aal2 with a fresh code is sent to the code check. Returns when the database says the session is
 * a platform admin right now.
 */
export async function requirePlatformAdmin(): Promise<void> {
  const state = await loadAdminState();
  if (state.access === "signed_out") redirect("/auth/login");
  if (state.access === "not_admin") notFound();
  if (state.access !== "ok") redirect("/admin/verify");
}
