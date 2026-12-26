import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import type { NormalizedCallEvent } from "./types";

/** Q185: stored as the call-back reason, and shown to the owner in front of the summary. */
export const UNCONFIRMED_BOOKING = "The receptionist said a visit was booked, but none is confirmed. Call back to set it up.";

const DONE = "(booked|scheduled|confirmed|reserved)";
const VISIT = "(visit|appointment|booking|estimate|inspection|consultation)";
const ES_DONE = "(reservad|agendad|confirmad|programad)[oa]";

const CLAIMS = [
  `\\b(you(['’]re| are|['’]ve been| have been)|(${VISIT}|it|that|everything|your (time|slot))(['’]s| is| has been|['’]s been)?)( now| all| officially| already)? ${DONE}\\b`,
  `^\\W*((great|perfect|okay|ok|done)\\W+)?(all )?${DONE} (for|in)\\b`,
  `\\b(i|we)(['’]ve| have)?( just| now| already| gone ahead and)? (booked|scheduled|reserved|confirmed|set up|put|got) (you\\b|((your|the|that|an?) )?${VISIT}\\b|it\\b|that\\b)`,
  `\\b(you(['’]re| are)|${VISIT}(['’]s| is))( all)? (set (for|on|at)\\b|on the (calendar|schedule|books))`,
  `\\b${VISIT}(['’]s| is) (all )?set\\b`,
  `\\b((visita|cita|reserva) (ya )?(queda|quedó|está)|(queda|quedó|está)( ya)?) ${ES_DONE}`,
  `(?<![a-záéíóúñ])(reservé|agendé|programé|confirmé|he ${ES_DONE}) (su|la|una) (visita|cita)`,
].map((p) => new RegExp(p, "i"));

// Looked for before the claim: a condition anywhere in the sentence, a "not" or an "about to" in the same clause.
const CONDITION = /\b(if|once|when|until|unless|before|whether|si|cuando|antes)\b/i;
const NOT_YET = /\b(not|no|never|nothing|cannot|unable|will|would|can|could|may|might|should|want|wants|like|need|needs|let|let['’]s|to (get|be|have)|puedo|podemos|voy|vamos|quiere)\b|n['’]t\b|['’]ll\b/i;

/** Whether a line the receptionist spoke states that a visit is booked. */
export function claimsBooking(text: string): boolean {
  for (const sentence of text.match(/[^.!?]+[.!?]*/g) ?? []) {
    const clauses = sentence.split(/[,;:]| but | pero /i);
    if (sentence.trimEnd().endsWith("?")) clauses.pop(); // the question itself; "You're booked, anything else?" still counts
    let before = "";
    for (const clause of clauses) {
      for (const re of CLAIMS) {
        const m = re.exec(clause);
        if (!m || /call(\s|-)?(you )?back/i.test(clause)) continue;
        const lead = clause.slice(0, m.index);
        if (!CONDITION.test(before + lead) && !NOT_YET.test(lead + m[0])) return true;
      }
      before += `${clause} `;
    }
  }
  return false;
}

/**
 * Ingest check (Q185): the receptionist said a visit is booked and this conversation never had a confirmed one. Writes the same
 * call-back request the callback tool writes; link_conversation_artifacts (next step) then marks the call and alerts the owner.
 * A request the caller made keeps its words after ours. Safe to run again. A failure retries the inbox row.
 */
export async function raiseUnconfirmedBooking(db: SupabaseClient, tenantId: string, callId: string, ev: NormalizedCallEvent): Promise<void> {
  if (!ev.turns.some((t) => t.speaker === "assistant" && claimsBooking(t.text))) return;
  const read = <T>({ data, error }: { data: T; error: unknown }): T => {
    if (error) throw new Error("booking_claim_lookup_failed");
    return data;
  };
  const conv = ev.providerConversationId;
  const call = read(await db.from("calls").select("consent_state").eq("tenant_id", tenantId).eq("id", callId).maybeSingle());
  if (!call || call.consent_state === "refused") return;
  const visits = read(await db.from("appointments").select("id, status").eq("tenant_id", tenantId).eq("source_conversation_id", conv)) ?? [];
  if (visits.some((v) => ["confirmed", "completed", "no_show"].includes(v.status as string))) return;
  // A visit confirmed and then cancelled or moved: the audit row is the proof, not the current status.
  if (visits.length) {
    const ids = visits.map((v) => v.id as string);
    const proof = read(await db.from("audit_log").select("resource_id").eq("tenant_id", tenantId).eq("action", "appointment.confirmed").in("resource_id", ids));
    if (proof?.length) return;
  }
  const asked = read(await db.from("conversation_intents").select("reason").eq("tenant_id", tenantId).eq("provider_conversation_id", conv).eq("kind", "callback").maybeSingle());
  const theirs = (asked?.reason as string | null | undefined) ?? "";
  if (theirs.startsWith(UNCONFIRMED_BOOKING)) return;
  const { error } = await db.rpc(SERVICE_RPC.callbackRequest, {
    p_tenant_id: tenantId,
    p_conversation_id: conv,
    p_reason: `${UNCONFIRMED_BOOKING} ${theirs}`.trim(),
    p_best_time: null,
    p_callback_e164: null,
  });
  if (error) throw new Error("booking_claim_flag_failed");
}
