import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import type { NormalizedCallEvent } from "./types";

type UrgentReason = "gas_smell" | "carbon_monoxide" | "caller_emergency";

// SAFETY WORD LIST: word list needs owner approval. Matched per CALLER turn (never the assistant), skipping a match with a negation
// just before it. A past event ("flooding last winter") can still match: an owner trade-off, a false alarm costs one look.
// The reason is one of the closed set private.notify_urgent_call accepts.
export const SAFETY_WORDS: ReadonlyArray<{ reason: UrgentReason; re: RegExp; unless?: RegExp }> = [
  { reason: "gas_smell", re: /\b(smell(s|ed|ing)?\s+(of\s+|like\s+)?(natural\s+)?gas|smell\s+something\s+like\s+gas|gas\s+(smell|leak|odou?r)|strong\s+odou?r\s+of\s+gas)\b/i },
  { reason: "gas_smell", re: /\brotten\s+eggs?\b/i, unless: /\bwater\b/i },
  { reason: "carbon_monoxide", re: /\b(carbon\s+monoxide|co)\s+(alarm|detector)s?\s+(is\s+|keeps\s+)?(going\s+off|went\s+off|beeping|sounding)\b/i },
  { reason: "carbon_monoxide", re: /\bcarbon\s+monoxide\s+(leak|poisoning)\b/i },
  { reason: "caller_emergency", re: /\b(on\s+fire|caught\s+fire|house\s+fire|electrical\s+fire|smoke\s+(is\s+)?coming|burst\s+pipe|pipe\s+(just\s+)?burst|sparking|sparks\s+(coming|flying))\b/i },
  { reason: "caller_emergency", re: /\bfire\s+(in|at)\s+(my|the|our)\s+(?!fireplace|fire\s*pit|wood\s*stove)/i },
  { reason: "caller_emergency", re: /\bflood(ed|ing)\b(?!\s+(last|back|in\s+(the\s+)?(spring|summer|fall|winter)))/i },
  { reason: "caller_emergency", re: /\bno\s+heat\b.*\b(freezing|below\s+zero)\b|\b(freezing|below\s+zero)\b.*\bno\s+heat\b/i },
];

// "no gas smell", "I don't smell gas": a negation word up to two words before the match.
const NEG = /\b(no|not|never|without|don'?t|doesn'?t|didn'?t|isn'?t|wasn'?t|can'?t)\s+(\S+\s+){0,2}$/i;

export function safetyReason(turns: NormalizedCallEvent["turns"]): UrgentReason | null {
  for (const turn of turns) {
    if (turn.speaker !== "caller") continue;
    for (const w of SAFETY_WORDS) {
      if (w.unless?.test(turn.text)) continue;
      for (const m of turn.text.matchAll(new RegExp(w.re.source, "gi"))) {
        if (!NEG.test(turn.text.slice(0, m.index))) return w.reason;
      }
    }
  }
  return null;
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
