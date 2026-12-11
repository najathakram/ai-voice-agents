"use server";

import "server-only";
import { z } from "zod";
import { setActiveTenant } from "./context";

export type SwitchTenantResult = { ok: true } | { ok: false; code: "invalid" | "unauthenticated" | "forbidden" | "failed" };

const Input = z.object({ tenantId: z.uuid() });

/**
 * The header tenant switcher. The tenant comes from the caller, so it is checked against the caller's own active
 * memberships before the cookie is written; a tenant they are not an active member of is refused and the cookie stays.
 */
export async function switchTenant(input: { tenantId: string }): Promise<SwitchTenantResult> {
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid" };
  try {
    const answer = await setActiveTenant(parsed.data.tenantId);
    return answer === "ok" ? { ok: true } : { ok: false, code: answer };
  } catch {
    return { ok: false, code: "failed" };
  }
}
