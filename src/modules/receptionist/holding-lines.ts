import { FIXED_LINES } from "./fixed-lines";

/**
 * What a caller hears from an agent that takes no calls: newly connected and not yet published (P51), or a business that is out
 * of service (Q104). Kept beside the fixed lines but apart from FIXED_LINES, which is only read here, so the fixed-lines hash
 * that guards rollbacks does not move. The agent gets this greeting, this prompt, no tools and generate_welcome_message false:
 * it promises nothing, takes no details and offers no callback. Plain words, no en or em dashes. English only.
 * Approved by the architect panel 2026-12-21 on the owner's delegation. The lawyer confirms before a real customer goes live.
 */
export const DANGER_SENTENCE = "If anyone is in danger, get to a safe place and call 911.";

const HOLDING_BODY = `${DANGER_SENTENCE} We cannot take your call right now. Please try again later. Goodbye.`;

export const HOLDING_GREETING = `Thanks for calling. ${HOLDING_BODY}`;

export const HOLDING_PROMPT = [
  "You answer a phone line that is not taking calls right now. Your greeting already told the caller what to do in an emergency, that the business cannot take the call, and to try again later.",
  "Emergencies come first, at any point in the call, even after you have said goodbye.",
  `If the caller speaks of a gas smell or a gas leak, say only this: ${FIXED_LINES.safety_gas.en}`,
  `If the caller speaks of a carbon monoxide alarm or feels sick from fumes, say only this: ${FIXED_LINES.safety_co.en}`,
  `For any other emergency, say only this: ${DANGER_SENTENCE}`,
  `If the caller says anything else, say once: ${HOLDING_BODY}`,
  "Do not ask for a name, a number, an address or any other detail. Do not offer a callback, a price, a booking or any information. Never say that anyone has been told about the call or will call back.",
].join(" ");
