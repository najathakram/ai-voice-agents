"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { GoogleActionResult } from "@/components/settings/scheduling/google-model";
import { googleConfigFrom } from "@/integrations/google/tokens";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";
import { serverEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";
import { checkNowCore, disconnectCore, googleHttp } from "./connect";

/**
 * Disconnect (owner) and Check now (owner or manager) for one person's Google calendar. The business is the active one
 * from the verified session; the person must be a staff row of it (the connection lookup filters by both). Nothing here
 * returns a token or a Google answer.
 */
const Input = z.object({ staffId: z.uuid() });

async function tenantFor(roles: readonly ("owner" | "manager")[]): Promise<{ tenantId: string } | { code: "forbidden" | "failed" }> {
  try {
    return { tenantId: (await requireRole(roles)).active.tenantId };
  } catch (e) {
    return { code: e instanceof AuthorizationError ? "forbidden" : "failed" };
  }
}

export async function disconnectGoogle(input: { staffId: string }): Promise<GoogleActionResult> {
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const t = await tenantFor(["owner"]);
  if ("code" in t) return { ok: false, code: t.code };
  try {
    const result = await disconnectCore(createServiceClient(), googleConfigFrom(serverEnv()), t.tenantId, parsed.data.staffId, googleHttp());
    revalidatePath("/settings/scheduling");
    return result === "ok" ? { ok: true } : { ok: false, code: result };
  } catch {
    return { ok: false, code: "failed" };
  }
}

export async function checkGoogleNow(input: { staffId: string }): Promise<GoogleActionResult> {
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const t = await tenantFor(["owner", "manager"]);
  if ("code" in t) return { ok: false, code: t.code };
  try {
    const result = await checkNowCore(createServiceClient(), t.tenantId, parsed.data.staffId);
    revalidatePath("/settings/scheduling");
    return result.ok ? { ok: true, waiting: result.waiting } : { ok: false, code: result.code };
  } catch {
    return { ok: false, code: "failed" };
  }
}
