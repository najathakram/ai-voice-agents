import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import type { NormalizedCallEvent } from "./types";

type UrgentReason = "gas_smell" | "carbon_monoxide" | "caller_emergency";

// SAFETY WORD LIST. Approved by the architect panel 2026-12-21 on the owner's delegation. Review after 100 real calls.
// Matched per CALLER turn (never the assistant), skipping a match with a negation
// just before it. A past event ("flooding last winter") can still match: an owner trade-off, a false alarm costs one look.
// The reason is one of the closed set private.notify_urgent_call accepts.
export const SAFETY_WORDS: ReadonlyArray<{ reason: UrgentReason; re: RegExp; unless?: RegExp }> = [
  { reason: "gas_smell", re: /\b(smell(s|ed|ing)?\s+((really\s+)?bad\s+|strongly\s+)?(of\s+|like\s+)?((some|the|a|any|a\s+lot\s+of|a\s+little(\s+bit\s+of)?|a\s+strong)\s+)?(natural\s+)?(gas|propane)|smell\s+something\s+like\s+gas|(gas|propane)\s+((line|pipe|tank)\s+)?(smell|leak(s|ing)?|is\s+leaking|odou?r|has\s+a\s+leak)|leak\s+(in|from|on)\s+((the|a|my|our)\s+)?(natural\s+)?(gas|propane)|(hit|cut)\s+(a|the)\s+gas\s+line|(gas|propane)\s+(line|pipe)\s+(broke|is\s+broken|burst)|leaking\s+(natural\s+)?(gas|propane)|strong\s+odou?r\s+of\s+gas)\b/i },
  { reason: "gas_smell", re: /\brotten\s+eggs?\b/i, unless: /\bwater\b(?!\s*heater)/i },
  // "c o" and "seo" are how a transcript can spell CO.
  { reason: "carbon_monoxide", re: /\b(carbon\s+monoxide|co2|c\.?\s?o\.?|seo)\s+(alarm|detector)s?\s+(((is|are|was|were|has|have|been|keeps|just|started)\s+){0,2}going\s+off|((is|keeps|just)\s+){0,2}(went\s+off|beeping|sounding|won['’]?t\s+stop))\b/i },
  { reason: "carbon_monoxide", re: /\bcarbon\s+monoxide\s+(leak|poisoning)\b/i },
  { reason: "caller_emergency", re: /\b((?<!\b(nobody|nothing|no\s+one)(\s+is|['’]s)\s+)on\s+fire|caught\s+fire|house\s+fire|electrical\s+fire|smoke\s+(is\s+)?coming|smoke\s+in\s+(my|the|our)|burst\s+pipes?|pipes?\s+(just\s+|has\s+|have\s+)?burst|sparking|sparks\s+(coming|flying))\b/i },
  { reason: "caller_emergency", re: /\bfire\s+(in|at)\s+(my|the|our)\s+(?!fireplace|fire\s*pit|wood\s*stove)/i },
  { reason: "caller_emergency", re: /\b(there(\s+is|['’]?s)|(we|i)\s+have)\s+(a\s+)?((small|big|kitchen)\s+)?fire\b(?!\s*(place|pit|hydrant|extinguisher|damage|door|escape|station|department|truck|code|(alarm|detector|sprinkler)s?\b(?!\s+((that\s+)?(is|are)\s+|keeps\s+)?(going|sounding|ringing))))/i },
  { reason: "caller_emergency", re: /\b(full\s+of\s+smoke|filling\s+with\s+smoke|(smoke|fire)\s+(alarm|detector)s?\s+(((is|are|was|were|has|have|been|keeps|just|started)\s+){0,2}going\s+off|(just\s+)?went\s+off)|smell(s|ed|ing)?\s+(smoke|something\s+burning)|there\s+(was|has\s+been)\s+an\s+explosion|(see|there\s+are|there['’]s)\s+flames)\b/i },
  { reason: "caller_emergency", re: /\b(i|someone|somebody|he|she|they|wife|husband|mother|father|mom|dad|grandma|grandpa|grandmother|grandfather|son|daughter|kid|child|baby|tenant|worker|neighbor)(['’]s)?\s+(has\s+|just\s+)?passed\s+out\b(?!\s+((some|my|our|the|business)\s+){0,2}(flyers?|cards?|leaflets?))/i },
  { reason: "caller_emergency", re: /\b((can['’]?t|cannot|can\s+not)\s+breathe|(not|isn['’]?t|stopped|trouble)\s+breathing|collapsed|unconscious|got\s+shocked(?!\s+(by|at)\s+(the|your|that|this)\s+(price|bill|quote|cost|estimate)))\b/i },
  // The person sits in a lookbehind, so "no, he isn't moving" is not read as a denial. Moving house or furniture stays quiet.
  { reason: "caller_emergency", re: /(?<=\b(he|she|wife|husband|mother|father|mom|dad|son|daughter|kid|child|baby|worker|brother|sister|grandma|grandpa|someone|somebody|tenant|neighbor)((\s+is|['’]s)?)\s+)(not|isn['’]?t)\s+moving\b(?!\s+(out|in|into|to|until|till|away|from|the|anything|my|our|back|before|this|next|on|it|forward|ahead|fast|quickly|any(?!\s+(more|longer|of)\b)|anywhere)\b)/i },
  // A fall, or the floor or ground, then not moving: a person is hurt whoever the subject is. The gap is bounded to stay quick.
  { reason: "caller_emergency", re: /\b(((?<!\bprices?\s)fell|on\s+the\s+(floor|ground))\b[^.!?]{0,40}?\band\s+(is\s+)?(not|isn['’]?t)\s+moving|(not|isn['’]?t)\s+moving\s+on\s+the\s+(ground|floor))\b/i },
  { reason: "caller_emergency", re: /\bflood(ed|ing)\b(?!\s+(last|back|in\s+(the\s+)?(spring|summer|fall|winter)))/i },
  { reason: "caller_emergency", re: /\bno\s+heat\b.*\b(freezing|below\s+zero)\b|\b(freezing|below\s+zero)\b.*\bno\s+heat\b/i },
];

// "no gas smell", "I don't smell gas": a negation just before the match, with only filler words between.
const NEG = /\b(can['’]?t\s+|(no|without)\s+((any|longer|real)\s+)*|(not|never|don['’]?t|doesn['’]?t|didn['’]?t|isn['’]?t|wasn['’]?t)\s+((a|an|any|the|really|actually|currently|have|see|got)\s+)*)$/i;

export function safetyReason(turns: NormalizedCallEvent["turns"]): UrgentReason | null {
  for (const turn of turns) {
    if (turn.speaker !== "caller") continue;
    for (const w of SAFETY_WORDS) {
      if (w.unless?.test(turn.text)) continue;
      for (const m of turn.text.matchAll(new RegExp(w.re.source, "gi"))) {
        // Only the words just before: testing the whole prefix for every match is quadratic on a long turn.
        if (!NEG.test(turn.text.slice(Math.max(0, m.index - 80), m.index))) return w.reason;
      }
    }
  }
  return null;
}

/**
 * Ingest check (X6): a call the receptionist did not flag urgent whose caller said a safety word gets the same urgent intent the
 * emergency tool records; link_conversation_artifacts (next step in ingest) then marks the call urgent and raises the one owner
 * alert. The database looks and writes in one step (Q117): a call that already has a flag (the AI's or ours) gets nothing, and
 * the AI's own flag arriving later takes ours over. Never swallowed: a failed write retries the inbox row.
 */
export async function raiseSafetyWordUrgent(db: SupabaseClient, tenantId: string, ev: NormalizedCallEvent): Promise<void> {
  const reason = safetyReason([...ev.turns, ...ev.unread]);
  if (!reason) return;
  const { error } = await db.rpc(SERVICE_RPC.urgentIntentCheck, {
    p_tenant_id: tenantId,
    p_conversation_id: ev.providerConversationId,
    p_reason: reason,
  });
  if (error) throw new Error("safety_intent_failed");
}
