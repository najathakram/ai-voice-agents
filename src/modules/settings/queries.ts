import "server-only";
import { createClient } from "@/lib/supabase/server";

export interface BusinessSettings {
  name: string;
  timezone: string;
  voicemailNumber: string | null;
  /** The row's version, exactly as the database wrote it (microseconds included). Sent back unchanged on save. */
  updatedAt: string;
}

/** Reads the business row through the user's own client, so RLS decides. Null when the row cannot be read. */
export async function loadBusinessSettings(tenantId: string): Promise<BusinessSettings | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("tenants")
    .select("name, timezone, voicemail_number, updated_at")
    .eq("id", tenantId)
    .maybeSingle();
  if (error || !data) return null;
  return {
    name: data.name as string,
    timezone: data.timezone as string,
    voicemailNumber: (data.voicemail_number as string | null) ?? null,
    updatedAt: data.updated_at as string,
  };
}
