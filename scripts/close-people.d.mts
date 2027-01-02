import type { SupabaseClient } from "@supabase/supabase-js";

export function closePerson(
  db: SupabaseClient,
  tenantId: string,
  userId: string,
  run: boolean,
): Promise<"closed" | "would_close" | "member" | "platform_admin" | "not_of_business" | "not_found" | "read_failed" | "auth_failed">;
