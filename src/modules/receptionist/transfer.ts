/**
 * Live transfer to ONE approved number (S3 row L7, contracts 1.10).
 * Pure helpers. The same rules run in SQL at destination save (migration 20261212010100, E.164 is ^\+[1-9][0-9]{7,14}$ in both).
 * The transfer follow-up rule lives only in SQL (call_transfer_checks_service); nothing here duplicates it.
 * P60: a release carries the tool (and a publish pushes it) only for the business's active destination when emergencies are
 * set to transfer. The code path is live; a staging test call covering busy, no answer, voicemail and reject (L4, BLK-02)
 * is still required before production.
 */

export const E164_RE = /^\+[1-9]\d{7,14}$/;

export type TransferRejection = "not_e164" | "number_unavailable";

export type TransferValidation = { ok: true; e164: string } | { ok: false; reason: TransferRejection };

/** Normalise only by trimming; a number that is not already E.164 is rejected, never guessed. */
export function validateTransferDestination(
  e164: string,
  ourNumbers: readonly string[],
  tenantPublicNumbers: readonly string[],
): TransferValidation {
  const dest = typeof e164 === "string" ? e164.trim() : "";
  if (!E164_RE.test(dest)) return { ok: false, reason: "not_e164" };
  // One neutral reason for every number we refuse: it never says whose number it is or that it is ours.
  if (ourNumbers.some((n) => n.trim() === dest) || tenantPublicNumbers.some((n) => n.trim() === dest)) {
    return { ok: false, reason: "number_unavailable" };
  }
  return { ok: true, e164: dest };
}

export const TRANSFER_TOOL_NAME = "transfer_to_team";

/** Exact Phonic tool fields (checked against https://docs.phonic.co/api-reference/tools/create on 2026-12-16). No phone_number null, no sip, no dtmf, no keep_retrying, no post_transfer_message. */
export interface TransferToolConfig {
  name: typeof TRANSFER_TOOL_NAME;
  description: string;
  type: "built_in_transfer_to_phone_number";
  execution_mode: "sync";
  phone_number: string;
  keep_listening: true;
  use_agent_phone_number: true;
  detect_voicemail: true;
  on_transfer_no_answer: "return_to_assistant";
  require_speech_before_tool_call: true;
  uninterruptible: true;
}

export function transferToolConfig(dest: string): TransferToolConfig {
  if (!E164_RE.test(dest)) throw new Error("transfer destination must be a fixed E.164 number");
  return {
    name: TRANSFER_TOOL_NAME,
    description:
      "Transfer you to the team when the caller asks for a person, or when something urgent is happening, and nobody is in danger. Tell the caller you will transfer them, then use this tool. If nobody answers, come back and offer a callback.",
    type: "built_in_transfer_to_phone_number",
    execution_mode: "sync",
    phone_number: dest,
    keep_listening: true,
    use_agent_phone_number: true,
    detect_voicemail: true,
    on_transfer_no_answer: "return_to_assistant",
    require_speech_before_tool_call: true,
    uninterruptible: true,
  };
}

/** Compile input for the transfer tool: the tenant's ONE active approved destination, if any. */
export interface TransferInput {
  destination: string | null;
  ourNumbers: readonly string[];
  tenantPublicNumbers: readonly string[];
}

export interface TransferCompiled {
  tool: TransferToolConfig | null;
  rejected: TransferRejection | null;
}

export function compileTransfer(input: TransferInput): TransferCompiled {
  if (input.destination === null) return { tool: null, rejected: null };
  const v = validateTransferDestination(input.destination, input.ourNumbers, input.tenantPublicNumbers);
  return v.ok ? { tool: transferToolConfig(v.e164), rejected: null } : { tool: null, rejected: v.reason };
}
