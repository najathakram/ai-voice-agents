import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import type { NormalizedCallEvent } from "./types";

type UrgentReason = "gas_smell" | "carbon_monoxide" | "caller_emergency";

// SAFETY WORD LIST: word list needs owner approval. Deliberately broad (a false alarm costs one look, a miss costs a house);
// matched against what the CALLER said, never the assistant. The reason is one of the closed set private.notify_urgent_call accepts.
export const SAFETY_WORDS: ReadonlyArray<{ reason: UrgentReason; re: RegExp }> = [
  { reason: "gas_smell", re: /\b(smell(s|ed|ing)?\s+(of\s+|like\s+)?(natural\s+)?gas|gas\s+(smell|leak|odou?r)|rotten\s+eggs?)\b/i },
  { reason: "carbon_monoxide", re: /\b(carbon\s+monoxide|co\s+(alarm|detector))\b/i },
  { reason: "caller_emergency", re: /\b(on\s+fire|caught\s+fire|house\s+fire|fire\s+(in|at)\s+(my|the|our)|smoke\s+(is\s+)?coming|flood(ed|ing)|burst\s+pipe|pipe\s+(just\s+)?burst|spark(s|ing)|electrical\s+fire)\b/i },
  { reason: "caller_emergency", re: /\bno\s+heat\b.*\b(freezing|below\s+zero)\b|\b(freezing|below\s+zero)\b.*\bno\s+heat\b/i },
];

export function safetyReason(turns: NormalizedCallEvent["turns"]): UrgentReason | null {
  const said = turns.filter((t) => t.speaker === "caller").map((t) => t.text).join("\n");
  return SAFETY_WORDS.find((w) => w.re.test(said))?.reason ?? null;
}

/**
 * Ingest check (X6): a call the receptionist did not flag urgent whose caller said a safety word gets the same urgent intent the
 * emergency tool records; link_conversation_artifacts (next step in ingest) then marks the call urgent and raises the one owner
 * alert, deduped per conversation and reason. A replay finds the intent (the AI's or ours) and does nothing.
 * Never swallowed: a failed read or write retries the inbox row.
 */
export async function raiseSafetyWordUrgent(db: SupabaseClient, tenantId: string, ev: NormalizedCallEvent): Promise<void> {
  const reason = safetyReason(ev.turns);
  if (!reason) return;
  const { data, error } = await db
    .from("conversation_intents")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("provider_conversation_id", ev.providerConversationId)
    .eq("kind", "urgent")
    .limit(1);
  if (error) throw new Error("safety_lookup_failed");
  if (data.length > 0) return;
  const { error: rpcError } = await db.rpc(SERVICE_RPC.urgentIntent, {
    p_tenant_id: tenantId,
    p_conversation_id: ev.providerConversationId,
    p_reason: reason,
  });
  if (rpcError) throw new Error("safety_intent_failed");
}
