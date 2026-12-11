/**
 * The seam between "should the receptionist answer?" (our pause rows) and the provider lever that makes it so.
 * S3 and S8 build the real adapter (Phonic `inbound_rollout` plus the forward number, or the carrier path); until
 * then the only adapter is `not-connected.ts`. Live routing needs owner approval (CLAUDE.md).
 *
 * What the job does with it (src/modules/pause/routing-job.ts): READ every tick, APPLY only when what was read
 * differs from what should be true, READ again, and record the second read. Our own last write is never trusted
 * (L-019): a provider reset or an agent publish is corrected on the next tick.
 */

/** What should be true at the provider. Derived from the pause rows and the business's voicemail number. */
export interface RoutingDesired {
  /** True: the receptionist stops answering and calls are forwarded. */
  paused: boolean;
  /** E.164. The voicemail number while paused; null when not paused. */
  forwardTo: string | null;
}

/** What a read found. `unknown` is a failed read: the job does not guess from it. */
export type RoutingObserved =
  | { status: "not_connected" }
  | { status: "observed"; paused: boolean; forwardTo: string | null }
  | { status: "unknown"; errorCode: string };

export type RoutingApplyResult =
  | { status: "applied" }
  | { status: "not_connected" }
  /** The provider refused (a documented 4xx). */
  | { status: "rejected"; errorCode: string }
  /** No answer, or a failure after which the write may or may not have landed (L-027): the next read decides. */
  | { status: "unknown"; errorCode: string };

export interface VoiceRouting {
  read(tenantId: string): Promise<RoutingObserved>;
  apply(tenantId: string, desired: RoutingDesired): Promise<RoutingApplyResult>;
}
