/**
 * What a caller hears from a newly connected agent until its owner publishes (P51). Kept beside the fixed lines but apart from
 * FIXED_LINES, so the fixed-lines hash that guards rollbacks does not move. The agent is created with this greeting, this prompt,
 * no tools and generate_welcome_message false: it promises nothing, takes no details and offers no callback.
 * Plain words, no en or em dashes. English only.
 */
export const HOLDING_GREETING = "Thanks for calling. We cannot take your call right now. Please try again later. Goodbye.";

export const HOLDING_PROMPT =
  "You answer a phone line that is not open yet. Your greeting already told the caller that the business cannot take the call right now and to try again later. " +
  "Do not ask for a name, a number, an address or any other detail. Do not offer a callback, a price, a booking or any information. " +
  "If the caller speaks, say once that you cannot take the call right now and to please try again later, then end the call.";

/**
 * Q104 (owner ruling 2026-12-21): what a caller of a business that is out of service hears, the holding line plus one
 * emergency sentence. NEEDS OWNER AND LAWYER APPROVAL.
 */
export const EMERGENCY_SENTENCE = "If this is an emergency, hang up and dial 911.";
export const OUT_OF_SERVICE_GREETING = `Thanks for calling. We cannot take your call right now. ${EMERGENCY_SENTENCE} Please try again later. Goodbye.`;
export const OUT_OF_SERVICE_PROMPT = `${HOLDING_PROMPT} If the caller speaks of an emergency, say only this: ${EMERGENCY_SENTENCE}`;
