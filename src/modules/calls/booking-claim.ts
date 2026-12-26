import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import type { NormalizedCallEvent } from "./types";

/** Q185: stored as the call-back reason, and shown to the owner in front of the summary. Q186: stays true when the calendar confirms later. */
export const UNCONFIRMED_BOOKING = "The receptionist said a visit was booked, but none was confirmed when the call ended. Check Appointments, and call back if it is missing.";

const VISIT = "(visit|appointment|booking|estimate|inspection|consultation)";
const ES_VISIT = "(visita|cita)";
const ES_DONE = "(reservad|agendad|confirmad|programad)[oa]";
const IS = "(['’]s| is| has been|['’]s been)";
const ADVERB = "( now| all| officially| already)?";

const WHEN = /\b((mon|tues|wednes|thurs|fri|satur|sun)day|today|tonight|tomorrow|(\d{1,2}(:\d\d)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) ?(am|pm|o['’]clock))\b/i;
const YOU = "\\byou(['’]re| are|['’]ve been| have been)";
const HAVE = "\\b(i|we)(['’]ve| have)?( just| now| already| gone ahead and| got| put)?";
const toRegExp = (p: string) => new RegExp(p, "i");

// These name the visit, or say outright that the caller is booked.
const CLAIMS = [
  `${YOU}${ADVERB} (booked|scheduled)\\b(?! (up|out|solid|by|only|with|to)\\b)`,
  `\\bit${IS}${ADVERB} booked\\W*$`,
  `\\b${VISIT}${IS}${ADVERB} (booked|scheduled|confirmed|reserved|set|on the (calendar|schedule|books))\\b(?! (up|out|solid|by|only|with)\\b)`,
  `${HAVE} (booked|scheduled|reserved|confirmed) ((your|the|that|an?) )?${VISIT}\\b`,
  `\\b${ES_VISIT} (ya )?(queda|quedó|está|ha sido) ${ES_DONE}`,
  `(?<![a-záéíóúñ])(queda|quedó|está)( ya)? ${ES_DONE} (su|la|una) ${ES_VISIT}`,
  `(?<![a-záéíóúñ])(reservé|agendé|programé|confirmé|he ${ES_DONE}) (su|la|una) ${ES_VISIT}`,
].map(toRegExp);

// Everyday words ("I have you down for a roof repair", "you're all set") that claim a visit only with a day or a time.
const CLAIMS_WITH_TIME = [
  `${YOU}${ADVERB} (confirmed|reserved|set|on the (calendar|schedule|books))\\b(?! (up|to)\\b)`,
  `\\b(it|that|everything|your (time|slot))${IS}${ADVERB} (booked|scheduled)\\b(?! (up|out|solid|by|only|with)\\b)`,
  `^\\W*((great|perfect|okay|ok|done)\\W+)?(all )?(booked|scheduled) (for|in)\\b`,
  `${HAVE} ((booked|scheduled|reserved) (you|it)|you (down|booked|scheduled))\\b`,
  `^\\W*((great|perfect|okay|ok|and)\\W+)?see you\\b`,
].map(toRegExp);

// A condition anywhere in the clause or earlier in the sentence. "before" only ahead of the claim ("we call the day before"),
// as is a "not" or an "about to" in the same clause.
const CONDITION = /\b(if|once|when|until|unless|whether|then|after|as soon as|said|mentioned|existing|si|cuando|después|nunca|tampoco)\b/i;
const NOT_YET = /\b(before|antes|not|no|never|nothing|cannot|unable|will|would|can|could|may|might|should|want|wants|like|need|needs|let|let['’]s|to (get|be|have)|puedo|podemos|voy|vamos|quiere)\b|n['’]t\b|['’]ll\b/i;

/** Whether a line the receptionist spoke states that a visit is booked. */
export function claimsBooking(text: string): boolean {
  for (const sentence of text.slice(0, 2000).replace(/\b([ap])\.\s?m\b/gi, "$1m").match(/[^.!?]+[.!?]*/g) ?? []) {
    const clauses = sentence.split(/[,;:]| but | pero /i);
    if (sentence.trimEnd().endsWith("?")) clauses.pop(); // the question itself; "You're booked, anything else?" still counts
    let before = "";
    for (const clause of clauses) {
      for (const re of WHEN.test(clause) ? [...CLAIMS, ...CLAIMS_WITH_TIME] : CLAIMS) {
        const m = re.exec(clause);
        if (!m || /\bfor a call\b|call(\s|-)?(you )?back/i.test(clause)) continue;
        const lead = clause.slice(0, m.index);
        if (!CONDITION.test(before + clause) && !/\b(before|antes)\b/i.test(before) && !NOT_YET.test(lead + m[0])) return true;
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
    // private.clean_text raises over 300 characters (code points); the caller's own reason may already be that long.
    p_reason: Array.from([UNCONFIRMED_BOOKING, theirs].filter(Boolean).join(" · ")).slice(0, 300).join(""),
    p_best_time: null,
    p_callback_e164: null,
  });
  if (error) throw new Error("booking_claim_flag_failed");
}
