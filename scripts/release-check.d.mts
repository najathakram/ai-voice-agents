import type { SupabaseClient } from "@supabase/supabase-js";

export interface Heartbeat {
  last_run_at: string | null;
  last_result: string | null;
}
export interface Facts {
  plans: { code: string; refund_mode: string; overage_mode: string; active: boolean }[];
  undelivered: Record<string, number>;
  heartbeats: Record<string, Heartbeat | null>;
  billingRows: number;
  unverifiedBilling: number;
  s5f3: string;
}
export const JOB_INTERVALS: Record<string, number>;
export function gather(client: SupabaseClient, root: string): Promise<Facts>;
export function judge(facts: Facts, nowMs: number): { gate: string; why: string }[];
export function main(
  env?: Record<string, string | undefined>,
  deps?: { gather?: (client: SupabaseClient, root: string) => Promise<Facts>; log?: (line: string) => void; now?: () => number },
): Promise<number>;
