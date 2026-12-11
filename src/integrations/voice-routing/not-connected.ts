import type { RoutingApplyResult, RoutingObserved, VoiceRouting } from "./types";

/**
 * The adapter until S3/S8 build the provider lever. It never reaches a provider and never claims anything: a pause
 * is saved, the screens say "not active yet", and the receptionist keeps answering.
 */
export const notConnectedRouting: VoiceRouting = {
  async read(): Promise<RoutingObserved> {
    return { status: "not_connected" };
  },
  async apply(): Promise<RoutingApplyResult> {
    return { status: "not_connected" };
  },
};
