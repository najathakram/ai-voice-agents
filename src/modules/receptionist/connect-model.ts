/** Pure parts of the connect step (P51), shared by the server logic and the admin screen. */

export const E164 = /^\+[1-9][0-9]{6,14}$/;

export type ConnectReason =
  | "invalid_number"
  | "no_key"
  | "no_base_url"
  | "key_refused"
  | "in_progress"
  | "timed_out"
  | "not_connectable"
  | "no_agent"
  | "no_number"
  | "agent_taken"
  | "number_unavailable"
  | "rejected"
  | "conflict"
  | "agent_gone"
  | "unreadable"
  | "tool_conflict"
  | "phonic_unavailable"
  | "failed"
  | "forbidden"
  | "payment_required";

/** Plain sentences for the admin. None repeats a number, an id or a provider message, and none says what was or was not changed. */
export const CONNECT_MESSAGES: Record<ConnectReason, string> = {
  invalid_number: "Enter the number with a plus sign and the country code, for example +15125550100.",
  no_key: "The Phonic key is not saved yet. Add it on Provider keys, then try again.",
  no_base_url: "The address this app is served from is not set (APP_BASE_URL), so the tools cannot be written.",
  key_refused: "Phonic refused the saved key. Check it on Provider keys, then try again.",
  in_progress: "Someone else is connecting this business right now. Wait a minute and reload.",
  timed_out: "This took too long and stopped. Try again.",
  not_connectable: "This business's agent is switched off.",
  no_agent: "This business has no connected agent to repair.",
  no_number: "No number is linked yet. Link one first (type it in the field), then repair.",
  agent_taken: "That Phonic agent already belongs to another business.",
  number_unavailable: "That number is already in use by a business or is this business's own public number.",
  rejected: "Phonic did not accept the request, for example because the number is already used there.",
  conflict: "Phonic says the agent already exists or is switched off.",
  agent_gone: "Phonic no longer has this business's agent. It may have been deleted there.",
  unreadable: "Phonic answered, but not in a form we could read.",
  tool_conflict: "Phonic already has a tool with one of our names that belongs to another setup.",
  phonic_unavailable: "Phonic could not be reached.",
  failed: "It could not be saved. If it keeps failing, check that every database migration has been applied.",
  forbidden: "Your admin session ended. Sign in again.",
  payment_required: "This business hasn't paid yet. Connect its number after its first payment.",
};

/** What the admin reads: the reason, then what state things are in. `changed`: something may have been written already. */
export function connectMessage(reason: ConnectReason, changed: boolean, numberOnly = false): string {
  if (reason === "forbidden" || reason === "invalid_number") return CONNECT_MESSAGES[reason];
  // A failed number change leaves the tools and the credential as they were: publishing is not affected.
  const state = !changed ? "Nothing was changed." : numberOnly ? "The number may have been written at Phonic but is not saved here. Try again. Publishing is not affected." : "The connection did not finish and publishing stays off. Try again.";
  return `${CONNECT_MESSAGES[reason]} ${state}`;
}

export type ConnectActionResult = { ok: true; state: "connected" | "number_changed" | "repaired" } | { ok: false; message: string };

const DONE: Record<"connected" | "number_changed" | "repaired", string> = { connected: "Connected.", number_changed: "The number was changed.", repaired: "The connection was repaired." };

/** What the confirm step shows once the action answered (or threw): the sentence, whether it is a failure, whether it worked. */
export async function confirmOutcome(act: () => Promise<ConnectActionResult>): Promise<{ message: string; failed: boolean }> {
  try {
    const r = await act();
    return r.ok ? { message: DONE[r.state], failed: false } : { message: r.message, failed: true };
  } catch {
    return { message: CONNECT_MESSAGES.failed, failed: true };
  }
}

/** What the business page shows. `credential`: the agent has a live tool credential, so a publish can go ahead. */
export type ConnectState = { key: boolean; agent: { status: string; published: boolean; credential: boolean } | null; number: string | null };
