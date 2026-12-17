"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { GoogleActionResult } from "@/components/settings/scheduling/google-model";
import { googleConfigFrom } from "@/integrations/google/tokens";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";
import { sentTenantId } from "@/modules/tenancy/model";
import { getConfig } from "@/server/config";
import { createServiceClient } from "@/server/supabase-admin";
import { checkNowCore, disconnectCore, googleHttp } from "./connect";

/**
 * Disconnect and Check now (both owner only) for one person's Google calendar. The business is the active one
 * from the verified session; the person must be a staff row of it (the connection lookup filters by both). Nothing here
 * returns a token or a Google answer.
 */
const Input = z.object({ staffId: z.uuid() });

async function tenantFor(roles: readonly ("owner" | "manager")[], raw: unknown): Promise<{ tenantId: string } | { code: "forbidden" | "stale_tenant" | "failed" }> {
  try {
    return { tenantId: (await requireRole(roles, sentTenantId(raw))).active.tenantId };
  } catch (e) {
    if (e instanceof AuthorizationError) return { code: e.reason === "stale_tenant" ? "stale_tenant" : "forbidden" };
    return { code: "failed" };
  }
}

export async function disconnectGoogle(input: { tenantId: string; staffId: string }): Promise<GoogleActionResult> {
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const t = await tenantFor(["owner"], input);
  if ("code" in t) return { ok: false, code: t.code };
  try {
    const result = await disconnectCore(createServiceClient(), googleConfigFrom(await getConfig()), t.tenantId, parsed.data.staffId, googleHttp());
    revalidatePath("/settings/scheduling");
    return result === "ok" ? { ok: true } : { ok: false, code: result };
  } catch {
    return { ok: false, code: "failed" };
  }
}

export async function checkGoogleNow(input: { tenantId: string; staffId: string }): Promise<GoogleActionResult> {
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const t = await tenantFor(["owner"], input);
  if ("code" in t) return { ok: false, code: t.code };
  try {
    const result = await checkNowCore(createServiceClient(), t.tenantId, parsed.data.staffId);
    revalidatePath("/settings/scheduling");
    return result.ok ? { ok: true, waiting: result.waiting } : { ok: false, code: result.code };
  } catch {
    return { ok: false, code: "failed" };
  }
}
