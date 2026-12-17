import type { PushSender } from "@/modules/notifications/push";

/**
 * A strict in-memory push service. It refuses like the real ones do (L-085): 404 and 410 for a dead endpoint, 413 for a
 * payload that is too large, 429 and 5xx for pressure, and a hang for a device that never answers. Nothing here touches the
 * network. The error carries the endpoint like the real library's WebPushError does, so a test can prove it is never kept.
 */
export type PushFault = number | "network" | "hang";

export class FakePush {
  readonly sent: { endpoint: string; body: string; ttl: number; urgency: string; topic: string }[] = [];
  /** An endpoint maps to the status it answers with. Missing means 201. */
  readonly faults = new Map<string, PushFault>();

  readonly send: PushSender = async (sub, body, o) => {
    const fault = this.faults.get(sub.endpoint);
    this.sent.push({ endpoint: sub.endpoint, body, ttl: o.ttl, urgency: o.urgency, topic: o.topic });
    if (fault === "hang") return new Promise<void>(() => {});
    if (fault === "network") throw new Error(`getaddrinfo ENOTFOUND ${sub.endpoint}`);
    if (typeof fault === "number") throw Object.assign(new Error("Received unexpected response code"), { statusCode: fault, endpoint: sub.endpoint, body: "x" });
  };
}
