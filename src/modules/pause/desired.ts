import type { RoutingDesired } from "@/integrations/voice-routing/types";

/**
 * What should be true at the provider, from the pause state alone (one rule, used by the job and the screens).
 * A pause with no voicemail number to hand calls to is never applied: calls would go nowhere. The answer says so
 * (`blocked`) so the screens can tell the owner what to fix.
 */
export function desiredFor(input: { paused: boolean; voicemailNumber: string | null }): {
  desired: RoutingDesired;
  blocked: "needs_voicemail_number" | null;
} {
  if (!input.paused) return { desired: { paused: false, forwardTo: null }, blocked: null };
  if (!input.voicemailNumber) return { desired: { paused: false, forwardTo: null }, blocked: "needs_voicemail_number" };
  return { desired: { paused: true, forwardTo: input.voicemailNumber }, blocked: null };
}

/**
 * Does what was seen at the provider equal what should be true? The forward number only matters while paused (an
 * answering receptionist forwards nothing), so a leftover number after a resume is not a difference.
 */
export function observedMatches(
  observed: { paused: boolean | null; forwardTo: string | null },
  desired: RoutingDesired,
): boolean {
  if (observed.paused !== desired.paused) return false;
  return !desired.paused || observed.forwardTo === desired.forwardTo;
}
