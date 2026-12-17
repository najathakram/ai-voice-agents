"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";
import { BUSINESS_NAME_MAX, normalizeVoicemail, parseSaveAnswer, type SaveBusinessResult } from "./business";

const Input = z.object({
  name: z.string().trim().min(1).max(BUSINESS_NAME_MAX),
  timezone: z.string().trim().min(1).max(64),
  voicemailNumber: z.string().max(40),
  // Opaque: the version the screen loaded or wrote. It goes back to the database exactly as received (L-025).
  expectedUpdatedAt: z.string().min(1).max(64),
});

/**
 * Saves the business name, time zone and voicemail number. Owner only. The business is the one in the verified
 * session, never one the caller names. Undo is this same action sent with the previous values and the newest version.
 */
export async function saveBusinessSettings(input: {
  tenantId: string;
  name: string;
  timezone: string;
  voicemailNumber: string;
  expectedUpdatedAt: string;
}): Promise<SaveBusinessResult> {
  const parsed = Input.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0]?.path[0];
    return { ok: false, code: "invalid", ...(first === "name" ? { field: "name" as const } : first === "timezone" ? { field: "timezone" as const } : {}) };
  }
  const vm = normalizeVoicemail(parsed.data.voicemailNumber);
  if (!vm.ok) return { ok: false, code: "invalid", field: "voicemail_number" };

  let tenantId: string;
  try {
    tenantId = (await requireRole(["owner"], input.tenantId)).active.tenantId;
  } catch (e) {
    if (e instanceof AuthorizationError) return { ok: false, code: e.reason === "stale_tenant" ? "stale_tenant" : "forbidden" };
    return { ok: false, code: "failed" };
  }

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("tenant_settings_save", {
      p_tenant_id: tenantId,
      p_name: parsed.data.name,
      p_timezone: parsed.data.timezone,
      p_voicemail_number: vm.value,
      p_expected_updated_at: parsed.data.expectedUpdatedAt,
    });
    if (error) return { ok: false, code: error.code === "42501" ? "forbidden" : error.code === "22007" || error.code === "22023" ? "invalid" : "failed" };
    const result = parseSaveAnswer(data);
    if (result.ok && result.changed.length > 0) {
      revalidatePath("/settings/business");
      // The business name and time zone are in the header and the sidebar of every screen.
      revalidatePath("/", "layout");
    }
    return result;
  } catch {
    return { ok: false, code: "failed" };
  }
}
