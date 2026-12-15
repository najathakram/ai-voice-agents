import "server-only";
import { createClient } from "@/lib/supabase/server";
import { forwardingNumber } from "@/modules/settings/forwarding";
import { parseHistory, parsePauseState, parseRoutingRow, parseScheduledRows } from "./model";
import { localDate, pauseView } from "./present";
import { addDays } from "./schedule";
import type { HistoryEntry, PauseState, PauseView, RoutingRow, ScheduledPause } from "./types";

/** Reads for the Pause section and the Today banner. All through the signed-in user's client, so RLS decides. */

export async function loadPauseState(tenantId: string): Promise<PauseState | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("receptionist_pause_state", { p_tenant_id: tenantId });
  if (error) return null;
  return parsePauseState(data);
}

/** The routing row. Null when the job has not recorded anything yet (or the read failed): the view treats both as "not connected". */
export async function loadRouting(tenantId: string): Promise<RoutingRow | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("receptionist_routing")
    .select("adapter_status, observed_paused, observed_forward_to, observed_at, last_apply_at, last_error_code, attempts, mismatch_since")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (error || !data) return null;
  return parseRoutingRow(data);
}

/** Whether the business has an oiee number: the same fact (and the same reader) as the Call forwarding screen. A failed read says yes, so nothing false is claimed. */
async function hasNumber(tenantId: string): Promise<boolean> {
  const { data, error } = await (await createClient()).from("phone_numbers").select("forwarding_did").eq("tenant_id", tenantId).order("created_at");
  return error ? true : forwardingNumber(data ?? []) !== null;
}

/** Whether the agent has a published version; a failed read says yes, so nothing false is claimed. */
async function isPublished(tenantId: string): Promise<boolean> {
  const { data, error } = await (await createClient()).from("agents").select("published_version").eq("tenant_id", tenantId).eq("provider", "phonic").order("created_at").limit(1).maybeSingle();
  return error ? true : data?.published_version != null;
}

/** The state, the routing row and the one view of them. Null when the state cannot be read. */
export async function loadPauseView(
  tenantId: string,
  now: Date = new Date(),
): Promise<{ state: PauseState; routing: RoutingRow | null; view: PauseView } | null> {
  const [state, routing, connected, published] = await Promise.all([loadPauseState(tenantId), loadRouting(tenantId), hasNumber(tenantId), isPublished(tenantId)]);
  if (!state) return null;
  return { state, routing, view: pauseView(state, routing, now, connected, published) };
}

/** Scheduled pauses that are running or still to come (owners and managers only: RLS). Oldest first. */
export async function loadScheduledPauses(tenantId: string, now: Date = new Date()): Promise<ScheduledPause[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("receptionist_pauses")
    .select("id, first_day, last_day, timezone")
    .eq("tenant_id", tenantId)
    .eq("kind", "scheduled")
    .is("cancelled_at", null)
    .is("ended_at", null)
    .gte("last_day", addDays(now.toISOString().slice(0, 10), -2))
    .order("first_day", { ascending: true });
  if (error) return [];
  const iso = now.toISOString();
  return parseScheduledRows(data).filter((p) => p.lastDay >= localDate(iso, p.timezone));
}

/** The last 50 pause changes with who and when (owners and managers only). */
export async function loadHistory(tenantId: string): Promise<HistoryEntry[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("pause_history", { p_tenant_id: tenantId });
  if (error) return [];
  return parseHistory(data);
}
