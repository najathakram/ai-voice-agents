/** Pure parts of the connect step (P51), shared by the server logic and the admin screen. */

export const E164 = /^\+[1-9][0-9]{6,14}$/;

export type ConnectReason =
  | "invalid_number"
  | "no_key"
  | "key_refused"
  | "in_progress"
  | "not_connectable"
  | "agent_taken"
  | "number_unavailable"
  | "rejected"
  | "conflict"
  | "phonic_unavailable"
  | "failed"
  | "forbidden";

/** Plain sentences for the admin. None repeats a number, an id or a provider message. */
export const CONNECT_MESSAGES: Record<ConnectReason, string> = {
  invalid_number: "Enter the number with a plus sign and the country code, for example +15125550100.",
  no_key: "The Phonic key is not saved yet. Add it on Provider keys, then try again.",
  key_refused: "Phonic refused the saved key. Check it on Provider keys, then try again.",
  in_progress: "Someone else is connecting this business right now. Wait a minute and reload.",
  not_connectable: "This business's agent is switched off. Nothing was changed.",
  agent_taken: "That Phonic agent already belongs to another business. Nothing was changed.",
  number_unavailable: "That number is already in use by a business or is this business's own public number. Nothing was changed.",
  rejected: "Phonic did not accept the request, for example because the number is already used there. Nothing was changed on our side.",
  conflict: "Phonic says the agent already exists or is switched off. Nothing was changed on our side. Try again.",
  phonic_unavailable: "Phonic could not be reached. Nothing was changed on our side. Try again in a minute.",
  failed: "It could not be saved. Try again. If it keeps failing, check that every database migration has been applied.",
  forbidden: "Your admin session ended. Sign in again.",
};
