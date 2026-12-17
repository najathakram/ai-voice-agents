"use server";

import "server-only";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { SIGNED_URL_SECONDS } from "./recording";
import { requireRoleNoPageCheck } from "@/modules/tenancy/context";

const Input = z.object({ callId: z.uuid() });

export type RecordingLinkResult = { ok: true; url: string } | { ok: false };

/**
 * A fresh short-lived link for a call's recording, made the same way as on the page: with the member's own
 * client, so storage rules re-check the business. Never says why it failed.
 */
export async function renewRecordingLink(input: { callId: string }): Promise<RecordingLinkResult> {
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false };
  try {
    const ctx = await requireRoleNoPageCheck(["owner", "manager", "staff"]);
    const supabase = await createClient();
    const { data: row } = await supabase
      .from("calls")
      .select("recording_state, audio_object_key, consent_state")
      .eq("tenant_id", ctx.active.tenantId)
      .eq("id", parsed.data.callId)
      .maybeSingle();
    if (!row || row.recording_state !== "available" || !row.audio_object_key || row.consent_state === "refused") return { ok: false };
    const { data: signed } = await supabase.storage.from("recordings").createSignedUrl(row.audio_object_key, SIGNED_URL_SECONDS);
    return signed?.signedUrl ? { ok: true, url: signed.signedUrl } : { ok: false };
  } catch {
    return { ok: false };
  }
}
