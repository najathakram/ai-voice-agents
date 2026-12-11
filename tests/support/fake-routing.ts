import type { RoutingApplyResult, RoutingDesired, RoutingObserved, VoiceRouting } from "@/integrations/voice-routing/types";

/**
 * An in-memory provider lever for the routing job tests. It behaves like the provider where it matters (a read shows
 * what is set; an apply sets it) and can be changed behind the job's back, or made to misbehave on purpose.
 * Nothing here touches the network. Synthetic numbers only.
 */

export interface FakeProviderState {
  paused: boolean;
  forwardTo: string | null;
}

export type ReadFault = "unknown" | "throw" | "not_connected";
export type ApplyFault =
  /** A documented refusal: nothing is written. */
  | "rejected"
  /** No answer, but the write HAS landed (the dangerous case: a timeout after the provider applied it). */
  | "unknown_after_apply"
  /** No answer and the write did NOT land. */
  | "unknown_before_apply"
  /** The call throws and the write did not land. */
  | "throw";

export interface FakeRouting extends VoiceRouting {
  /** What the provider holds for each business (a business never set is answering, forwarding nowhere). */
  state: Map<string, FakeProviderState>;
  reads: string[];
  applies: Array<{ tenantId: string; desired: RoutingDesired }>;
  /** Change the provider behind the job's back: an agent publish resetting the rollout, someone editing it by hand. */
  setExternally(tenantId: string, next: FakeProviderState): void;
  /** Faults are consumed in order, one per call. */
  failReads(...faults: ReadFault[]): void;
  failApplies(...faults: ApplyFault[]): void;
}

export function createFakeRouting(): FakeRouting {
  const state = new Map<string, FakeProviderState>();
  const readFaults: ReadFault[] = [];
  const applyFaults: ApplyFault[] = [];
  const reads: string[] = [];
  const applies: Array<{ tenantId: string; desired: RoutingDesired }> = [];
  const get = (tenantId: string): FakeProviderState => state.get(tenantId) ?? { paused: false, forwardTo: null };

  return {
    state,
    reads,
    applies,
    setExternally(tenantId, next) {
      state.set(tenantId, { ...next });
    },
    failReads(...faults) {
      readFaults.push(...faults);
    },
    failApplies(...faults) {
      applyFaults.push(...faults);
    },
    async read(tenantId): Promise<RoutingObserved> {
      reads.push(tenantId);
      const fault = readFaults.shift();
      if (fault === "throw") throw new Error("network");
      if (fault === "unknown") return { status: "unknown", errorCode: "provider_unavailable" };
      if (fault === "not_connected") return { status: "not_connected" };
      const s = get(tenantId);
      return { status: "observed", paused: s.paused, forwardTo: s.forwardTo };
    },
    async apply(tenantId, desired): Promise<RoutingApplyResult> {
      applies.push({ tenantId, desired });
      const fault = applyFaults.shift();
      if (fault === "rejected") return { status: "rejected", errorCode: "provider_rejected" };
      if (fault === "throw") throw new Error("network");
      if (fault === "unknown_before_apply") return { status: "unknown", errorCode: "timeout" };
      state.set(tenantId, { paused: desired.paused, forwardTo: desired.forwardTo });
      if (fault === "unknown_after_apply") return { status: "unknown", errorCode: "timeout" };
      return { status: "applied" };
    },
  };
}
